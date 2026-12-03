from fastapi.testclient import TestClient

import main

client = TestClient(main.app)
BODY = {"code": "print(1)", "language": "py"}


def test_key_required_when_configured(monkeypatch):
    monkeypatch.setattr(main, "API_KEY", "s3cret")
    assert client.post("/refactor", json=BODY).status_code == 401
    assert client.post("/refactor", json=BODY, headers={"X-CodeBeacon-Key": "wrong"}).status_code == 401
    assert client.post("/refactor", json=BODY, headers={"X-CodeBeacon-Key": "s3cret"}).status_code == 200


def test_health_is_public(monkeypatch):
    monkeypatch.setattr(main, "API_KEY", "s3cret")
    assert client.get("/health").status_code == 200


def test_open_when_no_key_configured(monkeypatch):
    monkeypatch.setattr(main, "API_KEY", "")
    assert client.post("/refactor", json=BODY).status_code == 200


def test_unknown_origin_gets_no_cors_grant():
    resp = client.options(
        "/execute",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
    )
    assert "access-control-allow-origin" not in resp.headers
