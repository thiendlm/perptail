/**
 * PerpTail API contract types — aligned with docs/SPEC.md and api/examples/*.json.
 * All timestamps are ISO-8601 UTC strings; all rates are decimals (0.0001 = 0.01%).
 */

export type TradeSide = "long" | "short";

export interface Attribution {
  text: string;
  url: string;
}

export interface HealthResponse {
  ok: boolean;
  coingecko: "ok" | "error";
  version: string;
}

export interface VenueFunding {
  venue: string;
  exchange_id: string;
  is_solana: boolean;
  ticker?: string | null;
  price: number | null;
  index: number | null;
  basis: number | null;
  funding_rate: number | null;
  funding_apr: number | null;
  open_interest_usd: number | null;
  volume_24h_usd: number | null;
  funding_interval_h: number;
  funding_interval_source?: string;
  liquid?: boolean;
  liquidity_reason?: string | null;
}

export interface MonitorRow {
  symbol: string;
  coin_id: string | null;
  venues: VenueFunding[];
  max_funding_spread_apr: number | null;
  note: string | null;
  max_funding_spread_apr_all?: number | null;
  note_all?: string | null;
}

export interface MonitorResponse {
  as_of: string;
  source: string;
  liquidity?: { min_oi_usd: number; min_vol_usd: number };
  rows: MonitorRow[];
  errors?: string[];
  attribution?: Attribution;
}

export interface Signal {
  symbol: string;
  side: TradeSide;
  posted_at: string;
  entries: number[];
  entry_now: boolean;
  stop: number;
  targets: number[];
  tp_split?: number[] | null;
  leverage?: number | null;
}

export interface AuditFees {
  maker: number;
  taker: number;
}

export type AuditRequest =
  | { signals: Signal[]; fees?: AuditFees; candle_source?: "auto" | "binance" }
  | { text: string; fees?: AuditFees; candle_source?: "auto" | "binance" };

export interface TradeFill {
  t: string | null;
  kind: string;
  price: number;
  size: number;
}

export interface AuditedTrade {
  id?: number;
  symbol: string;
  side: TradeSide;
  posted_at: string;
  entries?: number[];
  entry_now?: boolean;
  stop?: number;
  targets?: number[];
  tp_split?: number[] | null;
  leverage?: number | null;
  status: string;
  error?: string;
  filled: boolean;
  fill_ratio?: number;
  entry_avg?: number | null;
  planned_entry?: number | null;
  exit_at?: string | null;
  real_r: number | null;
  claimed_r: number | null;
  gross_r?: number | null;
  fees_r?: number | null;
  funding_r?: number | null;
  tp_hits?: number;
  tp1_hit?: boolean;
  flags?: string[];
  fills?: TradeFill[];
  candle_source?: string;
  candle_detail?: string;
  funding_source?: string;
}

export interface EquityPoint {
  t: string | null;
  r: number;
}

export interface AuditSummary {
  n: number;
  filled: number;
  closed?: number;
  open?: number;
  tp1_hit_rate: number;
  win_rate_net: number;
  real_r_total: number;
  real_r_per_trade: number;
  claimed_r_total: number;
  inflation_x: number | null;
  r_gap_total?: number;
  r_gap_per_trade?: number;
  max_drawdown_r: number;
  fees_r_per_trade: number;
  funding_r_per_trade: number;
  equity_r?: EquityPoint[];
}

export interface AuditResponse {
  trades: AuditedTrade[];
  summary: AuditSummary;
  assumptions?: string[];
  attribution?: Attribution;
}

export interface Candle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface ConfluenceSignalMarker {
  t: string;
  entry_at?: string | null;
  side: TradeSide;
  entry: number;
  stop: number;
  targets: number[];
  confidence: number;
  outcome?: string | null;
  real_r?: number | null;
  claimed_r?: number | null;
}

export interface AnalyzeResponse {
  symbol: string;
  tf: string;
  lookback_days?: number;
  candles: Candle[];
  signals: ConfluenceSignalMarker[];
  latest: Signal | null;
  history: AuditSummary;
  source: "coingecko" | "binance-fallback";
  source_detail?: string;
  history_candles?: string;
  attribution?: Attribution;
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
  taker?: number;
}

export interface RiskCheckItem {
  id: string;
  ok: boolean;
  hard?: boolean;
  message: string;
}

export interface RiskResponse {
  symbol?: string;
  side?: TradeSide;
  venue?: string;
  risk_usd?: number;
  size_usd: number;
  size_base: number;
  margin_usd: number;
  liq_price: number;
  liq_price_with_fees?: number;
  liq_buffer?: number;
  maintenance_margin_ratio?: number;
  stop_beyond_liq: boolean;
  funding_rate: number | null;
  funding_interval_h?: number;
  funding_source?: string;
  funding_drag_r: number | null;
  fee_r: number;
  r_multiple_targets: number[];
  checks: RiskCheckItem[];
  blocked: boolean;
  attribution?: Attribution;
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
