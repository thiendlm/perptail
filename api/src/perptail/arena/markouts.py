"""Arena markouts: fill the `markout_*_r` columns of stored signals from 1-minute candles.

Used by the daemon (every cycle), the backtest (while simulating) and the backfill CLI
(`perptail-arena-markout-backfill`). Only the three markout columns are ever written, and
only when they are empty, so running it twice changes nothing.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from collections.abc import Callable, Sequence
from typing import Any

from perptail.arena.sim import Trade, run_candidate
from perptail.arena.store import MARKOUT_COLUMNS, Store
from perptail.arena.strategies import AGENT_BY_SLUG
from perptail.markout import HORIZONS_MS, MAX_GAP_MS, compute_markouts
from perptail.models import DAY_MS, Candle, boundary, now_ms, to_ms

FILLED = ("OPEN", "CLOSED_TP", "CLOSED_SL")
HORIZON_COLUMNS = dict(zip(HORIZONS_MS, MARKOUT_COLUMNS, strict=True))
LIMIT_WAIT_MS = 3 * DAY_MS  # a limit setup may fill up to 3 days after the signal
MinutesFn = Callable[[str, int, int], "Sequence[Candle] | None"]


def trade_markouts(trade: Trade, side: str, stop: float,
                   minutes: Sequence[Candle]) -> dict[str, float | None]:
    """Markout columns for a simulated trade (all None when it never filled)."""
    if not trade.filled or trade.fill_time_ms is None or trade.entry_avg is None:
        return dict.fromkeys(MARKOUT_COLUMNS)
    marks = compute_markouts(side, trade.entry_avg, stop, trade.fill_time_ms, minutes)
    return {HORIZON_COLUMNS[h]: m.r for h, m in marks.items()}


def anchor(row: dict[str, Any]) -> tuple[int, float] | None:
    """(fill time ms, entry price) of a row without replaying it, or None if unknown."""
    meta = row.get("meta") or {}
    if meta.get("fill_at") and meta.get("entry_avg"):
        return to_ms(meta["fill_at"]), float(meta["entry_avg"])
    if meta.get("kind") == "confluence" and row["entry_price"]:
        return to_ms(row["signal_time"]), float(row["entry_price"])  # market entry at the post
    return None


def missing(row: dict[str, Any], now: int, anchor_ms: int | None) -> bool:
    """True when a column is empty and its horizon (plus the gap allowance) has passed."""
    if anchor_ms is None:
        return any(row[c] is None for c in MARKOUT_COLUMNS)
    return any(row[HORIZON_COLUMNS[h]] is None and now >= anchor_ms + ms + MAX_GAP_MS
               for h, ms in HORIZONS_MS.items())


def fill_markouts(store: Store, minutes_for: MinutesFn, rows: Sequence[dict[str, Any]], *,
                  now: int, retry_window_ms: int | None = None,
                  dry_run: bool = False) -> dict[str, int]:
    """Compute and store the missing markouts of filled rows; returns counts.

    `minutes_for(symbol, start_ms, end_ms)` returns 1m candles (or None on an error).
    `retry_window_ms`: skip rows whose 4h horizon is older than this (the daemon's limit).
    """
    todo: dict[str, list[tuple[dict[str, Any], tuple[int, float] | None]]] = defaultdict(list)
    for row in rows:
        if row["status"] not in FILLED or row["stop_loss"] is None:
            continue
        known = anchor(row)
        if not missing(row, now, known[0] if known else None):
            continue
        if known and retry_window_ms is not None and \
                now - (known[0] + HORIZONS_MS["4h"]) > retry_window_ms:
            continue
        todo[row["symbol"]].append((row, known))
    counts = {"rows": 0, "updated": 0, "unreadable": 0}
    for symbol, items in todo.items():
        starts = [to_ms(r["signal_time"]) if k is None else k[0] for r, k in items]
        ends = [(s + LIMIT_WAIT_MS if k is None else s) + HORIZONS_MS["4h"] + 2 * MAX_GAP_MS
                for s, (_, k) in zip(starts, items, strict=True)]
        minutes = minutes_for(symbol, min(starts), min(max(ends), boundary(now, "1m")))
        counts["rows"] += len(items)
        if not minutes:
            counts["unreadable"] += len(items)
            continue
        for row, known in items:
            fields = _row_fields(row, known, minutes, now)
            if fields:
                counts["updated"] += 1
                if not dry_run:
                    store.update_signal(row["id"], **fields)
    return counts


def _row_fields(row: dict[str, Any], known: tuple[int, float] | None,
                minutes: Sequence[Candle], now: int) -> dict[str, float]:
    """The new (previously empty) markout values of one row."""
    if known is None:  # limit setup: replay it to learn when and where it filled
        spec = AGENT_BY_SLUG.get(row["agent_slug"])
        if spec is None:
            return {}
        from perptail.arena.runner import candidate_from_row  # runner imports this module

        cand = candidate_from_row(row)
        try:
            trade = run_candidate(cand, spec.simulator, minutes, [], end_ms=now)
        except Exception:  # noqa: BLE001 - one odd row must not stop the backfill
            return {}
        if not trade.filled or trade.fill_time_ms is None or trade.entry_avg is None:
            return {}
        known = (trade.fill_time_ms, trade.entry_avg)
    marks = compute_markouts(row["side"], known[1], row["stop_loss"], known[0], minutes)
    return {HORIZON_COLUMNS[h]: m.r for h, m in marks.items()
            if m.r is not None and row[HORIZON_COLUMNS[h]] is None}


def main(argv: list[str] | None = None) -> int:
    """Entry point for `uv run perptail-arena-markout-backfill [--dry-run]`."""
    from perptail.arena.backtest import data_factory

    parser = argparse.ArgumentParser(description="Fill markouts of existing Arena rows")
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--dry-run", action="store_true", help="only print the counts")
    args = parser.parse_args(argv)
    store = Store(args.db)
    data = data_factory()()
    return run_backfill(store, data.minutes, dry_run=args.dry_run)


def run_backfill(store: Store, minutes_for: MinutesFn, *, dry_run: bool = False,
                 now: int | None = None) -> int:
    """Backfill both modes and print one line of counts per mode."""
    now = now if now is not None else now_ms()
    for mode in ("forward", "backtest"):
        rows = store.signals(mode, newest_first=False)
        counts = fill_markouts(store, minutes_for, rows, now=now, dry_run=dry_run)
        label = "would update" if dry_run else "updated"
        print(f"{mode}: {counts['rows']} rows need markouts, {label} {counts['updated']}, "
              f"unreadable {counts['unreadable']}")
    return 0

