import os
import re
import ast
import math
import joblib
import lizard
import httpx
import numpy as np
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv
from arq.connections import RedisSettings

import code_scan

BASE_DIR = Path(__file__).resolve().parent.parent.parent
load_dotenv(BASE_DIR / ".env")

MODEL_PATH = BASE_DIR / "packages" / "ml" / "models" / "bug_probability_rf.joblib"
# Feature order used by packages/ml/train_bug_probability.py.
MODEL_FEATURES = ["loc", "cyclomatic_complexity", "token_count", "max_params", "max_depth", "warning_count"]


def _load_model():
    """Load the bug-probability classifier, or return None to use the AST formula.

    The model is only used when it is exactly what the feature extraction
    below produces: a classifier over the six MODEL_FEATURES with a
    positive class of 1. Anything else (missing file, version mismatch, a
    regressor or a different feature count) falls back loudly instead of
    silently padding or truncating features.
    """
    if not MODEL_PATH.exists() or MODEL_PATH.stat().st_size == 0:
        print(f"[CodeBeacon Worker] No model at {MODEL_PATH}; using the deterministic AST risk formula.")
        return None
    try:
        model = joblib.load(MODEL_PATH)
    except Exception as e:
        print(f"[CodeBeacon Worker] Could not load model ({e}); retrain with packages/ml/train_bug_probability.py.")
        return None
    n_features = getattr(model, "n_features_in_", None)
    classes = list(getattr(model, "classes_", []))
    if not hasattr(model, "predict_proba") or n_features != len(MODEL_FEATURES) or 1 not in classes:
        print(
            f"[CodeBeacon Worker] Ignoring incompatible model {type(model).__name__} "
            f"(features={n_features}, classes={classes}); expected a classifier over "
            f"{len(MODEL_FEATURES)} features. Retrain with packages/ml/train_bug_probability.py."
        )
        return None
    print(f"[CodeBeacon Worker] Loaded {type(model).__name__} from {MODEL_PATH}")
    return model


rf_model = _load_model()
RF_POSITIVE_INDEX = list(rf_model.classes_).index(1) if rf_model is not None else None

LIZARD_EXT_MAP = {
    "cpp": "snippet.cpp",
    "py": "snippet.py",
    "java": "Snippet.java",
    "js": "snippet.js",
    "rs": "snippet.rs",
}


def estimate_complexity(stripped: str, max_loop_depth: int, recursion: Optional[str]) -> tuple[str, str]:
    """Heuristic Big-O from loop nesting, sorting/heap usage and recursion.

    ``stripped`` is the source with comments and string contents removed;
    ``recursion`` comes from ``code_scan.recursion_kind``.
    """
    has_sort = bool(re.search(r'\b(sort|stable_sort|sorted|Arrays\.sort|Collections\.sort|sort_by|sort_unstable)\b', stripped))
    has_pq = bool(re.search(r'\b(priority_queue|heapq|PriorityQueue|BinaryHeap|TreeSet|TreeMap|BTreeMap|BTreeSet|set<|map<)', stripped))

    if recursion == "branching":
        time_comp = "O(2^N)"
    elif max_loop_depth >= 3:
        time_comp = f"O(N^{max_loop_depth})"
    elif max_loop_depth == 2:
        time_comp = "O(N^2)"
    elif max_loop_depth == 1:
        time_comp = "O(N log N)" if (has_sort or has_pq) else "O(N)"
    elif recursion in ("linear", "memoized"):
        time_comp = "O(N)"
    elif has_sort or has_pq:
        time_comp = "O(N log N)"
    else:
        time_comp = "O(1)"

    has_2d = bool(re.search(r'vector\s*<\s*vector|\[\s*\w+\s*\]\s*\[\s*\w+\s*\]|Vec<\s*Vec', stripped))
    has_1d = bool(re.search(r'\b(vector|unordered_map|unordered_set|map|set|dict|list|Vec::new|vec!|ArrayList|HashMap|HashSet|new Array)\b', stripped))

    if has_2d:
        space_comp = "O(N^2)"
    elif has_1d or recursion:
        space_comp = "O(N)"
    else:
        space_comp = "O(1)"

    return time_comp, space_comp


def synthesize_local_review(metrics: dict, language: str) -> str:
    bullets = []
    time_c = metrics.get("time_complexity", "O(N)")
    space_c = metrics.get("space_complexity", "O(1)")
    loops = metrics.get("max_loop_depth", metrics.get("max_nesting_depth", 1))
    diags = metrics.get("diagnostics", [])
    funcs = metrics.get("functions", [])

    if re.search(r"N\^\d", time_c):
        bullets.append(
            f"• Algorithmic Bottleneck ({time_c} Time, {space_c} Space): {loops} nested loops "
            f"will Time Limit Exceed (TLE) for N >= 10^4. Consider prefix sums, hashing, or two-pointer reductions."
        )
    elif "2^N" in time_c:
        bullets.append(
            f"• Exponential Recursion ({time_c}): Unmemoized recursive branching detected. Add DP memoization to cache overlapping states."
        )
    else:
        bullets.append(
            f"• Asymptotic Efficiency ({time_c} Time, {space_c} Space): Scaling is well-suited for standard competitive constraints (N <= 2*10^5)."
        )

    if funcs:
        hottest = max(funcs, key=lambda f: f["cyclomatic_complexity"])
        if hottest["cyclomatic_complexity"] > 8:
            bullets.append(
                f"• Control-Flow Hotspot: Function '{hottest['name']}' (L{hottest['start_line']}–L{hottest['end_line']}) "
                f"has a Cyclomatic Complexity of {hottest['cyclomatic_complexity']} across {hottest['nloc']} NLOC."
            )
        else:
            bullets.append(
                f"• Modular Structure: {len(funcs)} function(s) analyzed (peak CCN {hottest['cyclomatic_complexity']} in '{hottest['name']}')."
            )

    if diags:
        top_diag = diags[0]
        bullets.append(
            f"• Priority Remediation (Line {top_diag['line']}): {top_diag['message']} "
            f"Use 'Auto-Fix Hazards' above to patch static hazards automatically."
        )
    else:
        bullets.append(
            f"• Static Safety Verification: No unsafe buffer calls, 32-bit overflow constants, or unguarded divisions detected in this {language.upper()} snippet."
        )

    return "\n".join(bullets)


def extract_code_forensics(code: str, language: str) -> dict:
    virtual_filename = LIZARD_EXT_MAP.get(language, "snippet.cpp")
    lizard_info = lizard.analyze_file.analyze_source_code(virtual_filename, code)

    raw_lines = code.splitlines()
    non_empty_lines = [line for line in raw_lines if line.strip()]
    loc = lizard_info.nloc if lizard_info.nloc > 0 else len(non_empty_lines)
    token_count = lizard_info.token_count

    functions_breakdown = []
    max_func_ccn = 1
    total_func_ccn = 0
    max_params = 0

    for fn in lizard_info.function_list:
        max_func_ccn = max(max_func_ccn, fn.cyclomatic_complexity)
        total_func_ccn += fn.cyclomatic_complexity
        max_params = max(max_params, fn.parameter_count)
        functions_breakdown.append({
            "name": fn.name,
            "cyclomatic_complexity": fn.cyclomatic_complexity,
            "nloc": fn.nloc,
            "tokens": fn.token_count,
            "params": fn.parameter_count,
            "start_line": getattr(fn, "start_line", 1),
            "end_line": getattr(fn, "end_line", loc),
        })

    # Comments and string contents are blanked (line numbers preserved) so that
    # keywords or hazards inside them are never counted.
    stripped_code = code_scan.strip_comments_and_strings(code, language)
    stripped_lines = stripped_code.split("\n")

    branch_pattern = r'\b(if|else\s+if|elif|for|while|case|catch|match)\b|(\?\s*.*?:)|(&&|\|\|)'
    regex_ccn = 1 + len(re.findall(branch_pattern, stripped_code))
    cyclomatic_complexity = max(total_func_ccn, regex_ccn)

    max_depth = 0
    max_loop_depth = 0
    if language == "py":
        try:
            tree = ast.parse(code)
            def walk_ast(node, depth=0, loop_depth=0):
                nonlocal max_depth, max_loop_depth
                max_depth = max(max_depth, depth)
                max_loop_depth = max(max_loop_depth, loop_depth)
                for child in ast.iter_child_nodes(node):
                    is_branch = isinstance(child, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.FunctionDef, ast.AsyncFunctionDef, ast.Try))
                    is_loop = isinstance(child, (ast.For, ast.AsyncFor, ast.While))
                    walk_ast(child, depth + (1 if is_branch else 0), loop_depth + (1 if is_loop else 0))
            walk_ast(tree)
        except (SyntaxError, RecursionError):
            max_depth = max((len(line) - len(line.lstrip())) // 4 for line in non_empty_lines) if non_empty_lines else 0
            max_loop_depth = min(max_depth, len(re.findall(r'\b(for|while)\b', stripped_code)))
    else:
        current_depth = 0
        for char in stripped_code:
            if char == '{':
                current_depth += 1
                max_depth = max(max_depth, current_depth)
            elif char == '}':
                current_depth = max(0, current_depth - 1)
        parsed = code_scan.nesting_metrics(stripped_code, language)
        if parsed is None:  # pathological nesting: fall back to brace counting
            max_loop_depth = min(max_depth, len(re.findall(r'\b(for|while)\s*\(', stripped_code)))
        else:
            # Brace-less bodies (`for (..) for (..) x;`) count as nesting levels too.
            max_loop_depth, parsed_nest = parsed
            max_depth = max(max_depth, parsed_nest)

    recursion = code_scan.recursion_kind(stripped_code, functions_breakdown)

    diagnostics = []
    warnings = []

    def add_diag(line_no: int, severity: str, msg: str):
        formatted = f"Line {line_no}: {msg}" if line_no > 0 else msg
        warnings.append(formatted)
        diagnostics.append({
            "line": max(1, line_no),
            "severity": severity,
            "message": msg,
        })

    has_smart_or_delete = bool(re.search(r'\b(delete|unique_ptr|shared_ptr)\b', stripped_code))
    has_fast_io = bool(re.search(r'ios::sync_with_stdio|ios_base::sync_with_stdio', stripped_code))
    # Competitive-programming idiom: `#define int long long` makes every int 64-bit.
    int_is_64_bit = bool(re.search(r'#\s*define\s+int\s+(long\s+long|int64_t)\b', stripped_code))

    for idx, line in enumerate(stripped_lines, start=1):
        text = line.strip()
        if not text:
            continue
        if language == "cpp" and text.startswith("#"):
            continue  # preprocessor directive

        if language == "cpp":
            if re.search(r'\b(gets|strcpy|strcat|sprintf)\s*\(', line):
                add_diag(idx, "error", "Unsafe C buffer function detected (buffer overflow risk).")
            if re.search(r'\bnew\b', line) and not has_smart_or_delete:
                add_diag(idx, "warning", "Raw heap allocation ('new') without matching 'delete' or smart pointer.")
            if not int_is_64_bit and code_scan.int_overflow_constant(line):
                add_diag(idx, "error", "32-bit 'int' initialised with a value above INT_MAX (use 'long long').")
            if re.search(r'\bcin\s*>>', line) and not has_fast_io:
                add_diag(idx, "info", "Unbuffered 'cin' without 'ios::sync_with_stdio(false)' may cause TLE on large inputs.")
                has_fast_io = True
            if re.search(r'\bendl\b', line):
                add_diag(idx, "info", "Using 'endl' forces buffer flush on every line; use '\\n' for faster I/O.")
        elif language == "py":
            if re.search(r'(?<![\w.])(eval|exec)\s*\(', line):
                add_diag(idx, "error", "Unsafe dynamic execution ('eval'/'exec') detected.")

        zero_op = code_scan.divides_by_literal_zero(line)
        if zero_op:
            add_diag(idx, "error", f"Explicit {zero_op} by zero detected.")

    for fn in functions_breakdown:
        if fn["cyclomatic_complexity"] > 10:
            add_diag(
                fn["start_line"],
                "warning",
                f"Function '{fn['name']}' has high cyclomatic complexity ({fn['cyclomatic_complexity']}).",
            )

    if max_depth > 4:
        add_diag(1, "warning", f"Deep control-flow nesting (depth {max_depth}) increases cognitive load.")

    volume_approx = max(1.0, max(token_count, len(code)) * math.log2(max(2, len(set(code.split())))))
    raw_mi = 171 - 5.2 * math.log(volume_approx) - 0.23 * cyclomatic_complexity - 16.2 * math.log(max(1, loc))
    maintainability_index = round(max(0.0, min(100.0, (raw_mi * 100.0) / 171.0)), 1)

    bug_prob = None
    if rf_model is not None:
        try:
            features = [loc, cyclomatic_complexity, token_count, max_params, max_depth, len(diagnostics)]
            prob = float(rf_model.predict_proba(np.array([features], dtype=float))[0][RF_POSITIVE_INDEX]) * 100.0
            bug_prob = round(min(99.0, max(1.0, prob)), 1)
        except Exception as e:
            print(f"[CodeBeacon Worker] RF fallback triggered: {e}")

    if bug_prob is None:
        score = (cyclomatic_complexity * 2.8) + (max_depth * 6.5) + (len(diagnostics) * 14.0) + (loc * 0.15)
        bug_prob = round(min(98.0, max(2.0, score)), 1)

    ccn_weight = max(1.0, cyclomatic_complexity * 2.8)
    depth_weight = max(1.0, max_depth * 6.5)
    hazard_weight = len(diagnostics) * 14.0
    volume_weight = max(1.0, loc * 0.2)
    total_w = ccn_weight + depth_weight + hazard_weight + volume_weight

    risk_breakdown = {
        "cyclomatic_complexity": round((ccn_weight / total_w) * 100),
        "nesting_depth": round((depth_weight / total_w) * 100),
        "static_hazards": round((hazard_weight / total_w) * 100),
        "code_volume": max(0, 100 - round((ccn_weight / total_w) * 100) - round((depth_weight / total_w) * 100) - round((hazard_weight / total_w) * 100)),
    }

    time_complexity, space_complexity = estimate_complexity(stripped_code, max_loop_depth, recursion)

    if not warnings:
        warnings.append("Control flow and AST structures look clean. No static hazards detected.")

    return {
        "bug_probability": bug_prob,
        "maintainability_index": maintainability_index,
        "cyclomatic_complexity": cyclomatic_complexity,
        "max_nesting_depth": max_depth,
        "max_loop_depth": max_loop_depth,
        "loc": loc,
        "token_count": token_count,
        "time_complexity": time_complexity,
        "space_complexity": space_complexity,
        "functions": functions_breakdown,
        "diagnostics": diagnostics,
        "risk_breakdown": risk_breakdown,
        "warnings": warnings,
    }


REVIEW_ENGINE_LLM = "llama-3.3-70b"
REVIEW_ENGINE_LOCAL = "local-ast"


async def fetch_llm_review(code: str, language: str, metrics: Optional[dict] = None) -> tuple[str, str]:
    """(review text, engine): Groq Llama 3.3 when configured, else the local AST review."""
    groq_key = os.getenv("GROQ_API_KEY")
    prompt = (
        f"You are a senior competitive programming and systems engineer. "
        f"Review this {language} snippet in 3 concise bullet points focusing on "
        f"edge cases, memory safety, time-complexity bottlenecks, and how to fix them:\n\n{code[:3000]}"
    )

    if groq_key:
        try:
            async with httpx.AsyncClient(timeout=7.0) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    json={
                        "model": "llama-3.3-70b-versatile",
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.2,
                        "max_tokens": 220,
                    },
                )
                if resp.status_code == 200:
                    return resp.json()["choices"][0]["message"]["content"].strip(), REVIEW_ENGINE_LLM
                print(f"[CodeBeacon Worker] Groq review returned HTTP {resp.status_code}; using local review.")
        except Exception as e:
            print(f"[CodeBeacon Worker] Groq LLM error: {e}")

    review = synthesize_local_review(metrics or extract_code_forensics(code, language), language)
    return review, REVIEW_ENGINE_LOCAL


async def run_forensics_job(ctx, code: str, language: str) -> dict:
    metrics = extract_code_forensics(code, language)
    metrics["ai_review"], metrics["ai_review_engine"] = await fetch_llm_review(code, language, metrics)
    return metrics


REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")


class WorkerSettings:
    """arq worker: run `arq worker.WorkerSettings` from apps/api.

    Uses the same REDIS_URL as the API (it previously read REDIS_HOST /
    REDIS_PORT, so a configured REDIS_URL was silently ignored here).
    """

    functions = [run_forensics_job]
    redis_settings = RedisSettings.from_dsn(REDIS_URL)
    # Keep results long enough for clients to poll /jobs/{id}.
    keep_result = 3600
