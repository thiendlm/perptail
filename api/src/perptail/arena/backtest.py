"""30-day backtest of the 5 agents (`perptail-arena-backtest`).

Same layer 1 generators as the live daemon, every trade replayed on 1-minute candles through
the real simulators (`perptail.arena.sim`), the hard guardrail (`risk.assess`) applied at
signal time with Binance funding at that time, stats from `perptail.stats.summarise`.

Honest limits (also stored in the rows' `meta_json` / sources):
- the AI gate needs a live snapshot, so backtest rows are `ai_decision: BYPASSED`;
- token security is the report from today, not point in time;
- a setup the guardrail blocks is still simulated, only to report what blocking changed
  (`meta.counterfactual`); it never enters the agent's equity or stats.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from perptail.arena import ledger
from perptail.arena.data import ArenaData, historical_quote
from perptail.arena.guardrail import check
from perptail.arena.markouts import trade_markouts
from perptail.arena.sim import CLOSED, OPEN, Trade, run_candidate, summary
from perptail.arena.store import Store
from perptail.arena.strategies import (
    AGENTS,
    DEFAULT_UNIVERSE,
    INITIAL_CAPITAL,
    LONGTAIL_SOLANA,
    RISK_PCT,
    WARMUP_DAYS,
    AgentSpec,
    Candidate,
    SymbolData,
    evaluate_agent_at_bar,
)
from perptail.models import DAY_MS, boundary, now_ms, to_iso

MIN_CANDLES = 600  # fewer 15m candles than this: not enough history to trade the window
BACKTEST_AI = {"decision": "BYPASSED", "model": None,
               "rationale": "Backtest: the AI gate needs a live snapshot, so only the "
                            "deterministic layers (signal + hard guardrail) were applied."}


@dataclass
class SymbolRun:
    """One symbol's history, loaded once for all agents."""

    data: SymbolData
    detail: str
    minutes: list[Any]
    minute_times: list[int]
    funding_raw: list[tuple[int, float]]
    interval_h: int


@dataclass
class AgentReport:
    spec: AgentSpec
    trades: list[Trade] = field(default_factory=list)
    blocked: int = 0
    held: int = 0
    skipped_overlap: int = 0
    counterfactual_r: float = 0.0
    counterfactual_n: int = 0

    def row(self) -> dict[str, Any]:
        s = summary(self.trades)
        return {"slug": self.spec.slug, "closed": s["closed"], "open": s["open"],
                "net_r": s["real_r_total"], "win_rate_net": s["win_rate_net"],
                "tp1_hit_rate": s["tp1_hit_rate"], "max_drawdown_r": s["max_drawdown_r"],
                "blocked": self.blocked, "hold": self.held,
                "blocked_counterfactual_r": self.counterfactual_r,
                "blocked_counterfactual_n": self.counterfactual_n,
                "skipped_overlap": self.skipped_overlap, "small_sample": s["closed"] < 30}


def load_symbols(data: ArenaData, symbols: list[str], start: int, end: int,
                 now: int) -> dict[str, SymbolRun]:
    """Candles (15m with warm-up, 1m for the window), funding and token security per symbol."""
    runs: dict[str, SymbolRun] = {}
    for symbol in symbols:
        fifteen = data.candles_15m(symbol, start - WARMUP_DAYS * DAY_MS, end)
        if fifteen is None or len(fifteen.candles) < MIN_CANDLES:
            data.note(f"{symbol}: skipped, not enough 15m history")
            continue
        raw = data.funding_history(symbol, start - 2 * DAY_MS, now)
        longtail = symbol in LONGTAIL_SOLANA and data.longtail_ok(symbol)
        sd = SymbolData(symbol, fifteen.candles, data.funding_8h(symbol, raw), longtail)
        minutes = data.minutes(symbol, start, min(now, end + 7 * DAY_MS))
        if not minutes:
            data.note(f"{symbol}: skipped, no 1m candles")
            continue
        runs[symbol] = SymbolRun(sd, fifteen.detail, minutes, [c.open_time_ms for c in minutes],
                                 raw, data.interval_hours(symbol))
    return runs


def _sources(run: SymbolRun, cand: Candidate, token: dict[str, Any], rate: float | None,
             fetched: str) -> list[dict[str, Any]]:
    detail = run.detail
    kind = ("geckoterminal" if detail.startswith("coingecko-onchain") else
            "binance" if detail.startswith("binance") else "coingecko")
    out = [{"source": kind, "endpoint": detail, "fetched_at_utc": fetched,
            "metrics": {"signal_bar_close": cand.ref_price, "timeframe": "15m"}},
           {"source": "binance", "endpoint": "/fapi/v1/fundingRate", "fetched_at_utc": fetched,
            "metrics": {"last_settlement_rate": rate, "interval_h": run.interval_h}}]
    if token.get("applicable"):
        out.append({"source": "geckoterminal", "fetched_at_utc": fetched,
                    "endpoint": f"/onchain/networks/solana/tokens/{token.get('address')}/info",
                    "metrics": {"gt_score": token.get("gt_score"), "blocked": token.get("blocked"),
                                "note": "report from the run date, not point in time"}})
    return out


def _reversal(cands: list[Candidate], index: int) -> tuple[int, float] | None:
    """Analyzer rule: a confluence trade closes at the next opposite signal."""
    cand = cands[index]
    if cand.kind != "confluence":
        return None
    nxt = next((c for c in cands[index + 1:] if c.side != cand.side), None)
    return (nxt.signal_time_ms, nxt.entry) if nxt else None


def backtest_agent(spec: AgentSpec, agent_id: int, runs: dict[str, SymbolRun],
                   data: ArenaData, store: Store, start: int, now: int,
                   end: int | None = None) -> AgentReport:
    """Generate, guard, simulate and store every setup of one agent in the window."""
    report = AgentReport(spec)
    end = end if end is not None else boundary(now, "15m")
    fetched = to_iso(now)
    store.delete_mode("backtest", agent_id)
    busy: dict[tuple[str, str], int | None] = {}  # (symbol, side) -> exit ms, None = still open
    closed_rows: list[tuple[str, float]] = []
    for symbol, run in runs.items():
        all_cands = evaluate_agent_at_bar(spec, run.data, end)
        token = data.token(symbol)
        for i, cand in enumerate(all_cands):
            if cand.signal_time_ms < start:
                continue
            if cand.hold_reason:
                report.held += 1
                store.insert_signal(**ledger.hold_fields(
                    agent_id=agent_id, mode="backtest", cand=cand,
                    ai_note="Backtest: filtered out by the regime rule."))
                continue
            key = (symbol, cand.side)
            if key in busy and (busy[key] is None or busy[key] > cand.signal_time_ms):
                report.skipped_overlap += 1  # live rule: one open (agent, symbol, side)
                continue
            quote = historical_quote(run.funding_raw, run.interval_h, cand.signal_time_ms,
                                     cand.ref_price)
            request, risk = check(cand, spec, quote, token)
            blocked = spec.guardrail_enabled and risk["blocked"]
            funding = [f for f in run.funding_raw
                       if cand.signal_time_ms <= f[0] <= cand.signal_time_ms + 8 * DAY_MS]
            trade = run_candidate(cand, spec.simulator, run.minutes, funding, end_ms=now,
                                  times=run.minute_times, reversal=_reversal(all_cands, i))
            sources = _sources(run, cand, token, quote.hourly_rate and quote.hourly_rate
                               * run.interval_h, fetched)
            fields = ledger.signal_fields(
                agent_id=agent_id, mode="backtest", spec=spec, cand=cand, request=request,
                risk=risk, status="BLOCKED" if blocked else "OPEN", ai=BACKTEST_AI,
                sources=sources, token=token, recorded_at=fetched,
                extra_meta={"guardrail_would_block": bool(risk["blocked"]),
                            "unfiltered": bool(risk["blocked"]) and not spec.guardrail_enabled})
            if blocked:
                report.blocked += 1
                fields["meta_json"]["counterfactual"] = {
                    "state": trade.state, "net_r": trade.net_r, "reason": trade.reason}
                if trade.state == CLOSED and trade.net_r is not None:
                    report.counterfactual_r += trade.net_r
                    report.counterfactual_n += 1
            else:
                settled = ledger.settlement_fields(trade, cand.signal_time_ms, request.risk_pct)
                fields.update({k: v for k, v in settled.items() if k != "meta"})
                fields.update(trade_markouts(trade, cand.side, cand.stop, run.minutes))
                fields["meta_json"].update(settled["meta"])
                report.trades.append(trade)
                busy[key] = trade.exit_time_ms if trade.state == CLOSED else (
                    cand.signal_time_ms + ledger.LIMIT_EXPIRY_MS if trade.state != OPEN else None)
                if trade.state == CLOSED:
                    closed_rows.append((fields["closed_at"], fields["realized_pnl_usd"]))
            store.insert_signal(**fields)
    closed_rows.sort()
    points = ledger.equity_points(closed_rows, to_iso(start))
    open_count = sum(t.state == OPEN for t in report.trades)
    for n, p in enumerate(points):
        store.add_equity(agent_id, "backtest", p["t"], p["equity_usd"], p["cumulative_r"],
                         p["drawdown_r"], open_count if n == len(points) - 1 else 0)
    return report


def run_backtest(store: Store, data: ArenaData, *, days: int = 30,
                 symbols: list[str] | None = None, agents: tuple[AgentSpec, ...] = AGENTS,
                 now: int | None = None) -> list[AgentReport]:
    """Run the backtest for every agent and store it (mode `backtest`)."""
    now = now if now is not None else now_ms()
    end = boundary(now, "15m")
    start = end - days * DAY_MS
    run_id = store.start_run("backtest")
    runs = load_symbols(data, list(symbols or DEFAULT_UNIVERSE), start, end, now)
    reports = []
    for spec in agents:
        agent_id = store.upsert_agent(spec.slug, spec.name, spec.style, spec.description,
                                      spec.config, spec.guardrail_enabled, INITIAL_CAPITAL)
        reports.append(backtest_agent(spec, agent_id, runs, data, store, start, now, end))
    generated = sum(len(r.trades) + r.blocked for r in reports)
    store.finish_run(run_id, "partial_error" if data.errors else "ok", generated,
                     sum(r.blocked for r in reports), 0, data.errors)
    return reports


def format_table(reports: list[AgentReport]) -> str:
    """Plain-text results table for the terminal."""
    head = (f"{'agent':<24}{'closed':>7}{'open':>6}{'net R':>9}{'win%':>7}{'tp1%':>7}"
            f"{'maxDD R':>9}{'blocked':>9}{'hold':>6}{'blocked R*':>11}")
    lines = [head, "-" * len(head)]
    for report in reports:
        r = report.row()
        flag = "  small sample (n<30)" if r["small_sample"] else ""
        lines.append(f"{r['slug']:<24}{r['closed']:>7}{r['open']:>6}{r['net_r']:>9.2f}"
                     f"{r['win_rate_net'] * 100:>6.1f}%{r['tp1_hit_rate'] * 100:>6.1f}%"
                     f"{r['max_drawdown_r']:>9.2f}{r['blocked']:>9}{r['hold']:>6}"
                     f"{r['blocked_counterfactual_r']:>11.2f}{flag}")
    lines.append("* blocked R = what the blocked setups would have made if taken "
                 "(negative = the guardrail saved R)")
    return "\n".join(lines)


def data_factory() -> Callable[[], ArenaData]:
    """A function making fresh `ArenaData` on shared live providers (they keep their cache).

    Needs COINGECKO_API_KEY in the environment / .env.
    """
    from perptail.binance import Binance
    from perptail.candles import CandleService
    from perptail.coingecko import CoinGecko
    from perptail.funding_intervals import VenueIntervals
    from perptail.monitor import Monitor
    from perptail.token_security import TokenSecurity

    cg, binance = CoinGecko(), Binance()
    candles = CandleService(cg, binance)
    monitor = Monitor(cg, binance, intervals=VenueIntervals())
    security = TokenSecurity(cg)
    return lambda: ArenaData(candles, binance, monitor, security)


def main(argv: list[str] | None = None) -> int:
    """Entry point for `uv run perptail-arena-backtest`."""
    parser = argparse.ArgumentParser(description="PerpTail Arena 30-day backtest")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--symbols", default="", help="comma list (default: the Arena universe)")
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--json", action="store_true", help="print JSON instead of a table")
    args = parser.parse_args(argv)
    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()] or None
    store = Store(args.db)
    started = time.time()
    data = data_factory()()
    reports = run_backtest(store, data, days=args.days, symbols=symbols)
    if args.json:
        print(json.dumps([r.row() for r in reports], indent=2))
    else:
        print(format_table(reports))
        print(f"\n{args.days} days, risk {RISK_PCT:.0%} per trade on ${INITIAL_CAPITAL:,.0f}, "
              f"{time.time() - started:.0f}s, db {store.path}")
        for message in data.errors:
            print("note:", message, file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
