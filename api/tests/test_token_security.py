"""Solana token security and data-source attributions (recorded 2026-12-08, offline)."""

import httpx
import pytest
from scenarios import AUDIT_TEXT, RISK_BODY, RISK_BODY_BTC, RISK_BODY_WIF

from perptail.attribution import attributions, sources_from_detail
from perptail.cache import Cache
from perptail.coingecko import CoinGecko
from perptail.token_security import (
    TokenSecurity,
    is_solana_address,
    normalize,
    security_checks,
    verdict,
)

CG = "Data by CoinGecko API"
GT = "On-chain data provided by GeckoTerminal"
JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"
WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"


def texts(body: dict) -> list[str]:
    return [a["text"] for a in body["attributions"]]


def failed(body: dict) -> dict[str, bool]:
    """Failed check id -> hard?"""
    return {c["id"]: c["hard"] for c in body["checks"] if not c["ok"]}


# --- /api/token-security ------------------------------------------------------------------
def test_jup_security(api):
    body = api.get("/api/token-security", params={"symbol": "JUP"}).json()
    assert body["applicable"] and body["address"] == JUP_MINT
    assert body["resolved_by"] == "coingecko-platforms"
    assert body["coin_id"] == "jupiter-exchange-solana"
    assert body["gt_verified"] is True
    assert body["mint_authority"] is False and body["freeze_authority"] is False
    assert body["is_honeypot"] is None  # GeckoTerminal says "unknown"
    assert body["top_10_holders_share"] == pytest.approx(0.646886)
    assert body["developer_holding_share"] == 0.0
    # Top 10 holders own 64.7 % (> 50 %): one warning. Honeypot unknown on a verified
    # token is only an info note.
    assert failed(body) == {"token_top10_holders": False}
    assert not body["blocked"]
    assert body["verdict"][0].startswith("CAUTION: 1 warning")
    honeypot = next(c for c in body["checks"] if c["id"] == "token_honeypot")
    assert honeypot["ok"] and honeypot.get("info") is True
    assert body["verdict"][-1].startswith("Info: Honeypot status not reported")
    assert texts(body) == [CG, GT]
    assert body["attributions"][1]["url"] == "https://www.geckoterminal.com"


def test_wif_security(api):
    body = api.get("/api/token-security", params={"symbol": "WIF"}).json()
    assert body["address"] == WIF_MINT and body["gt_score"] == pytest.approx(84, abs=1)
    assert body["top_10_holders_share"] == pytest.approx(0.451055)
    assert failed(body) == {}
    assert not body["blocked"]
    assert body["verdict"][0] == "No red flags in GeckoTerminal token info."


def test_by_address_matches_by_symbol(api):
    by_symbol = api.get("/api/token-security", params={"symbol": "WIF"}).json()
    by_address = api.get("/api/token-security", params={"address": WIF_MINT}).json()
    assert by_address["resolved_by"] == "address" and by_address["coin_id"] == "dogwifcoin"
    assert by_address["checks"] == by_symbol["checks"]
    assert texts(by_address) == [GT]


def test_btc_not_applicable(api):
    body = api.get("/api/token-security", params={"symbol": "BTC"}).json()
    assert body["applicable"] is False and body["address"] is None
    assert body["note"].startswith("Not applicable: BTC")
    assert body["checks"] == [{"id": "token_security", "ok": True, "hard": False,
                               "message": body["note"]}]
    assert texts(body) == [CG]


@pytest.mark.parametrize("params", [{}, {"symbol": "JUP", "address": JUP_MINT},
                                    {"address": "not-an-address"}])
def test_token_security_bad_input(api, params):
    assert api.get("/api/token-security", params=params).status_code == 422


# --- rules on hand-made token info (no network) -------------------------------------------
SAFE = {"symbol": "X", "gt_score": 80, "gt_verified": True, "mint_authority": "no",
        "freeze_authority": "no", "is_honeypot": "no", "developer_holding_percentage": "1",
        "holders": {"count": 10, "distribution_percentage": {"top_10": "20"}}}


@pytest.mark.parametrize(("change", "expected"), [
    ({}, {}),
    ({"is_honeypot": "yes"}, {"token_honeypot": True}),
    ({"is_honeypot": True}, {"token_honeypot": True}),
    ({"freeze_authority": "yes", "gt_verified": False}, {"token_freeze_authority": True}),
    ({"freeze_authority": "yes"}, {"token_freeze_authority": False}),  # verified: warning
    ({"mint_authority": "yes"}, {"token_mint_authority": False}),
    ({"gt_score": 49.9}, {"token_gt_score": False}),
    ({"gt_score": 50}, {}),
    ({"holders": {"distribution_percentage": {"top_10": "50.01"}}},
     {"token_top10_holders": False}),
    ({"developer_holding_percentage": "10.5"}, {"token_developer_holding": False}),
    ({"developer_holding_percentage": None}, {"token_developer_holding": False}),
    ({"is_honeypot": "unknown"}, {}),  # verified: info note only
    ({"is_honeypot": "unknown", "gt_verified": False}, {"token_honeypot": False}),
    ({"is_honeypot": None, "gt_verified": None}, {"token_honeypot": False}),
])
def test_security_rules(change, expected):
    checks = security_checks(normalize({**SAFE, **change}))
    assert {c["id"]: c["hard"] for c in checks if not c["ok"]} == expected
    head = verdict(checks)[0]
    assert head.startswith("BLOCK" if any(expected.values()) else
                           "CAUTION" if expected else "No red flags")


def test_address_check():
    assert is_solana_address(JUP_MINT)
    assert not is_solana_address("../../etc/passwd")
    assert not is_solana_address("0x" + "a" * 40)


def test_unknown_symbol_uses_onchain_search():
    """CoinGecko /search has no coin: fall back to the Solana pool search (synthetic data)."""
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/search"):
            return httpx.Response(200, json={"coins": []})
        assert request.url.path.endswith("/onchain/search/pools")
        token = {"id": "solana_Mint1111111111111111111111111111111111", "type": "token",
                 "attributes": {"address": "Mint1111111111111111111111111111111111",
                                "symbol": "$ZZZ"}}
        pool = {"relationships": {"base_token": {"data": {"id": token["id"]}}}}
        return httpx.Response(200, json={"data": [pool], "included": [token]})
    cg = CoinGecko(api_key="test", plan="pro", cache=Cache(use_disk=False),
                   client=httpx.Client(transport=httpx.MockTransport(handler)))
    mint = TokenSecurity(cg).resolve("zzz")
    assert mint.address == "Mint1111111111111111111111111111111111"
    assert mint.resolved_by == "onchain-search" and "copycat" in mint.note


# --- /api/risk token checks ---------------------------------------------------------------
def test_risk_adds_token_checks_for_solana_tokens(api):
    body = api.post("/api/risk", json=RISK_BODY_WIF).json()
    ids = [c["id"] for c in body["checks"]]
    assert {"token_honeypot", "token_freeze_authority", "token_mint_authority",
            "token_gt_score", "token_top10_holders", "token_developer_holding"} <= set(ids)
    assert body["token_security"]["address"] == WIF_MINT
    assert texts(body) == [CG, GT]


def test_risk_sol_uses_wrapped_sol(api):
    body = api.post("/api/risk", json=RISK_BODY).json()
    assert body["token_security"]["resolved_by"] == "wrapped-sol"
    assert body["token_security"]["freeze_authority"] is False


def test_risk_major_without_mint_is_not_applicable(api):
    body = api.post("/api/risk", json=RISK_BODY_BTC).json()
    token = [c for c in body["checks"] if c["id"].startswith("token_")]
    assert len(token) == 1 and token[0]["ok"] and "Not applicable" in token[0]["message"]
    assert texts(body) == [CG]


def test_risk_honeypot_blocks(api, monkeypatch, services):
    real = services.coingecko.solana_token_info

    def honeypot(address):
        return {**real(address), "is_honeypot": "yes"}
    monkeypatch.setattr(services.coingecko, "solana_token_info", honeypot)
    body = api.post("/api/risk", json=RISK_BODY_WIF).json()
    assert body["blocked"] and failed(body)["token_honeypot"] is True


def test_risk_token_info_down_is_a_warning(api, monkeypatch, services):
    from perptail.http import UpstreamError

    def down(address):
        raise UpstreamError("coingecko /onchain/...: HTTP 503")
    monkeypatch.setattr(services.coingecko, "solana_token_info", down)
    body = api.post("/api/risk", json=RISK_BODY_WIF).json()
    assert failed(body).get("token_security") is False


# --- attributions everywhere ---------------------------------------------------------------
def test_attribution_sources():
    assert sources_from_detail("coingecko-onchain:solana:pool") == {"coingecko", "geckoterminal"}
    assert sources_from_detail("1m:binance-usdm:BTCUSDT") == {"binance"}
    assert sources_from_detail("coingecko-ohlc:bitcoin") == {"coingecko"}
    labels = attributions({"binance"})
    assert len(labels) == 1 and "Binance" in labels[0]["text"]
    assert "CoinGecko API" not in labels[0]["text"].replace("not CoinGecko", "")


def test_audit_labels_binance_and_geckoterminal(api):
    body = api.post("/api/audit", json={"text": AUDIT_TEXT}).json()
    sources = [a["source"] for a in body["attributions"]]
    # SOL candles: GeckoTerminal pool; BTC 1m candles and funding: Binance.
    assert sources == ["coingecko", "geckoterminal", "binance"]
    assert body["attribution"] == body["attributions"][0]


def test_monitor_and_analyze_attributions(api):
    monitor = api.get("/api/monitor", params={"symbols": "BTC,ETH,SOL"}).json()
    assert texts(monitor)[0] == CG and GT not in texts(monitor)
    analyze = api.get("/api/analyze", params={"symbol": "SOL", "tf": "15m",
                                              "lookback_days": 2}).json()
    assert texts(analyze)[:2] == [CG, GT]
