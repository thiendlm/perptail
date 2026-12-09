"""One-off repair (`perptail-arena-repair`): reopen forward rows that were wrongly settled.

Before the fix, a late 1-minute candle feed made the engine report "missing_candles" and the
runner stored the trade as EXPIRED with no `closed_at`. This reopens those rows (status OPEN,
outcome fields cleared); the daemon then settles them properly on its next cycle, by replaying
the 1-minute candles from the signal time. Dry run unless `--apply`.
"""

from __future__ import annotations

import argparse
from typing import Any

from perptail.arena.store import Store


def wrongly_settled(store: Store) -> list[dict[str, Any]]:
    """Forward EXPIRED rows with no closing time: never a real 3-day expiry."""
    return [r for r in store.signals("forward", status="EXPIRED", newest_first=False)
            if not r["closed_at"]]


def repair(store: Store, apply: bool = False) -> list[str]:
    """Report (and with `apply` fix) every wrongly settled row; returns the log lines."""
    lines = []
    for row in wrongly_settled(store):
        label = (f"#{row['id']} {row['agent_slug']} {row['symbol']} {row['side']} "
                 f"{row['signal_time']}")
        if store.has_open(row["agent_id"], row["symbol"], row["side"]):
            lines.append(f"skip {label}: the agent already has another OPEN trade there")
            continue
        lines.append(f"{'reopen' if apply else 'would reopen'} {label}")
        if apply:
            meta = {k: v for k, v in (row.get("meta") or {}).items()
                    if k not in {"unsettled", "close_reason"}}
            meta["repaired"] = "reopened: was wrongly settled as EXPIRED on a candle gap"
            store.update_signal(row["id"], status="OPEN", closed_at=None, realized_r=None,
                                realized_pnl_usd=None, meta_json=meta)
    return lines or ["nothing to repair"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reopen wrongly settled forward rows")
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--apply", action="store_true", help="write the fix (default: dry run)")
    args = parser.parse_args(argv)
    for line in repair(Store(args.db), args.apply):
        print(line)
    if not args.apply:
        print("dry run: nothing written, add --apply")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
