"""Stale-setup guard: the entry must be near the live (CoinGecko) price (fixtures, no network)."""

import pytest
from scenarios import RISK_BODY, RISK_BODY_BTC

from perptail.risk import FundingQuote, RiskRequest, assess, entry_tolerance


def failed_hard(body):
    return [c["id"] for c in body["checks"] if c["hard"] and not c["ok"]]


def test_tolerance_is_one_percent_or_half_the_stop_distance():
    assert entry_tolerance(100, 100, 99.5) == pytest.approx(1.0)   # 1 % wins
    assert entry_tolerance(100, 100, 90) == pytest.approx(5.0)     # half of 10 wins


def test_current_setup_passes_and_reports_the_live_price(api):
    body = api.post("/api/risk", json={**RISK_BODY, "venue": "pacifica"}).json()
    check = next(c for c in body["checks"] if c["id"] == "entry_near_market")
    assert check["ok"] and check["hard"]
    assert body["market_price"] == pytest.approx(59.31)  # CoinGecko pacifica ticker (liquid)
    assert body["market_price_source"] == "coingecko:pacifica"
    assert body["blocked"] is False


def test_drift_uses_the_liquid_median_price(api):
    body = api.post("/api/risk", json=RISK_BODY).json()
    assert body["market_price_source"].startswith("coingecko:median-of-")


def test_owner_case_stale_btc_short_is_blocked(api):
    """Audit sample: BTC short entry 60,007.3 / SL 61,500 while BTC trades near 46,8xx."""
    stale = {**RISK_BODY_BTC, "venue": "pacifica", "entry": 60007.3, "stop": 61500,
             "targets": [59000, 57000, 55000]}
    body = api.post("/api/risk", json=stale).json()
    assert body["blocked"] is True
    assert failed_hard(body) == ["entry_near_market"]
    check = next(c for c in body["checks"] if c["id"] == "entry_near_market")
    assert check["message"].startswith("Setup is stale: entry 60007.3 vs market 468")
    assert check["message"].endswith("update entry.")


def test_btc_at_market_passes(api):
    body = api.post("/api/risk", json={**RISK_BODY_BTC, "venue": "pacifica"}).json()
    assert "entry_near_market" not in failed_hard(body)


def test_no_live_price_blocks():
    request = RiskRequest(**RISK_BODY)
    body = assess(request, FundingQuote(0.0, "test"))
    check = next(c for c in body["checks"] if c["id"] == "entry_near_market")
    assert not check["ok"] and body["blocked"] is True


def test_just_inside_and_outside_tolerance():
    request = RiskRequest(**{**RISK_BODY, "entry": 59.3, "stop": 57.5})
    tol = entry_tolerance(60.0, 59.3, 57.5)  # max(0.6, 0.9) = 0.9
    inside = assess(request, FundingQuote(0.0, "t", 59.3 + tol - 1e-6, "test"))
    outside = assess(request, FundingQuote(0.0, "t", 59.3 + tol + 0.01, "test"))
    assert "entry_near_market" not in failed_hard(inside)
    assert "entry_near_market" in failed_hard(outside)
