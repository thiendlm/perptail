"""QA fixes: derivatives refinement, funding intervals, liquidation buffer."""

import httpx
import pytest
import scenarios
from fastapi.testclient import TestClient
from fixture_http import NOW_MS, replay_transport
from scenarios import RISK_BODY

from perptail.app import create_app
from perptail.cache import Cache
from perptail.funding_intervals import Interval, IntervalResolver, VenueIntervals
from perptail.monitor import Monitor
from perptail.risk import liq_buffer, liquidation_price, liquidation_price_with_fees

# Trimmed copies of the venues' public responses (shape checked against the live APIs).
BYBIT_LINEAR = {"retCode": 0, "result": {"category": "linear", "nextPageCursor": "", "list": [
    {"symbol": "BTCUSDT", "fundingInterval": 480},
    {"symbol": "SOLUSDT", "fundingInterval": 240},
    {"symbol": "BTCUSDT-25DEC26", "fundingInterval": 0}]}}
BYBIT_INVERSE = {"retCode": 0, "result": {"category": "inverse", "nextPageCursor": "", "list": [
    {"symbol": "BTCUSD", "fundingInterval": 480}]}}
OKX_SOL = {"code": "0", "data": [{"instId": "SOL-USDT-SWAP", "fundingTime": "1796716800000",
                                  "nextFundingTime": "1796731200000",
                                  "prevFundingTime": "1796702400000"}]}


def venue_handler(request: httpx.Request) -> httpx.Response | None:
    if request.url.host == "api.bybit.com":
        category = request.url.params["category"]
        return httpx.Response(200, json=BYBIT_LINEAR if category == "linear" else BYBIT_INVERSE)
    if request.url.host == "www.okx.com":
        if request.url.params["instId"] == "SOL-USDT-SWAP":
            return httpx.Response(200, json=OKX_SOL)
        return httpx.Response(200, json={"code": "0", "data": []})
    return None


def venue_client() -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(venue_handler))


def venue_intervals(client: httpx.Client) -> VenueIntervals:
    return VenueIntervals(cache=Cache(use_disk=False), client=client, sleep=lambda _: None)


def mixed_client() -> httpx.Client:
    """Bybit/OKX fakes in front of the recorded CoinGecko and Binance fixtures."""
    replay = replay_transport()

    def handler(request: httpx.Request) -> httpx.Response:
        return venue_handler(request) or replay.handle_request(request)
    return httpx.Client(transport=httpx.MockTransport(handler))


# 1. A /derivatives row without funding must not erase the per-venue funding.

def test_precise_row_without_funding_keeps_venue_value():
    monitor = Monitor(coingecko=None)  # type: ignore[arg-type]
    ticker = {"symbol": "SOLUSDT", "last": "60", "index": "60.1", "funding_rate": 0.01}
    entry = monitor.venue_entry("bybit", "Bybit", ticker,
                                {"price": "60.2", "funding_rate": None},
                                IntervalResolver(None, {}))
    assert entry["funding_rate"] == pytest.approx(0.0001)
    assert entry["price"] == pytest.approx(60.2)
    assert entry["funding_apr"] == pytest.approx(0.0001 * 3 * 365)


def test_precise_row_with_funding_wins():
    monitor = Monitor(coingecko=None)  # type: ignore[arg-type]
    ticker = {"symbol": "SOLUSDT", "funding_rate": 0.01}
    entry = monitor.venue_entry("bybit", "Bybit", ticker, {"funding_rate": "0.0123"},
                                IntervalResolver(None, {}))
    assert entry["funding_rate"] == pytest.approx(0.000123)


# 2. Funding intervals come from the venue, not a blanket 8h.

def test_bybit_and_okx_intervals_from_venue_apis():
    venues = venue_intervals(venue_client())
    assert venues.bybit_hours() == {"BTCUSDT": 8, "SOLUSDT": 4, "BTCUSD": 8}
    assert venues.okx_hours("SOL-USDT-SWAP") == 4
    assert venues.okx_hours("BTC-USDT-SWAP") is None


def test_resolver_sources_and_fallbacks():
    venues = venue_intervals(venue_client())
    resolver = IntervalResolver(venues, {"JUPUSDT": 4})
    assert resolver.get("bybit", "SOLUSDT") == Interval(4, "venue-api")
    assert resolver.get("okex_swap", "SOL-USDT-SWAP") == Interval(4, "venue-api")
    assert resolver.get("binance_futures", "JUPUSDT") == Interval(4, "venue-api")
    assert resolver.get("binance_futures", "BTCUSDT") == Interval(8, "venue-api")
    assert resolver.get("hyperliquid", "SOL-USD") == Interval(1, "venue-docs")
    assert resolver.get("bybit", "UNKNOWN") == Interval(8, "assumed")
    assert resolver.get("okex_swap", "BTC-USDT-SWAP") == Interval(8, "assumed")
    assert IntervalResolver(None, None).get("binance_futures", "BTCUSDT") == Interval(8, "assumed")


def test_resolver_survives_venue_errors():
    failing = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(404)))
    resolver = IntervalResolver(venue_intervals(failing), {})
    assert resolver.get("bybit", "SOLUSDT").source == "assumed"
    assert resolver.get("okex_swap", "SOL-USDT-SWAP").source == "assumed"


def test_monitor_annualises_4h_venue_as_4h():
    app = create_app(scenarios.services(mixed_client()))
    with scenarios.frozen(NOW_MS):
        body = TestClient(app).get("/api/monitor", params={"symbols": "SOL"}).json()
    sol = {v["exchange_id"]: v for v in body["rows"][0]["venues"]}
    bybit = sol["bybit"]
    assert bybit["funding_interval_h"] == 4 and bybit["funding_interval_source"] == "venue-api"
    assert bybit["funding_apr"] == pytest.approx(bybit["funding_rate"] * 6 * 365)
    if "okex_swap" in sol and sol["okex_swap"]["ticker"] == "SOL-USDT-SWAP":
        assert sol["okex_swap"]["funding_interval_h"] == 4


# 3. Soft check: stop too close to liquidation, or fees liquidate first.

def test_fee_aware_liquidation_is_closer_to_entry():
    plain = liquidation_price("long", 100, 10, 0.03)
    with_fees = liquidation_price_with_fees("long", 100, 10, 0.03, 0.0005)
    assert with_fees == pytest.approx(100 * 0.9005 / 0.9695)
    assert plain < with_fees < 100
    short = liquidation_price_with_fees("short", 100, 10, 0.03, 0.0005)
    assert 100 < short < liquidation_price("short", 100, 10, 0.03)
    assert short == pytest.approx(100 * 1.0995 / 1.0305)
    assert liquidation_price_with_fees("long", 100, 10, 0.03, 0) == pytest.approx(plain)


def test_liq_buffer_share():
    assert liq_buffer("long", 100, 95, 90) == pytest.approx(0.5)
    assert liq_buffer("short", 100, 109, 110) == pytest.approx(0.1)
    assert liq_buffer("long", 100, 89, 90) < 0


def check(body: dict, check_id: str) -> dict:
    return next(c for c in body["checks"] if c["id"] == check_id)


@pytest.mark.parametrize("change,warn", [
    ({}, False),                       # stop keeps ~58 % of the distance
    ({"stop": 55.4}, True),            # ~9 % left: warn
    ({"stop": 56.0, "taker": 0.01}, True),  # 23 % left but fees liquidate at ~56.2
])
def test_stop_liq_buffer_is_a_warning(api, change, warn):
    body = api.post("/api/risk", json={**RISK_BODY, **change}).json()
    buffer = check(body, "stop_liq_buffer")
    assert buffer["hard"] is False and buffer["ok"] is (not warn)
    assert check(body, "stop_before_liquidation")["ok"] is True
    assert body["blocked"] is False
    assert body["liq_price_with_fees"] > body["liq_price"]
