from fastapi.testclient import TestClient

import main

client = TestClient(main.app)
BODY = {"code": "int main(){}", "language": "cpp"}


def fresh_limits(monkeypatch, **limits):
    monkeypatch.setattr(main, "limiter", main._SlidingWindowLimiter())
    monkeypatch.setattr(main, "RATE_LIMITS", {**main.RATE_LIMITS, **limits})


def test_rate_limit_returns_429_with_retry_after(monkeypatch):
    fresh_limits(monkeypatch, refactor=2)
    assert client.post("/refactor", json=BODY).status_code == 200
    assert client.post("/refactor", json=BODY).status_code == 200
    resp = client.post("/refactor", json=BODY)
    assert resp.status_code == 429
    assert int(resp.headers["retry-after"]) >= 1


def test_forwarded_client_ip_only_trusted_with_api_key(monkeypatch):
    fresh_limits(monkeypatch, refactor=1)
    monkeypatch.setattr(main, "API_KEY", "k")
    headers = {"X-CodeBeacon-Key": "k"}
    a = client.post("/refactor", json=BODY, headers={**headers, "X-CodeBeacon-Client-IP": "198.51.100.1"})
    b = client.post("/refactor", json=BODY, headers={**headers, "X-CodeBeacon-Client-IP": "198.51.100.2"})
    again = client.post("/refactor", json=BODY, headers={**headers, "X-CodeBeacon-Client-IP": "198.51.100.1"})
    assert (a.status_code, b.status_code, again.status_code) == (200, 200, 429)


def test_spoofed_client_ip_ignored_without_api_key(monkeypatch):
    fresh_limits(monkeypatch, refactor=1)
    monkeypatch.setattr(main, "API_KEY", "")
    assert client.post("/refactor", json=BODY, headers={"X-CodeBeacon-Client-IP": "1.1.1.1"}).status_code == 200
    assert client.post("/refactor", json=BODY, headers={"X-CodeBeacon-Client-IP": "2.2.2.2"}).status_code == 429


def test_unsupported_language_rejected():
    for path in ("/analyze", "/refactor"):
        resp = client.post(path, json={"code": "x", "language": "go"})
        assert resp.status_code == 400, path
        assert "Unsupported language" in resp.json()["detail"]


def test_analyze_reports_review_engine():
    data = client.post("/analyze", json={"code": "int main(){ return 0; }", "language": "cpp"}).json()["data"]
    assert data["ai_review_engine"] in ("local-ast", "llama-3.3-70b")
