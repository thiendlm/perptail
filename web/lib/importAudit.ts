/**
 * Pure helpers for the Audit "Import messages" tab: turn importer rows into editable rows and
 * confirmed rows back into Signals. No browser APIs, so they are unit-tested with node --test.
 */
import type {
  ImportRow,
  ImportUpdate,
  Signal,
  SignalUpdate,
  TradeSide,
} from "./types";

/** Rows below this confidence are highlighted and start unchecked: the user must opt in. */
export const LOW_CONFIDENCE = 0.7;

export interface EditableRow {
  rowId: string;
  msgId: number;
  include: boolean;
  symbol: string;
  side: TradeSide | "";
  entries: string; // "180-182"
  entryNow: boolean;
  stop: string;
  targets: string; // "186-190-195"
  postedAt: string; // "YYYY-MM-DDTHH:MM" in UTC, as <input type="datetime-local"> wants
  confidence: number;
  source: "rules" | "ai";
  issues: string[];
  rawExcerpt: string;
  updates: ImportUpdate[];
  leverage: number | null;
}

export function isLowConfidence(row: { confidence: number }): boolean {
  return row.confidence < LOW_CONFIDENCE;
}

function joinLevels(levels: number[]): string {
  return levels.map((n) => String(n)).join("-");
}

/** "2026-12-01T02:00:00Z" -> "2026-12-01T02:00" (UTC). */
export function isoToInput(iso: string | null): string {
  return iso ? iso.slice(0, 16) : "";
}

/** "2026-12-01T02:00" (UTC) -> "2026-12-01T02:00:00Z", or null when it is not a date. */
export function inputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value}:00Z`);
  return Number.isNaN(date.getTime()) ? null : `${value}:00Z`;
}

/** Read "180-182", "186/190/195" or "1.5, 2" into numbers; null if anything is not a number. */
export function parseLevels(text: string): number[] | null {
  const parts = text.split(/[\s,;/-]+/).filter(Boolean);
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    out.push(Number(part));
  }
  return out;
}

export function toEditable(row: ImportRow): EditableRow {
  const draft = row.draft;
  return {
    rowId: row.row_id,
    msgId: row.msg_id,
    include: row.parsed !== null && !isLowConfidence(row),
    symbol: draft.symbol ?? "",
    side: draft.side ?? "",
    entries: joinLevels(draft.entries),
    entryNow: draft.entry_now,
    stop: draft.stop === null ? "" : String(draft.stop),
    targets: joinLevels(draft.targets),
    postedAt: isoToInput(row.posted_at),
    confidence: row.confidence,
    source: row.source,
    issues: row.issues,
    rawExcerpt: row.raw_excerpt,
    updates: row.updates,
    leverage: draft.leverage,
  };
}

export type SignalResult = { signal: Signal } | { error: string };

/** Validate one edited row; the server re-checks everything, this gives instant feedback. */
export function toSignal(row: EditableRow): SignalResult {
  const symbol = row.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,15}$/.test(symbol)) return { error: "symbol" };
  if (row.side !== "long" && row.side !== "short") return { error: "side" };
  const postedAt = inputToIso(row.postedAt);
  if (!postedAt) return { error: "time" };
  const entries = row.entries.trim() ? parseLevels(row.entries) : [];
  if (entries === null) return { error: "entries" };
  if (entries.length === 0 && !row.entryNow) return { error: "entry or now" };
  const stops = parseLevels(row.stop);
  const stop = stops?.length === 1 ? stops[0] : undefined;
  if (stop === undefined || stop <= 0) return { error: "stop" };
  const targets = parseLevels(row.targets);
  if (!targets || targets.length === 0 || targets.some((t) => t <= 0)) {
    return { error: "targets" };
  }
  const sign = row.side === "long" ? 1 : -1;
  if (entries.some((e) => sign * (e - stop) <= 0)) {
    return { error: "stop on the wrong side" };
  }
  if (entries.some((e) => targets.some((t) => sign * (t - e) <= 0))) {
    return { error: "target on the wrong side" };
  }
  const updates: SignalUpdate[] = row.updates
    .filter((u) => u.at && (u.action !== "move_sl" || (u.price ?? 0) > 0))
    .map((u) => ({
      action: u.action,
      at: u.at,
      price: u.price ?? null,
      pct: u.pct ?? null,
      msg_id: u.msg_id ?? null,
    }));
  return {
    signal: {
      symbol,
      side: row.side,
      posted_at: postedAt,
      entries,
      entry_now: row.entryNow,
      stop,
      targets,
      leverage: row.leverage,
      updates,
    },
  };
}

export interface Confirmed {
  signals: Signal[];
  /** Included rows that still have a problem, by row id, so the table can say what to fix. */
  errors: Record<string, string>;
}

export function confirmedSignals(rows: EditableRow[]): Confirmed {
  const signals: Signal[] = [];
  const errors: Record<string, string> = {};
  for (const row of rows) {
    if (!row.include) continue;
    const result = toSignal(row);
    if ("signal" in result) signals.push(result.signal);
    else errors[row.rowId] = result.error;
  }
  return { signals, errors };
}

const ACTION_LABEL: Record<string, string> = {
  take_profit_partial: "partial close",
  move_sl_be: "SL → entry",
  move_sl: "new SL",
  cancel: "cancel",
  exit: "exit",
};

export function describeUpdate(u: ImportUpdate): string {
  const base = ACTION_LABEL[u.action] ?? u.action;
  if (u.action === "take_profit_partial") return `${base} ${u.pct ?? 50}%`;
  if (u.action === "move_sl" && u.price) return `${base} ${u.price}`;
  return base;
}
