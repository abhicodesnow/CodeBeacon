import os
import sys
from pathlib import Path

API_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(API_DIR))

# A fake secret that sandboxed code must never be able to read.
os.environ.setdefault("GROQ_API_KEY", "")
os.environ["CB_TEST_SECRET"] = "secret-that-must-not-leak"
