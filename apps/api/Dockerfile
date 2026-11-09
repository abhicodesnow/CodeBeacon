FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ \
    rustc \
    default-jdk-headless \
    nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/apps/api

COPY apps/api/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY packages/ml/models/ /workspace/packages/ml/models/
COPY bug_probability_rf.joblib /workspace/bug_probability_rf.joblib
COPY apps/api/ .

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
