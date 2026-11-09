# CodeBeacon — AI Code Forensics & Isolated Execution Sandbox

CodeBeacon is a full-stack static analysis, machine learning code risk prediction, and multi-language execution sandbox engineered for competitive programmers and systems developers[cite: 1]. It combines deterministic Abstract Syntax Tree (AST) forensics, a local Random Forest classifier, LLM-assisted diagnostic reviews, and a resource-capped Linux execution environment inside a modern web IDE[cite: 1, 9].

---

## System Architecture & Engineering Design

CodeBeacon is structured as a Turborepo/pnpm monorepo with a clear separation between local machine learning inference, static AST parsing, and cloud LLM code reviews[cite: 1, 9]:

```text
CodeBeacon/
├── apps/
│   ├── web/                  # Next.js 16 App Router, React 19, Tailwind CSS, Monaco IDE
│   │   ├── components/       # AuthModal, ProfileSettingsModal, UserWidget
│   │   ├── src/app/          # Main IDE (page.tsx), Server Actions (actions.ts), Share Route (/scan/[id])
│   │   └── utils/supabase/   # Supabase SSR & Browser OAuth clients
│   └── api/                  # FastAPI Engine, Lizard AST Parser, ARQ Worker, Execution Sandbox
│       ├── main.py           # REST API (/analyze, /execute, /refactor, /analyze/async, /health)
│       ├── worker.py         # AST Forensics, Random Forest Inference, Groq Llama-3.3 Review
│       ├── requirements.txt  # Python dependencies
│       └── Dockerfile        # Multi-language compiler container (g++, rustc, javac, node, python3)
├── packages/
│   ├── database/             # Drizzle ORM PostgreSQL schema, client, and SQL migrations
│   ├── ml/                   # Scikit-learn Random Forest dataset generator & training pipeline
│   └── tsconfig/             # Shared TypeScript configurations
├── bug_probability_rf.joblib # Serialized 6-feature Random Forest model weights
└── docker-compose.yml        # Local PostgreSQL 15 and Redis 7 services
```

---

## Core Capabilities

### 1. Multi-Language Static & AST Forensics
* **Supported Languages:** C++ (`g++`), Python (`python3`), Java (`javac`/`java`), JavaScript (`node`), and Rust (`rustc`)[cite: 1].
* **Function-Level Hotspot Extraction:** Uses `lizard` and Python's `ast` module to compute per-function Cyclomatic Complexity (CCN), Non-Commenting Lines of Code (NLOC), token count, parameter count, and exact line ranges (`start_line` to `end_line`)[cite: 1, 9].
* **Line-Level Static Hazard Detection:** Scans source code line-by-line for unsafe C buffer operations (`gets`, `strcpy`, `strcat`, `sprintf`), raw unfreed heap allocations (`new` without `delete` or smart pointers), 32-bit signed integer overflows near 64-bit constants (`1e18`, `LLONG_MAX`), unbuffered C++ I/O (`cin` without `ios::sync_with_stdio(false)`, `endl` flushes), explicit division by zero, and unsafe dynamic execution (`eval`, `exec`)[cite: 1, 9].
* **Asymptotic Big-O Estimation:** Infers Time Complexity ($O(1)$, $O(N)$, $O(N \log N)$, $O(N^2)$, $O(N^k)$, $O(2^N)$) and Space Complexity from loop nesting depth, sorting calls, heap/tree data structures, multidimensional allocations, and recursive call graphs.

### 2. Local Machine Learning Bug Probability & Risk Attribution
* **6-Feature Random Forest Classifier:** Evaluates code correctness locally using `scikit-learn` (`bug_probability_rf.joblib`) across six extracted features[cite: 1, 9]:
  1. Non-Commenting Lines of Code (`loc`)
  2. Peak/Total Cyclomatic Complexity (`cyclomatic_complexity`)
  3. Token Count (`token_count`)
  4. Maximum Function Parameters (`max_params`)
  5. Control-Flow Nesting Depth (`max_depth`)
  6. Static Hazard Count (`len(diagnostics)`)
* **Maintainability Index (0–100):** Computed via the Halstead Volume and Cyclomatic Complexity formula:
  $$MI = \max\left(0, \min\left(100, \frac{171 - 5.2 \ln(V) - 0.23 \cdot CCN - 16.2 \ln(LOC)}{171} \times 100\right)\right)$$
* **Explainable Risk Breakdown:** Attributes total risk into four normalized percentage bars on the frontend: **Branching (CCN)**, **Nesting Depth**, **Static Hazards**, and **Code Volume**[cite: 1].

### 3. Three-Layer Fault Tolerance
CodeBeacon is designed so that diagnostics and refactoring never crash if an external API or model binary is unavailable:
* **Layer 1 (ML Prediction Fallback):** If the `.joblib` model binary is missing or incompatible with the host Python runtime, `worker.py` automatically falls back to a calibrated deterministic AST risk scoring formula.
* **Layer 2 (Diagnostic Review Fallback):** When `GROQ_API_KEY` is configured, `worker.py` queries `llama-3.3-70b-versatile` on Groq Cloud for a 3-point engineering code review. If offline or unconfigured, `synthesize_local_review()` generates a structured, line-referenced review directly from the AST metrics.
* **Layer 3 (Automated Hazard Refactoring Fallback):** The `/refactor` endpoint uses Llama-3.3 to patch memory, overflow, and complexity hazards while preserving I/O behavior, falling back to `deterministic_local_refactor()` (automated regex AST patching for C++ fast I/O, `snprintf`/`fgets` bounds checking, 64-bit `long long` upgrades, and Python `sys.stdin` aliasing) when offline.

### 4. Interactive Monaco IDE & Isolated Sandbox
* **Inline Squiggly Diagnostics:** Synchronizes backend line diagnostics directly into Monaco Editor's `setModelMarkers` API with error, warning, and info severity levels[cite: 1].
* **Interactive Hotspot Navigation:** Clicking any row in the Function-Level AST Hotspots table smoothly scrolls the editor to that function's definition and focuses the cursor[cite: 1].
* **Local File Import & Drag-and-Drop:** Supports importing or dragging `.cpp`, `.py`, `.java`, `.js`, `.rs`, and `.rust` files directly into the workspace with automatic language detection[cite: 1].
* **Resource-Capped Execution Sandbox:** Compiles and runs code against custom `stdin` in isolated temporary directories enforced by POSIX `RLIMIT_CPU` (3-second CPU cap) and `RLIMIT_AS` (256 MB virtual memory cap)[cite: 1].
* **Persistent History & Shareable Reports:** Authenticated users (via Supabase GitHub OAuth) have their scans persisted to PostgreSQL via Drizzle ORM, with one-click JSON export and public read-only report links at `/scan/[id]`[cite: 1, 9].

---

## API Reference (FastAPI Backend — Port 8000)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Returns service health status. |
| `POST` | `/analyze` | Extracts AST forensics, runs local Random Forest bug prediction, and returns Groq/AST code review (cached in Redis for 1 hour). |
| `POST` | `/execute` | Compiles and executes source code in a resource-limited sandbox against custom `stdin`, returning `stdout`, `stderr`, exit code, and execution time in ms[cite: 1]. |
| `POST` | `/refactor` | Automatically patches static hazards and complexity bottlenecks using Groq Llama-3.3 or the deterministic local fixer. |
| `POST` | `/analyze/async` | Enqueues a background analysis job via `arq` and Redis. |
| `GET` | `/jobs/{job_id}` | Polls the status and result of an asynchronous `arq` analysis job. |

---

## Local Development Setup

### Prerequisites
* **Node.js** (v20+) and **pnpm** (v9+)
* **Python** (v3.11+)
* **Docker & Docker Compose** (for PostgreSQL and Redis)
* System compilers for local sandbox execution: `g++`, `python3`, `nodejs`, `rustc`, `javac`

### 1. Clone & Install Dependencies
```bash
git clone [https://github.com/abhicodesnow/codebeacon.git](https://github.com/abhicodesnow/codebeacon.git)
cd codebeacon
pnpm install
```

### 2. Configure Environment Variables
Create a `.env` file in the root directory (and `apps/web/.env.local` for Next.js public keys):
```env
# PostgreSQL (Drizzle ORM)
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/codebeacon"

# Redis (Caching & ARQ Queue)
REDIS_URL="redis://127.0.0.1:6379/0"

# Supabase Auth (GitHub OAuth)
NEXT_PUBLIC_SUPABASE_URL="[https://your-project.supabase.co](https://your-project.supabase.co)"
NEXT_PUBLIC_SUPABASE_ANON_KEY="your-supabase-anon-key"

# Groq Cloud API (Optional - enables Llama-3.3 70B reviews & refactoring)
GROQ_API_KEY="gsk_your_groq_api_key_here"
```

### 3. Start Database & Cache Containers
```bash
docker compose up -d
```

### 4. Train/Verify ML Model & Start FastAPI Engine
```bash
cd apps/api
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Optional: Retrain the Random Forest model for your local Python version
python3 ../../packages/ml/train_bug_probability.py

# Start FastAPI on port 8000
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

### 5. Start the Next.js Web IDE
In a new terminal window from the repository root:
```bash
pnpm --filter web exec next dev --hostname localhost --port 3000
```
Open `http://localhost:3000` in your browser[cite: 1].

---

## Production Deployment

1. **FastAPI Execution Sandbox (`apps/api/Dockerfile`):** Deploy `apps/api` as a Docker service on Render, Railway, or Fly.io using the included `apps/api/Dockerfile` (which pre-installs `g++`, `rustc`, `default-jdk-headless`, `nodejs`, and `python3`). Set `REDIS_URL` and `GROQ_API_KEY` in the container environment.
2. **Next.js Frontend (`apps/web`):** Deploy to Vercel with root directory set to `apps/web`. Configure `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `BACKEND_URL` (pointing to your deployed FastAPI service URL).