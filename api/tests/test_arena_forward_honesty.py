"""Tests for Forward Arena honesty features:
1. Guarded vs Control group stats & worst_agent
2. Forward counterfactual simulation for BLOCKED signals & backfill CLI
3. Stuck arena_runs expiration (-> interrupted)
4. AI gate fallback_reason plumbing (503 root-cause, caps, 429, timeout, invalid, no_provider)
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from arena_fakes import DAY, MINUTE, T0, Market, make_data
from test_arena import fresh_candidate, make_runner

import perptail.config as perptail_config
from perptail.arena.counterfactual import (
    closed_status_from_reason,
    counterfactual_record,
    fill_counterfactuals,
    run_backfill,
)
from perptail.arena.rationale import (
    CycleBudget,
    cycle_budget,
    end_cycle,
    evaluate,
    reset_model_cache,
)
from perptail.arena.runner import Runner
from perptail.arena.service import ArenaService, _ai_fallback
from perptail.arena.sim import CLOSED, EXPIRED, OPEN, Trade
from perptail.arena.store import Store
from perptail.arena.strategies import AGENTS, INITIAL_CAPITAL
from perptail.models import Candle, make_candle, to_iso
from perptail.stats import max_drawdown


def _seed_agents(store: Store) -> dict[str, int]:
    return {
        a.slug: store.upsert_agent(
            a.slug, a.name, a.style, a.description, a.config, a.guardrail_enabled, INITIAL_CAPITAL
        )
        for a in AGENTS
    }


def _flat_candles(start_ms: int, count: int, price: float) -> list[Candle]:
    return [
        make_candle(start_ms + i * MINUTE, "1m", price, price, price, price, 10.0)
        for i in range(count)
    ]


# ---------------------------------------------------------------------------
# Task 1: Guarded vs Control group stats & worst_agent
# ---------------------------------------------------------------------------
def test_overview_groups_and_worst_agent(tmp_path) -> None:
    store = Store(tmp_path / "arena.db")
    ids = _seed_agents(store)

    # Interleaved closed trades across guarded agents to test combined chronological Max DD:
    # t1: +2.0R (peak 2.0, dd 0)
    # t2: -1.5R (total 0.5, dd 1.5)
    # t3: -1.0R (total -0.5, dd 2.5)
    # t4: +0.5R (total 0.0, dd 2.5)
    guarded_trades = [
        ("confluence-guarded", "2026-12-09T01:00:00Z", "2026-12-09T02:00:00Z", "CLOSED_TP",
         2.0, 0.30, 0.50),
        ("limit-pullback-regime", "2026-12-09T01:30:00Z", "2026-12-09T03:00:00Z", "CLOSED_SL",
         -1.5, -0.20, -0.10),
        ("funding-longtail", "2026-12-09T02:00:00Z", "2026-12-09T04:00:00Z", "CLOSED_SL",
         -1.0, -0.40, 0.20),
        ("confluence-guarded", "2026-12-09T03:00:00Z", "2026-12-09T05:00:00Z", "CLOSED_TP",
         0.5, 0.10, 0.40),
    ]
    for slug, opened, closed, status, r, m1, m4 in guarded_trades:
        store.insert_signal(
            agent_id=ids[slug], mode="forward", symbol="BTC", side="long", status=status,
            signal_time=opened, entry_price=100.0, stop_loss=98.0, targets_json=[104.0],
            risk_pct=0.01, guardrail_passed=1, realized_r=r, realized_pnl_usd=r * 100.0,
            fees_r=0.05, funding_r=0.0, opened_at=opened, closed_at=closed,
            markout_1h_r=m1, markout_4h_r=m4, meta_json={"filled": True},
        )
    # One open guarded trade
    store.insert_signal(
        agent_id=ids["confluence-guarded"], mode="forward", symbol="ETH", side="long",
        status="OPEN", signal_time="2026-12-09T06:00:00Z", entry_price=200.0, stop_loss=195.0,
        targets_json=[210.0], risk_pct=0.01, guardrail_passed=1, opened_at="2026-12-09T06:00:00Z",
        meta_json={"filled": True},
    )

    # Control trades: -3.0R on confluence-raw (worst agent), +0.5R on limit-pullback-raw
    control_trades = [
        ("confluence-raw", "2026-12-09T01:00:00Z", "2026-12-09T02:00:00Z", "CLOSED_SL",
         -3.0, -0.50, -0.60, True),
        ("limit-pullback-raw", "2026-12-09T02:00:00Z", "2026-12-09T03:00:00Z", "CLOSED_TP",
         0.5, 0.20, -0.20, False),
    ]
    for slug, opened, closed, status, r, m1, m4, uf in control_trades:
        store.insert_signal(
            agent_id=ids[slug], mode="forward", symbol="SOL", side="short", status=status,
            signal_time=opened, entry_price=50.0, stop_loss=52.0, targets_json=[46.0],
            risk_pct=0.01, guardrail_passed=0 if uf else 1, realized_r=r,
            realized_pnl_usd=r * 100.0, fees_r=0.05, funding_r=0.0,
            opened_at=opened, closed_at=closed, markout_1h_r=m1, markout_4h_r=m4,
            meta_json={"filled": True, "unfiltered": uf},
        )

    ov = ArenaService(store).overview("forward")
    g = ov["groups"]["guarded"]
    c = ov["groups"]["control"]

    assert set(g["agents"]) == {"confluence-guarded", "limit-pullback-regime", "funding-longtail"}
    assert set(c["agents"]) == {"confluence-raw", "limit-pullback-raw"}
    assert g["closed"] == 4
    assert g["open"] == 1
    assert g["net_r"] == pytest.approx(0.0)
    assert g["avg_r"] == pytest.approx(0.0)
    assert g["win_rate"] == pytest.approx(0.5)
    assert g["max_dd_r"] == pytest.approx(max_drawdown([2.0, -1.5, -1.0, 0.5]))
    assert g["avg_markout_1h_r"] == pytest.approx((0.30 - 0.20 - 0.40 + 0.10) / 4)
    assert g["avg_markout_4h_r"] == pytest.approx((0.50 - 0.10 + 0.20 + 0.40) / 4)
    assert g["adverse_1h_rate"] == pytest.approx(0.5)

    assert c["closed"] == 2
    assert c["open"] == 0
    assert c["net_r"] == pytest.approx(-2.5)
    assert c["avg_r"] == pytest.approx(-1.25)
    assert c["win_rate"] == pytest.approx(0.5)
    assert c["max_dd_r"] == pytest.approx(3.0)
    assert ov["worst_agent"] == {"slug": "confluence-raw", "net_r": pytest.approx(-3.0)}

    # Control-side unfiltered evidence exposed in counterfactual block
    uf = ov["counterfactual"]["control_unfiltered"]
    assert uf["count"] == 1 and uf["closed"] == 1 and uf["realized_r"] == pytest.approx(-3.0)

    # Symmetry in backtest mode
    bt = ArenaService(store).overview("backtest")
    assert set(bt["groups"]) == {"guarded", "control"}
    assert bt["worst_agent"] is not None


# ---------------------------------------------------------------------------
# Task 2: Forward counterfactual for BLOCKED signals + immutability of settled rows
# ---------------------------------------------------------------------------
def test_forward_counterfactual_sl_tp_unfilled_and_settled_untouched(tmp_path) -> None:
    store = Store(tmp_path / "arena.db")
    ids = _seed_agents(store)

    # Build synthetic 1m candles for 3 symbols over 4 days:
    # - SLCOIN: starts at 100, drops to 90 at minute 5 -> blocked long hits SL (negative net_r)
    # - TPCOIN: starts at 100, climbs to 130 over minutes 5..15 -> blocked long hits TP3 (+)
    # - FARCOIN: stays flat at 100 for 4 days -> blocked limit-pullback entry at 80 is UNFILLED
    total_mins = 4 * 1440
    sl_candles = _flat_candles(T0, total_mins, 100.0)
    sl_candles[5] = make_candle(T0 + 5 * MINUTE, "1m", 100.0, 100.0, 90.0, 91.0, 10.0)

    tp_candles = _flat_candles(T0, total_mins, 100.0)
    for i, px in enumerate((104.0, 108.0, 112.0, 116.0, 125.0), start=5):
        tp_candles[i] = make_candle(T0 + i * MINUTE, "1m", px - 1.0, px + 1.0, px - 1.0, px, 10.0)

    far_candles = _flat_candles(T0, total_mins, 100.0)

    sig_time = to_iso(T0 + MINUTE)

    # 1. Blocked long hitting SL (guardrail)
    sl_id = store.insert_signal(
        agent_id=ids["confluence-guarded"], mode="forward", symbol="SLCOIN", side="long",
        status="BLOCKED", signal_time=sig_time, entry_price=100.0, stop_loss=95.0,
        targets_json=[105.0, 110.0, 115.0], risk_pct=0.01, guardrail_passed=0,
        guardrail_reasons_json=[{"check_id": "funding_drag", "message": "high", "hard": True}],
        canonical_payload_json='{"a":1}', proof_hash="hash_sl", solana_tx_sig="sig_sl",
        opened_at=sig_time, meta_json={"kind": "confluence", "blocked_by": "guardrail"},
    )
    # 2. Blocked long hitting TP (ai)
    tp_id = store.insert_signal(
        agent_id=ids["confluence-guarded"], mode="forward", symbol="TPCOIN", side="long",
        status="BLOCKED", signal_time=sig_time, entry_price=100.0, stop_loss=95.0,
        targets_json=[105.0, 110.0, 115.0], risk_pct=0.01, guardrail_passed=1,
        guardrail_reasons_json=[{"check_id": "ai_gate", "message": "Overextended", "hard": True}],
        ai_decision="REJECT", ai_rationale="Overextended RSI.",
        canonical_payload_json='{"b":2}', proof_hash="hash_tp", solana_tx_sig="sig_tp",
        opened_at=sig_time, meta_json={"kind": "confluence", "blocked_by": "ai"},
    )
    # 3. Blocked limit-pullback that never fills (unfilled)
    far_id = store.insert_signal(
        agent_id=ids["limit-pullback-regime"], mode="forward", symbol="FARCOIN", side="long",
        status="BLOCKED", signal_time=sig_time, entry_price=80.0,
        entry_edges_json=[80.5, 79.5], stop_loss=75.0, targets_json=[90.0, 95.0, 100.0],
        tp_split_json=[0.4, 0.3, 0.3], risk_pct=0.01, guardrail_passed=0,
        guardrail_reasons_json=[
            {"check_id": "entry_near_market", "message": "stale", "hard": True}
        ],
        canonical_payload_json='{"c":3}', proof_hash="hash_far", solana_tx_sig="sig_far",
        opened_at=sig_time, meta_json={"kind": "limit_pullback", "blocked_by": "guardrail"},
    )
    # 4. Existing settled forward row — MUST NOT be modified in any way
    settled_payload = '{"settled":"do-not-touch"}'
    settled_id = store.insert_signal(
        agent_id=ids["confluence-raw"], mode="forward", symbol="SLCOIN", side="long",
        status="CLOSED_SL", signal_time=sig_time, entry_price=100.0, stop_loss=95.0,
        targets_json=[105.0, 110.0, 115.0], risk_pct=0.01, guardrail_passed=1,
        realized_r=-1.05, realized_pnl_usd=-105.0, fees_r=0.05, funding_r=0.0,
        canonical_payload_json=settled_payload, proof_hash="hash_settled",
        solana_tx_sig="sig_settled", opened_at=sig_time, closed_at=to_iso(T0 + 10 * MINUTE),
        meta_json={"kind": "confluence", "filled": True},
    )

    # First run early (2 minutes after signal): all three should be PENDING
    early_market = Market(
        {"SLCOIN": sl_candles, "TPCOIN": tp_candles, "FARCOIN": far_candles},
        T0 + 3 * MINUTE,
    )
    early = fill_counterfactuals(store, make_data(early_market), now=early_market.now_ms)
    assert early["checked"] == 3 and early["pending"] == 3 and early["settled"] == 0
    assert store.get_signal(sl_id)["meta"]["counterfactual"]["status"] == "PENDING"

    # Dry-run at +4 days must not modify the DB
    late_market = Market(
        {"SLCOIN": sl_candles, "TPCOIN": tp_candles, "FARCOIN": far_candles},
        T0 + total_mins * MINUTE,
    )
    run_backfill(store, make_data(late_market), dry_run=True, now=late_market.now_ms)
    assert store.get_signal(sl_id)["meta"]["counterfactual"]["status"] == "PENDING"

    # Real run at +4 days settles all three
    res = run_backfill(store, make_data(late_market), dry_run=False, now=late_market.now_ms)
    assert res["settled"] == 3 and res["pending"] == 0

    sl_row = store.get_signal(sl_id)
    tp_row = store.get_signal(tp_id)
    far_row = store.get_signal(far_id)
    settled_row = store.get_signal(settled_id)

    # Blocked rows keep status BLOCKED and untouched proof columns
    for row, payload, sig in (
        (sl_row, '{"a":1}', "sig_sl"),
        (tp_row, '{"b":2}', "sig_tp"),
        (far_row, '{"c":3}', "sig_far"),
    ):
        assert row["status"] == "BLOCKED"
        assert row["realized_r"] is None
        assert row["canonical_payload_json"] == payload
        assert row["solana_tx_sig"] == sig

    assert sl_row["meta"]["counterfactual"]["status"] == "CLOSED_SL"
    assert sl_row["meta"]["counterfactual"]["net_r"] < 0
    assert sl_row["meta"]["counterfactual"]["method"] == "forward-1m-sim"
    assert sl_row["meta"]["counterfactual"]["closed_at"] is not None

    assert tp_row["meta"]["counterfactual"]["status"] == "CLOSED_TP"
    assert tp_row["meta"]["counterfactual"]["net_r"] > 0
    assert tp_row["meta"]["counterfactual"]["method"] == "forward-1m-sim"

    assert far_row["meta"]["counterfactual"]["status"] == "UNFILLED"
    assert far_row["meta"]["counterfactual"]["net_r"] is None

    # Existing settled forward row byte-equal & untouched
    assert settled_row["status"] == "CLOSED_SL"
    assert settled_row["realized_r"] == -1.05
    assert settled_row["canonical_payload_json"] == settled_payload
    assert settled_row["proof_hash"] == "hash_settled"
    assert settled_row["solana_tx_sig"] == "sig_settled"

    # Second run is idempotent (0 rows checked)
    again = fill_counterfactuals(store, make_data(late_market), now=late_market.now_ms)
    assert again["checked"] == 0

    # Overview exposes aggregated counterfactual split by blocker
    cf = ArenaService(store).overview("forward")["counterfactual"]
    assert cf["total_blocked"] == 3
    assert cf["n_settled"] == 3 and cf["n_pending"] == 0 and cf["n_unfilled"] == 1
    assert cf["by_blocker"]["guardrail"]["count"] == 2
    assert cf["by_blocker"]["guardrail"]["total_r"] == pytest.approx(
        sl_row["meta"]["counterfactual"]["net_r"]
    )
    assert cf["by_blocker"]["ai"]["count"] == 1
    assert cf["by_blocker"]["ai"]["total_r"] == pytest.approx(
        tp_row["meta"]["counterfactual"]["net_r"]
    )
    assert cf["total_r"] == pytest.approx(
        sl_row["meta"]["counterfactual"]["net_r"] + tp_row["meta"]["counterfactual"]["net_r"]
    )


def test_counterfactual_status_derives_from_simulator_reason() -> None:
    """tp/tp3 -> CLOSED_TP, stop/sl -> CLOSED_SL, tp_then_stop/time/reversal kept distinct."""
    cases = [
        ("tp", 1.2, "CLOSED_TP"),
        ("tp3", 2.0, "CLOSED_TP"),
        ("stop", -1.0, "CLOSED_SL"),
        ("sl", -1.0, "CLOSED_SL"),
        ("tp_then_stop", 0.45, "CLOSED_TP_THEN_STOP"),
        ("time", 1.54, "CLOSED_TIME"),
        ("time", -0.35, "CLOSED_TIME"),
        ("forced", -0.20, "CLOSED_TIME"),
        ("reversal", 0.30, "CLOSED_REVERSAL"),
    ]
    for reason, net_r, want_status in cases:
        assert closed_status_from_reason(reason, net_r) == want_status
        trade = Trade(
            state=CLOSED, reason=reason, filled=True, net_r=net_r, gross_r=net_r,
            fees_r=0.05, funding_r=0.0, tp1_hit=(net_r > 0), exit_time_ms=T0 + 60 * MINUTE,
        )
        rec = counterfactual_record(trade, T0, to_iso(T0 + 120 * MINUTE))
        assert rec["status"] == want_status
        assert rec["net_r"] == pytest.approx(net_r)
        assert rec["reason"] == reason

    unfilled = Trade(EXPIRED, "expired", False, None, None, 0.0, 0.0, False, None)
    assert counterfactual_record(unfilled, T0, to_iso(T0))["status"] == "UNFILLED"
    still_open = Trade(OPEN, "open", True, None, None, 0.0, 0.0, False, None)
    assert counterfactual_record(still_open, T0, to_iso(T0))["status"] == "PENDING"


# ---------------------------------------------------------------------------
# Task 3: Stuck runs -> interrupted (fake clock)
# ---------------------------------------------------------------------------
def test_expire_stuck_runs_with_fake_clock(tmp_path) -> None:
    store = Store(tmp_path / "arena.db")
    now = T0 + 2 * DAY
    t_old = to_iso(now - 45 * MINUTE)
    t_old_with_err = to_iso(now - 31 * MINUTE)
    t_recent = to_iso(now - 10 * MINUTE)
    t_done = to_iso(now - 60 * MINUTE)

    with store.connect() as conn:
        conn.execute(
            "INSERT INTO arena_runs (run_type, started_at, status) "
            "VALUES ('forward', ?, 'running')",
            (t_old,),
        )
        conn.execute(
            "INSERT INTO arena_runs (run_type, started_at, status, error_log) "
            "VALUES ('forward', ?, 'running', 'prior note')",
            (t_old_with_err,),
        )
        conn.execute(
            "INSERT INTO arena_runs (run_type, started_at, status) "
            "VALUES ('forward', ?, 'running')",
            (t_recent,),
        )
        conn.execute(
            "INSERT INTO arena_runs (run_type, started_at, finished_at, status) "
            "VALUES ('forward', ?, ?, 'ok')",
            (t_done, t_done),
        )

    changed = store.expire_stuck_runs(now_ms=now)
    assert changed == 2

    runs = store.runs("forward")
    assert runs[0]["status"] == "interrupted"
    assert runs[0]["finished_at"] == to_iso(now)
    assert runs[0]["error_log"] == "auto: no finish after 30 min"

    assert runs[1]["status"] == "interrupted"
    assert "prior note" in runs[1]["error_log"]
    assert "auto: no finish after 30 min" in runs[1]["error_log"]

    assert runs[2]["status"] == "running" and runs[2]["finished_at"] is None
    assert runs[3]["status"] == "ok"

    # Overview counts interrupted separately (not as ok) and uses first non-interrupted run
    ov = ArenaService(store).overview("forward")
    assert ov["runs_summary"]["interrupted"] == 2
    assert ov["runs_summary"]["ok"] == 1
    assert ov["runs_summary"]["running"] == 1
    assert ov["live_since_utc"] == t_recent  # runs[0] & runs[1] interrupted, excluded


# ---------------------------------------------------------------------------
# Task 4: AI gate fallback_reason plumbing (503 root-cause, caps, 429, timeout, feed)
# ---------------------------------------------------------------------------
@pytest.fixture
def _isolated_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(perptail_config, "_loaded", True)
    for var in (
        "GEMINI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_MODEL",
        "ARENA_LLM_MODEL",
        "ARENA_LLM_MAX_CALLS_PER_CYCLE",
    ):
        monkeypatch.delenv(var, raising=False)
    reset_model_cache()
    end_cycle()
    yield
    reset_model_cache()
    end_cycle()


SNAP = {"symbol": "SOL", "price": 150.0, "funding_rate": 0.0001}
CAND = {"symbol": "SOL", "side": "long", "entry": 150.0, "stop": 145.0, "targets": [160.0]}


def _mock(handler: Any) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_fallback_reason_503_preserved_over_agent_cap(
    _isolated_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-fake-503")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3-flash-preview")

    client = _mock(lambda _: httpx.Response(503, text="Service Unavailable"))
    with cycle_budget():
        r1 = evaluate("confluence-guarded", CAND, SNAP, client=client)
        # Second setup for the SAME agent in the SAME cycle: agent_cap reached,
        # but root cause was http_503 on its first call.
        r2 = evaluate("confluence-guarded", CAND, SNAP, client=client)

    assert r1["fallback"] is True and r1["fallback_reason"] == "http_503"
    assert r2["fallback"] is True and r2["fallback_reason"] == "http_503"


def test_fallback_reason_caps_429_timeout_invalid_and_no_provider(
    _isolated_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. no_provider
    r_none = evaluate("confluence-guarded", CAND, SNAP)
    assert r_none["fallback"] is True and r_none["fallback_reason"] == "no_provider"

    monkeypatch.setenv("GEMINI_API_KEY", "AIza-fake-cap")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3-flash-preview")

    ok_json = json.dumps({"decision": "APPROVE", "rationale": "SOL price 150.0 looks steady."})
    ok_resp = httpx.Response(
        200, json={"candidates": [{"content": {"parts": [{"text": ok_json}]}}]}
    )

    # 2. Real call succeeds -> second call for same agent hits agent_cap;
    #    another agent after max_calls hits cycle_cap.
    budget = CycleBudget(max_calls=1, max_per_agent=1)
    r_ok = evaluate(
        "confluence-guarded", CAND, SNAP, client=_mock(lambda _: ok_resp), budget=budget
    )
    assert r_ok["fallback"] is False and r_ok["fallback_reason"] is None

    r_cycle = evaluate(
        "limit-pullback-regime", CAND, SNAP, client=_mock(lambda _: ok_resp), budget=budget
    )
    assert r_cycle["fallback"] is True and r_cycle["fallback_reason"] == "cycle_cap"

    budget2 = CycleBudget(max_calls=5, max_per_agent=1)
    evaluate("confluence-guarded", CAND, SNAP, client=_mock(lambda _: ok_resp), budget=budget2)
    r_agent = evaluate(
        "confluence-guarded", CAND, SNAP, client=_mock(lambda _: ok_resp), budget=budget2
    )
    assert r_agent["fallback"] is True and r_agent["fallback_reason"] == "agent_cap"

    # 3. 429 trips circuit breaker and records http_429 for both calls
    budget429 = CycleBudget(max_calls=5)
    r_429_a = evaluate(
        "confluence-guarded", CAND, SNAP,
        client=_mock(lambda _: httpx.Response(429)), budget=budget429,
    )
    r_429_b = evaluate(
        "limit-pullback-regime", CAND, SNAP,
        client=_mock(lambda _: httpx.Response(429)), budget=budget429,
    )
    assert r_429_a["fallback_reason"] == "http_429"
    assert r_429_b["fallback_reason"] == "http_429"

    # 4. Timeout
    def slow(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=req)

    r_to = evaluate("confluence-guarded", CAND, SNAP, client=_mock(slow))
    assert r_to["fallback_reason"] == "timeout"

    # 5. Invalid answer (ungrounded number)
    bad_json = json.dumps({"decision": "REJECT", "rationale": "Price is 999999.0."})
    bad_resp = httpx.Response(
        200, json={"candidates": [{"content": {"parts": [{"text": bad_json}]}}]}
    )
    r_bad = evaluate("confluence-guarded", CAND, SNAP, client=_mock(lambda _: bad_resp))
    assert r_bad["fallback_reason"] == "invalid_answer"


def test_runner_and_feed_plumb_ai_fallback_reason_and_bypassed_is_not_fallback(
    tmp_path
) -> None:
    from arena_fakes import minute_candles

    store = Store(tmp_path / "arena.db")
    series = {"BTC": minute_candles(1, 46 * 1440)}
    market = Market(series, T0 + 46 * DAY)
    cand = fresh_candidate(series, "confluence-guarded")

    fake_503 = {
        "decision": "APPROVE",
        "rationale": "Approved BTC long from snapshot metrics (price=100).",
        "model": None,
        "fallback": True,
        "fallback_reason": "http_503",
    }
    runner, _ = make_runner(store, market, series, cand, evaluate=lambda *a: fake_503)
    runner.run_cycle()

    feed = ArenaService(store).feed("forward", None, None, 50)["signals"]
    guarded = next(s for s in feed if s["agent_slug"] == "confluence-guarded")
    assert guarded["ai_fallback"] is True
    assert guarded["ai_fallback_reason"] == "http_503"

    # Control agent is BYPASSED, never ai_fallback
    control = next(s for s in feed if s["agent_slug"] == "confluence-raw")
    assert control["ai_decision"] == "BYPASSED"
    assert control["ai_fallback"] is False
    assert control["ai_fallback_reason"] is None

    # Even legacy DB rows with BYPASSED + meta.ai_fallback=True must decode as ai_fallback=False
    assert _ai_fallback({"ai_decision": "BYPASSED"}, {"ai_fallback": True}) is False

    # Direct Runner.ask_gate exception plumbing
    r = Runner(store, lambda: make_data(market), evaluate=lambda *a: (_ for _ in ()).throw(
        httpx.ReadTimeout("timeout")
    ))
    spec = next(a for a in AGENTS if a.slug == "confluence-guarded")
    ans = r.ask_gate(spec, cand, {})
    assert ans["fallback"] is True and ans["fallback_reason"] == "timeout"
