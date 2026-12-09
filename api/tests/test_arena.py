"""Agent Arena: strategies, simulator parity, backtest, forward cycle, routes (all offline)."""

import json
from dataclasses import replace
from pathlib import Path

import pytest
from arena_fakes import DAY, MINUTE, T0, FakeBinance, Market, make_data, minute_candles
from fastapi.testclient import TestClient

from perptail.app import create_app
from perptail.arena import ledger
from perptail.arena.backtest import run_backtest
from perptail.arena.proof import canonical_json, js_number, payload_hash, sha256_hex
from perptail.arena.runner import Runner, candidate_from_row
from perptail.arena.service import ArenaService
from perptail.arena.sim import run_candidate, summary
from perptail.arena.store import Store
from perptail.arena.strategies import (
    AGENT_BY_SLUG,
    AGENTS,
    SIM_CONFLUENCE,
    SymbolData,
    generate,
)
from perptail.confluence.simulate import Plan
from perptail.confluence.simulate import simulate as confluence_simulate
from perptail.engine import Setup
from perptail.engine import simulate as engine_simulate
from perptail.models import resample, to_iso, to_ms
from perptail.stats import summarise

DAYS = 46
FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def series():
    return {"BTC": minute_candles(1, DAYS * 1440),
            "JUP": minute_candles(2, DAYS * 1440, price=0.5)}


@pytest.fixture
def market(series):
    return Market(series, T0 + DAYS * DAY)


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "arena.db")


def symbol_data(series, symbol="BTC", funding=None, longtail=False) -> SymbolData:
    c15 = resample(series[symbol], "15m")
    return SymbolData(symbol, c15, funding or [], longtail)


# --- Proof-of-Check: canonical JSON shared with the web ------------------------------------
def test_proof_vector_matches_the_web_implementation():
    vector = json.loads((FIXTURES / "proof_vector.json").read_text())
    text = canonical_json(vector["payload"])
    assert text == vector["canonical"]  # same bytes as canonicalizeJson() in proofOfCheck.ts
    assert sha256_hex(text) == vector["sha256"]
    assert payload_hash(vector["payload"]) == (vector["canonical"], vector["sha256"])


@pytest.mark.parametrize("value,text", [
    (1.0, "1"), (0.1, "0.1"), (5e-7, "5e-7"), (5e-5, "0.00005"), (1.5e21, "1.5e+21"),
    (123456789.125, "123456789.125"), (-0.0, "0"), (float("nan"), "null"), (-2.5, "-2.5"),
    (1e21, "1e+21"), (100.0, "100"), (0.000001, "0.000001"), (1.234e-7, "1.234e-7"),
])
def test_js_number_formats_like_javascript(value, text):
    assert js_number(value) == text


# --- layer 1: strategies --------------------------------------------------------------------
def test_agents_are_the_five_in_the_spec():
    assert [(a.slug, a.simulator, a.guardrail_enabled) for a in AGENTS] == [
        ("confluence-raw", "confluence", False), ("confluence-guarded", "confluence", True),
        ("limit-pullback-raw", "engine", False), ("limit-pullback-regime", "engine", True),
        ("funding-longtail", "confluence", True)]


@pytest.mark.parametrize("slug", [a.slug for a in AGENTS])
def test_candidates_are_valid_and_never_look_ahead(series, slug):
    spec = AGENT_BY_SLUG[slug]
    funding = [(T0, 0.001)] if slug == "funding-longtail" else []
    data = symbol_data(series, funding=funding, longtail=True)
    full = generate(spec, data)
    assert len({(c.side, c.signal_time_ms) for c in full}) == len(full)
    for c in full:
        sign = 1 if c.side == "long" else -1
        assert sign * (c.entry - c.stop) > 0
        assert all(sign * (t - c.entry) > 0 for t in c.targets)
        assert list(c.targets) == sorted(c.targets, reverse=c.side == "short")
        if c.entry_edges:  # limit zone: both edges on the trend side of the stop
            assert all(sign * (e - c.stop) > 0 for e in c.entry_edges)
    if slug != "funding-longtail":
        assert full, "synthetic data should produce setups"
    # a prefix of the history gives the same setups up to its end: nothing uses the future
    cut = len(data.candles) // 2
    cut_time = data.candles[cut].open_time_ms
    part = generate(spec, SymbolData(data.symbol, data.candles[:cut], data.funding_8h,
                                     data.longtail_ok))
    assert [c for c in full if c.signal_time_ms <= cut_time] == part


def test_funding_agent_fires_both_ways_with_extreme_funding(series):
    for rate, side in ((0.002, "short"), (-0.002, "long")):
        data = symbol_data(series, funding=[(T0, rate)])
        found = generate(AGENT_BY_SLUG["funding-longtail"], data)
        assert any(c.kind == "funding_contrarian" and c.side == side for c in found)
    quiet = generate(AGENT_BY_SLUG["funding-longtail"], symbol_data(series, funding=[(T0, 0.0)]))
    assert not [c for c in quiet if c.kind == "funding_contrarian"]


def test_breakout_only_for_tokens_that_pass_security(series):
    spec = AGENT_BY_SLUG["funding-longtail"]
    spiky = [replace(c, volume=c.volume * 8 if i % 7 == 0 else c.volume)
             for i, c in enumerate(symbol_data(series, "JUP").candles)]
    ok = generate(spec, SymbolData("JUP", spiky, [], True))
    blocked = generate(spec, SymbolData("JUP", spiky, [], False))
    assert any(c.kind == "gt_breakout" for c in ok)
    assert not any(c.kind == "gt_breakout" for c in blocked)


def test_regime_agent_holds_what_the_raw_agent_trades(series):
    data = symbol_data(series)
    raw = generate(AGENT_BY_SLUG["limit-pullback-raw"], data)
    regime = generate(AGENT_BY_SLUG["limit-pullback-regime"], data)
    assert [(c.side, c.signal_time_ms) for c in raw] == [(c.side, c.signal_time_ms) for c in regime]
    assert any(c.hold_reason for c in regime)
    assert any(c.hold_reason is None for c in regime)


# --- simulation parity ----------------------------------------------------------------------
def test_simulation_goes_through_the_real_engines(series):
    minutes = series["BTC"]
    data = symbol_data(series)
    funding = FakeBinance().funding_history("BTC", T0, T0 + DAYS * DAY)
    conf = next(c for c in generate(AGENT_BY_SLUG["confluence-raw"], data)
                if c.signal_time_ms > T0 + 40 * DAY)
    got = run_candidate(conf, SIM_CONFLUENCE, minutes, funding, end_ms=T0 + DAYS * DAY)
    want = confluence_simulate(Plan(conf.side.upper(), conf.entry, conf.stop, *conf.targets),
                               minutes, conf.signal_time_ms, funding=funding)
    assert got.net_r == pytest.approx(want.net_r)
    assert got.fees_r == pytest.approx(want.fees_r) and got.funding_r == pytest.approx(
        want.funding_r)
    lim = next(c for c in generate(AGENT_BY_SLUG["limit-pullback-raw"], data)
               if c.signal_time_ms > T0 + 40 * DAY)
    got = run_candidate(lim, "engine", minutes, funding, end_ms=T0 + DAYS * DAY)
    setup = Setup(0, "BTC", lim.side.upper(), lim.signal_time_ms - 1, list(lim.entry_edges),
                  lim.stop, list(lim.targets), False, lim.tp_split)
    result = engine_simulate(setup, [m for m in minutes if m.open_time_ms >= lim.signal_time_ms],
                             funding, end=T0 + DAYS * DAY)
    assert got.net_r == result.net_r


# --- backtest -------------------------------------------------------------------------------
def test_backtest_stores_trades_equity_and_honest_stats(store, market):
    reports = run_backtest(store, make_data(market), days=5, symbols=["BTC", "JUP"],
                           now=market.now_ms)
    assert [r.spec.slug for r in reports] == [a.slug for a in AGENTS]
    rows = store.signals("backtest")
    assert rows and all(r["mode"] == "backtest" and r["ai_decision"] == "BYPASSED" for r in rows)
    for r in (r for r in rows if r["status"] != "HOLD"):
        assert r["canonical_payload_json"] and r["proof_hash"] == sha256_hex(
            r["canonical_payload_json"])
        assert r["solana_tx_sig"] is None
    closed = [r for r in rows if r["status"] in {"CLOSED_TP", "CLOSED_SL"}]
    assert closed and all(r["realized_r"] is not None for r in closed)
    assert all((r["status"] == "CLOSED_TP") == (r["realized_r"] > 0) for r in closed)
    # stats are perptail.stats.summarise over the same trades
    for report in reports:
        mine = [r["realized_r"] for r in closed if r["agent_slug"] == report.spec.slug]
        assert summary(report.trades)["real_r_total"] == pytest.approx(sum(mine))
        assert summary(report.trades)["closed"] == len(mine)
    # equity: starts at 10k, ends at 10k + sum of pnl
    for agent in store.agents():
        pts = store.equity("backtest", agent["id"])
        pnl = sum(r["realized_pnl_usd"] for r in closed if r["agent_slug"] == agent["slug"])
        assert pts[0]["equity_usd"] == 10_000 and pts[-1]["equity_usd"] == pytest.approx(
            10_000 + pnl)
    # no two open trades on one (agent, symbol, side): trades of a key never overlap
    for agent in AGENTS:
        for key in {(r["symbol"], r["side"]) for r in rows if r["agent_slug"] == agent.slug}:
            seq = sorted((r for r in rows if r["agent_slug"] == agent.slug
                          and (r["symbol"], r["side"]) == key and r["status"].startswith("CLOSED")),
                         key=lambda r: r["opened_at"])
            for a, b in zip(seq, seq[1:], strict=False):
                assert a["closed_at"] <= b["opened_at"]


def test_backtest_rerun_replaces_rows(store, market):
    run_backtest(store, make_data(market), days=3, symbols=["BTC"], now=market.now_ms)
    first = store.signals("backtest")
    run_backtest(store, make_data(market), days=3, symbols=["BTC"], now=market.now_ms)
    again = store.signals("backtest")
    assert [(r["agent_slug"], r["signal_time"], r["status"]) for r in first] == [
        (r["agent_slug"], r["signal_time"], r["status"]) for r in again]


def test_guardrail_blocks_guarded_agents_and_only_flags_raw_ones(store, market):
    # funding so high that holding 24h costs far more than 0.25R: funding_drag fails
    data = make_data(market, rate=0.05)
    reports = run_backtest(store, data, days=5, symbols=["BTC"], now=market.now_ms)
    rows = store.signals("backtest")
    guarded = [r for r in rows if r["agent_slug"] == "confluence-guarded"]
    raw = [r for r in rows if r["agent_slug"] == "confluence-raw"]
    longs, shorts = ([r for r in guarded if r["side"] == side] for side in ("long", "short"))
    assert longs and shorts  # positive funding: longs pay (blocked), shorts receive (pass)
    assert all(r["status"] == "BLOCKED" and r["guardrail_passed"] == 0
               and r["estimated_risk_saved_pct"] == 1.0 and r["realized_r"] is None
               for r in longs)  # blocked setups never enter equity
    assert all(r["status"] != "BLOCKED" and r["guardrail_passed"] == 1 for r in shorts)
    flagged = [r for r in raw if r["side"] == "long"]
    assert flagged and all(r["guardrail_passed"] == 0 and r["status"] != "BLOCKED"
                           and r["meta"]["unfiltered"] for r in flagged)
    assert all(any(x["check_id"] == "funding_drag" for x in r["guardrail_reasons"])
               for r in flagged)
    report = next(r for r in reports if r.spec.slug == "confluence-guarded")
    assert report.blocked == len(longs) and len(report.trades) == len(shorts)


# --- forward daemon -------------------------------------------------------------------------
def fresh_candidate(series, slug="confluence-raw"):
    data = symbol_data(series)
    return [c for c in generate(AGENT_BY_SLUG[slug], data) if c.signal_time_ms > T0 + 40 * DAY][2]


def make_runner(store, market, series, cand, **kw):
    market.now_ms = cand.signal_time_ms + 2 * MINUTE
    sent = []

    def proof(payload):
        sent.append(payload)
        return kw.get("sig", "5igTest")
    runner = Runner(store, lambda: make_data(market), universe=["BTC"],
                    evaluate=kw.get("evaluate", lambda s, c, snap: {
                        "decision": "APPROVE", "rationale": "ok", "model": None}),
                    send_proof=kw.get("send_proof", proof), clock=lambda: market.now_ms)
    return runner, sent


def test_forward_cycle_opens_a_trade_with_proof_and_is_idempotent(store, market, series):
    cand = fresh_candidate(series)
    runner, sent = make_runner(store, market, series, cand)
    result = runner.run_cycle()
    assert result["status"] == "ok", result["errors"]
    rows = store.signals("forward", agent_slug="confluence-raw")
    row = next(r for r in rows if r["signal_time"] == to_iso(cand.signal_time_ms))
    assert row["status"] == "OPEN" and row["side"] == cand.side
    assert row["ai_decision"] == "BYPASSED"  # control agent: no AI gate
    assert row["proof_hash"] == sha256_hex(row["canonical_payload_json"])
    assert row["solana_tx_sig"] == "5igTest"
    assert any(canonical_json(p) == row["canonical_payload_json"] for p in sent)
    sources = row["coingecko_sources"]
    assert {"endpoint", "fetched_at_utc", "metrics"} <= set(sources[0])
    assert any("funding_rate" in s["metrics"] for s in sources)  # the numbers cited
    before = len(store.signals("forward"))
    runner.run_cycle()  # same bar again: nothing new, no duplicate OPEN
    assert len(store.signals("forward")) == before
    open_keys = [(r["agent_slug"], r["symbol"], r["side"]) for r in store.signals(
        "forward", status="OPEN")]
    assert len(open_keys) == len(set(open_keys))


def test_open_trade_settles_on_one_minute_candles(store, market, series):
    cand = fresh_candidate(series)
    runner, _ = make_runner(store, market, series, cand)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="confluence-raw")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    market.now_ms = cand.signal_time_ms + 2 * DAY  # long enough for the 24h time stop
    runner.clock = lambda: market.now_ms
    runner.run_cycle()
    done = store.get_signal(row["id"])
    assert done["status"] in {"CLOSED_TP", "CLOSED_SL"} and done["closed_at"]
    funding = FakeBinance().funding_history("BTC", cand.signal_time_ms, market.now_ms)
    minutes = [m for m in series["BTC"] if m.open_time_ms + MINUTE <= market.now_ms]
    want = run_candidate(candidate_from_row(row), SIM_CONFLUENCE, minutes, funding,
                         end_ms=market.now_ms)
    assert done["realized_r"] == pytest.approx(want.net_r)
    assert done["realized_pnl_usd"] == pytest.approx(want.net_r * 100)
    assert store.equity("forward", row["agent_id"])[-1]["equity_usd"] == pytest.approx(
        10_000 + want.net_r * 100)


def test_ai_reject_blocks_guarded_agent_but_not_the_control(store, market, series):
    cand = fresh_candidate(series, "confluence-guarded")
    reject = {"decision": "REJECT", "rationale": "Funding looks stretched",
              "model": "gemini-2.5-flash"}
    runner, _ = make_runner(store, market, series, cand, evaluate=lambda *a: reject)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="confluence-guarded")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    assert row["status"] == "BLOCKED" and row["meta"]["blocked_by"] == "ai"
    assert row["meta"]["ai_model"] == "gemini-2.5-flash"
    assert json.loads(row["canonical_payload_json"])["arena"]["ai_model"] == "gemini-2.5-flash"
    feed = ArenaService(store).feed("forward", "confluence-guarded", None, 20)
    feed_item = next(s for s in feed["signals"] if s["id"] == row["id"])
    assert feed_item["ai_model"] == "gemini-2.5-flash"
    assert row["meta"]["ai_fallback"] is False and feed_item["ai_fallback"] is False
    assert feed_item["ai_decision"] == "REJECT"
    assert feed_item["ai_rationale"] == "Funding looks stretched"
    assert row["estimated_risk_saved_pct"] == 0.0  # only the hard guardrail claims saved risk
    assert any(x["check_id"] == "ai_gate" for x in row["guardrail_reasons"])
    raw = [r for r in store.signals("forward", agent_slug="confluence-raw")]
    assert all(r["status"] != "BLOCKED" for r in raw)


def test_reduce_size_halves_the_risk(store, market, series):
    cand = fresh_candidate(series, "confluence-guarded")
    half = {"decision": "REDUCE_SIZE", "rationale": "half size", "model": None}
    runner, _ = make_runner(store, market, series, cand, evaluate=lambda *a: half)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="confluence-guarded")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    assert row["status"] == "OPEN" and row["risk_pct"] == pytest.approx(0.005)
    assert row["position_size_usd"] > 0


def test_daemon_survives_failures_everywhere(store, market, series):
    cand = fresh_candidate(series)

    def boom(*_a, **_k):
        raise RuntimeError("RPC down")
    runner, _ = make_runner(store, market, series, cand, evaluate=boom, send_proof=boom)
    runner.make_data = lambda: make_data(market, fail=True)  # CoinGecko 429 on the monitor
    result = runner.run_cycle()
    assert result["status"] == "partial_error"
    assert any("429" in e for e in result["errors"])
    rows = store.signals("forward")
    assert rows  # setups were still decided (funding unavailable: guardrail agents block)
    guarded = [r for r in rows if r["agent_slug"] == "confluence-guarded"]
    assert all(r["status"] == "BLOCKED" for r in guarded)  # cannot prove funding is safe
    assert store.runs("forward")[-1]["status"] == "partial_error"
    traded = [r for r in rows if r["status"] != "HOLD"]
    assert all(r["meta"]["proof_attempts"] == 1 and r["solana_tx_sig"] is None for r in traded)
    runner.run_cycle()  # the next cycle retries the missing proofs once more
    assert all(r["meta"]["proof_attempts"] == 2 for r in store.signals("forward")
               if r["status"] != "HOLD" and r["id"] in {t["id"] for t in traded})


def test_hold_signals_are_stored_not_traded(store, market, series):
    data = symbol_data(series)
    held = [c for c in generate(AGENT_BY_SLUG["limit-pullback-regime"], data)
            if c.hold_reason and c.signal_time_ms > T0 + 40 * DAY][0]
    runner, _ = make_runner(store, market, series, held)
    runner.run_cycle()
    rows = store.signals("forward", agent_slug="limit-pullback-regime", status="HOLD")
    assert rows and rows[0]["realized_r"] is None and rows[0]["proof_hash"] is None


# --- routes ---------------------------------------------------------------------------------
@pytest.fixture
def api(store, market, series):
    import httpx
    import scenarios
    from fixture_http import replay_transport

    services = scenarios.services(httpx.Client(transport=replay_transport()))
    services.arena = ArenaService(store)
    run_backtest(store, make_data(market), days=5, symbols=["BTC", "JUP"], now=market.now_ms)
    cand = fresh_candidate(series)
    runner, _ = make_runner(store, market, series, cand)
    runner.run_cycle()
    return TestClient(create_app(services))


def test_overview_labels_sample_sizes_and_attributes_sources(api):
    for mode in ("forward", "backtest"):
        body = api.get("/api/arena/overview", params={"mode": mode}).json()
        assert body["mode"] == mode and body["active_agents"] == 5
        assert [a["slug"] for a in body["leaderboard"]] == [a.slug for a in AGENTS]
        assert body["attributions"][0]["source"] == "coingecko"
        for agent in body["leaderboard"]:
            assert agent["n_trades"] == agent["trades_count"]
            assert agent["small_sample"] == (agent["n_trades"] < 30)
            assert agent["pnl_pct"] == pytest.approx((agent["equity_usd"] - 10_000) / 100)
    forward = api.get("/api/arena/overview").json()
    assert forward["live_since_utc"] and forward["total_signals"] >= 1
    assert api.get("/api/arena/overview", params={"mode": "nope"}).status_code == 422


def test_leaderboard_numbers_equal_perptail_stats(api, store):
    body = api.get("/api/arena/overview", params={"mode": "backtest"}).json()
    for agent in body["leaderboard"]:
        rows = [r for r in store.signals("backtest", agent_slug=agent["slug"])
                if r["status"].startswith("CLOSED")]
        from perptail.arena.service import _stat
        stats = summarise([_stat(r) for r in store.signals("backtest", agent_slug=agent["slug"])
                           if r["status"] in {"OPEN", "CLOSED_TP", "CLOSED_SL"}])
        assert agent["net_r"] == pytest.approx(stats["real_r_total"])
        assert agent["max_drawdown_r"] == pytest.approx(stats["max_drawdown_r"])
        assert agent["win_rate_net"] == pytest.approx(stats["win_rate_net"])
        assert agent["trades_count"] == len(rows)


def test_equity_curves_and_feed(api):
    curves = api.get("/api/arena/equity-curves", params={"mode": "backtest"}).json()
    assert [s["slug"] for s in curves["series"]] == [a.slug for a in AGENTS]
    raw = next(s for s in curves["series"] if s["slug"] == "confluence-raw")
    assert raw["guardrail_enabled"] is False and raw["points"][0]["equity_usd"] == 10_000
    feed = api.get("/api/arena/feed", params={"mode": "forward", "limit": 5}).json()
    item = feed["signals"][0]
    for key in ("coingecko_sources", "guardrail_reasons", "ai_decision", "ai_rationale",
                "ai_model", "proof_hash", "solana_tx_sig", "canonical_payload_json",
                "can_send_to_trade"):
        assert key in item
    assert item["proof_hash"] == sha256_hex(item["canonical_payload_json"])
    assert item["solscan_url"] == f"https://solscan.io/tx/{item['solana_tx_sig']}?cluster=devnet"
    only = api.get("/api/arena/feed", params={"agent": "confluence-raw", "mode": "backtest",
                                              "status": "CLOSED_TP"}).json()
    assert only["signals"] and all(s["agent_slug"] == "confluence-raw"
                                   and s["status"] == "CLOSED_TP" for s in only["signals"])
    assert api.get("/api/arena/feed", params={"agent": "nobody"}).status_code == 404
    assert api.get("/api/arena/feed", params={"status": "nope"}).status_code == 422
    assert api.get("/api/arena/feed", params={"limit": 0}).status_code == 422


def test_agent_detail_compares_backtest_and_forward(api):
    body = api.get("/api/arena/agents/limit-pullback-regime").json()
    assert set(body["kpis"]) == {"forward", "backtest"}
    assert body["simulator"] == "engine" and body["guardrail_enabled"] is True
    assert body["kpis"]["backtest"]["n_trades"] >= 0 and "sample_note" in body["kpis"]["backtest"]
    assert body["attributions"]
    assert api.get("/api/arena/agents/ghost").status_code == 404


def test_trade_payload_only_for_open_guardrail_passed_live_signals(api, store):
    live = next(r for r in store.signals("forward") if r["status"] == "OPEN"
                and r["guardrail_passed"])
    body = api.get(f"/api/arena/signals/{live['id']}/trade-payload").json()
    assert body["risk_request"]["venue"] == "pacifica" and body["symbol"] == live["symbol"]
    assert body["risk_request"]["stop"] == live["stop_loss"] and body["attributions"]
    old = store.signals("backtest", limit=1)[0]
    assert api.get(f"/api/arena/signals/{old['id']}/trade-payload").status_code == 409
    assert api.get("/api/arena/signals/999999/trade-payload").status_code == 404
    blocked = next(r for r in store.signals("backtest") if r["status"] != "OPEN")
    assert api.get(f"/api/arena/signals/{blocked['id']}/trade-payload").status_code == 409


def test_ledger_equity_points_are_cumulative_r():
    pts = ledger.equity_points([("2026-01-01T00:00:00Z", 150.0), ("2026-01-02T00:00:00Z", -250.0)],
                               "2026-01-01T00:00:00Z")
    assert [p["cumulative_r"] for p in pts] == [0, 1.5, -1.0]
    assert [p["drawdown_r"] for p in pts] == [0, 0, 2.5]
    assert pts[-1]["equity_usd"] == 9_900


def test_blocked_headline_is_the_counterfactual():
    from perptail.arena.service import blocked_sentence
    assert blocked_sentence(33, 1.08, 31) == (
        "The guardrail blocked 33 setups; taken, they would have made +1.08R (simulated for 31).")
    assert "would have lost -2.00R" in blocked_sentence(1, -2.0, 1)
    assert "unknown" in blocked_sentence(2, None, 0)
    assert blocked_sentence(0, None, 0) == "The guardrail has not blocked any setup yet."


def test_overview_exposes_counterfactual_and_risk_at_stake(api):
    body = api.get("/api/arena/overview", params={"mode": "backtest"}).json()
    assert body["risk_at_stake_pct"] == body["estimated_risk_saved_pct"]
    assert body["blocked_summary"].startswith("The guardrail")
    assert "blocked_counterfactual_n" in body and "risk_at_stake_basis" in body


# --- forward settlement of limit entries -----------------------------------------------------
def pullback_cycle(store, market, series, lag_minutes=0):
    """Open one limit-pullback trade and return (runner, stored row, candidate)."""
    cand = fresh_candidate(series, "limit-pullback-raw")
    runner, _ = make_runner(store, market, series, cand)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="limit-pullback-raw")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    return runner, row, cand


def test_pending_limit_stays_open_even_when_newest_minutes_are_missing(store, market, series):
    runner, row, cand = pullback_cycle(store, market, series)
    assert row["status"] == "OPEN"
    # the feed lags: the market clock moved 12 minutes but the newest candles are not there yet
    market.now_ms = cand.signal_time_ms + 12 * MINUTE
    lagging = Market({"BTC": [c for c in series["BTC"]
                              if c.open_time_ms < cand.signal_time_ms + 5 * MINUTE]},
                     market.now_ms)
    runner.make_data = lambda: make_data(lagging)
    runner.clock = lambda: lagging.now_ms
    runner.run_cycle()
    again = store.get_signal(row["id"])
    assert again["status"] == "OPEN" and again["closed_at"] is None


def test_unfilled_limit_expires_after_three_days_with_closed_at(store, market, series):
    cand = next(c for c in generate(AGENT_BY_SLUG["limit-pullback-raw"], symbol_data(series))
                if c.signal_time_ms > T0 + 40 * DAY)
    # a limit far from any price the market will reach: it can never fill
    far = {"long": cand.entry * 0.5, "short": cand.entry * 1.5}[cand.side]
    unfillable = replace(cand, entry_edges=(far, far * 1.0001), stop=far * (
        0.9 if cand.side == "long" else 1.1), targets=tuple(
        far * (1.2 if cand.side == "long" else 0.8) for _ in range(3)))
    from perptail.engine import Setup  # noqa: F401  (documents which engine decides)
    minutes = [m for m in series["BTC"] if m.open_time_ms + MINUTE <= T0 + DAYS * DAY]
    trade = run_candidate(unfillable, "engine", minutes, [], end_ms=T0 + DAYS * DAY)
    assert trade.state == "expired"
    fields = ledger.settlement_fields(trade, unfillable.signal_time_ms, 0.01)
    assert fields["status"] == "EXPIRED"
    assert fields["closed_at"] == to_iso(unfillable.signal_time_ms + 3 * DAY)
    day_one = unfillable.signal_time_ms + DAY
    still = run_candidate(unfillable, "engine", [m for m in minutes if m.open_time_ms < day_one],
                          [], end_ms=day_one)
    assert still.state == "open" and not still.filled  # pending, not expired, before 3 days


def test_closed_rows_always_have_closed_at(store, market, series):
    run_backtest(store, make_data(market), days=5, symbols=["BTC", "JUP"], now=market.now_ms)
    for row in store.signals("backtest"):
        if row["status"] in {"CLOSED_TP", "CLOSED_SL", "EXPIRED"}:
            assert row["closed_at"], row["id"]


def test_repair_reopens_wrongly_expired_rows_dry_run_first(store, market, series):
    from perptail.arena.repair import repair
    runner, row, _ = pullback_cycle(store, market, series)
    store.update_signal(row["id"], status="EXPIRED", meta_json={
        **row["meta"], "close_reason": "missing_candles", "unsettled": "x"})
    assert any("would reopen" in line for line in repair(store))
    assert store.get_signal(row["id"])["status"] == "EXPIRED"  # dry run wrote nothing
    assert any(line.startswith("reopen") for line in repair(store, apply=True))
    fixed = store.get_signal(row["id"])
    assert fixed["status"] == "OPEN" and "repaired" in fixed["meta"]
    assert repair(store) == ["nothing to repair"]
    market.now_ms += 2 * DAY
    runner.clock = lambda: market.now_ms
    runner.run_cycle()  # the daemon settles it properly afterwards
    assert store.get_signal(row["id"])["status"] != "EXPIRED" or store.get_signal(
        row["id"])["closed_at"]


def test_deterministic_rationale_is_labelled_ai_fallback(store, market, series):
    cand = fresh_candidate(series, "confluence-guarded")
    fallback = {"decision": "APPROVE", "rationale": "Approved SOL from snapshot metrics",
                "model": None, "fallback": True}
    runner, _ = make_runner(store, market, series, cand, evaluate=lambda *a: fallback)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="confluence-guarded")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    assert row["meta"]["ai_fallback"] is True and row["meta"]["ai_model"] is None
    feed = ArenaService(store).feed("forward", "confluence-guarded", None, 20)
    item = next(s for s in feed["signals"] if s["id"] == row["id"])
    assert item["ai_fallback"] is True and item["ai_model"] is None


def test_legacy_rows_without_the_flag_are_derived():
    from perptail.arena.service import _ai_fallback
    assert _ai_fallback({"ai_decision": "APPROVE"}, {"ai_model": None}) is True
    assert _ai_fallback({"ai_decision": "APPROVE"}, {"ai_model": "gemini-x"}) is False
    assert _ai_fallback({"ai_decision": "BYPASSED"}, {}) is False


def test_exhausted_proofs_retry_hourly_and_stop_after_48h(store, market, series):
    cand = fresh_candidate(series)
    calls: list[int] = []

    def flaky(payload):
        calls.append(1)
        return None  # RPC says the burner cannot pay the fee
    runner, _ = make_runner(store, market, series, cand, send_proof=flaky)
    runner.run_cycle()
    rows = [r for r in store.signals("forward") if r["status"] != "HOLD"]
    row, last = rows[0], market.now_ms
    for r in rows[1:]:  # keep one signal under test: the others got proven
        store.update_signal(r["id"], solana_tx_sig="5igOther")
    store.update_signal(row["id"], meta_json={**row["meta"], "proof_attempts": 5,
                                              "last_proof_attempt_at": to_iso(last)})

    def retries_at(when_ms: int) -> int:
        runner.clock = lambda: when_ms
        runner._tried = set()
        calls.clear()
        runner.retry_proofs({"proofs": 0}, [])
        return len(calls)

    assert retries_at(last + 59 * MINUTE) == 0  # exhausted, but less than an hour ago
    assert retries_at(last + 61 * MINUTE) == 1  # an hour later: one more try
    meta = store.get_signal(row["id"])["meta"]
    assert meta["proof_attempts"] == 6
    assert meta["last_proof_attempt_at"] == to_iso(last + 61 * MINUTE)
    assert retries_at(last + 62 * MINUTE) == 0  # the hour restarts from the last attempt
    assert retries_at(to_ms(row["signal_time"]) + 49 * 60 * MINUTE) == 0  # past 48 h: given up
    runner.send_proof = lambda _payload: "5igLate"  # funded again, inside the window
    assert retries_at(last + 3 * 60 * MINUTE) == 0  # (calls only counts the flaky sender)
    assert store.get_signal(row["id"])["solana_tx_sig"] == "5igLate"
