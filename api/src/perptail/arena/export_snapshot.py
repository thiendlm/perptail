"""Export the Arena store as a recorded snapshot (same JSON shapes as the API / web fixture).

`perptail-arena-export-snapshot [--db PATH] [--out-dir DIR]` writes `arena-snapshot.json` to
`docs/data/` and `arena.json` to `web/fixtures/`. Numbers come from `ArenaService`, so they are
identical to the live API. A safety pass runs first: if anything looks like a secret or a local
path, nothing is written.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from perptail.arena.service import MODES, ArenaService
from perptail.arena.store import Store
from perptail.arena.strategies import AGENTS
from perptail.attribution import with_attributions
from perptail.models import now_ms, to_iso

REPO_ROOT = Path(__file__).resolve().parents[4]
FEED_CAP = 100  # newest signals kept per mode (keeps both files under 2 MB)
AGENT_TRADES_CAP = 10  # newest trades kept per agent and mode in the agent details
PROVENANCE_NOTE = ("Exported from the PerpTail Arena SQLite store (CoinGecko live data + "
                   "1m worst-case simulator + Solana Devnet Memo proofs).")

# (label, pattern) pairs the safety pass refuses to write.
FORBIDDEN: list[tuple[str, re.Pattern[str]]] = [
    ("CoinGecko API key", re.compile(r"CG-[A-Za-z0-9]{8,}")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z_\-]{8,}")),
    ("Anthropic key", re.compile(r"sk-ant", re.IGNORECASE)),
    ("ngrok URL or token", re.compile(r"ngrok", re.IGNORECASE)),
    ("local path", re.compile(r"/Users/|/home/|[A-Za-z]:\\")),
    (".local hostname", re.compile(r"\.local\b", re.IGNORECASE)),
]


class UnsafeSnapshot(ValueError):
    """The snapshot contains something that must not be published."""


def _walk(value: Any, where: str) -> list[str]:
    """Every problem found in a JSON value, each as 'where: what'."""
    problems: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            problems += _walk(str(key), f"{where} (key)")
            problems += _walk(item, f"{where}.{key}")
    elif isinstance(value, list):
        if len(value) in (32, 64) and all(
                isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 255 for v in value):
            problems.append(f"{where}: looks like a keypair byte array")
        for index, item in enumerate(value):
            problems += _walk(item, f"{where}[{index}]")
    elif isinstance(value, str):
        problems += [f"{where}: {label}" for label, pattern in FORBIDDEN
                     if pattern.search(value)]
    return problems


def safety_check(snapshot: dict[str, Any]) -> None:
    """Raise UnsafeSnapshot (listing where, never the secret itself) if anything is unsafe."""
    problems = _walk(snapshot, "snapshot")
    if problems:
        shown = "\n  ".join(problems[:20])
        raise UnsafeSnapshot(f"refusing to write the snapshot, {len(problems)} problem(s):"
                             f"\n  {shown}")


def build_snapshot(store: Store, *, feed_cap: int = FEED_CAP,
                   agent_trades_cap: int = AGENT_TRADES_CAP) -> dict[str, Any]:
    """The whole snapshot as a dict (no file is written)."""
    service = ArenaService(store)
    snapshot: dict[str, Any] = {
        "snapshot_mode": "recorded_snapshot",
        "snapshot_generated_at_utc": to_iso(now_ms()),
        "provenance_note": PROVENANCE_NOTE,
        "note": "Recorded snapshot of the PerpTail Arena store (not live).",
    }
    for mode in MODES:
        sources = service.sources(mode)
        snapshot[mode] = {
            "overview": with_attributions(service.overview(mode), sources),
            "equity_curves": with_attributions(service.equity_curves(mode), sources),
            "feed": with_attributions(service.feed(mode, None, None, feed_cap), sources),
        }
    all_sources = service.sources("forward") | service.sources("backtest")
    agents: dict[str, Any] = {}
    for agent in AGENTS:
        per_mode = {}
        for mode in MODES:
            detail = service.agent_detail(agent.slug, mode)
            detail["trades"] = detail["trades"][:agent_trades_cap]  # already newest first
            per_mode[mode] = with_attributions(detail, all_sources)
        agents[agent.slug] = per_mode
    snapshot["agents"] = agents
    return snapshot


def write_snapshot(snapshot: dict[str, Any], out_dir: Path | None = None) -> list[Path]:
    """Safety-check, then write both files. Returns the paths written."""
    safety_check(snapshot)
    if out_dir:
        targets = [out_dir / "arena-snapshot.json", out_dir / "arena.json"]
    else:
        targets = [REPO_ROOT / "docs" / "data" / "arena-snapshot.json",
                   REPO_ROOT / "web" / "fixtures" / "arena.json"]
    text = json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False) + "\n"
    for path in targets:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    return targets


def main(argv: list[str] | None = None) -> int:
    """Entry point for `uv run perptail-arena-export-snapshot`."""
    parser = argparse.ArgumentParser(description="Export the Arena store as a recorded snapshot")
    parser.add_argument("--db", default=None, help="SQLite path (default ARENA_DB)")
    parser.add_argument("--out-dir", default=None,
                        help="write both files here instead of docs/data and web/fixtures")
    parser.add_argument("--feed-cap", type=int, default=FEED_CAP,
                        help="newest signals kept per mode")
    args = parser.parse_args(argv)
    snapshot = build_snapshot(Store(args.db), feed_cap=args.feed_cap)
    try:
        paths = write_snapshot(snapshot, Path(args.out_dir) if args.out_dir else None)
    except UnsafeSnapshot as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    for path in paths:
        print(f"wrote {path} ({path.stat().st_size / 1e6:.2f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
