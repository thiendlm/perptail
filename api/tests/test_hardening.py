"""Offline tests for API public-deploy hardening: rate limit, audit caps, CORS."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from perptail.app import cors_origins_from_env, create_app
from perptail.audit import MAX_AUDIT_TEXT_CHARS, MAX_SIGNALS
from perptail.ratelimit import TokenBucketLimiter


def test_token_bucket_burst_refill_and_isolation() -> None:
    now = [100.0]
    limiter = TokenBucketLimiter(rate_per_min=60.0, burst=2.0, clock=lambda: now[0])

    assert limiter.allow("10.0.0.1") == (True, 0.0)
    assert limiter.allow("10.0.0.1") == (True, 0.0)
    allowed, wait = limiter.allow("10.0.0.1")
    assert not allowed and wait == pytest.approx(1.0)

    # Separate IP has its own bucket.
    assert limiter.allow("10.0.0.2") == (True, 0.0)

    # Advance 1 second -> 1 token refilled.
    now[0] += 1.0
    assert limiter.allow("10.0.0.1") == (True, 0.0)


def test_token_bucket_disabled_when_zero() -> None:
    limiter = TokenBucketLimiter(rate_per_min=0, burst=0)
    assert not limiter.enabled
    for _ in range(10):
        assert limiter.allow("1.2.3.4") == (True, 0.0)


def test_token_bucket_prunes_when_max_keys_reached() -> None:
    now = [0.0]
    limiter = TokenBucketLimiter(rate_per_min=60.0, burst=5.0, clock=lambda: now[0], max_keys=4)
    for i in range(6):
        now[0] += 1.0
        assert limiter.allow(f"10.0.0.{i}")[0]
    assert len(limiter._buckets) <= 4


def test_api_rate_limit_returns_429_with_retry_after(services) -> None:
    now = [10.0]
    limiter = TokenBucketLimiter(rate_per_min=60.0, burst=2.0, clock=lambda: now[0])
    client = TestClient(create_app(services, limiter=limiter))

    assert client.get("/api/case-studies").status_code == 200
    assert client.get("/api/case-studies").status_code == 200
    r3 = client.get("/api/case-studies")
    assert r3.status_code == 429
    assert int(r3.headers["retry-after"]) >= 1

    # Advance clock by 1 second -> next request allowed.
    now[0] += 1.0
    assert client.get("/api/case-studies").status_code == 200


def test_api_rate_limit_proxy_header_opt_in(services, monkeypatch: pytest.MonkeyPatch) -> None:
    limiter = TokenBucketLimiter(rate_per_min=60.0, burst=1.0, clock=lambda: 0.0)
    client = TestClient(create_app(services, limiter=limiter))

    # Default TRUST_PROXY_HEADERS=0 ignores X-Forwarded-For spoofing.
    monkeypatch.delenv("TRUST_PROXY_HEADERS", raising=False)
    r1 = client.get("/api/case-studies", headers={"X-Forwarded-For": "1.1.1.1"})
    r2 = client.get("/api/case-studies", headers={"X-Forwarded-For": "2.2.2.2"})
    assert r1.status_code == 200
    assert r2.status_code == 429

    # With TRUST_PROXY_HEADERS=1, distinct forwarded IPs get distinct buckets.
    monkeypatch.setenv("TRUST_PROXY_HEADERS", "1")
    limiter2 = TokenBucketLimiter(rate_per_min=60.0, burst=1.0, clock=lambda: 0.0)
    client2 = TestClient(create_app(services, limiter=limiter2))
    r3 = client2.get("/api/case-studies", headers={"X-Forwarded-For": "1.1.1.1"})
    r4 = client2.get("/api/case-studies", headers={"X-Forwarded-For": "2.2.2.2"})
    assert r3.status_code == 200
    assert r4.status_code == 200


def test_cors_origins_from_env(services, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert cors_origins_from_env() == ["http://localhost:3000", "http://127.0.0.1:3000"]

    monkeypatch.setenv("CORS_ORIGINS", "https://perptail.app, https://preview.perptail.app/")
    assert cors_origins_from_env() == ["https://perptail.app", "https://preview.perptail.app"]

    client = TestClient(create_app(services))
    ok = client.options(
        "/api/case-studies",
        headers={
            "Origin": "https://perptail.app",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert ok.headers.get("access-control-allow-origin") == "https://perptail.app"

    blocked = client.options(
        "/api/case-studies",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert blocked.headers.get("access-control-allow-origin") is None


def test_audit_caps_text_length_and_signal_count(api) -> None:
    # Oversized text rejected with 422 before parsing.
    big_text = "x" * (MAX_AUDIT_TEXT_CHARS + 1)
    r_text = api.post("/api/audit", json={"text": big_text})
    assert r_text.status_code == 422
    assert str(MAX_AUDIT_TEXT_CHARS) in r_text.json()["detail"]

    # Too many structured signals rejected with 422.
    sample = {
        "symbol": "SOL",
        "side": "long",
        "posted_at": "2026-12-01T08:00Z",
        "entry_now": True,
        "stop": 70,
        "targets": [80],
    }
    r_list = api.post("/api/audit", json={"signals": [sample] * (MAX_SIGNALS + 1)})
    assert r_list.status_code == 422
    assert str(MAX_SIGNALS) in r_list.json()["detail"]

    # Too many plain-text signal lines rejected with 422.
    line = "SOL long now sl 70 tp 80 @2026-12-01T08:00Z"
    r_lines = api.post("/api/audit", json={"text": "\n".join([line] * (MAX_SIGNALS + 1))})
    assert r_lines.status_code == 422
    assert str(MAX_SIGNALS) in r_lines.json()["detail"]
