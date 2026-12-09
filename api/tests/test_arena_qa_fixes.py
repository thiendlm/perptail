"""QA fixes: unknown symbol -> 404, invalid-at-open audit keeps attributions, unknown_symbols."""

import httpx
import scenarios
from fastapi.testclient import TestClient
from fixture_http import NOW_MS, replay_transport

from perptail.app import create_app


def client_with_unknown_symbol() -> httpx.Client:
    """Recorded fixtures, except a symbol Binance does not list (it answers 400)."""
    replay = replay_transport()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "fapi.binance.com" and request.url.params.get(
                "symbol", "").startswith("ZZZZ"):
            return httpx.Response(400, json={"code": -1121, "msg": "Invalid symbol."})
        if request.url.path.endswith("/search") and request.url.params.get("query") == "ZZZZ":
            return httpx.Response(200, json={"coins": []})
        return replay.handle_request(request)
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_analyze_unknown_symbol_is_404_not_502():
    services = scenarios.services(client_with_unknown_symbol())
    with scenarios.frozen(NOW_MS):
        response = TestClient(create_app(services)).get("/api/analyze", params={"symbol": "ZZZZ"})
    assert response.status_code == 404
    assert response.json() == {"error": "unknown symbol"}


def test_analyze_real_outage_is_still_502(api):
    # a 599 from the fixtures (no recording) is an outage, not an unknown symbol
    response = api.get("/api/analyze", params={"symbol": "SOL", "tf": "15m", "lookback_days": 9})
    assert response.status_code == 502


def test_audit_invalid_at_open_keeps_the_candle_attribution(api):
    # the stop is above the live price: only visible once the first candle is read
    text = "SOL long now sl 80 tp 90 @2026-12-01T12:00Z"
    body = api.post("/api/audit", json={"text": text}).json()
    trade = body["trades"][0]
    assert trade["status"] == "invalid" and trade["candle_detail"]
    assert {a["source"] for a in body["attributions"]} >= {"coingecko", "geckoterminal"}


def test_audit_invalid_levels_without_candles_has_no_candle_credit(api):
    body = api.post("/api/audit", json={"text": "ETH long entry 1700 sl 1750 tp 1800 "
                                                "@2026-12-01T00:00Z"}).json()
    assert body["trades"][0]["status"] == "invalid" and body["attributions"] == []


def test_monitor_lists_unknown_symbols(api):
    body = api.get("/api/monitor", params={"symbols": "BTC,ZZZZ"}).json()
    assert body["unknown_symbols"] == ["ZZZZ"]
    assert next(r for r in body["rows"] if r["symbol"] == "ZZZZ")["venues"] == []
    assert api.get("/api/monitor", params={"symbols": "BTC"}).json()["unknown_symbols"] == []
