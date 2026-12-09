"""Forward-trading daemon (`perptail-arena-daemon`; `--once` runs a single cycle).

One cycle (every 15 minutes, right after a 15m bar closes):
1. read the market once (monitor rows, 15m candles, token security): all 5 agents share it;
2. mark-to-market and settle every OPEN trade on 1-minute candles with the real simulators;
3. layer 1 (signals) -> layer 2 (AI gate, guardrail agents only) -> layer 3 (risk guardrail);
4. canonical JSON + SHA-256 of each decision and, when a devnet key exists, a Memo proof;
5. equity snapshot per agent and a row in `arena_runs`.

A provider error (429, timeout, RPC) is logged in the run's `error_log` and the cycle goes on.
Running a cycle twice is safe: a setup is stored once per (agent, symbol, side, bar) and an
agent never holds two OPEN trades on the same (symbol, side).
"""

from __future__ import annotations

import argparse
import json
import logging
import time
import traceback
from collections import defaultdict
from collections.abc import Callable
from typing import Any

from perptail.arena import ledger
from perptail.arena.backtest import data_factory
from perptail.arena.data import ArenaData, build_snapshot, quote_for
from perptail.arena.guardrail import check, failed_checks
from perptail.arena.markouts import fill_markouts
from perptail.arena.memo import send_proof as send_devnet_proof
from perptail.arena.rationale import cycle_budget
from perptail.arena.rationale import evaluate as evaluate_gate
from perptail.arena.sim import NO_DATA, run_candidate
from perptail.arena.store import Store, utc_now
from perptail.arena.strategies import (
    AGENT_BY_SLUG,
    AGENTS,
    DEFAULT_UNIVERSE,
    INITIAL_CAPITAL,
    LONGTAIL_SOLANA,
    RISK_PCT,
    WARMUP_DAYS,
    AgentSpec,
    Candidate,
    SymbolData,
    generate,
)
from perptail.config import setting
from perptail.models import DAY_MS, MINUTE_MS, boundary, now_ms, to_iso, to_ms

log = logging.getLogger("perptail.arena")
CYCLE_MS = 15 * MINUTE_MS
MAX_SIGNAL_AGE_MS = 20 * MINUTE_MS  # a setup older than this is stale: not opened
MAX_PROOF_ATTEMPTS = 5
DECISIONS = {"APPROVE", "REJECT", "REDUCE_SIZE", "BYPASSED"}
CONTROL_AI = {"decision": "BYPASSED", "model": None,
              "rationale": "Guardrail-off control agent: the AI gate is not applied."}


def candidate_from_row(row: dict[str, Any]) -> Candidate:
    """Rebuild a stored setup so it can be replayed."""
    meta = row.get("meta") or {}
    return Candidate(
        row["agent_slug"], row["symbol"], row["side"], to_ms(row["signal_time"]),
        meta.get("ref_price") or row["entry_price"], row["entry_price"],
        tuple(row.get("entry_edges") or ()), row["stop_loss"], tuple(row["targets"]),
        tuple(row["tp_split"]) if row.get("tp_split") else None, meta.get("kind", ""), "")


class Runner:
    """One forward-test cycle at a time."""

    def __init__(self, store: Store, make_data: Callable[[], ArenaData], *,
                 evaluate: Callable[..., dict[str, Any]] = evaluate_gate,
                 send_proof: Callable[[dict[str, Any]], str | None] = send_devnet_proof,
                 universe: list[str] | None = None,
                 clock: Callable[[], int] = now_ms) -> None:
        self.store = store
        self.make_data = make_data
        self.evaluate = evaluate
        self.send_proof = send_proof
        env = setting("ARENA_UNIVERSE")
        self.universe = universe or [s.strip().upper() for s in env.split(",") if s.strip()] \
            or list(DEFAULT_UNIVERSE)
        self.clock = clock
        self._tried: set[int] = set()  # signals whose proof was attempted in this cycle
        # 1m candles read by settle() this cycle: symbol -> (first open, data end, candles)
        self._minutes: dict[str, tuple[int, int, list[Any]]] = {}

    # --- the cycle ----------------------------------------------------------------------
    def run_cycle(self) -> dict[str, Any]:
        now = self.clock()
        run_id = self.store.start_run("forward")
        data = self.make_data()
        self._tried = set()
        self._minutes = {}
        counts = defaultdict(int)
        errors: list[str] = []
        status = "ok"
        try:
            agent_ids = {s.slug: self.store.upsert_agent(
                s.slug, s.name, s.style, s.description, s.config, s.guardrail_enabled,
                INITIAL_CAPITAL) for s in AGENTS}
            end = boundary(now, "15m")
            rows = data.monitor_rows(self.universe)
            symbols = self.load_symbols(data, rows, end)
            candidates = {(spec.slug, sym): self.safe(
                f"{spec.slug} {sym} signals", errors, generate, spec, sd) or []
                for spec in AGENTS for sym, sd in symbols.items()}
            counts["settled"] = self.settle(data, candidates, now, errors)
            counts["markouts"] = self.safe("markouts", errors, self.fill_markouts, data, now) or 0
            with cycle_budget():
                for spec in AGENTS:
                    self.evaluate_agent(spec, agent_ids[spec.slug], data, rows, symbols,
                                        candidates, now, counts, errors)
            self.retry_proofs(counts, errors)
            self.snapshot_equity(agent_ids, now)
        except Exception as error:  # noqa: BLE001 - the daemon must survive anything
            errors.append(f"cycle failed: {error}\n{traceback.format_exc()}")
            status = "failed"
        errors = data.errors + errors
        if status == "ok" and errors:
            status = "partial_error"
        self.store.finish_run(run_id, status, counts["generated"], counts["blocked"],
                              counts["proofs"], errors)
        for message in errors:
            log.warning("arena: %s", message.splitlines()[0])
        log.info("arena cycle %s: %s", status, dict(counts))
        return {"run_id": run_id, "status": status, **counts, "errors": errors}

    @staticmethod
    def safe(what: str, errors: list[str], fn: Callable[..., Any], *args: Any) -> Any:
        try:
            return fn(*args)
        except Exception as error:  # noqa: BLE001
            errors.append(f"{what}: {error}")
            return None

    def load_symbols(self, data: ArenaData, rows: dict[str, dict[str, Any]],
                     end: int) -> dict[str, SymbolData]:
        """15m candles (with warm-up) and the live funding of every symbol, read once."""
        out: dict[str, SymbolData] = {}
        for symbol in self.universe:
            fifteen = data.candles_15m(symbol, end - WARMUP_DAYS * DAY_MS, end)
            if fifteen is None or len(fifteen.candles) < 600:
                data.note(f"{symbol}: skipped, not enough 15m candles")
                continue
            quote = quote_for(rows.get(symbol))
            last_open = fifteen.candles[-1].open_time_ms
            funding = [(last_open, quote.hourly_rate * 8)] if quote.hourly_rate is not None \
                else []
            out[symbol] = SymbolData(symbol, fifteen.candles, funding,
                                     symbol in LONGTAIL_SOLANA and data.longtail_ok(symbol))
        return out

    # --- settlement ---------------------------------------------------------------------
    def settle(self, data: ArenaData, candidates: dict[tuple[str, str], list[Candidate]],
               now: int, errors: list[str]) -> int:
        """Replay every OPEN trade on 1m candles up to now; close what finished."""
        open_rows = self.store.signals("forward", status="OPEN", newest_first=False)
        by_symbol: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in open_rows:
            by_symbol[row["symbol"]].append(row)
        end = boundary(now, "1m")
        done = 0
        for symbol, rows in by_symbol.items():
            first = min(to_ms(r["signal_time"]) for r in rows)
            minutes = data.minutes(symbol, first, end)
            if not minutes:
                continue
            times = [c.open_time_ms for c in minutes]
            # The newest minutes can lag (DEX pools publish late): the data ends at the last
            # candle we have, so an unfinished trade is "open", never a "missing candle" gap.
            data_end = min(end, minutes[-1].open_time_ms + MINUTE_MS)
            self._minutes[symbol] = (first, data_end, minutes)
            funding = data.funding_history(symbol, first, now)
            for row in rows:
                done += self.settle_one(row, candidates, minutes, times, funding, data_end, errors)
        return done

    def settle_one(self, row: dict[str, Any], candidates: dict[tuple[str, str], list[Candidate]],
                   minutes: list[Any], times: list[int], funding: list[tuple[int, float]],
                   end: int, errors: list[str]) -> int:
        spec = AGENT_BY_SLUG[row["agent_slug"]]
        cand = candidate_from_row(row)
        reversal = None
        if cand.kind == "confluence":
            later = [c for c in candidates.get((spec.slug, cand.symbol), [])
                     if c.signal_time_ms > cand.signal_time_ms and c.side != cand.side]
            reversal = (later[0].signal_time_ms, later[0].entry) if later else None
        try:
            trade = run_candidate(cand, spec.simulator, minutes, funding, end_ms=end,
                                  times=times, reversal=reversal)
        except Exception as error:  # noqa: BLE001
            errors.append(f"settle {spec.slug} {cand.symbol}: {error}")
            return 0
        if trade.state == NO_DATA:
            # A hole in the candles is not an outcome: stay OPEN and look again next cycle.
            meta = {**(row.get("meta") or {}), "settle_note": f"no usable candles ({trade.reason})"}
            self.store.update_signal(row["id"], meta_json=meta)
            return 0
        fields = ledger.settlement_fields(trade, cand.signal_time_ms, row["risk_pct"] or RISK_PCT)
        meta = {**(row.get("meta") or {}), **fields.pop("meta")}
        self.store.update_signal(row["id"], meta_json=meta, **fields)
        return int(fields["status"] != "OPEN")

    # --- markouts -----------------------------------------------------------------------
    def fill_markouts(self, data: ArenaData, now: int) -> int:
        """Fill the 15m/1h/4h markouts of filled forward rows whose horizon has passed.

        Reuses the 1m candles settle() already read; rows older than a day past the 4h
        horizon are left to `perptail-arena-markout-backfill`.
        """
        def minutes_for(symbol: str, start: int, end: int) -> list[Any] | None:
            cached = self._minutes.get(symbol)
            if cached and cached[0] <= start and cached[1] >= end:
                return cached[2]
            return data.minutes(symbol, start, end) or None

        rows = self.store.signals("forward", newest_first=False)
        counts = fill_markouts(self.store, minutes_for, rows, now=now,
                               retry_window_ms=DAY_MS)
        return counts["updated"]

    # --- new setups ---------------------------------------------------------------------
    def evaluate_agent(self, spec: AgentSpec, agent_id: int, data: ArenaData,
                       rows: dict[str, dict[str, Any]], symbols: dict[str, SymbolData],
                       candidates: dict[tuple[str, str], list[Candidate]], now: int,
                       counts: dict[str, int], errors: list[str]) -> None:
        for symbol, sd in symbols.items():
            for cand in candidates.get((spec.slug, symbol), []):
                if not 0 <= now - cand.signal_time_ms <= MAX_SIGNAL_AGE_MS:
                    continue
                try:
                    self.decide(spec, agent_id, cand, data, rows.get(symbol), sd, now, counts)
                except Exception as error:  # noqa: BLE001
                    errors.append(f"{spec.slug} {symbol}: {error}\n{traceback.format_exc()}")

    def decide(self, spec: AgentSpec, agent_id: int, cand: Candidate, data: ArenaData,
               row: dict[str, Any] | None, sd: SymbolData, now: int,
               counts: dict[str, int]) -> None:
        when = to_iso(cand.signal_time_ms)
        if self.store.signal_exists(agent_id, "forward", cand.symbol, cand.side, when or ""):
            return
        if cand.hold_reason:
            self.store.insert_signal(**ledger.hold_fields(
                agent_id=agent_id, mode="forward", cand=cand,
                ai_note=f"HOLD: {cand.hold_reason}"))
            counts["hold"] += 1
            return
        if self.store.has_open(agent_id, cand.symbol, cand.side):
            return
        token = data.token(cand.symbol)
        snapshot, sources = build_snapshot(cand.symbol, row, sd.candles,
                                           data.candle_detail.get(cand.symbol, ""), token, now)
        ai = self.ask_gate(spec, cand, snapshot)
        risk_pct = RISK_PCT * (0.5 if ai["decision"] == "REDUCE_SIZE" else 1.0)
        request, risk = check(cand, spec, quote_for(row), token, risk_pct=risk_pct)
        guard_block = spec.guardrail_enabled and risk["blocked"]
        ai_block = ai["decision"] == "REJECT"
        status = "BLOCKED" if guard_block or ai_block else "OPEN"
        fields = ledger.signal_fields(
            agent_id=agent_id, mode="forward", spec=spec, cand=cand, request=request, risk=risk,
            status=status, ai=ai, sources=sources, token=token, recorded_at=utc_now(),
            extra_meta={"blocked_by": "guardrail" if guard_block else "ai" if ai_block else None,
                        "guardrail_would_block": bool(risk["blocked"]),
                        "unfiltered": bool(risk["blocked"]) and not spec.guardrail_enabled,
                        "size_factor": risk_pct / RISK_PCT})
        if ai_block:
            fields["guardrail_reasons_json"] = [
                *failed_checks(risk),
                {"check_id": "ai_gate", "message": ai["rationale"], "hard": True}]
        signal_id = self.store.insert_signal(**fields)
        if signal_id is None:
            return
        counts["generated"] += 1
        counts["blocked"] += int(status == "BLOCKED")
        self.prove(signal_id, fields, counts)

    def ask_gate(self, spec: AgentSpec, cand: Candidate,
                 snapshot: dict[str, Any]) -> dict[str, Any]:
        """Layer 2. Control agents bypass it; a failing gate approves (and says so)."""
        if not spec.guardrail_enabled:
            return CONTROL_AI
        info = {"symbol": cand.symbol, "side": cand.side, "entry": cand.entry,
                "entry_edges": list(cand.entry_edges), "stop": cand.stop,
                "targets": list(cand.targets), "kind": cand.kind, "note": cand.note,
                "signal_time": to_iso(cand.signal_time_ms)}
        try:
            out = self.evaluate(spec.slug, info, snapshot)
            if out.get("decision") in DECISIONS and isinstance(out.get("rationale"), str):
                return {"decision": out["decision"], "rationale": out["rationale"],
                        "model": out.get("model")}
            raise ValueError("gate returned an invalid answer")
        except Exception as error:  # noqa: BLE001
            return {"decision": "APPROVE", "model": None,
                    "rationale": f"AI gate unavailable ({type(error).__name__}); the "
                                 "deterministic signal and the hard guardrail decided."}

    # --- proofs -------------------------------------------------------------------------
    def prove(self, signal_id: int, fields: dict[str, Any], counts: dict[str, int]) -> None:
        """Send the Memo proof (never raises); keep the attempt count for retries."""
        self._tried.add(signal_id)
        meta = dict(fields["meta_json"])
        meta["proof_attempts"] = meta.get("proof_attempts", 0) + 1
        meta["last_proof_attempt_at"] = to_iso(self.clock())
        sig = None
        try:
            sig = self.send_proof(json.loads(fields["canonical_payload_json"]))
        except Exception as error:  # noqa: BLE001
            log.warning("arena: proof failed for signal %s: %s", signal_id, type(error).__name__)
        self.store.update_signal(signal_id, solana_tx_sig=sig, meta_json=meta)
        counts["proofs"] += int(bool(sig))

    def retry_proofs(self, counts: dict[str, int], errors: list[str]) -> None:
        for row in self.store.missing_proofs(MAX_PROOF_ATTEMPTS + len(self._tried),
                                             self.clock()):
            if row["id"] in self._tried:
                continue
            self.prove(row["id"], {"canonical_payload_json": row["canonical_payload_json"],
                                   "meta_json": row.get("meta") or {}}, counts)

    # --- equity -------------------------------------------------------------------------
    def snapshot_equity(self, agent_ids: dict[str, int], now: int) -> None:
        for spec in AGENTS:
            rows = self.store.signals("forward", agent_slug=spec.slug, newest_first=False)
            closed = sorted((r["closed_at"], r["realized_pnl_usd"]) for r in rows
                            if r["status"].startswith("CLOSED") and r["realized_pnl_usd"]
                            is not None)
            last = ledger.equity_points(closed, to_iso(now) or "")[-1]
            # filled open trades only, same meaning as the overview open_count
            open_count = sum(r["status"] == "OPEN" and bool((r.get("meta") or {}).get(
                "filled", True)) for r in rows)
            self.store.add_equity(agent_ids[spec.slug], "forward", to_iso(now) or "",
                                  last["equity_usd"], last["cumulative_r"], last["drawdown_r"],
                                  open_count)


def sleep_until_next_cycle(offset_s: int = 45) -> None:
    """Wait for the next 15m boundary plus a few seconds (the closed bar must be published)."""
    now = now_ms()
    wake = boundary(now, "15m", 1) + offset_s * 1000
    time.sleep(max(1.0, (wake - now) / 1000))


def main(argv: list[str] | None = None) -> int:
    """Entry point for `uv run perptail-arena-daemon [--once]`."""
    parser = argparse.ArgumentParser(description="PerpTail Arena forward-test daemon")
    parser.add_argument("--once", action="store_true", help="run one cycle and exit")
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--offset-s", type=int, default=45,
                        help="seconds after each 15m bar close to start a cycle")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    runner = Runner(Store(args.db), data_factory())
    if args.once:
        result = runner.run_cycle()
        print(json.dumps({k: v for k, v in result.items() if k != "errors"}
                         | {"errors": len(result["errors"])}))
        for message in result["errors"]:
            print("note:", message.splitlines()[0])
        return 0 if result["status"] != "failed" else 1
    while True:
        try:
            runner.run_cycle()
        except Exception:  # noqa: BLE001 - never let the daemon die
            log.exception("arena cycle crashed")
        sleep_until_next_cycle(args.offset_s)


if __name__ == "__main__":
    raise SystemExit(main())
