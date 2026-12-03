# CodeBeacon — AI Code Forensics & Isolated Execution Sandbox

CodeBeacon is a full-stack static analysis, machine learning code risk prediction, and multi-language execution sandbox engineered for competitive programmers and systems developers. It combines deterministic Abstract Syntax Tree (AST) forensics, a local Random Forest classifier, LLM-assisted diagnostic reviews, and a resource-capped Linux execution environment inside a modern web IDE.

---

## System Architecture & Engineering Design

CodeBeacon is structured as a Turborepo/pnpm monorepo with a clear separation between local machine learning inference, static AST parsing, and cloud LLM code reviews:

```text
CodeBeacon/
├── apps/
│   ├── web/                  # Next.js 16 App Router, React 19, Tailwind CSS, Monaco IDE
│   │   ├── components/       # AuthModal, ProfileSettingsModal, UserWidget
│   │   ├── src/app/          # Main IDE (page.tsx), Server Actions (actions.ts), Share Route (/scan/[id])
│   │   └── utils/supabase/   # Supabase SSR & Browser OAuth clients
│   └── api/                  # FastAPI Engine, Lizard AST Parser, ARQ Worker, Execution Sandbox
│       ├── main.py           # REST API (/analyze, /execute, /refactor, /generate, /analyze/async, /health)
│       ├── worker.py         # AST Forensics, Random Forest Inference, Groq Llama-3.3 Review
│       ├── sandbox.py        # Isolated, resource-capped async code execution (bubblewrap)
│       ├── sandbox_launcher.py # Per-run helper: rlimits, privilege drop, exec into bwrap
│       ├── tests/            # pytest suite (sandbox isolation, auth, ML model)
│       ├── requirements.txt  # Python dependencies
│       └── Dockerfile        # Multi-language compiler container (g++, rustc, javac, node, python3, bwrap)
├── packages/
│   ├── database/             # Drizzle ORM PostgreSQL schema, client, SQL migrations, migrate script
│   ├── ml/                   # Random Forest training script + models/bug_probability_rf.joblib
│   └── tsconfig/             # Shared TypeScript configurations
└── docker-compose.yml        # Local PostgreSQL 15 and Redis 7 services
```

---

## Core Capabilities

### 1. Multi-Language Static & AST Forensics
* **Supported Languages:** C++ (`g++`), Python (`python3`), Java (`javac`/`java`), JavaScript (`node`), and Rust (`rustc`).
* **Function-Level Hotspot Extraction:** Uses `lizard` and Python's `ast` module to compute per-function Cyclomatic Complexity (CCN), Non-Commenting Lines of Code (NLOC), token count, parameter count, and exact line ranges (`start_line` to `end_line`).
* **Line-Level Static Hazard Detection:** Scans source code line-by-line for unsafe C buffer operations (`gets`, `strcpy`, `strcat`, `sprintf`), raw unfreed heap allocations (`new` without `delete` or smart pointers), 32-bit signed integer overflows near 64-bit constants (`1e18`, `LLONG_MAX`), unbuffered C++ I/O (`cin` without `ios::sync_with_stdio(false)`, `endl` flushes), explicit division by zero, and unsafe dynamic execution (`eval`, `exec`).
* **Asymptotic Big-O Estimation:** Infers Time Complexity ($O(1)$, $O(N)$, $O(N \log N)$, $O(N^2)$, $O(N^k)$, $O(2^N)$) and Space Complexity from loop nesting depth, sorting calls, heap/tree data structures, multidimensional allocations, and recursive call graphs.

### 2. Local Machine Learning Bug Probability & Risk Attribution
* **6-Feature Random Forest Classifier:** Evaluates code correctness locally using `scikit-learn` (`packages/ml/models/bug_probability_rf.joblib`) across six extracted features. The model is trained on synthetic data labelled by a calibrated risk formula (`packages/ml/train_bug_probability.py`), not on real bug history:
  1. Non-Commenting Lines of Code (`loc`)
  2. Peak/Total Cyclomatic Complexity (`cyclomatic_complexity`)
  3. Token Count (`token_count`)
  4. Maximum Function Parameters (`max_params`)
  5. Control-Flow Nesting Depth (`max_depth`)
  6. Static Hazard Count (`len(diagnostics)`)
* **Maintainability Index (0–100):** Computed via the Halstead Volume and Cyclomatic Complexity formula:
  $$MI = \max\left(0, \min\left(100, \frac{171 - 5.2 \ln(V) - 0.23 \cdot CCN - 16.2 \ln(LOC)}{171} \times 100\right)\right)$$
* **Explainable Risk Breakdown:** Attributes total risk into four normalized percentage bars on the frontend: **Branching (CCN)**, **Nesting Depth**, **Static Hazards**, and **Code Volume**.

### 3. Three-Layer Fault Tolerance
CodeBeacon is designed so that diagnostics and refactoring never crash if an external API or model binary is unavailable:
* **Layer 1 (ML Prediction Fallback):** If the `.joblib` model binary is missing, fails to load, or is not a 6-feature classifier, `worker.py` logs why and automatically falls back to a calibrated deterministic AST risk scoring formula.
* **Layer 2 (Diagnostic Review Fallback):** When `GROQ_API_KEY` is configured, `worker.py` queries `llama-3.3-70b-versatile` on Groq Cloud for a 3-point engineering code review. If offline or unconfigured, `synthesize_local_review()` generates a structured, line-referenced review directly from the AST metrics.
* **Layer 3 (Automated Hazard Refactoring Fallback):** The `/refactor` endpoint uses Llama-3.3 to patch memory, overflow, and complexity hazards while preserving I/O behavior, falling back to `deterministic_local_refactor()` (automated regex AST patching for C++ fast I/O, `snprintf`/`fgets` bounds checking, 64-bit `long long` upgrades, and Python `sys.stdin` aliasing) when offline.

### 4. Interactive Monaco IDE & Isolated Sandbox
* **Vim Mode & Editor Settings:** Full Vim emulation via `monaco-vim` (motions, operators, registers, `:` commands), plus word wrap, minimap and font size, saved in the browser. Monaco is bundled with the app (no CDN download at runtime).
* **AI Code Generation:** The "✨ AI Generate" panel turns a description into code with Groq Llama-3.3, optionally using the current editor code as context.
* **Inline Squiggly Diagnostics:** Synchronizes backend line diagnostics directly into Monaco Editor's `setModelMarkers` API with error, warning, and info severity levels.
* **Interactive Hotspot Navigation:** Clicking any row in the Function-Level AST Hotspots table smoothly scrolls the editor to that function's definition and focuses the cursor.
* **Local File Import & Drag-and-Drop:** Supports importing or dragging `.cpp`, `.py`, `.java`, `.js`, `.rs`, and `.rust` files directly into the workspace with automatic language detection.
* **Isolated Execution Sandbox:** Compiles and runs code against custom `stdin` inside [bubblewrap](https://github.com/containers/bubblewrap) with fresh user, PID, network, IPC and mount namespaces: no network, no host filesystem (only read-only toolchains and a private `/box` directory), an empty environment (server secrets never reach user code), and an unprivileged `nobody` user when the API runs as root. Limits: 3 s CPU / 5 s wall clock (4 s / 6 s for Java and JavaScript), 256 MB memory via `RLIMIT_DATA` (JVM/V8 heaps capped with `-Xmx256m` / `--max-old-space-size=256`), 4 MB output, 256 processes. Runs are async and capped at `SANDBOX_MAX_CONCURRENT` concurrent executions. If isolation is not available, `/execute` returns `503` instead of running code unsafely.
* **Persistent History & Shareable Reports:** Authenticated users (via Supabase OAuth or email) have their scans persisted to PostgreSQL via Drizzle ORM, with one-click JSON export. Reports are private by default; "Share Report Link" makes one public at `/scan/[id]` (not indexed by search engines) and "Make Private" turns the link off again.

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
git clone https://github.com/abhicodesnow/codebeacon.git
cd codebeacon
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
Root scripts: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm db:migrate`, `pnpm test:api`.
Open `http://localhost:3000` in your browser.

---

## Production Deployment

1. **FastAPI Execution Sandbox (`apps/api/Dockerfile`):** Build from the repository root (`docker build -f apps/api/Dockerfile .`). The image pre-installs `g++`, `rustc`, `default-jdk-headless`, `nodejs`, `python3` and `bubblewrap`. The sandbox needs user namespaces, which Docker's default seccomp/AppArmor profiles block. Run the container with `--security-opt seccomp=unconfined --security-opt apparmor=unconfined`, or use a VM-based host such as Fly.io machines. Otherwise `/health` reports `"isolated": false` and `/execute` returns `503`. Set `CODEBEACON_API_KEY`, `REDIS_URL`, `GROQ_API_KEY` and `ALLOWED_ORIGINS` in the container environment.
2. **Next.js Frontend (`apps/web`):** Deploy to Vercel with root directory set to `apps/web`. Configure `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `BACKEND_URL` (your deployed FastAPI URL) and the same `CODEBEACON_API_KEY` as the API.
3. **Database:** Run `pnpm db:migrate` with the production `DATABASE_URL` before deploying a new version.
