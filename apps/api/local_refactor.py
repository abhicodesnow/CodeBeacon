"""Deterministic, offline auto-fixes used by POST /refactor when Groq is unavailable.

Every rewrite only touches code outside comments and string literals, and
the summary lists only the fixes that were actually applied.
"""

from __future__ import annotations

import ast
import re
from typing import Callable, Optional, Union

import code_scan

Replacement = Union[str, Callable[[re.Match], Optional[str]]]


def _sub_outside_literals(
    code: str, language: str, pattern: str, repl: Replacement, count: int = 0
) -> tuple[str, int]:
    """Like re.subn, but skips matches inside comments or string literals.

    Matches are located on the stripped source (same offsets as the original)
    and then re-matched on the original text, so a match that only existed
    because literal contents were blanked is ignored.
    """
    stripped = code_scan.strip_comments_and_strings(code, language)
    rx = re.compile(pattern)
    out: list[str] = []
    last = 0
    applied = 0
    for m in rx.finditer(stripped):
        if count and applied >= count:
            break
        start, end = m.span()
        original = rx.fullmatch(code[start:end])
        if original is None:
            continue
        new = repl(original) if callable(repl) else original.expand(repl)
        if new is None:
            continue
        out.append(code[last:start])
        out.append(new)
        last = end
        applied += 1
    out.append(code[last:])
    return "".join(out), applied


def _char_arrays(stripped: str) -> set[str]:
    """Names declared as fixed-size char arrays (`char buf[64]`)."""
    return set(re.findall(r"\bchar\s+([A-Za-z_]\w*)\s*\[", stripped))


def _refactor_cpp(code: str) -> tuple[str, list[str]]:
    notes: list[str] = []
    fixed = code
    stripped = code_scan.strip_comments_and_strings(fixed, "cpp")

    if re.search(r"\bcin\s*>>", stripped) and not re.search(r"sync_with_stdio", stripped):
        fixed, n = _sub_outside_literals(
            fixed,
            "cpp",
            r"(\b(?:int|signed)\s+main\s*\([^)]*\)\s*\{)",
            r"\1\n    std::ios::sync_with_stdio(false);\n    std::cin.tie(nullptr);",
            count=1,
        )
        if n:
            notes.append("Injected fast I/O (std::ios::sync_with_stdio(false); std::cin.tie(nullptr);).")

    fixed, n = _sub_outside_literals(fixed, "cpp", r"<<\s*(?:std::)?endl\b", r"<< '\\n'")
    if n:
        notes.append(f"Replaced {n} buffer-flushing 'endl' with '\\n'.")

    arrays = _char_arrays(code_scan.strip_comments_and_strings(fixed, "cpp"))

    def strcpy_repl(m: re.Match) -> Optional[str]:
        dest, src = m.group(1), m.group(2).strip()
        if dest not in arrays:
            return None  # sizeof(pointer) would silently truncate
        return f'snprintf({dest}, sizeof({dest}), "%s", {src})'

    fixed, n = _sub_outside_literals(fixed, "cpp", r"\bstrcpy\s*\(\s*([A-Za-z_]\w*)\s*,\s*([^()]+?)\s*\)", strcpy_repl)
    if n:
        notes.append(f"Replaced {n} unsafe 'strcpy' with bounds-checked 'snprintf'.")

    def gets_repl(m: re.Match) -> Optional[str]:
        buf = m.group(1)
        if buf not in arrays:
            return None
        # Same contract as gets(): returns buf or NULL and drops the trailing newline.
        return f'(fgets({buf}, sizeof({buf}), stdin) ? ({buf}[strcspn({buf}, "\\n")] = \'\\0\', {buf}) : NULL)'

    fixed, n = _sub_outside_literals(fixed, "cpp", r"\bgets\s*\(\s*([A-Za-z_]\w*)\s*\)", gets_repl)
    if n:
        notes.append(f"Replaced {n} unsafe 'gets' with bounds-checked 'fgets'.")
        if not re.search(r"#\s*include\s*<(cstring|string\.h|bits/stdc\+\+\.h)>", fixed):
            fixed = "#include <cstring>\n" + fixed

    if not re.search(r"#\s*define\s+int\s+(long\s+long|int64_t)\b", fixed):

        def int_repl(m: re.Match) -> Optional[str]:
            if not code_scan.int_overflow_constant(m.group(0)):
                return None
            return f"{m.group(1)}long long{m.group(2)}"

        fixed, n = _sub_outside_literals(
            fixed,
            "cpp",
            r"\b((?:(?:unsigned|signed|const|static|constexpr)\s+)*)int(\s+[A-Za-z_]\w*\s*=\s*"
            r"(?:LLONG_MAX|LONG_LONG_MAX|ULLONG_MAX|INT64_MAX|\d+(?:\.\d+)?[eE]\+?\d+|\d+))",
            int_repl,
        )
        if n:
            notes.append(f"Upgraded {n} 32-bit 'int' declaration(s) holding values above INT_MAX to 'long long'.")

    return fixed, notes


def _python_insert_line(code: str) -> int:
    """Line index after the shebang/encoding, module docstring and __future__ imports."""
    lines = code.splitlines(keepends=True)
    header = 0
    while header < len(lines) and re.match(r"#!|#.*coding[:=]", lines[header]):
        header += 1
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return header
    end = header
    for i, node in enumerate(tree.body):
        is_docstring = i == 0 and isinstance(node, ast.Expr) and isinstance(getattr(node, "value", None), ast.Constant) and isinstance(node.value.value, str)
        is_future = isinstance(node, ast.ImportFrom) and node.module == "__future__"
        if not (is_docstring or is_future):
            break
        end = max(end, node.end_lineno or end)
    return end


def _refactor_python(code: str) -> tuple[str, list[str]]:
    stripped = code_scan.strip_comments_and_strings(code, "py")
    if not re.search(r"\binput\s*\(", stripped) or "sys.stdin" in code:
        return code, []
    lines = code.splitlines(keepends=True)
    at = _python_insert_line(code)
    if at and not lines[at - 1].endswith("\n"):
        lines[at - 1] += "\n"
    alias = "import sys\ninput = lambda *_: sys.stdin.readline().rstrip('\\r\\n')\n"
    return "".join(lines[:at]) + alias + "".join(lines[at:]), [
        "Aliased input() to sys.stdin.readline for fast competitive I/O."
    ]


def deterministic_local_refactor(code: str, language: str) -> tuple[str, str]:
    """Return (fixed_code, summary). The summary names only the applied fixes."""
    if language == "cpp":
        fixed, notes = _refactor_cpp(code)
    elif language == "py":
        fixed, notes = _refactor_python(code)
    else:
        fixed, notes = code, []

    if not notes:
        return code, (
            "No automatic fixes applied: the offline fixer found nothing it can safely patch "
            "(set GROQ_API_KEY for LLM-based rewriting)."
        )
    return fixed, " • ".join(notes)
