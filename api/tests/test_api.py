"""Endpoints on recorded CoinGecko/Binance responses (frozen at 2026-12-07T00:00Z)."""

import json
import math
from pathlib import Path

import pytest
from fixture_http import HTTP_DIR
from scenarios import AUDIT_TEXT, RISK_BODY

from perptail.config import REPO_ROOT


def raw_fixture(path_part: str) -> dict:
    for file in HTTP_DIR.glob("*.json"):
        stored = json.loads(file.read_text())
        if stored["path"].endswith(path_part):
            return stored["body"]
    raise LookupError(path_part)


def test_health(api):
    assert api.get("/api/health").json() == {"ok": True, "coingecko": "ok", "version": "0.1.0"}


def test_monitor_numbers_follow_coingecko(api):
    body = api.get("/api/monitor", params={"symbols": "BTC,ETH,SOL"}).json()
    assert body["source"] == "coingecko"
    assert body["attribution"]["text"] == "Data provided by CoinGecko"
    rows = {r["symbol"]: r for r in body["rows"]}
    assert set(rows) == {"BTC", "ETH", "SOL"}
    spreads = [r["max_funding_spread_apr"] for r in body["rows"]]
    assert spreads == sorted(spreads, reverse=True)
    sol = {v["exchange_id"]: v for v in rows["SOL"]["venues"]}
    assert rows["SOL"]["coin_id"] == "solana"
    assert sol["pacifica"]["is_solana"] and sol["gmx-perpetuals-v2-solana"]["is_solana"]
    assert not sol["binance_futures"]["is_solana"]
    assert sol["hyperliquid"]["funding_interval_h"] == 1
    assert sol["binance_futures"]["funding_interval_h"] == 8
    # Binance SOLUSDT funding comes from the precise /derivatives row (percent -> decimal).
    precise = next(r for r in raw_fixture("/derivatives")
                   if r["exchange_id"] == "binance_futures" and r["symbol"] == "SOLUSDT")
    assert sol["binance_futures"]["funding_rate"] == pytest.approx(precise["funding_rate"] / 100)
    for venue in sol.values():
        assert venue["funding_apr"] == pytest.approx(
            venue["funding_rate"] * 24 / venue["funding_interval_h"] * 365)
        assert venue["basis"] == pytest.approx((venue["price"] - venue["index"]) / venue["index"])
    aprs = [v["funding_apr"] for v in sol.values()]
    assert rows["SOL"]["max_funding_spread_apr"] == pytest.approx(max(aprs) - min(aprs))


def test_monitor_rejects_empty(api):
    assert api.get("/api/monitor", params={"symbols": ","}).status_code == 422


def test_audit_text(api):
    body = api.post("/api/audit", json={"text": AUDIT_TEXT}).json()
    sol, btc, eth = body["trades"]
    assert eth["status"] == "invalid" and "stop" in eth["error"]
    assert sol["candle_source"] == "coingecko"
    assert btc["candle_source"] == "binance-fallback"
    assert sol["funding_source"] == btc["funding_source"] == "binance"
    for trade in (sol, btc):
        assert trade["filled"]
        assert trade["real_r"] == pytest.approx(
            trade["gross_r"] - trade["fees_r"] + trade["funding_r"])
    # SOL: the 73 limit fills, TP1 74.5 is hit on a third of that half, then the 72 limit
    # fills and the stop at 70 takes the rest. A channel would count TP1: +0.8R.
    assert sol["status"] == "sl" and sol["tp_hits"] == 1
    assert sol["planned_entry"] == pytest.approx(72.5)
    assert sol["claimed_r"] == pytest.approx((74.5 - 72.5) / 2.5)
    left = 0.5 - 1 / 6  # of the first fill, after TP1 took its third
    average = (73 * left + 72 * 0.5) / (left + 0.5)
    assert sol["gross_r"] == pytest.approx(
        ((74.5 - 73) / 6 + (70 - average) * (left + 0.5)) / 2.5)
    assert sol["real_r"] < 0
    # BTC: market short, all targets hit in the 3 Dec crash.
    assert btc["status"] == "tp" and btc["tp_hits"] == 3
    risk = abs(btc["planned_entry"] - 61500)
    assert btc["claimed_r"] == pytest.approx((btc["planned_entry"] - 55000) / risk)
    assert btc["claimed_r"] > btc["real_r"] > 0
    summary = body["summary"]
    assert (summary["n"], summary["filled"], summary["closed"]) == (3, 2, 2)
    assert summary["real_r_total"] == pytest.approx(sol["real_r"] + btc["real_r"])
    assert summary["claimed_r_total"] == pytest.approx(sol["claimed_r"] + btc["claimed_r"])
    assert summary["inflation_x"] == pytest.approx(
        summary["claimed_r_total"] / summary["real_r_total"])
    assert summary["tp1_hit_rate"] == 1.0 and summary["win_rate_net"] == 0.5


def test_audit_structured_signal_matches_text(api):
    text = api.post("/api/audit", json={"text": AUDIT_TEXT.splitlines()[2]}).json()
    signal = {"symbol": "BTC", "side": "short", "posted_at": "2026-12-02T12:00Z",
              "entry_now": True, "stop": 61500, "targets": [59000, 57000, 55000]}
    structured = api.post("/api/audit", json={"signals": [signal]}).json()
    assert structured["trades"][0]["real_r"] == text["trades"][0]["real_r"]


def test_audit_bad_text_is_422(api):
    response = api.post("/api/audit", json={"text": "SOL long entry 1 sl 2"})
    assert response.status_code == 422 and "line 1" in response.json()["detail"]


def test_analyze_sol(api):
    body = api.get("/api/analyze", params={"symbol": "SOL", "tf": "15m",
                                           "lookback_days": 2}).json()
    assert body["source"] == "coingecko"
    assert body["source_detail"].startswith("coingecko-onchain:solana:")
    assert len(body["candles"]) == 2 * 96
    assert body["candles"][0]["t"] == "2026-12-05T00:00:00Z"
    history = body["history"]
    assert history["n"] == len(body["signals"]) > 0
    for item in body["signals"]:
        assert item["side"] in {"long", "short"} and item["confidence"] >= 70
        risk = abs(item["entry"] - item["stop"])
        sign = 1 if item["side"] == "long" else -1
        assert [sign * (t - item["entry"]) / risk for t in item["targets"]] == pytest.approx(
            [0.75, 1.5, 2.25])
    closed = [s["real_r"] for s in body["signals"] if s["outcome"] != "open"]
    assert history["real_r_total"] == pytest.approx(sum(closed))
    if body["latest"] is not None:
        assert body["latest"]["entries"] == [body["signals"][-1]["entry"]]
    assert not any(isinstance(v, float) and math.isnan(v) for c in body["candles"]
                   for v in c.values())


def test_analyze_rejects_bad_tf(api):
    assert api.get("/api/analyze", params={"tf": "7m"}).status_code == 422


def test_risk_numbers(api):
    body = api.post("/api/risk", json=RISK_BODY).json()
    risk_usd = 1000 * 0.01
    size_base = risk_usd / (59.3 - 57.5)
    assert body["size_base"] == pytest.approx(size_base)
    assert body["size_usd"] == pytest.approx(size_base * 59.3)
    assert body["margin_usd"] == pytest.approx(size_base * 59.3 / 10)
    assert body["liq_price"] == pytest.approx(59.3 * 0.9 / 0.97)
    assert body["stop_beyond_liq"] is False
    assert body["r_multiple_targets"] == pytest.approx([1.7 / 1.8, 3.7 / 1.8])
    assert body["funding_source"].startswith("coingecko:median")
    assert body["funding_drag_r"] == pytest.approx(
        body["funding_rate"] * 72 * body["size_usd"] / risk_usd)
    assert body["fee_r"] == pytest.approx(0.0005 * (59.3 + 57.5) * size_base / risk_usd)
    assert body["blocked"] is False
    assert {c["id"] for c in body["checks"]} >= {
        "stop_before_liquidation", "funding_drag", "leverage", "risk_pct"}


@pytest.mark.parametrize("change,failed", [
    ({"leverage": 25, "stop": 58.9}, "leverage"),
    ({"risk_pct": 0.03}, "risk_pct"),
    ({"leverage": 20, "stop": 55}, "stop_before_liquidation"),
    ({"hold_hours": 100000}, "funding_drag"),
])
def test_risk_blocks(api, change, failed):
    body = api.post("/api/risk", json={**RISK_BODY, **change}).json()
    assert body["blocked"] is True
    assert [c["id"] for c in body["checks"] if c["hard"] and not c["ok"]] == [failed]


def test_risk_rejects_wrong_side_stop(api):
    assert api.post("/api/risk", json={**RISK_BODY, "stop": 60}).status_code == 422


def test_hyperliquid_uses_its_own_funding(api):
    body = api.post("/api/risk", json={**RISK_BODY, "venue": "hyperliquid"}).json()
    assert body["funding_source"] == "coingecko:hyperliquid"
    assert body["maintenance_margin_ratio"] == pytest.approx(1 / 40)


def test_case_studies(api):
    expected = json.loads(Path(REPO_ROOT / "docs/data/case-studies.json").read_text())
    assert api.get("/api/case-studies").json() == expected


def test_coingecko_hourly_candles(services):
    from fixture_http import NOW_MS
    from scenarios import frozen

    with frozen(NOW_MS):
        data = services.candles.get("BTC", "1h", NOW_MS - 2 * 86_400_000, NOW_MS)
    assert data.source == "coingecko" and data.detail == "coingecko-ohlc:bitcoin"
    assert len(data.candles) == 48
    assert data.candles[-1].open_time_ms == NOW_MS - 3_600_000
    assert all(math.isnan(c.volume) for c in data.candles)
