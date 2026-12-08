"""Requests shared by the fixture recorder and the tests, so both ask for the same URLs."""

from contextlib import contextmanager
from unittest import mock

import httpx

from perptail.app import Services, create_app
from perptail.binance import Binance
from perptail.cache import Cache
from perptail.coingecko import CoinGecko
from perptail.funding_intervals import VenueIntervals

AUDIT_TEXT = """# PerpTail demo signals (made up for tests)
SOL long entry 72-73 sl 70 tp 74.5/76/78 @2026-12-01T12:00Z
BTC short now sl 61500 tp 59000/57000/55000 @2026-12-02T12:00Z
ETH long entry 1700 sl 1750 tp 1800 @2026-12-01T00:00Z
"""
RISK_BODY = {"symbol": "SOL", "side": "long", "entry": 59.3, "stop": 57.5,
             "targets": [61, 63], "account_usd": 1000, "risk_pct": 0.01, "leverage": 10,
             "venue": "drift", "hold_hours": 72}
RISK_BODY_WIF = {"symbol": "WIF", "side": "long", "entry": 0.122, "stop": 0.116,
                 "targets": [0.134], "account_usd": 1000, "risk_pct": 0.01, "leverage": 3,
                 "venue": "drift", "hold_hours": 24}
RISK_BODY_BTC = {"symbol": "BTC", "side": "short", "entry": 46800, "stop": 48000,
                 "targets": [44500], "account_usd": 1000, "risk_pct": 0.01, "leverage": 5,
                 "venue": "drift", "hold_hours": 24}
CLOCKS = ["perptail.candles.now_ms", "perptail.binance.now_ms", "perptail.analyze.now_ms",
          "perptail.audit.now_ms"]


@contextmanager
def frozen(now_ms: int):
    """Freeze every module clock at `now_ms`."""
    patches = [mock.patch(name, return_value=now_ms) for name in CLOCKS]
    for patch in patches:
        patch.start()
    try:
        yield
    finally:
        for patch in patches:
            patch.stop()


def services(client: httpx.Client, api_key: str | None = "test-key") -> Services:
    """Services on a given HTTP client; the recorder passes api_key=None (read from env)."""
    cache = Cache(use_disk=False)
    no_sleep = {"sleep": lambda _: None}
    return Services(CoinGecko(api_key=api_key, plan="pro", cache=cache, client=client,
                              **no_sleep),
                    Binance(cache=cache, client=client, **no_sleep),
                    VenueIntervals(cache=cache, client=client, **no_sleep))


def run_all(client: httpx.Client, now_ms: int, api_key: str | None = "test-key") -> None:
    from fastapi.testclient import TestClient

    api = TestClient(create_app(services(client, api_key)))
    with frozen(now_ms):
        for call in (
            lambda: api.get("/api/health"),
            lambda: api.get("/api/monitor", params={"symbols": "BTC,ETH,SOL"}),
            lambda: api.post("/api/audit", json={"text": AUDIT_TEXT}),
            lambda: api.get("/api/analyze", params={"symbol": "SOL", "tf": "15m",
                                                    "lookback_days": 2}),
            lambda: api.post("/api/risk", json=RISK_BODY),
            lambda: api.post("/api/risk", json=RISK_BODY_WIF),
            lambda: api.post("/api/risk", json=RISK_BODY_BTC),
            lambda: api.get("/api/token-security", params={"symbol": "JUP"}),
            lambda: api.get("/api/token-security", params={"symbol": "WIF"}),
            lambda: api.get("/api/token-security", params={"symbol": "BTC"}),
        ):
            response = call()
            assert response.status_code == 200, response.text
        # CoinGecko coin OHLC path (1h candles for a non-Solana coin).
        services(client, api_key).candles.get("BTC", "1h", now_ms - 2 * 86_400_000, now_ms)
