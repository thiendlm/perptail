"""Liquidity filter: thin venues stay listed but never drive the headline spread or risk funding.

WIF tickers in the fixtures were recorded live on 2026-12-08: GMX v2 (Solana) quotes
-100 % APR on $4.3K open interest, Pacifica quotes exactly 0 on $3.7K volume.
"""

import pytest
from scenarios import RISK_BODY

from perptail.monitor import MIN_OI_USD, MIN_VOL_USD, liquidity, spread


def venue(name: str, apr: float | None, oi: float, vol: float,
          rate: float | None = 0.0001) -> dict:
    entry = {"venue": name, "funding_apr": apr, "funding_rate": rate,
             "open_interest_usd": oi, "volume_24h_usd": vol}
    entry["liquid"], entry["liquidity_reason"] = liquidity(entry)
    return entry


def test_liquidity_thresholds():
    assert MIN_OI_USD == 250_000 and MIN_VOL_USD == 100_000
    assert liquidity({"open_interest_usd": 250_000, "volume_24h_usd": 100_000,
                      "funding_rate": 0.0001}) == (True, None)
    ok, reason = liquidity({"open_interest_usd": 4_333, "volume_24h_usd": 2_589,
                            "funding_rate": -0.0001})
    assert not ok
    assert reason == "open interest $4,333 < $250,000; 24h volume $2,589 < $100,000"
    ok, reason = liquidity({"open_interest_usd": None, "volume_24h_usd": None,
                            "funding_rate": None})
    assert not ok and "open interest $0" in reason


def test_zero_funding_flag_only_on_thin_markets():
    thin = liquidity({"open_interest_usd": 8_510, "volume_24h_usd": 3_699, "funding_rate": 0.0})
    assert not thin[0] and "funding not reported" in thin[1]
    # Pacifica BTC: funding rounds to 0 but $344M volume -> a real near-zero rate.
    busy = liquidity({"open_interest_usd": 9.8e6, "volume_24h_usd": 3.4e8, "funding_rate": 0.0})
    assert busy == (True, None)


def test_spread_needs_two_venues():
    assert spread([]) == {"max_funding_spread_apr": None, "note": "need two venues with funding"}
    one = [venue("A", 0.1, 1e9, 1e9)]
    assert spread(one, "liquid venues")["max_funding_spread_apr"] is None


def test_monitor_wif_headline_ignores_thin_venues(api):
    body = api.get("/api/monitor", params={"symbols": "WIF"}).json()
    assert body["liquidity"] == {"min_oi_usd": MIN_OI_USD, "min_vol_usd": MIN_VOL_USD}
    row = body["rows"][0]
    venues = {v["exchange_id"]: v for v in row["venues"]}
    gmx, pacifica = venues["gmx-perpetuals-v2-solana"], venues["pacifica"]
    # Thin Solana venues stay listed and marked Solana, but are not liquid.
    assert gmx["is_solana"] and not gmx["liquid"] and "open interest" in gmx["liquidity_reason"]
    assert pacifica["is_solana"] and not pacifica["liquid"]
    assert "funding not reported" in pacifica["liquidity_reason"]
    assert gmx["funding_apr"] == pytest.approx(-1.0, abs=0.01)
    liquid = [v["funding_apr"] for v in row["venues"] if v["liquid"]]
    every = [v["funding_apr"] for v in row["venues"]]
    assert len(liquid) == 4
    assert row["max_funding_spread_apr"] == pytest.approx(max(liquid) - min(liquid))
    assert row["max_funding_spread_apr_all"] == pytest.approx(max(every) - min(every))
    assert row["max_funding_spread_apr_all"] > 1.0 > row["max_funding_spread_apr"]
    assert "GMX" not in row["note"] and "GMX" in row["note_all"]
    for v in row["venues"]:
        assert (v["liquidity_reason"] is None) == v["liquid"]


def test_monitor_thresholds_from_query(api):
    body = api.get("/api/monitor", params={"symbols": "SOL", "min_oi": 1_000_000}).json()
    row = body["rows"][0]
    venues = {v["exchange_id"]: v for v in row["venues"]}
    assert not venues["gmx-perpetuals-v2-solana"]["liquid"]  # $975K OI in the fixture
    assert venues["pacifica"]["liquid"]
    liquid = [v["funding_apr"] for v in row["venues"] if v["liquid"]]
    assert row["max_funding_spread_apr"] == pytest.approx(max(liquid) - min(liquid))
    assert row["max_funding_spread_apr"] < row["max_funding_spread_apr_all"]


def test_monitor_null_spread_without_two_liquid_venues(api):
    body = api.get("/api/monitor", params={"symbols": "BTC,WIF", "min_oi": 1e12}).json()
    for row in body["rows"]:
        assert row["max_funding_spread_apr"] is None
        assert row["note"] == "need two liquid venues with funding"
        assert row["max_funding_spread_apr_all"] > 0
        assert all(not v["liquid"] for v in row["venues"])


def test_monitor_rejects_negative_thresholds(api):
    assert api.get("/api/monitor", params={"min_oi": -1}).status_code == 422
    assert api.get("/api/monitor", params={"min_vol": -1}).status_code == 422


def test_risk_median_uses_liquid_venues_only(api):
    wif = {**RISK_BODY, "symbol": "WIF", "entry": 0.122, "stop": 0.116, "targets": [0.134]}
    body = api.post("/api/risk", json=wif).json()
    assert body["funding_source"] == "coingecko:median-of-4-liquid-venues"
    monitor = api.get("/api/monitor", params={"symbols": "WIF"}).json()["rows"][0]
    hourly = sorted(v["funding_rate"] / v["funding_interval_h"]
                    for v in monitor["venues"] if v["liquid"])
    assert body["funding_rate"] == pytest.approx((hourly[1] + hourly[2]) / 2)
