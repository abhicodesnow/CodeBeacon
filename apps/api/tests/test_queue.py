"""/analyze/async and /jobs must fail cleanly (503, not 500) without Redis."""

import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture()
def no_redis(monkeypatch):
    # Point the queue at a port nothing listens on.
    monkeypatch.setattr(main, "_queue_pool", None)
    monkeypatch.setattr(main, "_QUEUE_SETTINGS", main.dataclasses.replace(main._QUEUE_SETTINGS, port=1))
    monkeypatch.setattr(main.cache, "_skip_until", float("inf"))


def test_async_analysis_without_redis_is_503(no_redis):
    client = TestClient(main.app)
    resp = client.post("/analyze/async", json={"code": "x = 1", "language": "py"})
    assert resp.status_code == 503
    assert "Redis" in resp.json()["detail"]
    assert client.get("/jobs/anything").status_code == 503


def test_sync_analysis_works_without_redis(no_redis):
    client = TestClient(main.app)
    resp = client.post("/analyze", json={"code": "int main(){}", "language": "cpp"})
    assert resp.status_code == 200
    assert resp.json()["cached"] is False
