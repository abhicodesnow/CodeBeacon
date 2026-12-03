# CodeBeacon: Code Forensics IDE & Isolated Execution Sandbox

[![CI](https://github.com/abhicodesnow/CodeBeacon/actions/workflows/ci.yml/badge.svg)](https://github.com/abhicodesnow/CodeBeacon/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

CodeBeacon is a full-stack web IDE for competitive programmers and systems developers. It analyzes C++, Python, Java, JavaScript and Rust for complexity, safety hazards and estimated Big-O, scores bug risk with a local Random Forest model, adds an LLM (or offline) code review, and runs code against custom input inside an isolated Linux sandbox.

![CodeBeacon IDE: inline diagnostics and the forensics report](docs/screenshots/ide.png)

## Highlights

* **Static analysis for 5 languages**: per-function complexity hotspots, comment- and string-aware hazard detection, and a Big-O estimate from a statement-level loop parser, shown as inline squiggles in a Monaco editor.
* **Isolated execution sandbox**: every compile and run happens in fresh Linux namespaces via bubblewrap (no network, no host filesystem, empty environment, unprivileged user) with CPU, memory, output and process limits.
* **Risk scoring and reviews**: a local scikit-learn Random Forest, plus a Groq Llama 3.3 review with an offline fallback, and a conservative auto-fixer for common hazards.
* **Product features**: real Vim mode, AI code generation, file import and drag-and-drop, scan history, opt-in public report links, JSON export.
* **Security by default**: an API-key-protected backend behind a server-side proxy, per-visitor rate limits, private-by-default reports with server-side access checks.
* **Tested**: 70+ pytest tests (including sandbox escape attempts) and a Playwright browser test, all run in GitHub Actions.

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, Monaco Editor, monaco-vim |
| Backend | FastAPI (Python 3.12), lizard, scikit-learn, httpx, arq |
| Data & auth | PostgreSQL with Drizzle ORM, Redis, Supabase Auth (email, or GitHub, Google, X and Discord OAuth) |
| Sandbox | bubblewrap (Linux user/PID/network/mount namespaces), POSIX rlimits |
| AI (optional) | Groq Cloud, `llama-3.3-70b-versatile` |
| Tooling | pnpm workspaces, pytest, Playwright, ESLint, GitHub Actions |

---

## Architecture

CodeBeacon is a pnpm-workspace monorepo. The browser only talks to the Next.js app; the app's server-side proxy forwards requests to the FastAPI service with a shared API key.

```text
CodeBeacon/
├── apps/
│   ├── web/                        # Next.js 16 IDE (see apps/web/README.md)
│   │   ├── components/             # CodeEditor, EditorToolbar, ReportCard, IoTerminal, HistorySidebar,
│   │   │                           # AiGeneratePanel, AuthModal, ProfileSettingsModal, UserWidget
│   │   ├── src/app/                # IDE page, Server Actions, /scan/[id] reports, /api/backend proxy, auth callback
│   │   ├── src/lib/                # Shared types, editor preferences, local Monaco setup, data access
│   │   ├── src/proxy.ts            # Supabase session refresh on each request
│   │   └── e2e/                    # Playwright browser smoke test
│   └── api/                        # FastAPI service
│       ├── main.py                 # Endpoints, API-key auth, CORS, rate limits, Redis cache, job queue
│       ├── worker.py               # Forensics pipeline, Random Forest inference, reviews, arq worker
│       ├── code_scan.py            # Comment/string stripping, loop-nesting parser, recursion and hazard checks
│       ├── local_refactor.py       # Offline auto-fixer
│       ├── sandbox.py              # Async, isolated, resource-capped execution
│       ├── sandbox_launcher.py     # Per-run helper: rlimits, privilege drop, exec into bubblewrap
│       ├── tests/                  # pytest suite
│       └── Dockerfile              # g++, rustc, JDK, Node.js, Python and bubblewrap
├── packages/
│   ├── database/                   # Drizzle schema, SQL migrations, migrate script
│   ├── ml/                         # Random Forest training script and models/bug_probability_rf.joblib
│   └── tsconfig/                   # Shared TypeScript config
├── docker-compose.yml              # Local PostgreSQL and Redis
└── .github/workflows/ci.yml        # API tests, web checks, migrations, browser test
```

---

## Core Capabilities

### 1. Multi-Language Static Analysis
* **Supported languages:** C++ (`g++`), Python (`python3`), Java (`javac`/`java`), JavaScript (`node`) and Rust (`rustc`).
* **Function-level hotspots:** `lizard` and Python's `ast` compute per-function cyclomatic complexity (CCN), non-comment lines of code (NLOC), tokens, parameters and line ranges. Clicking a hotspot jumps to it in the editor.
* **Hazard detection:** unsafe C buffer calls (`gets`, `strcpy`, `strcat`, `sprintf`), `new` without `delete` or smart pointers, a 32-bit `int` initialized above `INT_MAX` (honouring `#define int long long`), unbuffered `cin` and `endl` flushes, literal division or modulo by zero, and `eval`/`exec` in Python. Comments and string literals are ignored.
* **Big-O estimate:** time complexity ($O(1)$, $O(N)$, $O(N \log N)$, $O(N^k)$, $O(2^N)$) and space complexity from a statement-level loop-nesting parser (brace-less bodies, `do`/`while`, range-for and `for...of`, Rust loops, C++ `rep(i, n)` macros), sorting and heap usage, 2-D allocations, and self-recursion (branching vs. memoized). These are heuristics, not proofs.

### 2. Bug-Risk Score
* **Random Forest classifier** (`packages/ml/models/bug_probability_rf.joblib`) over six features: NLOC, cyclomatic complexity, tokens, max parameters, nesting depth and hazard count. It is trained on **synthetic data** labelled by a calibrated risk formula (`packages/ml/train_bug_probability.py`), not on real bug history.
* **Maintainability index (0-100):**
  $$MI = \max\left(0, \min\left(100, \frac{171 - 5.2 \ln(V) - 0.23 \cdot CCN - 16.2 \ln(LOC)}{171} \times 100\right)\right)$$
  where $V$ approximates Halstead volume as code length × log2(distinct words).
* **Risk breakdown:** the share of branching, nesting, hazards and code volume in the heuristic risk formula. These are formula weights, not per-prediction model attributions.

### 3. Graceful Degradation
* **Model:** if the model file is missing, fails to load, or is not a 6-feature classifier, the worker logs why and uses the deterministic risk formula.
* **Review:** with `GROQ_API_KEY`, `llama-3.3-70b-versatile` writes a 3-point review; otherwise an offline review is generated from the analysis. The UI labels which one you got.
* **Auto-fix:** `/refactor` asks Llama 3.3 to patch hazards; offline, `local_refactor.py` applies comment- and string-aware fixes (C++ fast I/O, `snprintf`/`fgets` for real `char` arrays, widening overflowing `int`s, fast Python input) and reports only the fixes it applied.

### 4. IDE & Sandbox
* **Monaco editor** bundled with the app (no CDN at runtime) with inline diagnostics, full **Vim mode** via `monaco-vim`, and word wrap, minimap and font-size settings saved in the browser.
* **AI code generation** panel (Groq Llama 3.3), optionally using the current code as context.
* **File import and drag-and-drop** for `.cpp`, `.py`, `.java`, `.js`, `.rs` with language detection.
* **Real toolchain versions** reported by the server; C++17/20/23 is passed to `g++`.
* **Execution sandbox:** 3 s CPU / 5 s wall clock (4 s / 6 s for Java and JavaScript), 256 MB memory via `RLIMIT_DATA` (JVM/V8 heaps capped with `-Xmx256m` / `--max-old-space-size=256`), 4 MB output, 256 processes, capped concurrency. Status is reported as success, compile error, runtime error, time limit or output limit.
* **History and sharing:** signed-in users' scans are stored in PostgreSQL. Reports are private by default; "Share Report Link" makes one public at `/scan/[id]` (not indexed by search engines) and "Make Private" turns it off.

![Running Python in the sandbox with custom stdin](docs/screenshots/sandbox.png)

<details>
<summary>Full forensics report</summary>

![Forensics report card](docs/screenshots/report.png)

</details>

---

## Security Model

* **Sandbox:** each compile and run step is launched through `sandbox_launcher.py` into bubblewrap with fresh user, PID, network, IPC, UTS and mount namespaces. User code sees only read-only toolchains and a private `/box` directory, gets an empty environment (server secrets never reach it), drops to `nobody` when the API runs as root, and is limited by CPU, memory, file-size, file-descriptor and process rlimits. Killing a run tears down its whole PID namespace. If isolation is unavailable, `/execute` returns `503` instead of running code unsafely.
* **API access:** the browser never calls FastAPI directly. The Next.js route `/api/backend/*` allow-lists endpoints and attaches `CODEBEACON_API_KEY`; FastAPI rejects other requests (constant-time comparison) and restricts CORS to `ALLOWED_ORIGINS`.
* **Abuse limits:** per-visitor rate limits on execution, generation, analysis and auto-fix; request size limits.
* **Data access:** reports are private by default and readable only by their owner or, once shared, publicly; ownership is checked server-side for sharing and deletion. Supabase sessions are refreshed by `src/proxy.ts`.

---

## API Reference (FastAPI Backend — Port 8000)

When `CODEBEACON_API_KEY` is set, every endpoint except `/health` requires an `X-CodeBeacon-Key` header. The web app never calls the API from the browser: it goes through its server-side proxy at `/api/backend/*`, which adds the key. `/execute`, `/generate`, `/analyze` and `/refactor` are rate-limited per visitor (`RATE_LIMIT_*_PER_MIN`, see `.env.example`); the proxy forwards the visitor's IP, which the API only trusts alongside a valid API key. Limits are kept in memory per API process.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Returns service health plus sandbox status (isolation backend, available toolchains). Public. |
| `POST` | `/analyze` | Extracts AST forensics, runs local Random Forest bug prediction, and returns Groq/AST code review (cached in Redis for 1 hour). |
| `POST` | `/execute` | Compiles and runs code in the isolated sandbox against custom `stdin` (optional `cpp_std`: `c++17` / `c++20` / `c++23`), returning `status`, `stdout`, `stderr`, exit code and time in ms. |
| `POST` | `/generate` | Generates code for a natural-language task with Groq Llama-3.3 (the "✨ AI Generate" panel; `503` without `GROQ_API_KEY`). |
| `POST` | `/refactor` | Automatically patches static hazards and complexity bottlenecks using Groq Llama-3.3 or the deterministic local fixer. |
| `POST` | `/analyze/async` | Enqueues a background analysis job via `arq` and Redis (needs the `arq worker.WorkerSettings` process; `503` if Redis is unreachable). |
| `GET` | `/jobs/{job_id}` | Polls an `arq` job: `queued` / `in_progress` / `complete` (with `data`) / `failed`; `404` for unknown or expired ids. |

---

## Local Development Setup

### Prerequisites
* **Node.js** (v20.12+) and **pnpm** (v11, as pinned in `package.json`)
* **Python** (v3.11+)
* **Docker & Docker Compose** (for PostgreSQL and Redis)
* System compilers for the sandbox: `g++`, `python3`, `node`, `rustc`, `javac`/`java`
* **bubblewrap** (`sudo apt install bubblewrap`) on Linux with unprivileged user namespaces enabled (the default on most distributions). Without it, `/execute` is disabled unless you opt in to the unisolated fallback (see below).

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/abhicodesnow/CodeBeacon.git
cd CodeBeacon
pnpm install
```

### 2. Configure Environment Variables
Two env files are used, because Next.js only reads its own directory:

* `.env` at the repository root (FastAPI service and migration script): copy `.env.example`.
* `apps/web/.env.local` (Next.js): copy `apps/web/.env.local.example`.

```bash
cp .env.example .env
cp apps/web/.env.local.example apps/web/.env.local
```

Set the same random `CODEBEACON_API_KEY` in both (for example from `openssl rand -hex 32`). `DATABASE_URL` must match `docker-compose.yml` (`postgres:password`). `GROQ_API_KEY` is optional.

### 3. Start Database & Cache Containers and Apply Migrations
```bash
docker compose up -d
pnpm db:migrate
```

### 4. Start the FastAPI Engine
```bash
cd apps/api
python3 -m venv venv
source venv/bin/activate
pip install -r requirements-dev.txt

# Optional: retrain the Random Forest model (writes packages/ml/models/bug_probability_rf.joblib)
python3 ../../packages/ml/train_bug_probability.py

# Run the test suite (sandbox isolation tests are skipped if bubblewrap is unavailable)
python3 -m pytest tests

uvicorn main:app --reload --host 127.0.0.1 --port 8000

# Optional, in another terminal: the background worker behind POST /analyze/async
arq worker.WorkerSettings
```
Check `http://127.0.0.1:8000/health`: `sandbox.isolated` should be `true`. On a machine without bubblewrap or user namespaces (for example macOS), you can set `SANDBOX_ALLOW_UNISOLATED=1` in `.env` for **trusted local development only**. Code then runs with resource limits and as an unprivileged user where possible, but can read your files.

### 5. Start the Next.js Web IDE
In a new terminal window from the repository root:
```bash
pnpm dev
```
Root scripts: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm db:migrate`, `pnpm test:api`, `pnpm test:e2e`.
Open `http://localhost:3000` in your browser.

---

---

## Testing & CI

| Command | What it covers |
| :--- | :--- |
| `pnpm test:api` | 70+ pytest tests: all five languages in the sandbox; isolation (no network, no host files, no secrets in the environment); fork, memory and output bombs; time limits; C++ standard selection; analysis heuristics (loop nesting, recursion, hazards); the offline auto-fixer (its output must still compile); API-key auth, CORS, rate limits, language validation; the job queue without Redis; and the shipped ML model. |
| `pnpm test:e2e` | Playwright smoke test against a production build and the real API: imports a C++ file, runs diagnostics and checks the report and inline squiggles, then runs Python in the sandbox with custom stdin. Start the API and run `pnpm build` first. |
| `pnpm lint` / `pnpm typecheck` | ESLint (Next.js rules) and TypeScript. |

GitHub Actions runs four jobs on every push and pull request: the API tests (with bubblewrap enabled, so the isolation tests really run), web typecheck/lint/build, the database migrations applied twice against PostgreSQL plus a schema drift check, and the Playwright browser test.

## Production Deployment

1. **FastAPI Execution Sandbox (`apps/api/Dockerfile`):** Build from the repository root (`docker build -f apps/api/Dockerfile .`). The image pre-installs `g++`, `rustc`, `default-jdk-headless`, `nodejs`, `python3` and `bubblewrap`. The sandbox needs user namespaces, which Docker's default seccomp/AppArmor profiles block. Run the container with `--security-opt seccomp=unconfined --security-opt apparmor=unconfined`, or use a VM-based host such as Fly.io machines. Otherwise `/health` reports `"isolated": false` and `/execute` returns `503`. Set `CODEBEACON_API_KEY`, `REDIS_URL`, `GROQ_API_KEY` and `ALLOWED_ORIGINS` in the container environment.
2. **Next.js Frontend (`apps/web`):** Deploy to Vercel with root directory set to `apps/web`. Configure `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `BACKEND_URL` (your deployed FastAPI URL) and the same `CODEBEACON_API_KEY` as the API.
3. **Database:** Run `pnpm db:migrate` with the production `DATABASE_URL` before deploying a new version.

---

## Limitations

* The bug-risk model is trained on synthetic data generated from a heuristic, so it approximates that heuristic rather than learning from real defects. Training it on a real defect dataset is the natural next step.
* Big-O estimates, hazards and the auto-fixer are pattern-based heuristics; they can miss or misjudge unusual code.
* Rate limits are kept in memory per API process; a multi-instance deployment would need a shared store such as Redis.
* The sandbox needs Linux user namespaces (see Production Deployment); without them, code execution is disabled.

## License

[MIT](LICENSE)
