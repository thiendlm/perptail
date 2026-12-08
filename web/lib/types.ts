/**
 * PerpTail API contract types — mirrors docs/SPEC.md exactly.
 * All timestamps are ISO-8601 UTC strings; all rates are decimals (0.0001 = 0.01%).
 */

export type TradeSide = "long" | "short";

export interface HealthResponse {
  ok: boolean;
  coingecko: "ok" | "error";
  version: string;
}

export interface VenueFunding {
  venue: string;
  exchange_id: string;
  is_solana: boolean;
  price: number;
  index: number;
  basis: number;
  funding_rate: number;
  funding_apr: number;
  open_interest_usd: number;
  volume_24h_usd: number;
  funding_interval_h: number;
}

export interface MonitorRow {
  symbol: string;
  coin_id: string;
  venues: VenueFunding[];
  max_funding_spread_apr: number;
  note: string;
}

export interface MonitorResponse {
  as_of: string;
  source: string;
  rows: MonitorRow[];
}

export interface Signal {
  symbol: string;
  side: TradeSide;
  posted_at: string;
  entries: number[];
  entry_now: boolean;
  stop: number;
  targets: number[];
  tp_split?: number[];
  leverage?: number;
}

export interface AuditFees {
  maker: number;
  taker: number;
}

export type AuditRequest =
  | { signals: Signal[]; fees?: AuditFees }
  | { text: string; fees?: AuditFees };

export interface AuditedTrade {
  symbol: string;
  side: TradeSide;
  posted_at: string;
  filled: boolean;
  entry_price: number | null;
  exit_price: number | null;
  exit_reason: string;
  claimed_r: number;
  real_r: number;
  fees_r: number;
  funding_r: number;
  highest_tp_hit: number;
  hold_hours: number;
}

export interface AuditSummary {
  n: number;
  filled: number;
  tp1_hit_rate: number;
  win_rate_net: number;
  real_r_total: number;
  real_r_per_trade: number;
  claimed_r_total: number;
  inflation_x: number;
  max_drawdown_r: number;
  fees_r_per_trade: number;
  funding_r_per_trade: number;
}

export interface AuditResponse {
  trades: AuditedTrade[];
  summary: AuditSummary;
}

export interface Candle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface ConfluenceSignalMarker {
  t: string;
  side: TradeSide;
  entry: number;
  stop: number;
  targets: number[];
  confidence: number;
}

export interface AnalyzeResponse {
  symbol: string;
  tf: string;
  candles: Candle[];
  signals: ConfluenceSignalMarker[];
  latest: Signal | null;
  history: AuditSummary;
  source: "coingecko" | "binance-fallback";
}

export interface RiskRequest {
  symbol: string;
  side: TradeSide;
  entry: number;
  stop: number;
  targets: number[];
  account_usd: number;
  risk_pct: number;
  leverage: number;
  venue: string;
  hold_hours: number;
}

export interface RiskCheckItem {
  id: string;
  ok: boolean;
  message: string;
}

export interface RiskResponse {
  size_usd: number;
  size_base: number;
  margin_usd: number;
  liq_price: number;
  stop_beyond_liq: boolean;
  funding_rate: number;
  funding_drag_r: number;
  fee_r: number;
  r_multiple_targets: number[];
  checks: RiskCheckItem[];
  blocked: boolean;
}

export interface CaseStudy {
  id: string;
  name: string;
  period: string;
  claimed: {
    win_rate?: number;
    r_total?: number;
    how: string;
  };
  real: {
    setups?: number;
    filled?: number;
    trades?: number;
    tp1_before_sl_rate?: number;
    tp1_hit_rate?: number;
    win_rate_net: number;
    r_per_trade: number;
    r_total: number;
    inflation_x?: number;
  };
  notes?: string[];
  market_scan?: {
    coins: number;
    days: number;
    trades: number;
    r_per_trade: number;
    r_total: number;
    max_drawdown_r: number;
  };
}

export interface CaseStudiesResponse {
  note: string;
  studies: CaseStudy[];
}
