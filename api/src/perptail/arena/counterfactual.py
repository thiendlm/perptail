"""Forward counterfactual simulation for BLOCKED Arena signals.

Replays each forward `BLOCKED` setup on real 1-minute candles using the exact same
simulator (`perptail.arena.sim.run_candidate`), limit-fill rules, SL/TP split, fees,
funding and max-hold limits as live settlement. Results are stored strictly inside
`meta_json["counterfactual"]`; the row's status (`BLOCKED`), `realized_r`,
`canonical_payload_json`, `proof_hash` and `solana_tx_sig` are never touched.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from perptail.arena import ledger
from perptail.arena.data import ArenaData
from perptail.arena.sim import CLOSED, EXPIRED, NO_DATA, OPEN, Trade, run_candidate
from perptail.arena.store import Store
from perptail.arena.strategies import (
    AGENT_BY_SLUG,
    WARMUP_DAYS,
    Candidate,
    SymbolData,
    evaluate_agent_at_bar,
)
from perptail.models import DAY_MS, MINUTE_MS, boundary, now_ms, to_iso, to_ms

METHOD = "forward-1m-sim"
FINAL_STATUSES = frozenset({
    "CLOSED_TP",
    "CLOSED_SL",
    "CLOSED_TP_THEN_STOP",
    "CLOSED_TIME",
    "CLOSED_REVERSAL",
    "EXPIRED",
    "UNFILLED",
})


def closed_status_from_reason(reason: str | None, net_r: float | None = None) -> str:
    """Map a simulator close `reason` to a counterfactual status label."""
    r = (reason or "").strip().lower()
    if r in {"tp", "tp3"}:
        return "CLOSED_TP"
    if r in {"stop", "sl"}:
        return "CLOSED_SL"
    if r == "tp_then_stop":
        return "CLOSED_TP_THEN_STOP"
    if r in {"time", "forced"}:
        return "CLOSED_TIME"
    if r == "reversal":
        return "CLOSED_REVERSAL"
    return "CLOSED_TP" if (net_r or 0.0) > 0 else "CLOSED_SL"


def needs_simulation(row: Mapping[str, Any]) -> bool:
    """True when a forward BLOCKED row has no settled counterfactual yet."""
    if row["mode"] != "forward" or row["status"] != "BLOCKED":
        return False
    cf = (row.get("meta") or {}).get("counterfactual")
    if not isinstance(cf, dict):
        return True
    return cf.get("status") not in FINAL_STATUSES


def counterfactual_record(trade: Trade | None, cand_time_ms: int,
                          simulated_at: str | None) -> dict[str, Any]:
    """Convert a simulator `Trade` (or None if no candles) into `meta.counterfactual`."""
    if trade is None or trade.state in (OPEN, NO_DATA):
        return {
            "net_r": None,
            "status": "PENDING",
            "closed_at": None,
            "simulated_at": simulated_at,
            "method": METHOD,
            "state": trade.state if trade is not None else NO_DATA,
            "reason": trade.reason if trade is not None else "no_data",
        }
    if trade.state == CLOSED:
        net_r = float(trade.net_r or 0.0)
        return {
            "net_r": net_r,
            "status": closed_status_from_reason(trade.reason, net_r),
            "closed_at": to_iso(trade.exit_time_ms),
            "simulated_at": simulated_at,
            "method": METHOD,
            "state": trade.state,
            "reason": trade.reason,
        }
    if trade.state == EXPIRED:
        return {
            "net_r": None,
            "status": "UNFILLED" if not trade.filled else "EXPIRED",
            "closed_at": to_iso(cand_time_ms + ledger.LIMIT_EXPIRY_MS),
            "simulated_at": simulated_at,
            "method": METHOD,
            "state": trade.state,
            "reason": trade.reason,
        }
    return {
        "net_r": None,
        "status": "PENDING",
        "closed_at": None,
        "simulated_at": simulated_at,
        "method": METHOD,
        "state": trade.state,
        "reason": trade.reason,
    }


def _candidate_from_row(row: Mapping[str, Any]) -> Candidate:
    """Rebuild a `Candidate` from a stored signal row (same logic as runner.candidate_from_row)."""
    meta = row.get("meta") or {}
    return Candidate(
        row["agent_slug"], row["symbol"], row["side"], to_ms(row["signal_time"]),
        meta.get("ref_price") or row["entry_price"], row["entry_price"],
        tuple(row.get("entry_edges") or ()), row["stop_loss"], tuple(row["targets"] or ()),
        tuple(row["tp_split"]) if row.get("tp_split") else None, meta.get("kind", ""), "",
    )


def _confluence_candidates(data: ArenaData, rows: Sequence[dict[str, Any]],
                           end_15m: int) -> dict[tuple[str, str], list[Candidate]]:
    """Load 15m candles to detect opposite-side confluence reversals for blocked confluence rows."""
    pairs = {(r["agent_slug"], r["symbol"]) for r in rows
             if (r.get("meta") or {}).get("kind") == "confluence"}
    if not pairs:
        return {}
    by_sym: dict[str, SymbolData] = {}
    for symbol in sorted({sym for _, sym in pairs}):
        fifteen = data.candles_15m(symbol, end_15m - WARMUP_DAYS * DAY_MS, end_15m)
        if fifteen is None or len(fifteen.candles) < 600:
            continue
        by_sym[symbol] = SymbolData(symbol, fifteen.candles, [], False)
    out: dict[tuple[str, str], list[Candidate]] = {}
    for slug, symbol in pairs:
        spec = AGENT_BY_SLUG.get(slug)
        sd = by_sym.get(symbol)
        if spec is None or sd is None:
            continue
        try:
            out[(slug, symbol)] = evaluate_agent_at_bar(spec, sd, end_15m)
        except Exception:  # noqa: BLE001 - reversal lookup must not abort counterfactual sim
            continue
    return out


def fill_counterfactuals(
    store: Store,
    data: ArenaData,
    *,
    now: int,
    candidates: Mapping[tuple[str, str], list[Candidate]] | None = None,
    minutes_cache: Mapping[str, tuple[int, int, list[Any]]] | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Simulate every pending forward BLOCKED signal and store `meta.counterfactual`."""
    blocked_rows = [
        r for r in store.signals("forward", status="BLOCKED", newest_first=False)
        if needs_simulation(r)
    ]
    counts: dict[str, Any] = {
        "checked": len(blocked_rows),
        "updated": 0,
        "settled": 0,
        "pending": 0,
        "errors": [],
        "results": [],
    }
    if not blocked_rows:
        return counts

    end = boundary(now, "1m")
    simulated_at = to_iso(now)
    cands = (
        candidates
        if candidates is not None
        else _confluence_candidates(data, blocked_rows, boundary(now, "15m"))
    )

    by_symbol: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in blocked_rows:
        by_symbol[row["symbol"]].append(row)

    for symbol, rows in by_symbol.items():
        first = min(to_ms(r["signal_time"]) for r in rows)
        cached = (minutes_cache or {}).get(symbol)
        if cached and cached[0] <= first and cached[1] >= end:
            minutes = cached[2]
        else:
            minutes = data.minutes(symbol, first, end)
        if not minutes:
            for row in rows:
                cf = counterfactual_record(None, to_ms(row["signal_time"]), simulated_at)
                counts["pending"] += 1
                counts["results"].append({"id": row["id"], "symbol": symbol, **cf})
                if not dry_run:
                    meta = {**(row.get("meta") or {}), "counterfactual": cf}
                    store.update_signal(row["id"], meta_json=meta)
                    counts["updated"] += 1
            continue

        times = [c.open_time_ms for c in minutes]
        data_end = min(end, minutes[-1].open_time_ms + MINUTE_MS)
        funding = data.funding_history(symbol, first, now)

        for row in rows:
            spec = AGENT_BY_SLUG.get(row["agent_slug"])
            if spec is None or row["entry_price"] is None or row["stop_loss"] is None:
                continue
            cand = _candidate_from_row(row)
            reversal = None
            if cand.kind == "confluence":
                later = [c for c in cands.get((spec.slug, cand.symbol), [])
                         if c.signal_time_ms > cand.signal_time_ms and c.side != cand.side]
                reversal = (later[0].signal_time_ms, later[0].entry) if later else None
            try:
                trade = run_candidate(
                    cand, spec.simulator, minutes, funding,
                    end_ms=data_end, times=times, reversal=reversal,
                )
            except Exception as error:  # noqa: BLE001
                counts["errors"].append(
                    f"counterfactual {spec.slug} {symbol} #{row['id']}: {error}"
                )
                continue
            cf = counterfactual_record(trade, cand.signal_time_ms, simulated_at)
            if cf["status"] in FINAL_STATUSES:
                counts["settled"] += 1
            else:
                counts["pending"] += 1
            counts["results"].append({"id": row["id"], "symbol": symbol, **cf})
            if not dry_run:
                meta = {**(row.get("meta") or {}), "counterfactual": cf}
                store.update_signal(row["id"], meta_json=meta)
                counts["updated"] += 1

    return counts


def run_backfill(store: Store, data: ArenaData, *, dry_run: bool = False,
                 now: int | None = None) -> dict[str, Any]:
    """Backfill forward BLOCKED counterfactuals and return summary counts."""
    now_val = now if now is not None else now_ms()
    counts = fill_counterfactuals(store, data, now=now_val, dry_run=dry_run)
    action = "would update" if dry_run else "updated"
    print(
        f"forward blocked counterfactuals: checked {counts['checked']}, "
        f"{action} {counts['updated']}, settled {counts['settled']}, "
        f"pending {counts['pending']}"
    )
    for row in counts["results"]:
        r_str = f"{row['net_r']:+.2f}R" if row["net_r"] is not None else "—"
        print(f"  #{row['id']} {row['symbol']} -> {row['status']} ({r_str})")
    for err in counts["errors"]:
        print(f"  error: {err}")
    return counts


def main(argv: list[str] | None = None) -> int:
    """Entry point for `uv run perptail-arena-counterfactual-backfill --db <path>`."""
    from perptail.arena.backtest import data_factory

    parser = argparse.ArgumentParser(
        description="Simulate forward counterfactual outcomes for BLOCKED Arena signals"
    )
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--dry-run", action="store_true", help="simulate without writing to DB")
    args = parser.parse_args(argv)
    store = Store(args.db)
    data = data_factory()()
    run_backfill(store, data, dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
