/**
 * PerpTail API contract types — aligned with docs/SPEC.md and api/examples/*.json.
 * All timestamps are ISO-8601 UTC strings; all rates are decimals (0.0001 = 0.01%).
 */

export type TradeSide = "long" | "short";

export interface Attribution {
  source?: string;
  text: string;
  url: string | null;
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
  attributions?: Attribution[];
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
  updates?: SignalUpdate[];
}

/** A later message that manages the trade (partial close, stop to entry, cancel, exit). */
export type SignalUpdateAction =
  | "take_profit_partial"
  | "move_sl_be"
  | "move_sl"
  | "cancel"
  | "exit";

export interface SignalUpdate {
  action: SignalUpdateAction;
  at: string;
  price?: number | null;
  pct?: number | null;
  msg_id?: number | null;
}

/** One update found by the importer, with the evidence the user confirms. */
export interface ImportUpdate extends SignalUpdate {
  confidence: number;
  raw_excerpt: string;
  note: string | null;
}

export interface ImportDraft {
  symbol: string | null;
  side: TradeSide | null;
  entries: number[];
  entry_now: boolean;
  stop: number | null;
  targets: number[];
  leverage: number | null;
}

/** One candidate signal from POST /api/audit/import (never carries sender names or ids). */
export interface ImportRow {
  msg_id: number;
  row_id: string;
  posted_at: string | null;
  raw_excerpt: string;
  parsed: Signal | null;
  draft: ImportDraft;
  updates: ImportUpdate[];
  confidence: number;
  source: "rules" | "ai";
  issues: string[];
}

export interface ImportStats {
  messages: number;
  signals_rules: number;
  signals_ai: number;
  unparsed: number;
  updates_linked: number;
  updates_orphan: number;
  ai_calls: number;
  ai_enabled: boolean;
  truncated: boolean;
  rows: number;
  low_confidence: number;
}

export interface ImportResponse {
  rows: ImportRow[];
  stats: ImportStats;
  chats: Array<{ chat_id: string; name: string; messages: number }>;
  senders: Array<{ sender_id: string; name: string; messages: number }>;
  chat_id: string | null;
  needs_chat: boolean;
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
  markout_15m_r?: number | null;
  markout_1h_r?: number | null;
  markout_4h_r?: number | null;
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
  avg_markout_15m_r?: number | null;
  avg_markout_1h_r?: number | null;
  avg_markout_4h_r?: number | null;
  adverse_selection_rate_1h?: number | null;
  equity_r?: EquityPoint[];
}

export interface AuditResponse {
  trades: AuditedTrade[];
  summary: AuditSummary;
  assumptions?: string[];
  attribution?: Attribution;
  attributions?: Attribution[];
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
  markout_15m_r?: number | null;
  markout_1h_r?: number | null;
  markout_4h_r?: number | null;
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
  attributions?: Attribution[];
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
  info?: boolean;
  message: string;
}

export interface TokenSecurityResponse {
  symbol?: string;
  applicable?: boolean;
  is_solana?: boolean;
  on_solana?: boolean;
  available?: boolean;
  network?: string | null;
  status?: string | null;
  mint?: string | null;
  address?: string | null;
  token_address?: string | null;
  coin_id?: string | null;
  resolved_by?: string | null;
  token_name?: string | null;
  token_symbol?: string | null;
  gt_score?: number | null;
  gt_verified?: boolean | null;
  honeypot?: boolean | string | null;
  is_honeypot?: boolean | string | null;
  mint_authority?: boolean | string | null;
  mint_authority_enabled?: boolean | null;
  is_mintable?: boolean | null;
  freeze_authority?: boolean | string | null;
  freeze_authority_enabled?: boolean | null;
  is_freezable?: boolean | null;
  top_10_holders_share?: number | null;
  top10_holders_pct?: number | null;
  top_10_holders_pct?: number | null;
  holder_concentration_pct?: number | null;
  holder_concentration?: number | null;
  developer_holding_share?: number | null;
  holders_count?: number | null;
  holders?: {
    count?: number | null;
    top_10_pct?: number | null;
    distribution_percentage?: {
      top_10?: number | string | null;
    };
  };
  checks?: RiskCheckItem[];
  verdict?: string[] | string | null;
  blocked?: boolean;
  note?: string | null;
  reason?: string | null;
  message?: string | null;
  attribution?: Attribution | null;
  attributions?: Attribution[];
}

export interface NormalizedTokenSecurity {
  symbol: string;
  isSolana: boolean;
  available: boolean;
  mint: string | null;
  tokenName: string | null;
  gtVerified: boolean | null;
  gtScore: number | null;
  isHoneypot: boolean | null;
  mintAuthority: boolean | null;
  freezeAuthority: boolean | null;
  top10HoldersPct: number | null;
  developerHoldingPct: number | null;
  holdersCount: number | null;
  checks: RiskCheckItem[];
  verdict: "pass" | "warn" | "danger" | "not_solana" | "unavailable";
  verdictLines: string[];
  blocked: boolean;
  note: string | null;
  attributions: Attribution[];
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
  /** Live price (CoinGecko) the entry was checked against (`entry_near_market`). */
  market_price?: number | null;
  market_price_source?: string;
  funding_drag_r: number | null;
  fee_r: number;
  r_multiple_targets: number[];
  checks: RiskCheckItem[];
  blocked: boolean;
  token_security?: TokenSecurityResponse | null;
  attribution?: Attribution;
  attributions?: Attribution[];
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

// ---------------------------------------------------------------------------
// PerpTail Agent Arena contract (arena-spec.md section 4.5)
// ---------------------------------------------------------------------------

export type ArenaMode = "forward" | "backtest";

export type ArenaSignalStatus =
  | "OPEN"
  | "BLOCKED"
  | "CLOSED_TP"
  | "CLOSED_SL"
  | "EXPIRED"
  | "HOLD"
  | (string & {});

export interface ArenaCoinGeckoSource {
  source?: string | null;
  endpoint: string;
  fetched_at_utc?: string | null;
  metrics?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ArenaGuardrailReason {
  id?: string;
  check_id?: string;
  hard?: boolean;
  message: string;
}

export interface ArenaLeaderboardRow {
  slug: string;
  name: string;
  style: string;
  description?: string | null;
  guardrail_enabled: boolean;
  equity_usd: number;
  initial_capital?: number;
  net_r: number;
  pnl_pct: number;
  tp1_hit_rate: number | null;
  win_rate_net: number | null;
  max_drawdown_r: number | null;
  sharpe?: number | null;
  avg_markout_15m_r?: number | null;
  avg_markout_1h_r?: number | null;
  avg_markout_4h_r?: number | null;
  adverse_selection_rate_1h?: number | null;
  fees_r_per_trade?: number | null;
  funding_r_per_trade?: number | null;
  trades_count: number;
  n_trades?: number;
  closed_trades_count?: number;
  open_positions_count?: number;
  open_count?: number;
  blocked_count: number;
  ai_rejected_count?: number;
  hold_count?: number;
  unfiltered_count?: number;
  small_sample?: boolean;
  sample_note?: string | null;
}

export interface ArenaGroupStats {
  agents: string[];
  closed: number;
  net_r: number;
  avg_r: number;
  win_rate: number;
  max_dd_r: number;
  avg_markout_1h_r: number | null;
  avg_markout_4h_r: number | null;
  adverse_1h_rate: number | null;
  open: number;
}

export interface ArenaCounterfactualBucket {
  count: number;
  n_settled: number;
  n_with_r: number;
  n_pending: number;
  n_unfilled: number;
  total_r: number | null;
}

export interface ArenaCounterfactualSignal {
  id: number | string;
  agent_slug: string;
  agent_name?: string | null;
  symbol: string;
  side: TradeSide;
  signal_time: string;
  blocked_by: "guardrail" | "ai" | (string & {});
  reason_short: string;
  counterfactual_r: number | null;
  status: string;
  close_reason?: string | null;
  closed_at?: string | null;
  simulated_at?: string | null;
  method?: string | null;
}

export interface ArenaUnfilteredTrade {
  id: number | string;
  agent_slug: string;
  agent_name?: string | null;
  symbol: string;
  side: TradeSide;
  signal_time: string;
  status: string;
  realized_r: number | null;
  reason_short: string;
}

export interface ArenaCounterfactualOverview {
  method: string;
  total_blocked: number;
  n_settled: number;
  n_with_r: number;
  n_pending: number;
  n_unfilled: number;
  total_r: number | null;
  by_blocker: {
    guardrail: ArenaCounterfactualBucket;
    ai: ArenaCounterfactualBucket;
  };
  signals: ArenaCounterfactualSignal[];
  control_unfiltered: {
    count: number;
    closed: number;
    open: number;
    realized_r: number | null;
    trades: ArenaUnfilteredTrade[];
  };
}

export interface ArenaRunsSummary {
  total: number;
  ok: number;
  partial_error: number;
  interrupted: number;
  failed: number;
  running: number;
}

export interface ArenaOverviewResponse {
  mode?: ArenaMode;
  active_agents: number;
  live_since_utc: string | null;
  live_uptime_hours: number | null;
  total_signals: number;
  blocked_count: number;
  ai_rejected_count?: number;
  /** Plain-English sentence describing blocked setups and counterfactual outcome (PR #20). */
  blocked_summary?: string | null;
  /** Counterfactual net R of blocked setups if taken (negative = guardrail avoided losses; positive = blocked setups would have made money; null when unsettled). */
  blocked_counterfactual_r?: number | null;
  /** Number of blocked setups with a settled counterfactual simulation. */
  blocked_counterfactual_n?: number | null;
  /** Structured counterfactual table, split by blocker (guardrail vs ai), plus control unfiltered trades. */
  counterfactual?: ArenaCounterfactualOverview | null;
  /** Guarded vs Unfiltered Control group statistics computed with perptail.stats. */
  groups?: {
    guarded: ArenaGroupStats;
    control: ArenaGroupStats;
  } | null;
  /** Most negative net-R agent in this mode. */
  worst_agent?: { slug: string; net_r: number } | null;
  /** Daemon run counts by status (interrupted counted separately, never as ok). */
  runs_summary?: ArenaRunsSummary | null;
  /** Sum of planned capital risked across blocked setups (exposure avoided, not money saved). */
  risk_at_stake_pct?: number | null;
  /** Explanation of how risk_at_stake_pct is computed. */
  risk_at_stake_basis?: string | null;
  /** @deprecated Alias for risk_at_stake_pct kept for backward compatibility. */
  estimated_risk_saved_pct?: number;
  onchain_proofs_count: number;
  last_run_at: string | null;
  small_sample?: boolean;
  note?: string | null;
  leaderboard: ArenaLeaderboardRow[];
  attribution?: Attribution;
  attributions?: Attribution[];
}

export interface ArenaEquityPoint {
  t: string;
  equity_usd: number;
  cumulative_r: number;
  drawdown_r?: number | null;
}

export interface ArenaEquitySeries {
  slug: string;
  name: string;
  guardrail_enabled: boolean;
  points: ArenaEquityPoint[];
}

export interface ArenaEquityCurvesResponse {
  mode?: ArenaMode;
  series?: ArenaEquitySeries[];
  curves?: ArenaEquitySeries[];
  agents?: ArenaEquitySeries[];
  attribution?: Attribution;
  attributions?: Attribution[];
}

export interface ArenaSignalCounterfactual {
  state?: string | null;
  status?: string | null;
  net_r?: number | null;
  reason?: string | null;
  closed_at?: string | null;
  simulated_at?: string | null;
  method?: string | null;
}

export interface ArenaSignalItem {
  id: number | string;
  agent_id?: number;
  agent_slug: string;
  agent_name?: string;
  guardrail_enabled?: boolean;
  mode: ArenaMode;
  symbol: string;
  side: TradeSide;
  status: ArenaSignalStatus;
  signal_time?: string | null;
  entry_price: number | null;
  entry_edges?: number[] | null;
  stop_loss: number | null;
  targets: number[];
  tp_split?: number[] | null;
  leverage?: number | null;
  risk_pct?: number | null;
  position_size_usd?: number | null;
  guardrail_passed: boolean | null;
  guardrail_reasons?: Array<ArenaGuardrailReason | string> | null;
  unfiltered?: boolean;
  blocked_by?: string | null;
  estimated_risk_saved_pct?: number | null;
  counterfactual?: ArenaSignalCounterfactual | null;
  coingecko_sources?: ArenaCoinGeckoSource[] | null;
  ai_decision?: "APPROVE" | "REJECT" | "REDUCE_SIZE" | "BYPASSED" | (string & {}) | null;
  ai_rationale?: string | null;
  /** AI model that wrote the rationale; null when the text is deterministic. */
  ai_model?: string | null;
  /** True when the rationale is the deterministic fallback, not a model answer. */
  ai_fallback?: boolean | null;
  /** Why the AI gate fell back to deterministic rules (http_503, http_429, timeout, agent_cap, cycle_cap, invalid_answer, no_provider, error). */
  ai_fallback_reason?: string | null;
  canonical_payload_json?: string | null;
  proof_hash?: string | null;
  solana_tx_sig?: string | null;
  solscan_url?: string | null;
  realized_r?: number | null;
  realized_pnl_usd?: number | null;
  fees_r?: number | null;
  funding_r?: number | null;
  markout_15m_r?: number | null;
  markout_1h_r?: number | null;
  markout_4h_r?: number | null;
  close_reason?: string | null;
  can_send_to_trade?: boolean;
  opened_at: string;
  closed_at?: string | null;
}

export interface ArenaFeedResponse {
  mode?: ArenaMode;
  signals?: ArenaSignalItem[];
  items?: ArenaSignalItem[];
  total?: number;
  attribution?: Attribution;
  attributions?: Attribution[];
}

export interface ArenaAgentKpi {
  equity_usd: number;
  net_r: number;
  pnl_pct: number;
  tp1_hit_rate: number | null;
  win_rate_net: number | null;
  max_drawdown_r: number | null;
  sharpe?: number | null;
  avg_markout_15m_r?: number | null;
  avg_markout_1h_r?: number | null;
  avg_markout_4h_r?: number | null;
  adverse_selection_rate_1h?: number | null;
  fees_r_per_trade?: number | null;
  funding_r_per_trade?: number | null;
  trades_count: number;
  blocked_count: number;
  small_sample?: boolean;
}

/** Optional provenance metadata stored at the top level of web/fixtures/arena.json. */
export interface ArenaFixtureMetadata {
  snapshot_mode?: string | null;
  snapshot_generated_at_utc?: string | null;
  provenance_note?: string | null;
  note?: string | null;
}

export interface ArenaAgentInfo {
  slug: string;
  name: string;
  style: string;
  description?: string | null;
  guardrail_enabled: boolean;
  initial_capital?: number;
  strategy_config?: Record<string, unknown> | null;
}

export interface ArenaAgentDetailResponse {
  mode?: ArenaMode;
  agent: ArenaAgentInfo;
  backtest?: ArenaAgentKpi | null;
  forward?: ArenaAgentKpi | null;
  kpis?: {
    backtest?: ArenaAgentKpi | null;
    forward?: ArenaAgentKpi | null;
  } | null;
  comparison?: {
    backtest?: ArenaAgentKpi | null;
    forward?: ArenaAgentKpi | null;
  } | null;
  signals: ArenaSignalItem[];
  trades?: ArenaSignalItem[];
  attribution?: Attribution;
  attributions?: Attribution[];
}

export interface ArenaTradePayloadResponse {
  signal_id?: number | string;
  symbol: string;
  side: TradeSide;
  entry: number;
  stop: number;
  targets: number[];
  leverage?: number | null;
  risk_pct?: number | null;
  venue?: string | null;
  hold_hours?: number | null;
  agent_slug?: string | null;
  opened_at?: string | null;
  attribution?: Attribution;
  attributions?: Attribution[];
}
