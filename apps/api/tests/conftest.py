import os
import sys
from pathlib import Path

API_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(API_DIR))

# A fake secret that sandboxed code must never be able to read.
os.environ.setdefault("GROQ_API_KEY", "")
os.environ["CB_TEST_SECRET"] = "secret-that-must-not-leak"

# Disable rate limits for the suite (test_limits.py turns them on explicitly).
for _bucket in ("EXECUTE", "GENERATE", "ANALYZE", "REFACTOR"):
    os.environ.setdefault(f"RATE_LIMIT_{_bucket}_PER_MIN", "0")
