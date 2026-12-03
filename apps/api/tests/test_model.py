import joblib
import numpy as np
from sklearn.ensemble import RandomForestRegressor

import worker

SAFE = "#include <cstdio>\nint main(){ puts(\"hi\"); }\n"
RISKY = (
    "#include <bits/stdc++.h>\nusing namespace std;\n"
    "int main(){ int n; cin>>n; char b[8]; gets(b); strcpy(b, \"overflowing\"); int big = 1e18;\n"
    "  for(int i=0;i<n;i++){ for(int j=0;j<n;j++){ for(int k=0;k<n;k++){ if(i&&j||k){ if(i>j){ if(j>k){ cout<<i/0<<endl; } } } } } }\n"
    "}\n"
)


def test_shipped_model_is_six_feature_classifier():
    assert worker.rf_model is not None, "packages/ml/models/bug_probability_rf.joblib failed to load"
    assert worker.rf_model.n_features_in_ == len(worker.MODEL_FEATURES) == 6
    assert hasattr(worker.rf_model, "predict_proba")


def test_risky_code_scores_higher_than_safe_code():
    safe = worker.extract_code_forensics(SAFE, "cpp")["bug_probability"]
    risky = worker.extract_code_forensics(RISKY, "cpp")["bug_probability"]
    assert 1.0 <= safe < risky <= 99.0


def test_incompatible_model_falls_back(tmp_path, monkeypatch):
    bad = RandomForestRegressor(n_estimators=2).fit(np.zeros((4, 5)), [0, 1, 0, 1])
    path = tmp_path / "bad.joblib"
    joblib.dump(bad, path)
    monkeypatch.setattr(worker, "MODEL_PATH", path)
    assert worker._load_model() is None


def test_missing_model_falls_back(tmp_path, monkeypatch):
    monkeypatch.setattr(worker, "MODEL_PATH", tmp_path / "missing.joblib")
    assert worker._load_model() is None
