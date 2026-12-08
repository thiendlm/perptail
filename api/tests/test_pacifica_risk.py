"""Pacifica venue rules in /api/risk (recorded fixtures, no network)."""

import pytest
from scenarios import RISK_BODY

from perptail.risk import PACIFICA_MAX_LEVERAGE, VENUE_RULES, FundingQuote, RiskRequest, assess

PACIFICA_SOL = {**RISK_BODY, "venue": "pacifica"}
PACIFICA_WIF = {**RISK_BODY, "venue": "pacifica", "symbol": "WIF", "entry": 0.122,
                "stop": 0.116, "targets": [0.134], "leverage": 3}


def test_pacifica_rules_follow_its_docs():
    rules = VENUE_RULES["pacifica"]
    # Max leverage from Pacifica market info; mmr = half the initial margin at max leverage.
    assert rules.leverage_cap("BTC") == 50 and rules.maintenance("BTC") == pytest.approx(0.01)
    assert rules.leverage_cap("SOL") == 20 and rules.maintenance("SOL") == pytest.approx(0.025)
    assert rules.leverage_cap("WIF") == 5 and rules.maintenance("WIF") == pytest.approx(0.1)
    assert rules.leverage_cap("JUP") == 10 and rules.maintenance("JUP") == pytest.approx(0.05)
    assert rules.taker == pytest.approx(0.0004)
    for symbol, lev in PACIFICA_MAX_LEVERAGE.items():
        assert rules.maintenance(symbol) == pytest.approx(1 / (2 * lev))


def test_pacifica_liquidation_matches_its_formula():
    body = assess(RiskRequest(**PACIFICA_SOL), FundingQuote(0.0, "test"))
    # Pacifica docs: liq = (price - side*margin/size) / (1 - side/max_leverage/2)
    entry, lev = 59.3, 10
    assert body["liq_price"] == pytest.approx((entry - entry / lev) / (1 - 1 / 20 / 2))
    assert body["maintenance_margin_ratio"] == pytest.approx(0.025)


def test_pacifica_uses_its_own_funding_when_liquid(api):
    body = api.post("/api/risk", json=PACIFICA_SOL).json()
    assert body["funding_source"] == "coingecko:pacifica"
    venues = api.get("/api/monitor", params={"symbols": "SOL"}).json()["rows"][0]["venues"]
    pacifica = next(v for v in venues if v["exchange_id"] == "pacifica")
    assert pacifica["liquid"]
    assert body["funding_rate"] == pytest.approx(
        pacifica["funding_rate"] / pacifica["funding_interval_h"])
    assert body["fee_r"] == pytest.approx(
        0.0004 * (59.3 + 57.5) * body["size_base"] / body["risk_usd"])


def test_pacifica_thin_market_falls_back_to_liquid_median(api):
    venues = api.get("/api/monitor", params={"symbols": "WIF"}).json()["rows"][0]["venues"]
    assert not next(v for v in venues if v["exchange_id"] == "pacifica")["liquid"]
    body = api.post("/api/risk", json=PACIFICA_WIF).json()
    assert body["funding_source"].startswith("coingecko:median-of-")


def test_pacifica_leverage_cap_blocks(api):
    body = api.post("/api/risk", json={**PACIFICA_WIF, "leverage": 6}).json()
    assert body["blocked"] is True
    assert [c["id"] for c in body["checks"] if c["hard"] and not c["ok"]] == ["leverage"]
