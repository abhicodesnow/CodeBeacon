import os
import re
import hmac
import json
import time
import asyncio
import hashlib
import dataclasses
from pathlib import Path
from typing import List, Literal, Optional

import httpx
import redis.asyncio as aioredis
from arq import create_pool
from arq.connections import ArqRedis
from arq.jobs import Job, JobStatus
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

import sandbox
from worker import REDIS_URL, extract_code_forensics, fetch_llm_review, WorkerSettings

BASE_DIR = Path(__file__).resolve().parent.parent.parent
load_dotenv(BASE_DIR / ".env")

app = FastAPI(title="CodeBeacon Forensics & Execution Engine")

# Shared secret between the Next.js server-side proxy and this API. When set,
# every endpoint except the public ones below requires the X-CodeBeacon-Key
# header. Browsers never see it: they talk to /api/backend/* on the web app.
API_KEY = os.getenv("CODEBEACON_API_KEY", "").strip()
PUBLIC_PATHS = {"/health", "/docs", "/openapi.json", "/docs/oauth2-redirect"}

if not API_KEY:
    print(
        "[CodeBeacon API] WARNING: CODEBEACON_API_KEY is not set, so the API accepts "
        "unauthenticated requests. Set it (and the same value in the web app) for any "
        "deployment reachable by others."
    )


@app.middleware("http")
async def require_api_key(request: Request, call_next):
    if API_KEY and request.method != "OPTIONS" and request.url.path not in PUBLIC_PATHS:
        supplied = request.headers.get("x-codebeacon-key", "")
        if not hmac.compare_digest(supplied.encode(), API_KEY.encode()):
            return JSONResponse({"detail": "Invalid or missing API key."}, status_code=401)
    return await call_next(request)


# Only needed for tools calling the API straight from a browser; the web app
# itself goes through its server-side proxy. Comma-separated list of origins.
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    if o.strip()
]

# Added last so it wraps the auth middleware (401s still carry CORS headers).
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-CodeBeacon-Key"],
)

class _RedisCache:
    """Optional analysis cache. Redis being down never fails a request.

    After a failure the cache is skipped for RETRY_AFTER_S seconds, so a
    missing Redis costs one short connect timeout instead of one per request.
    """

    RETRY_AFTER_S = 30.0

    def __init__(self, url: str):
        self._client = aioredis.from_url(url, decode_responses=True, socket_connect_timeout=1, socket_timeout=1)
        self._skip_until = 0.0
        self._warned = False

    def _failed(self, exc: Exception) -> None:
        self._skip_until = time.monotonic() + self.RETRY_AFTER_S
        if not self._warned:
            print(f"[CodeBeacon API] Redis cache unavailable ({exc}); continuing without cache.")
            self._warned = True

    async def get(self, key: str) -> Optional[str]:
        if time.monotonic() < self._skip_until:
            return None
        try:
            value = await self._client.get(key)
            self._warned = False
            return value
        except Exception as exc:
            self._failed(exc)
            return None

    async def set(self, key: str, value: str, ttl_s: int) -> None:
        if time.monotonic() < self._skip_until:
            return
        try:
            await self._client.setex(key, ttl_s, value)
        except Exception as exc:
            self._failed(exc)


cache = _RedisCache(REDIS_URL)

# arq connection pool for background analysis jobs, created on first use and
# reused. The API fails fast (no retries) so a missing Redis returns a 503
# quickly; the worker process itself keeps arq's default retry behaviour.
_queue_pool: Optional[ArqRedis] = None
_queue_lock = asyncio.Lock()
_QUEUE_SETTINGS = dataclasses.replace(WorkerSettings.redis_settings, conn_retries=0, conn_timeout=1)


async def get_queue() -> ArqRedis:
    global _queue_pool
    async with _queue_lock:
        if _queue_pool is None:
            try:
                _queue_pool = await create_pool(_QUEUE_SETTINGS)
            except Exception as exc:
                raise HTTPException(
                    status_code=503,
                    detail=(
                        f"Background analysis needs Redis at {REDIS_URL}, which is not reachable ({exc}). "
                        "Start it with `docker compose up -d redis` or use POST /analyze."
                    ),
                )
        return _queue_pool


MAX_CODE_CHARS = 200_000
MAX_STDIN_CHARS = 1_000_000


class AnalyzeRequest(BaseModel):
    code: str = Field(max_length=MAX_CODE_CHARS)
    language: str = "cpp"


class ExecuteRequest(BaseModel):
    code: str = Field(max_length=MAX_CODE_CHARS)
    language: str = "cpp"
    stdin: str = Field(default="", max_length=MAX_STDIN_CHARS)
    # C++ only; other languages ignore it.
    cpp_std: Optional[Literal["c++17", "c++20", "c++23"]] = None


class RefactorRequest(BaseModel):
    code: str = Field(max_length=MAX_CODE_CHARS)
    language: str = "cpp"
    warnings: Optional[List[str]] = None


class GenerateRequest(BaseModel):
    prompt: str = Field(max_length=4_000)
    language: str = "cpp"
    current_code: str = Field(default="", max_length=MAX_CODE_CHARS)


def deterministic_local_refactor(code: str, language: str) -> tuple[str, str]:
    fixed = code
    notes = []

    if language == "cpp":
        if re.search(r'\bcin\s*>>', fixed) and not re.search(r'ios::sync_with_stdio', fixed):
            fixed = re.sub(
                r'(int\s+main\s*\([^)]*\)\s*\{)',
                r'\1\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);',
                fixed,
                count=1,
            )
            notes.append("Injected fast I/O ('ios::sync_with_stdio(false); cin.tie(nullptr);').")

        if re.search(r'<<\s*(?:std::)?endl\b', fixed):
            fixed = re.sub(r'<<\s*(?:std::)?endl\b', r"<< '\\n'", fixed)
            notes.append("Replaced buffer-flushing 'endl' with '\\n'.")

        if re.search(r'\bstrcpy\s*\(\s*([a-zA-Z_]\w*)\s*,', fixed):
            fixed = re.sub(
                r'\bstrcpy\s*\(\s*([a-zA-Z_]\w*)\s*,\s*([^)]+)\)',
                r'snprintf(\1, sizeof(\1), "%s", \2)',
                fixed,
            )
            notes.append("Replaced unsafe 'strcpy' with bounds-checked 'snprintf'.")

        if re.search(r'\bgets\s*\(\s*([a-zA-Z_]\w*)\s*\)', fixed):
            fixed = re.sub(
                r'\bgets\s*\(\s*([a-zA-Z_]\w*)\s*\)',
                r'fgets(\1, sizeof(\1), stdin)',
                fixed,
            )
            notes.append("Replaced unsafe 'gets' with bounds-checked 'fgets'.")

        if re.search(r'\bint\b([^;]*?)(1e1[0-8]|10000000000)', fixed):
            fixed = re.sub(r'\bint(\s+[a-zA-Z_]\w*\s*=\s*(?:1e1[0-8]|10000000000))', r'long long\1', fixed)
            notes.append("Upgraded 32-bit 'int' to 64-bit 'long long' near large constants.")

    elif language == "py":
        if "input()" in fixed and "sys.stdin" not in fixed:
            fixed = "import sys\ninput = lambda: sys.stdin.readline().rstrip('\\r\\n')\n" + fixed
            notes.append("Aliased 'input()' to 'sys.stdin.readline' for fast competitive I/O.")

    if not notes:
        notes.append("Verified static safety guards (set GROQ_API_KEY in .env for full LLM code rewriting).")

    return fixed, " • ".join(notes)


@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "codebeacon-api", "sandbox": await sandbox.get_status()}


@app.post("/analyze")
async def analyze_code(payload: AnalyzeRequest):
    if not payload.code.strip():
        raise HTTPException(status_code=400, detail="Code snippet cannot be empty.")

    cache_key = f"codebeacon:analyze:v5:{payload.language}:{hashlib.sha256(payload.code.encode()).hexdigest()}"
    cached = await cache.get(cache_key)
    if cached:
        return {"status": "success", "cached": True, "data": json.loads(cached)}

    # Lizard parsing is CPU-bound: keep it off the event loop.
    metrics = await run_in_threadpool(extract_code_forensics, payload.code, payload.language)
    metrics["ai_review"] = await fetch_llm_review(payload.code, payload.language, metrics)

    await cache.set(cache_key, json.dumps(metrics), 3600)

    return {"status": "success", "cached": False, "data": metrics}


@app.post("/refactor")
async def refactor_code(payload: RefactorRequest):
    if not payload.code.strip():
        raise HTTPException(status_code=400, detail="Code snippet cannot be empty.")

    api_key = os.getenv("GROQ_API_KEY")
    if api_key:
        hazards_text = "\n".join(payload.warnings or [])
        prompt = (
            f"Refactor this {payload.language} code to fix all memory, overflow, and complexity hazards "
            f"while preserving its exact I/O behavior.\n"
            f"Detected diagnostics:\n{hazards_text}\n\n"
            f"Return ONLY valid JSON with two keys: \"refactored_code\" (string) and \"summary\" (1-sentence string).\n\n"
            f"Code:\n{payload.code[:4000]}"
        )
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json={
                        "model": "llama-3.3-70b-versatile",
                        "messages": [{"role": "user", "content": prompt}],
                        "response_format": {"type": "json_object"},
                        "temperature": 0.1,
                    },
                )
                if resp.status_code == 200:
                    parsed = json.loads(resp.json()["choices"][0]["message"]["content"])
                    if parsed.get("refactored_code"):
                        return {
                            "status": "success",
                            "engine": "llama-3.3-70b",
                            "refactored_code": parsed["refactored_code"],
                            "summary": parsed.get("summary", "Refactored with Groq Llama 3.3."),
                        }
        except Exception as e:
            print(f"[CodeBeacon API] Groq refactor fallback: {e}")

    fixed_code, summary = deterministic_local_refactor(payload.code, payload.language)
    return {
        "status": "success",
        "engine": "static-ast-fixer",
        "refactored_code": fixed_code,
        "summary": summary,
    }


def _strip_code_fences(code: str) -> str:
    """Remove a ```lang ... ``` wrapper the model sometimes adds despite instructions."""
    match = re.match(r"^\s*```[\w+#-]*[ \t]*\n(.*?)\n?```\s*$", code, re.DOTALL)
    return match.group(1) if match else code


@app.post("/generate")
async def generate_with_groq(payload: GenerateRequest):
    if not payload.prompt.strip():
        raise HTTPException(status_code=400, detail="Prompt cannot be empty.")

    api_key = os.getenv("GROQ_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="AI generation is not configured on this server: set GROQ_API_KEY in the root .env file.",
        )

    lang_map = {"cpp": "C++", "py": "Python", "java": "Java", "js": "JavaScript", "rs": "Rust"}
    target_lang = lang_map.get(payload.language, payload.language)

    context_block = (
        f"\n\nCurrent editor code (modify or reference if relevant):\n{payload.current_code[:3000]}"
        if payload.current_code.strip()
        else ""
    )

    system_prompt = (
        f"You are an expert competitive programmer and systems engineer. "
        f"Generate clean, optimal, bug-free {target_lang} code for the user's request. "
        f"Return ONLY valid JSON with two keys: "
        f"\"code\" (the raw {target_lang} source code with no markdown fences) and "
        f"\"explanation\" (a concise 1-2 sentence explanation of the approach and complexity)."
    )

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": "llama-3.3-70b-versatile",
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": f"Task: {payload.prompt}{context_block}"},
                    ],
                    "response_format": {"type": "json_object"},
                    "temperature": 0.2,
                },
            )
            if resp.status_code != 200:
                # Never pass Groq's status through: its 401/429 would look like ours.
                raise HTTPException(
                    status_code=502,
                    detail=f"Groq API returned HTTP {resp.status_code}: {resp.text[:300]}",
                )

            parsed = json.loads(resp.json()["choices"][0]["message"]["content"])
            generated = _strip_code_fences(str(parsed.get("code", "")))
            if not generated.strip():
                raise HTTPException(status_code=502, detail="Groq returned no code for this prompt. Try rephrasing it.")
            return {
                "status": "success",
                "code": generated,
                "explanation": parsed.get("explanation", "Generated with Groq Llama 3.3 70B."),
            }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Groq generation failed: {e}")


@app.post("/analyze/async")
async def analyze_code_async(payload: AnalyzeRequest):
    """Queue an analysis for the arq worker (run `arq worker.WorkerSettings` in apps/api)."""
    if not payload.code.strip():
        raise HTTPException(status_code=400, detail="Code snippet cannot be empty.")
    queue = await get_queue()
    try:
        job = await queue.enqueue_job("run_forensics_job", payload.code, payload.language)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Could not queue the job: Redis error ({exc}).")
    if job is None:  # only happens for a duplicate explicit job id
        raise HTTPException(status_code=409, detail="An identical job is already queued.")
    return {"status": "queued", "job_id": job.job_id}


@app.get("/jobs/{job_id}")
async def get_job_result(job_id: str):
    queue = await get_queue()
    job = Job(job_id, queue)
    try:
        status = await job.status()
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Could not read the job: Redis error ({exc}).")
    if status == JobStatus.not_found:
        raise HTTPException(status_code=404, detail="Job not found (unknown id or result expired).")
    if status != JobStatus.complete:
        return {"status": status.value}
    info = await job.result_info()
    if info is not None and not info.success:
        return {"status": "failed", "error": str(info.result)}
    return {"status": "complete", "data": info.result if info is not None else None}


@app.post("/execute")
async def execute_code(payload: ExecuteRequest):
    if not payload.code.strip():
        raise HTTPException(status_code=400, detail="Code snippet cannot be empty.")
    if payload.language not in sandbox.LANGUAGES:
        raise HTTPException(status_code=400, detail=f"Unsupported language: {payload.language}")
    try:
        return await sandbox.execute(payload.code, payload.language, payload.stdin, payload.cpp_std)
    except sandbox.SandboxUnavailable as e:
        raise HTTPException(status_code=503, detail=str(e))
    except sandbox.SandboxBusy as e:
        raise HTTPException(status_code=429, detail=str(e))
