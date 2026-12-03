# Build from the repository root:  docker build -f apps/api/Dockerfile .
#
# The /execute sandbox uses bubblewrap, which needs user namespaces. Docker's
# default seccomp/AppArmor profiles block those, so run the container with:
#   docker run --security-opt seccomp=unconfined --security-opt apparmor=unconfined ...
# or deploy on a VM-based host (e.g. Fly.io machines). Without namespaces the
# API still starts, but /execute returns 503 instead of running code unsafely.
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ \
    rustc \
    default-jdk-headless \
    nodejs \
    bubblewrap \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/apps/api

COPY apps/api/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY packages/ml/models/ /workspace/packages/ml/models/
COPY bug_probability_rf.joblib /workspace/bug_probability_rf.joblib
COPY apps/api/ .

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
