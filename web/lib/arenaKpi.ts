/** Pure KPI helpers for the Arena page (no "@/..." imports so `node --test` can load them). */

/** Minimum settled trades per group before the guardrail edge is shown. */
export const EDGE_MIN_TRADES = 30;

export interface EdgeRow {
  guardrail_enabled: boolean;
  net_r: number;
  trades_count: number;
  closed_trades_count?: number;
}

export interface GuardrailEdge {
  /** avg net R per agent, guardrail ON minus OFF; null when not enough data. */
  value: number | null;
  nOn: number;
  nOff: number;
  /** true when both groups have at least EDGE_MIN_TRADES settled trades. */
  enough: boolean;
}

const settled = (r: EdgeRow): number => r.closed_trades_count ?? r.trades_count;

/** Guardrail edge = mean(net R of ON agents) - mean(net R of OFF agents), only with n >= 30 per group. */
export function computeGuardrailEdge(rows: readonly EdgeRow[]): GuardrailEdge {
  const on = rows.filter((r) => r.guardrail_enabled);
  const off = rows.filter((r) => !r.guardrail_enabled);
  const nOn = on.reduce((a, r) => a + settled(r), 0);
  const nOff = off.reduce((a, r) => a + settled(r), 0);
  const enough = on.length > 0 && off.length > 0 && nOn >= EDGE_MIN_TRADES && nOff >= EDGE_MIN_TRADES;
  if (!enough) return { value: null, nOn, nOff, enough };
  const mean = (xs: EdgeRow[]) => xs.reduce((a, r) => a + r.net_r, 0) / xs.length;
  return { value: mean(on) - mean(off), nOn, nOff, enough };
}
