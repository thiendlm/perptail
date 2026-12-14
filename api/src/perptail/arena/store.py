"""SQLite persistence for the Arena (stdlib `sqlite3`; all times ISO-8601 UTC).

Tables follow docs "Agent Arena" spec 4.2: `arena_agents`, `arena_signals`,
`arena_equity_snapshots`, `arena_runs`. Two columns are additions: `signal_time` (the bar
close the setup was posted at; with the unique index it makes a re-run idempotent) and
`meta_json` (close reason, counterfactual R of a blocked setup, proof attempts...).

A connection is opened per call (WAL mode), so the daemon can write while the API reads.
Columns ending in `_json` accept any JSON-able value and come back decoded without the suffix.
"""

from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from perptail.config import API_DIR, setting
from perptail.models import to_iso, to_ms

SCHEMA = """
CREATE TABLE IF NOT EXISTS arena_agents (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  style TEXT NOT NULL,
  description TEXT NOT NULL,
  strategy_config_json TEXT NOT NULL,
  guardrail_enabled INTEGER NOT NULL,
  initial_capital REAL NOT NULL DEFAULT 10000.0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS arena_signals (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES arena_agents(id),
  mode TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  status TEXT NOT NULL,
  signal_time TEXT NOT NULL,
  entry_price REAL, entry_edges_json TEXT, stop_loss REAL, targets_json TEXT,
  tp_split_json TEXT,
  leverage REAL, risk_pct REAL, position_size_usd REAL,
  guardrail_passed INTEGER,
  guardrail_reasons_json TEXT,
  estimated_risk_saved_pct REAL,
  coingecko_sources_json TEXT,
  ai_decision TEXT, ai_rationale TEXT,
  canonical_payload_json TEXT, proof_hash TEXT, solana_tx_sig TEXT,
  realized_r REAL, realized_pnl_usd REAL, fees_r REAL, funding_r REAL,
  opened_at TEXT NOT NULL, closed_at TEXT,
  meta_json TEXT,
  markout_15m_r REAL, markout_1h_r REAL, markout_4h_r REAL
);
CREATE UNIQUE INDEX IF NOT EXISTS arena_signal_once
  ON arena_signals(agent_id, mode, symbol, side, signal_time);
CREATE UNIQUE INDEX IF NOT EXISTS arena_one_open_forward
  ON arena_signals(agent_id, symbol, side) WHERE mode = 'forward' AND status = 'OPEN';
CREATE INDEX IF NOT EXISTS arena_signal_mode ON arena_signals(mode, opened_at);
CREATE TABLE IF NOT EXISTS arena_equity_snapshots (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES arena_agents(id),
  mode TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  equity_usd REAL NOT NULL,
  cumulative_r REAL NOT NULL,
  drawdown_r REAL NOT NULL,
  open_positions_count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS arena_equity_lookup ON arena_equity_snapshots(agent_id, mode, timestamp);
CREATE TABLE IF NOT EXISTS arena_runs (
  id INTEGER PRIMARY KEY,
  run_type TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  signals_generated INTEGER NOT NULL DEFAULT 0,
  signals_blocked INTEGER NOT NULL DEFAULT 0,
  proofs_sent INTEGER NOT NULL DEFAULT 0,
  error_log TEXT
);
"""


# Columns added after the first release: added to an existing database when missing.
MARKOUT_COLUMNS = ("markout_15m_r", "markout_1h_r", "markout_4h_r")


def migrate(conn: sqlite3.Connection) -> None:
    """Idempotent: add the markout columns to an older `arena_signals` (data is kept)."""
    have = {row[1] for row in conn.execute("PRAGMA table_info(arena_signals)")}
    for column in MARKOUT_COLUMNS:
        if column not in have:
            conn.execute(f"ALTER TABLE arena_signals ADD COLUMN {column} REAL")


# Stored exactly as hashed: never decoded (re-encoding could change a byte).
RAW_TEXT = {"canonical_payload_json"}


PROOF_FAST_ATTEMPTS = 5  # retried every cycle
PROOF_RETRY_EVERY_MS = 60 * 60 * 1000  # then at most once an hour
PROOF_GIVE_UP_MS = 48 * 60 * 60 * 1000  # and never later than 48 h after the signal
STUCK_RUN_MS = 30 * 60 * 1000  # a run still 'running' after 30 min was interrupted


def _proof_due(row: dict[str, Any], now_ms: int) -> bool:
    """True when this unproven signal should get another proof attempt now."""
    meta = row.get("meta") or {}
    if meta.get("proof_attempts", 0) < PROOF_FAST_ATTEMPTS:
        return True
    if now_ms - to_ms(row["signal_time"]) > PROOF_GIVE_UP_MS:
        return False
    last = meta.get("last_proof_attempt_at")
    return not last or now_ms - to_ms(last) >= PROOF_RETRY_EVERY_MS


def utc_now() -> str:
    """Current time, ISO-8601 UTC."""
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def default_path() -> Path:
    """ARENA_DB, or api/data/arena.db."""
    return Path(setting("ARENA_DB") or API_DIR / "data" / "arena.db")


def _decode(row: sqlite3.Row) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key in row.keys():  # noqa: SIM118 (sqlite3.Row is not a mapping)
        value = row[key]
        if key.endswith("_json") and key not in RAW_TEXT:
            out[key.removesuffix("_json")] = json.loads(value) if value else None
        else:
            out[key] = value
    return out


def _encode(fields: dict[str, Any]) -> dict[str, Any]:
    return {k: (json.dumps(v) if k.endswith("_json") and not isinstance(v, str) else v)
            for k, v in fields.items()}


class Store:
    """The Arena database."""

    def __init__(self, path: str | os.PathLike[str] | None = None) -> None:
        self.path = Path(path) if path else default_path()
        self._ready = False

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """A connection that commits on success; the schema is created on first use."""
        if not self._ready:
            self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        try:
            if not self._ready:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.executescript(SCHEMA)
                migrate(conn)
                self._ready = True
            yield conn
            conn.commit()
        finally:
            conn.close()

    # --- agents -------------------------------------------------------------------------
    def upsert_agent(self, slug: str, name: str, style: str, description: str,
                     config: dict[str, Any], guardrail_enabled: bool,
                     initial_capital: float = 10_000.0) -> int:
        """Create or refresh an agent row; returns its id."""
        with self.connect() as conn:
            conn.execute(
                """INSERT INTO arena_agents (slug, name, style, description, strategy_config_json,
                   guardrail_enabled, initial_capital, created_at) VALUES (?,?,?,?,?,?,?,?)
                   ON CONFLICT(slug) DO UPDATE SET name=excluded.name, style=excluded.style,
                   description=excluded.description,
                   strategy_config_json=excluded.strategy_config_json,
                   guardrail_enabled=excluded.guardrail_enabled""",
                (slug, name, style, description, json.dumps(config), int(guardrail_enabled),
                 initial_capital, utc_now()))
            return int(conn.execute("SELECT id FROM arena_agents WHERE slug=?",
                                    (slug,)).fetchone()["id"])

    def agents(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            return [_decode(r) for r in conn.execute("SELECT * FROM arena_agents ORDER BY id")]

    # --- signals ------------------------------------------------------------------------
    def insert_signal(self, **fields: Any) -> int | None:
        """Insert a signal; None when the same (agent, mode, symbol, side, signal_time) exists."""
        data = _encode(fields)
        names = ", ".join(data)
        marks = ", ".join("?" for _ in data)
        with self.connect() as conn:
            cursor = conn.execute(
                f"INSERT OR IGNORE INTO arena_signals ({names}) VALUES ({marks})",  # noqa: S608
                list(data.values()))
            return cursor.lastrowid if cursor.rowcount else None

    def update_signal(self, signal_id: int, **fields: Any) -> None:
        data = _encode(fields)
        sets = ", ".join(f"{k}=?" for k in data)
        with self.connect() as conn:
            conn.execute(f"UPDATE arena_signals SET {sets} WHERE id=?",  # noqa: S608
                         [*data.values(), signal_id])

    def get_signal(self, signal_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(self._signal_sql("WHERE s.id=?"), (signal_id,)).fetchone()
            return _decode(row) if row else None

    def signals(self, mode: str, *, agent_slug: str | None = None, status: str | None = None,
                limit: int | None = None, newest_first: bool = True) -> list[dict[str, Any]]:
        where, args = ["s.mode=?"], [mode]
        if agent_slug:
            where.append("a.slug=?")
            args.append(agent_slug)
        if status:
            where.append("s.status=?")
            args.append(status)
        order = "DESC" if newest_first else "ASC"
        sql = self._signal_sql("WHERE " + " AND ".join(where)
                               + f" ORDER BY s.signal_time {order}, s.id {order}")
        if limit:
            sql += f" LIMIT {int(limit)}"
        with self.connect() as conn:
            return [_decode(r) for r in conn.execute(sql, args)]

    @staticmethod
    def _signal_sql(tail: str) -> str:
        return ("SELECT s.*, a.slug AS agent_slug, a.name AS agent_name, "
                "a.guardrail_enabled AS agent_guardrail FROM arena_signals s "
                f"JOIN arena_agents a ON a.id = s.agent_id {tail}")

    def signal_exists(self, agent_id: int, mode: str, symbol: str, side: str,
                      signal_time: str) -> bool:
        with self.connect() as conn:
            return conn.execute(
                "SELECT 1 FROM arena_signals WHERE agent_id=? AND mode=? AND symbol=? AND "
                "side=? AND signal_time=?", (agent_id, mode, symbol, side, signal_time)
            ).fetchone() is not None

    def has_open(self, agent_id: int, symbol: str, side: str) -> bool:
        """True when this agent already holds an OPEN forward position on (symbol, side)."""
        with self.connect() as conn:
            return conn.execute(
                "SELECT 1 FROM arena_signals WHERE agent_id=? AND mode='forward' AND symbol=? "
                "AND side=? AND status='OPEN'", (agent_id, symbol, side)).fetchone() is not None

    def missing_proofs(self, limit: int = 5, now_ms: int | None = None) -> list[dict[str, Any]]:
        """Newest forward signals with a proof hash but no Solana signature (to retry).

        The first 5 attempts retry every cycle. After that a row is retried at most once an
        hour (``meta.last_proof_attempt_at``) and abandoned 48 h after its signal_time.
        """
        now = now_ms if now_ms is not None else to_ms(utc_now())
        sql = self._signal_sql("WHERE s.mode='forward' AND s.solana_tx_sig IS NULL AND "
                               "s.canonical_payload_json IS NOT NULL ORDER BY s.id DESC")
        with self.connect() as conn:
            rows = [_decode(r) for r in conn.execute(sql)]
        return [r for r in rows if _proof_due(r, now)][:limit]

    def source_tags(self, mode: str) -> set[str]:
        """Data sources ('coingecko', 'geckoterminal', 'binance') cited by a mode's signals."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT DISTINCT json_extract(j.value, '$.source') AS tag FROM arena_signals s, "
                "json_each(s.coingecko_sources_json) j WHERE s.mode=?", (mode,))
            return {r["tag"] for r in rows if r["tag"]}

    def delete_mode(self, mode: str, agent_id: int | None = None) -> None:
        """Remove signals and equity snapshots of a mode (used to refresh a backtest)."""
        extra, args = ("", [mode]) if agent_id is None else (" AND agent_id=?", [mode, agent_id])
        with self.connect() as conn:
            conn.execute(f"DELETE FROM arena_signals WHERE mode=?{extra}", args)  # noqa: S608
            conn.execute(f"DELETE FROM arena_equity_snapshots WHERE mode=?{extra}", args)  # noqa: S608

    # --- equity -------------------------------------------------------------------------
    def add_equity(self, agent_id: int, mode: str, timestamp: str, equity_usd: float,
                   cumulative_r: float, drawdown_r: float, open_positions: int) -> None:
        with self.connect() as conn:
            conn.execute(
                """INSERT INTO arena_equity_snapshots (agent_id, mode, timestamp, equity_usd,
                   cumulative_r, drawdown_r, open_positions_count) VALUES (?,?,?,?,?,?,?)""",
                (agent_id, mode, timestamp, equity_usd, cumulative_r, drawdown_r,
                 open_positions))

    def equity(self, mode: str, agent_id: int) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM arena_equity_snapshots WHERE mode=? AND "
                                "agent_id=? ORDER BY timestamp, id", (mode, agent_id))
            return [_decode(r) for r in rows]

    # --- runs ---------------------------------------------------------------------------
    def start_run(self, run_type: str) -> int:
        with self.connect() as conn:
            cursor = conn.execute("INSERT INTO arena_runs (run_type, started_at, status) "
                                  "VALUES (?,?, 'running')", (run_type, utc_now()))
            return int(cursor.lastrowid or 0)

    def finish_run(self, run_id: int, status: str, generated: int, blocked: int, proofs: int,
                   errors: list[str]) -> None:
        with self.connect() as conn:
            conn.execute(
                """UPDATE arena_runs SET finished_at=?, status=?, signals_generated=?,
                   signals_blocked=?, proofs_sent=?, error_log=? WHERE id=?""",
                (utc_now(), status, generated, blocked, proofs,
                 "\n".join(errors) or None, run_id))

    def expire_stuck_runs(self, *, now_ms: int | None = None,
                          max_age_ms: int = STUCK_RUN_MS) -> int:
        """Mark running runs older than `max_age_ms` as 'interrupted'; returns updated count."""
        now = now_ms if now_ms is not None else to_ms(utc_now())
        now_iso = to_iso(now) or utc_now()
        cutoff_iso = to_iso(now - max_age_ms) or ""
        with self.connect() as conn:
            cursor = conn.execute(
                """UPDATE arena_runs
                   SET status='interrupted',
                       finished_at=?,
                       error_log=COALESCE(NULLIF(error_log, '') || char(10), '')
                                 || 'auto: no finish after 30 min'
                   WHERE status='running' AND started_at < ?""",
                (now_iso, cutoff_iso),
            )
            return int(cursor.rowcount)

    def runs(self, run_type: str) -> list[dict[str, Any]]:
        with self.connect() as conn:
            return [_decode(r) for r in conn.execute(
                "SELECT * FROM arena_runs WHERE run_type=? ORDER BY id", (run_type,))]
