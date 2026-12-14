/**
 * Pure helpers and defensive normalizers for the PerpTail Agent Arena.
 * Self-contained (no "@/..." runtime imports) so `node --test` can load it directly.
 */
import type {
  ArenaAgentDetailResponse,
  ArenaAgentKpi,
  ArenaCoinGeckoSource,
  ArenaCounterfactualBucket,
  ArenaCounterfactualOverview,
  ArenaCounterfactualSignal,
  ArenaEquityCurvesResponse,
  ArenaEquityPoint,
  ArenaEquitySeries,
  ArenaFeedResponse,
  ArenaFixtureMetadata,
  ArenaGroupStats,
  ArenaGuardrailReason,
  ArenaLeaderboardRow,
  ArenaMode,
  ArenaOverviewResponse,
  ArenaRunsSummary,
  ArenaSignalItem,
  ArenaTradePayloadResponse,
  ArenaUnfilteredTrade,
  TradeSide,
} from "./types.ts";

export const SMALL_SAMPLE_THRESHOLD = 30;
export const SOLANA_DEVNET_EXPLORER_BASE = "https://explorer.solana.com/tx";
export const SOLSCAN_DEVNET_TX_BASE = "https://solscan.io/tx";
export const WAITING_FOR_MARKOUT_TOOLTIP = "Waiting for horizon candles";
export const SOLANA_DEX_SPOT_CANDLE_SYMBOLS = new Set(["JUP", "WIF"]);
export const SOLANA_SPOT_CANDLE_CAVEAT =
  "Solana tokens (JUP, WIF) use DEX spot candles from GeckoTerminal, not perp mark prices.";

export type CounterfactualTone = "avoided_loss" | "missed_gain" | "neutral";

export interface BlockedCounterfactualDisplay {
  tone: CounterfactualTone;
  blockedCount: number;
  counterfactualR: number | null;
  counterfactualN: number | null;
  /** Formatted signed R string when simulated (e.g. "+1.08R" or "-2.50R"), else null. */
  counterfactualLabel: string | null;
  /** Plain-English summary from API (or fallback). */
  summary: string;
  /** Explicit honesty caveat when blocked setups would have made money. */
  caveat: string | null;
  riskAtStakePct: number | null;
  riskAtStakeBasis: string | null;
}

/**
 * Formats the Guardrail Blocked card from PR #20 overview fields without implying
 * exposure avoided equals money saved.
 * - Negative counterfactual R -> green ("avoided_loss"): guardrail avoided losses.
 * - Positive counterfactual R -> amber ("missed_gain"): "the blocked setups would have made money".
 * - Null or zero counterfactual R -> neutral (e.g. forward mode where counterfactual is not settled).
 */
export function describeBlockedCounterfactual(
  overview: Pick<
    ArenaOverviewResponse,
    | "blocked_count"
    | "blocked_summary"
    | "blocked_counterfactual_r"
    | "blocked_counterfactual_n"
    | "risk_at_stake_pct"
    | "risk_at_stake_basis"
    | "estimated_risk_saved_pct"
  > | null
): BlockedCounterfactualDisplay {
  const blockedCount = overview?.blocked_count ?? 0;
  const cfR =
    typeof overview?.blocked_counterfactual_r === "number" &&
    Number.isFinite(overview.blocked_counterfactual_r)
      ? overview.blocked_counterfactual_r
      : null;
  const cfN =
    typeof overview?.blocked_counterfactual_n === "number" &&
    Number.isFinite(overview.blocked_counterfactual_n) &&
    overview.blocked_counterfactual_n > 0
      ? overview.blocked_counterfactual_n
      : null;

  const riskAtStakePct =
    typeof overview?.risk_at_stake_pct === "number" &&
    Number.isFinite(overview.risk_at_stake_pct)
      ? overview.risk_at_stake_pct
      : typeof overview?.estimated_risk_saved_pct === "number" &&
          Number.isFinite(overview.estimated_risk_saved_pct)
        ? overview.estimated_risk_saved_pct
        : null;

  const riskAtStakeBasis =
    typeof overview?.risk_at_stake_basis === "string" &&
    overview.risk_at_stake_basis.trim()
      ? overview.risk_at_stake_basis.trim()
      : null;

  let tone: CounterfactualTone = "neutral";
  let caveat: string | null = null;
  let counterfactualLabel: string | null = null;

  if (cfR !== null) {
    const sign = cfR > 0 ? "+" : "";
    counterfactualLabel = `${sign}${cfR.toFixed(2)}R`;
    if (cfR < 0) {
      tone = "avoided_loss";
    } else if (cfR > 0) {
      tone = "missed_gain";
      caveat = "the blocked setups would have made money";
    }
  }

  const summary =
    typeof overview?.blocked_summary === "string" &&
    overview.blocked_summary.trim()
      ? overview.blocked_summary.trim()
      : blockedCount === 0
        ? "The guardrail has not blocked any setup yet."
        : cfR !== null
          ? `The guardrail blocked ${blockedCount} setups; counterfactual ${counterfactualLabel}${cfN ? ` (n=${cfN})` : ""}.`
          : `The guardrail blocked ${blockedCount} setups; counterfactual not settled in forward mode.`;

  return {
    tone,
    blockedCount,
    counterfactualR: cfR,
    counterfactualN: cfN,
    counterfactualLabel,
    summary,
    caveat,
    riskAtStakePct,
    riskAtStakeBasis,
  };
}

/** True when a signal uses Solana DEX spot candles from GeckoTerminal (e.g. JUP, WIF). */
export function isSolanaSpotCandleSignal(
  symbol: string | null | undefined,
  sources?: ArenaCoinGeckoSource[] | null
): boolean {
  const clean = (symbol ?? "").trim().toUpperCase();
  if (SOLANA_DEX_SPOT_CANDLE_SYMBOLS.has(clean)) return true;
  return (sources ?? []).some((src) => {
    const ep = (src.endpoint ?? "").toLowerCase();
    return (
      ep.includes("coingecko-onchain:solana") ||
      (ep.includes("onchain/networks/solana/pools") && ep.includes("ohlcv"))
    );
  });
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  return fallback;
}

function parseJsonIfString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function formatNumberForQuery(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return String(Number(value.toFixed(digits)));
}

/** True when closed/recorded trade sample size is below 30 (or explicitly flagged). */
export function isSmallSample(
  tradesCount: number | null | undefined,
  explicitFlag?: boolean | null
): boolean {
  if (explicitFlag === true) return true;
  if (tradesCount === null || tradesCount === undefined || !Number.isFinite(tradesCount)) {
    return true;
  }
  return tradesCount < SMALL_SAMPLE_THRESHOLD;
}

/**
 * Strictly allows "Send to Trade ->" ONLY for OPEN signals that passed risk guardrails
 * and carry valid positive entry & stop prices.
 */
export function canSendSignalToTrade(
  signal: Pick<
    ArenaSignalItem,
    "status" | "guardrail_passed" | "entry_price" | "stop_loss"
  >
): boolean {
  const normalizedStatus = (signal.status ?? "").trim().toUpperCase();
  if (normalizedStatus !== "OPEN") return false;
  if (signal.guardrail_passed !== true) return false;
  if (
    typeof signal.entry_price !== "number" ||
    !Number.isFinite(signal.entry_price) ||
    signal.entry_price <= 0
  ) {
    return false;
  }
  if (
    typeof signal.stop_loss !== "number" ||
    !Number.isFinite(signal.stop_loss) ||
    signal.stop_loss <= 0
  ) {
    return false;
  }
  return true;
}

/**
 * Builds the /trade URL with `from=arena&historical=1` so /trade re-anchors the setup
 * on the live CoinGecko price via `carryHistoricalSetup()` in `web/lib/carryOver.ts`.
 */
export function buildArenaTradeHref(
  signal: ArenaSignalItem,
  payload?: ArenaTradePayloadResponse | null
): string | null {
  if (!canSendSignalToTrade(signal)) return null;

  const symbol = (payload?.symbol ?? signal.symbol ?? "").trim().toUpperCase();
  const side: TradeSide =
    (payload?.side ?? signal.side) === "short" ? "short" : "long";
  const entry = payload?.entry ?? signal.entry_price;
  const stop = payload?.stop ?? signal.stop_loss;
  const targets = (payload?.targets ?? signal.targets ?? []).filter(
    (n) => typeof n === "number" && Number.isFinite(n) && n > 0
  );
  const leverage = payload?.leverage ?? signal.leverage ?? 5;
  const venue = (payload?.venue ?? "pacifica").trim().toLowerCase();

  if (
    !symbol ||
    entry === null ||
    !Number.isFinite(entry) ||
    entry <= 0 ||
    stop === null ||
    !Number.isFinite(stop) ||
    stop <= 0
  ) {
    return null;
  }

  const params = new URLSearchParams({
    symbol,
    side,
    entry: formatNumberForQuery(entry),
    stop: formatNumberForQuery(stop),
    targets: targets.map(formatNumberForQuery).join(","),
    leverage: String(leverage),
    venue,
    from: "arena",
    historical: "1",
  });

  const riskPct = payload?.risk_pct ?? signal.risk_pct;
  if (typeof riskPct === "number" && Number.isFinite(riskPct) && riskPct > 0) {
    const pctDisplay = riskPct <= 0.2 ? riskPct * 100 : riskPct;
    params.set("risk_pct", String(Number(pctDisplay.toFixed(2))));
  }

  if (
    typeof payload?.hold_hours === "number" &&
    Number.isFinite(payload.hold_hours) &&
    payload.hold_hours >= 0
  ) {
    params.set("hold_hours", String(Math.round(payload.hold_hours)));
  }

  return `/trade?${params.toString()}`;
}

/** Returns the official Solana Explorer Devnet transaction URL (never mainnet). */
export function buildSolanaDevnetTxUrl(signature: string): string {
  return `${SOLANA_DEVNET_EXPLORER_BASE}/${encodeURIComponent(signature.trim())}?cluster=devnet`;
}

/** Returns the Solscan Devnet transaction URL (never mainnet). */
export function buildSolscanDevnetTxUrl(
  signature: string,
  explicitUrl?: string | null
): string {
  const trimmedExplicit = explicitUrl?.trim() ?? "";
  if (
    trimmedExplicit.startsWith("https://solscan.io/tx/") &&
    trimmedExplicit.includes("cluster=devnet")
  ) {
    return trimmedExplicit;
  }
  return `${SOLSCAN_DEVNET_TX_BASE}/${encodeURIComponent(signature.trim())}?cluster=devnet`;
}

export type MarkoutTone = "positive" | "negative" | "neutral" | "missing";

/** Classifies a markout R figure for consistent lime / red / muted styling. */
export function getMarkoutTone(value: number | null | undefined): MarkoutTone {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "missing";
  }
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "neutral";
}

/** Formats markout in R with explicit "+" for positive values and "—" when pending. */
export function formatMarkoutR(
  value: number | null | undefined,
  digits = 2
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}R`;
}

export interface AdverseSelectionDisplay {
  pctLabel: string;
  caption: string | null;
  elevated: boolean;
}

/** Formats 1h adverse-selection rate (0..1) into percentage and plain-English caption. */
export function formatAdverseSelectionSummary(
  rate: number | null | undefined
): AdverseSelectionDisplay {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return {
      pctLabel: "—",
      caption: null,
      elevated: false,
    };
  }
  const pct = Math.round(rate * 100);
  return {
    pctLabel: `${pct}%`,
    caption: `${pct}% of fills moved against the trade within the first hour`,
    elevated: rate > 0.5,
  };
}

/** Extracts "HH:MM UTC" from an ISO-8601 UTC timestamp, or null when missing/invalid. */
export function formatUtcHourMinute(
  isoString: string | null | undefined
): string | null {
  if (!isoString || !isoString.trim()) return null;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.toISOString().slice(11, 16)} UTC`;
}

export type ArenaDataSourceKind = "live" | "recorded_snapshot" | "demo_fixture";

export interface ArenaDataSourceBadge {
  kind: ArenaDataSourceKind;
  label: string;
  tooltip: string | null;
}

/**
 * Resolves the top-of-page Arena data-source badge from live API reachability
 * and optional recorded-snapshot metadata in web/fixtures/arena.json.
 */
export function describeArenaDataSource(params: {
  liveReachable: boolean;
  lastRunAt: string | null | undefined;
  fixtureMeta?: ArenaFixtureMetadata | null;
}): ArenaDataSourceBadge {
  if (params.liveReachable) {
    const syncTime = formatUtcHourMinute(params.lastRunAt);
    return {
      kind: "live",
      label: syncTime
        ? `LIVE SHADOW-MODE · Last sync ${syncTime}`
        : "LIVE SHADOW-MODE · Syncing",
      tooltip: params.lastRunAt
        ? `Live PerpTail Arena API reachable · Last cycle ${params.lastRunAt}`
        : "Live PerpTail Arena API reachable",
    };
  }

  const meta = params.fixtureMeta;
  if (meta?.snapshot_mode === "recorded_snapshot") {
    const capturedRaw = meta.snapshot_generated_at_utc?.trim() ?? "";
    const parsed = capturedRaw ? new Date(capturedRaw) : null;
    const captured =
      parsed && !Number.isNaN(parsed.getTime())
        ? `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`
        : capturedRaw || "unknown time";
    return {
      kind: "recorded_snapshot",
      label: `RECORDED SNAPSHOT · Captured ${captured}`,
      tooltip:
        meta.provenance_note?.trim() ||
        meta.note?.trim() ||
        "Recorded Arena database snapshot served while live API is offline.",
    };
  }

  return {
    kind: "demo_fixture",
    label: "[ DEMO FIXTURE ]",
    tooltip:
      meta?.note?.trim() ||
      "Placeholder round numbers from web/fixtures/arena.json (not live market data).",
  };
}

export interface AiGateSourceDisplay {
  label: string;
  tone: "ai" | "fallback" | "bypassed";
  reasonLabel?: string | null;
}

const FALLBACK_REASON_LABELS: Record<string, string> = {
  http_503: "LLM 503",
  http_429: "LLM 429",
  timeout: "LLM timeout",
  agent_cap: "LLM cap",
  cycle_cap: "cycle cap",
  invalid_answer: "invalid answer",
  no_provider: "no LLM key",
  error: "LLM error",
};

/** Short human-readable suffix for an `ai_fallback_reason` enum value. */
export function formatFallbackReason(
  reason: string | null | undefined
): string | null {
  if (!reason || !reason.trim()) return null;
  const key = reason.trim().toLowerCase();
  return FALLBACK_REASON_LABELS[key] ?? key.replace(/_/g, " ");
}

/** True when the signal fell back to deterministic rules (never true for BYPASSED controls). */
export function isAiFallbackSignal(
  signal: Pick<ArenaSignalItem, "ai_decision" | "ai_model" | "ai_fallback">
): boolean {
  const decision = (signal.ai_decision ?? "").trim().toUpperCase();
  if (!decision || decision === "BYPASSED") return false;
  if (signal.ai_fallback === true) return true;
  if (signal.ai_fallback === false) return false;
  return !(signal.ai_model && signal.ai_model.trim());
}

/** Labels whether an Arena signal's AI gate used a live model, rule fallback (+ reason), or was bypassed. */
export function describeAiGateSource(
  signal: Pick<
    ArenaSignalItem,
    "ai_decision" | "ai_model" | "ai_fallback" | "ai_fallback_reason"
  >
): AiGateSourceDisplay {
  const decision = (signal.ai_decision ?? "").trim().toUpperCase();
  if (!decision || decision === "BYPASSED") {
    return { label: "Control — no AI gate", tone: "bypassed", reasonLabel: null };
  }
  if (isAiFallbackSignal(signal)) {
    const reasonLabel = formatFallbackReason(signal.ai_fallback_reason);
    return {
      label: reasonLabel ? `Rule fallback (${reasonLabel})` : "Rule fallback",
      tone: "fallback",
      reasonLabel,
    };
  }
  if (signal.ai_model && signal.ai_model.trim()) {
    return {
      label: `AI model · ${signal.ai_model.trim()}`,
      tone: "ai",
      reasonLabel: null,
    };
  }
  return { label: "AI model", tone: "ai", reasonLabel: null };
}

/** Sorts an agent's signals chronologically (oldest -> newest) for step-through replay. */
export function sortAgentSignalsChronologically(
  signals: ArenaSignalItem[]
): ArenaSignalItem[] {
  return [...signals].sort((a, b) => {
    const ta = Date.parse(a.signal_time ?? a.opened_at);
    const tb = Date.parse(b.signal_time ?? b.opened_at);
    const aMs = Number.isNaN(ta) ? 0 : ta;
    const bMs = Number.isNaN(tb) ? 0 : tb;
    if (aMs !== bMs) return aMs - bMs;
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
      return na - nb;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}

export type LeaderboardSortKey =
  | "net_r"
  | "equity_usd"
  | "win_rate_net"
  | "max_drawdown_r"
  | "avg_markout_1h_r"
  | "avg_markout_4h_r"
  | "blocked_count";

export type SortDirection = "asc" | "desc";

export interface LeaderboardSortState {
  key: LeaderboardSortKey;
  direction: SortDirection;
}

/** Default leaderboard ranking: Net R descending (tie-break: equity, then trades). */
export const DEFAULT_LEADERBOARD_SORT: LeaderboardSortState = {
  key: "net_r",
  direction: "desc",
};

/** Default direction when a column header is clicked (lower Max DD is better). */
export function defaultSortDirectionFor(key: LeaderboardSortKey): SortDirection {
  return key === "max_drawdown_r" ? "asc" : "desc";
}

/** Toggles direction on the active column, otherwise activates the clicked column's default. */
export function nextLeaderboardSort(
  current: LeaderboardSortState,
  clickedKey: LeaderboardSortKey
): LeaderboardSortState {
  if (current.key === clickedKey) {
    return {
      key: clickedKey,
      direction: current.direction === "desc" ? "asc" : "desc",
    };
  }
  return {
    key: clickedKey,
    direction: defaultSortDirectionFor(clickedKey),
  };
}

function readLeaderboardSortValue(
  row: ArenaLeaderboardRow,
  key: LeaderboardSortKey
): number | null {
  if (key === "blocked_count") {
    return row.blocked_count + (row.ai_rejected_count ?? 0);
  }
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Ranks Arena leaderboard rows without mutating the input array.
 * Null/missing values (such as pending markouts) always sort last regardless of direction.
 * Ties break by Net R desc, then equity desc, then trades count desc, then slug asc.
 */
export function sortLeaderboard(
  rows: readonly ArenaLeaderboardRow[],
  sort: LeaderboardSortState = DEFAULT_LEADERBOARD_SORT
): ArenaLeaderboardRow[] {
  return [...rows].sort((a, b) => {
    const va = readLeaderboardSortValue(a, sort.key);
    const vb = readLeaderboardSortValue(b, sort.key);
    if (va === null && vb !== null) return 1;
    if (va !== null && vb === null) return -1;
    if (va !== null && vb !== null && va !== vb) {
      return sort.direction === "asc" ? va - vb : vb - va;
    }
    if (b.net_r !== a.net_r) return b.net_r - a.net_r;
    if (b.equity_usd !== a.equity_usd) return b.equity_usd - a.equity_usd;
    if (b.trades_count !== a.trades_count) return b.trades_count - a.trades_count;
    return a.slug.localeCompare(b.slug);
  });
}

/** Orders equity curve series to match the ranked leaderboard order. */
export function orderSeriesByLeaderboard(
  series: readonly ArenaEquitySeries[],
  rankedRows: readonly ArenaLeaderboardRow[]
): ArenaEquitySeries[] {
  if (rankedRows.length === 0) return [...series];
  const rankBySlug = new Map<string, number>();
  rankedRows.forEach((row, index) => rankBySlug.set(row.slug, index));
  const originalIndex = new Map<string, number>();
  series.forEach((item, index) => originalIndex.set(item.slug, index));

  return [...series].sort((a, b) => {
    const ra = rankBySlug.get(a.slug);
    const rb = rankBySlug.get(b.slug);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return (originalIndex.get(a.slug) ?? 0) - (originalIndex.get(b.slug) ?? 0);
  });
}

/** Normalizes guardrail failure reasons whether returned as objects, strings, or JSON text. */
export function normalizeGuardrailReasons(raw: unknown): ArenaGuardrailReason[] {
  const parsed = parseJsonIfString(raw);
  if (!parsed) return [];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const out: ArenaGuardrailReason[] = [];

  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      out.push({ message: item.trim() });
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const id =
        typeof rec.check_id === "string"
          ? rec.check_id
          : typeof rec.id === "string"
            ? rec.id
            : undefined;
      const msg =
        typeof rec.message === "string" && rec.message.trim()
          ? rec.message.trim()
          : id
            ? `Failed guardrail check: ${id}`
            : "";
      if (msg) {
        out.push({
          id,
          check_id: id,
          hard: rec.hard === undefined ? undefined : toBoolean(rec.hard, true),
          message: msg,
        });
      }
    }
  }
  return out;
}

/** Normalizes stored CoinGecko / GeckoTerminal citation objects from array, object, or JSON text. */
export function normalizeCoinGeckoSources(raw: unknown): ArenaCoinGeckoSource[] {
  const parsed = parseJsonIfString(raw);
  if (!parsed) return [];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const out: ArenaCoinGeckoSource[] = [];

  for (const item of list) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const source =
        typeof rec.source === "string" && rec.source.trim()
          ? rec.source.trim()
          : null;
      const endpoint =
        typeof rec.endpoint === "string" && rec.endpoint.trim()
          ? rec.endpoint.trim()
          : source ?? "coingecko-snapshot";
      const fetchedAt =
        typeof rec.fetched_at_utc === "string"
          ? rec.fetched_at_utc
          : typeof rec.fetched_at === "string"
            ? rec.fetched_at
            : null;
      const metrics =
        rec.metrics && typeof rec.metrics === "object" && !Array.isArray(rec.metrics)
          ? (rec.metrics as Record<string, unknown>)
          : undefined;
      out.push({
        ...rec,
        source,
        endpoint,
        fetched_at_utc: fetchedAt,
        metrics,
      });
    }
  }
  return out;
}

/**
 * Normalizes PnL % into percentage points (e.g. +5.0 for +5.0%) whether the API
 * sends percentage points (5.0) or decimals (0.05).
 */
export function normalizePnlPct(
  pnlPct: number | null | undefined,
  equityUsd?: number | null,
  initialCapital = 10000
): number | null {
  if (pnlPct === null || pnlPct === undefined || !Number.isFinite(pnlPct)) {
    if (
      typeof equityUsd === "number" &&
      Number.isFinite(equityUsd) &&
      initialCapital > 0
    ) {
      return ((equityUsd - initialCapital) / initialCapital) * 100;
    }
    return null;
  }
  if (
    typeof equityUsd === "number" &&
    Number.isFinite(equityUsd) &&
    initialCapital > 0 &&
    Math.abs(equityUsd - initialCapital) > 0.01
  ) {
    const decimalPnl = (equityUsd - initialCapital) / initialCapital;
    const pctPnl = decimalPnl * 100;
    if (Math.abs(pnlPct - decimalPnl) < Math.abs(pnlPct - pctPnl)) {
      return pnlPct * 100;
    }
  }
  return pnlPct;
}

/** Formats signed percentage points (e.g. 5.0 -> "+5.0%", -2.5 -> "-2.5%"). */
export function formatSignedPctPoints(
  pctPoints: number | null | undefined,
  digits = 1
): string {
  if (pctPoints === null || pctPoints === undefined || !Number.isFinite(pctPoints)) {
    return "—";
  }
  const sign = pctPoints > 0 ? "+" : "";
  return `${sign}${pctPoints.toFixed(digits)}%`;
}

/** Formats live uptime hours cleanly (e.g. 26.5 -> "1d 2h", 4.5 -> "4h 30m"). */
export function formatUptimeHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours) || hours < 0) {
    return "—";
  }
  if (hours < 1) {
    return `${Math.max(1, Math.round(hours * 60))}m`;
  }
  if (hours < 24) {
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = Math.floor(hours % 24);
  return `${days}d ${remHours}h`;
}

function normalizeNumberArray(raw: unknown): number[] {
  const parsed = parseJsonIfString(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((v) => toFiniteNumber(v))
    .filter((n): n is number => n !== null);
}

/** Defensively normalizes a raw signal object from live API or fixtures. */
export function normalizeArenaSignal(raw: unknown): ArenaSignalItem {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const sideRaw = typeof rec.side === "string" ? rec.side.toLowerCase() : "long";
  const side: TradeSide = sideRaw === "short" ? "short" : "long";
  const modeRaw = typeof rec.mode === "string" ? rec.mode.toLowerCase() : "forward";
  const mode: ArenaMode = modeRaw === "backtest" ? "backtest" : "forward";

  const targets = normalizeNumberArray(rec.targets ?? rec.targets_json);
  const entryEdges = normalizeNumberArray(rec.entry_edges ?? rec.entry_edges_json);
  const tpSplit = normalizeNumberArray(rec.tp_split ?? rec.tp_split_json);

  const canonicalRaw = rec.canonical_payload_json;
  const canonicalPayloadJson =
    typeof canonicalRaw === "string"
      ? canonicalRaw
      : canonicalRaw && typeof canonicalRaw === "object"
        ? JSON.stringify(canonicalRaw)
        : null;

  const rawCf = rec.counterfactual;
  const counterfactual =
    rawCf && typeof rawCf === "object" && !Array.isArray(rawCf)
      ? {
          state:
            typeof (rawCf as Record<string, unknown>).state === "string"
              ? ((rawCf as Record<string, unknown>).state as string)
              : null,
          status:
            typeof (rawCf as Record<string, unknown>).status === "string"
              ? ((rawCf as Record<string, unknown>).status as string)
              : null,
          net_r: toFiniteNumber((rawCf as Record<string, unknown>).net_r),
          reason:
            typeof (rawCf as Record<string, unknown>).reason === "string"
              ? ((rawCf as Record<string, unknown>).reason as string)
              : null,
          closed_at:
            typeof (rawCf as Record<string, unknown>).closed_at === "string"
              ? ((rawCf as Record<string, unknown>).closed_at as string)
              : null,
          simulated_at:
            typeof (rawCf as Record<string, unknown>).simulated_at === "string"
              ? ((rawCf as Record<string, unknown>).simulated_at as string)
              : null,
          method:
            typeof (rawCf as Record<string, unknown>).method === "string"
              ? ((rawCf as Record<string, unknown>).method as string)
              : null,
        }
      : null;

  const openedAt =
    typeof rec.opened_at === "string" && rec.opened_at.trim()
      ? rec.opened_at.trim()
      : typeof rec.signal_time === "string" && rec.signal_time.trim()
        ? rec.signal_time.trim()
        : new Date(0).toISOString();

  return {
    id:
      typeof rec.id === "number" || typeof rec.id === "string"
        ? rec.id
        : `${String(rec.agent_slug ?? "agent")}-${String(rec.opened_at ?? "0")}`,
    agent_id: toFiniteNumber(rec.agent_id) ?? undefined,
    agent_slug:
      typeof rec.agent_slug === "string" && rec.agent_slug.trim()
        ? rec.agent_slug.trim()
        : typeof rec.slug === "string" && rec.slug.trim()
          ? rec.slug.trim()
          : "unknown-agent",
    agent_name:
      typeof rec.agent_name === "string" && rec.agent_name.trim()
        ? rec.agent_name.trim()
        : undefined,
    guardrail_enabled:
      rec.guardrail_enabled === undefined
        ? undefined
        : toBoolean(rec.guardrail_enabled),
    mode,
    symbol:
      typeof rec.symbol === "string" && rec.symbol.trim()
        ? rec.symbol.trim().toUpperCase()
        : "—",
    side,
    status:
      typeof rec.status === "string" && rec.status.trim()
        ? rec.status.trim().toUpperCase()
        : "HOLD",
    signal_time:
      typeof rec.signal_time === "string" && rec.signal_time.trim()
        ? rec.signal_time.trim()
        : null,
    entry_price: toFiniteNumber(rec.entry_price),
    entry_edges: entryEdges.length > 0 ? entryEdges : null,
    stop_loss: toFiniteNumber(rec.stop_loss),
    targets,
    tp_split: tpSplit.length > 0 ? tpSplit : null,
    leverage: toFiniteNumber(rec.leverage),
    risk_pct: toFiniteNumber(rec.risk_pct),
    position_size_usd: toFiniteNumber(rec.position_size_usd),
    guardrail_passed:
      rec.guardrail_passed === null || rec.guardrail_passed === undefined
        ? null
        : toBoolean(rec.guardrail_passed, false),
    guardrail_reasons: normalizeGuardrailReasons(
      rec.guardrail_reasons ?? rec.guardrail_reasons_json
    ),
    unfiltered:
      rec.unfiltered === undefined ? undefined : toBoolean(rec.unfiltered),
    blocked_by:
      typeof rec.blocked_by === "string" && rec.blocked_by.trim()
        ? rec.blocked_by.trim()
        : null,
    estimated_risk_saved_pct: toFiniteNumber(rec.estimated_risk_saved_pct),
    counterfactual,
    coingecko_sources: normalizeCoinGeckoSources(
      rec.coingecko_sources ?? rec.coingecko_sources_json
    ),
    ai_decision:
      typeof rec.ai_decision === "string" && rec.ai_decision.trim()
        ? rec.ai_decision.trim().toUpperCase()
        : null,
    ai_rationale:
      typeof rec.ai_rationale === "string" && rec.ai_rationale.trim()
        ? rec.ai_rationale.trim()
        : null,
    ai_model:
      typeof rec.ai_model === "string" && rec.ai_model.trim() ? rec.ai_model.trim() : null,
    ai_fallback:
      typeof rec.ai_decision === "string" && rec.ai_decision.trim().toUpperCase() === "BYPASSED"
        ? false
        : typeof rec.ai_fallback === "boolean"
          ? rec.ai_fallback
          : null,
    ai_fallback_reason:
      typeof rec.ai_fallback_reason === "string" && rec.ai_fallback_reason.trim()
        ? rec.ai_fallback_reason.trim()
        : null,
    canonical_payload_json: canonicalPayloadJson,
    proof_hash:
      typeof rec.proof_hash === "string" && rec.proof_hash.trim()
        ? rec.proof_hash.trim()
        : null,
    solana_tx_sig:
      typeof rec.solana_tx_sig === "string" && rec.solana_tx_sig.trim()
        ? rec.solana_tx_sig.trim()
        : null,
    solscan_url:
      typeof rec.solscan_url === "string" && rec.solscan_url.trim()
        ? rec.solscan_url.trim()
        : null,
    realized_r: toFiniteNumber(rec.realized_r),
    realized_pnl_usd: toFiniteNumber(rec.realized_pnl_usd),
    fees_r: toFiniteNumber(rec.fees_r),
    funding_r: toFiniteNumber(rec.funding_r),
    markout_15m_r: toFiniteNumber(rec.markout_15m_r),
    markout_1h_r: toFiniteNumber(rec.markout_1h_r),
    markout_4h_r: toFiniteNumber(rec.markout_4h_r),
    close_reason:
      typeof rec.close_reason === "string" && rec.close_reason.trim()
        ? rec.close_reason.trim()
        : null,
    can_send_to_trade:
      rec.can_send_to_trade === undefined
        ? undefined
        : toBoolean(rec.can_send_to_trade),
    opened_at: openedAt,
    closed_at:
      typeof rec.closed_at === "string" && rec.closed_at.trim()
        ? rec.closed_at.trim()
        : null,
  };
}

/** Defensively normalizes a leaderboard row so missing optional metrics never crash rendering. */
export function normalizeLeaderboardRow(raw: unknown): ArenaLeaderboardRow {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const initialCapital = toFiniteNumber(rec.initial_capital) ?? 10000;
  const equityUsd = toFiniteNumber(rec.equity_usd) ?? initialCapital;
  const tradesCount = toFiniteNumber(rec.trades_count) ?? 0;
  const pnlPct =
    normalizePnlPct(toFiniteNumber(rec.pnl_pct), equityUsd, initialCapital) ?? 0;

  return {
    slug:
      typeof rec.slug === "string" && rec.slug.trim()
        ? rec.slug.trim()
        : "unknown",
    name:
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : String(rec.slug ?? "Unnamed Agent"),
    style:
      typeof rec.style === "string" && rec.style.trim()
        ? rec.style.trim()
        : "Perp Strategy",
    description:
      typeof rec.description === "string" ? rec.description : null,
    guardrail_enabled: toBoolean(rec.guardrail_enabled, false),
    equity_usd: equityUsd,
    initial_capital: initialCapital,
    net_r: toFiniteNumber(rec.net_r) ?? 0,
    pnl_pct: pnlPct,
    tp1_hit_rate: toFiniteNumber(rec.tp1_hit_rate),
    win_rate_net: toFiniteNumber(rec.win_rate_net),
    max_drawdown_r: toFiniteNumber(rec.max_drawdown_r),
    sharpe: toFiniteNumber(rec.sharpe),
    avg_markout_15m_r: toFiniteNumber(rec.avg_markout_15m_r),
    avg_markout_1h_r: toFiniteNumber(rec.avg_markout_1h_r),
    avg_markout_4h_r: toFiniteNumber(rec.avg_markout_4h_r),
    adverse_selection_rate_1h: toFiniteNumber(rec.adverse_selection_rate_1h),
    fees_r_per_trade: toFiniteNumber(rec.fees_r_per_trade),
    funding_r_per_trade: toFiniteNumber(rec.funding_r_per_trade),
    trades_count: tradesCount,
    n_trades: toFiniteNumber(rec.n_trades) ?? tradesCount,
    closed_trades_count: toFiniteNumber(rec.closed_trades_count) ?? undefined,
    open_positions_count: toFiniteNumber(rec.open_positions_count) ?? undefined,
    open_count: toFiniteNumber(rec.open_count) ?? undefined,
    blocked_count: toFiniteNumber(rec.blocked_count) ?? 0,
    ai_rejected_count: toFiniteNumber(rec.ai_rejected_count) ?? undefined,
    hold_count: toFiniteNumber(rec.hold_count) ?? undefined,
    unfiltered_count: toFiniteNumber(rec.unfiltered_count) ?? undefined,
    small_sample: isSmallSample(
      tradesCount,
      rec.small_sample === undefined ? undefined : toBoolean(rec.small_sample)
    ),
    sample_note:
      typeof rec.sample_note === "string" && rec.sample_note.trim()
        ? rec.sample_note.trim()
        : null,
  };
}

function normalizeGroupStats(raw: unknown): ArenaGroupStats | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const agents = Array.isArray(rec.agents)
    ? rec.agents.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  const closed = toFiniteNumber(rec.closed) ?? 0;
  const netR = toFiniteNumber(rec.net_r) ?? 0;
  return {
    agents,
    closed,
    net_r: netR,
    avg_r: toFiniteNumber(rec.avg_r) ?? (closed > 0 ? netR / closed : 0),
    win_rate: toFiniteNumber(rec.win_rate) ?? 0,
    max_dd_r: toFiniteNumber(rec.max_dd_r) ?? 0,
    avg_markout_1h_r: toFiniteNumber(rec.avg_markout_1h_r),
    avg_markout_4h_r: toFiniteNumber(rec.avg_markout_4h_r),
    adverse_1h_rate: toFiniteNumber(rec.adverse_1h_rate),
    open: toFiniteNumber(rec.open) ?? 0,
  };
}

function normalizeCounterfactualBucket(raw: unknown): ArenaCounterfactualBucket {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    count: toFiniteNumber(rec.count) ?? 0,
    n_settled: toFiniteNumber(rec.n_settled) ?? 0,
    n_with_r: toFiniteNumber(rec.n_with_r) ?? 0,
    n_pending: toFiniteNumber(rec.n_pending) ?? 0,
    n_unfilled: toFiniteNumber(rec.n_unfilled) ?? 0,
    total_r: toFiniteNumber(rec.total_r),
  };
}

function normalizeCounterfactualOverview(
  raw: unknown
): ArenaCounterfactualOverview | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const byBlocker = (
    rec.by_blocker && typeof rec.by_blocker === "object" ? rec.by_blocker : {}
  ) as Record<string, unknown>;
  const rawSignals = Array.isArray(rec.signals) ? rec.signals : [];
  const signals: ArenaCounterfactualSignal[] = rawSignals
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((s) => ({
      id: typeof s.id === "number" || typeof s.id === "string" ? s.id : "",
      agent_slug: typeof s.agent_slug === "string" ? s.agent_slug : "unknown",
      agent_name: typeof s.agent_name === "string" ? s.agent_name : null,
      symbol: typeof s.symbol === "string" ? s.symbol.toUpperCase() : "—",
      side: typeof s.side === "string" && s.side.toLowerCase() === "short" ? "short" : "long",
      signal_time: typeof s.signal_time === "string" ? s.signal_time : "",
      blocked_by: typeof s.blocked_by === "string" ? s.blocked_by : "guardrail",
      reason_short: typeof s.reason_short === "string" ? s.reason_short : "",
      counterfactual_r: toFiniteNumber(s.counterfactual_r),
      status: typeof s.status === "string" ? s.status : "PENDING",
      close_reason: typeof s.close_reason === "string" ? s.close_reason : null,
      closed_at: typeof s.closed_at === "string" ? s.closed_at : null,
      simulated_at: typeof s.simulated_at === "string" ? s.simulated_at : null,
      method: typeof s.method === "string" ? s.method : null,
    }));

  const rawUf = (
    rec.control_unfiltered && typeof rec.control_unfiltered === "object"
      ? rec.control_unfiltered
      : {}
  ) as Record<string, unknown>;
  const rawUfTrades = Array.isArray(rawUf.trades) ? rawUf.trades : [];
  const ufTrades: ArenaUnfilteredTrade[] = rawUfTrades
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((u) => ({
      id: typeof u.id === "number" || typeof u.id === "string" ? u.id : "",
      agent_slug: typeof u.agent_slug === "string" ? u.agent_slug : "unknown",
      agent_name: typeof u.agent_name === "string" ? u.agent_name : null,
      symbol: typeof u.symbol === "string" ? u.symbol.toUpperCase() : "—",
      side: typeof u.side === "string" && u.side.toLowerCase() === "short" ? "short" : "long",
      signal_time: typeof u.signal_time === "string" ? u.signal_time : "",
      status: typeof u.status === "string" ? u.status : "OPEN",
      realized_r: toFiniteNumber(u.realized_r),
      reason_short: typeof u.reason_short === "string" ? u.reason_short : "",
    }));

  return {
    method: typeof rec.method === "string" ? rec.method : "forward-1m-sim",
    total_blocked: toFiniteNumber(rec.total_blocked) ?? signals.length,
    n_settled: toFiniteNumber(rec.n_settled) ?? 0,
    n_with_r: toFiniteNumber(rec.n_with_r) ?? 0,
    n_pending: toFiniteNumber(rec.n_pending) ?? 0,
    n_unfilled: toFiniteNumber(rec.n_unfilled) ?? 0,
    total_r: toFiniteNumber(rec.total_r),
    by_blocker: {
      guardrail: normalizeCounterfactualBucket(byBlocker.guardrail),
      ai: normalizeCounterfactualBucket(byBlocker.ai),
    },
    signals,
    control_unfiltered: {
      count: toFiniteNumber(rawUf.count) ?? ufTrades.length,
      closed: toFiniteNumber(rawUf.closed) ?? 0,
      open: toFiniteNumber(rawUf.open) ?? 0,
      realized_r: toFiniteNumber(rawUf.realized_r),
      trades: ufTrades,
    },
  };
}

function normalizeRunsSummary(raw: unknown): ArenaRunsSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  return {
    total: toFiniteNumber(rec.total) ?? 0,
    ok: toFiniteNumber(rec.ok) ?? 0,
    partial_error: toFiniteNumber(rec.partial_error) ?? 0,
    interrupted: toFiniteNumber(rec.interrupted) ?? 0,
    failed: toFiniteNumber(rec.failed) ?? 0,
    running: toFiniteNumber(rec.running) ?? 0,
  };
}

/** Normalizes /api/arena/overview response gracefully. */
export function normalizeArenaOverview(
  raw: unknown,
  fallbackMode: ArenaMode = "forward"
): ArenaOverviewResponse {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawLeaderboard = Array.isArray(rec.leaderboard) ? rec.leaderboard : [];
  const leaderboard = rawLeaderboard.map(normalizeLeaderboardRow);

  const anySmallSample =
    rec.small_sample !== undefined
      ? toBoolean(rec.small_sample)
      : leaderboard.length > 0 && leaderboard.every((row) => isSmallSample(row.trades_count));

  const riskAtStakePct =
    toFiniteNumber(rec.risk_at_stake_pct) ??
    toFiniteNumber(rec.estimated_risk_saved_pct);
  const blockedCounterfactualR = toFiniteNumber(rec.blocked_counterfactual_r);
  const blockedCounterfactualN = toFiniteNumber(rec.blocked_counterfactual_n);

  const rawGroups =
    rec.groups && typeof rec.groups === "object" && !Array.isArray(rec.groups)
      ? (rec.groups as Record<string, unknown>)
      : null;
  const guardedGroup = rawGroups ? normalizeGroupStats(rawGroups.guarded) : null;
  const controlGroup = rawGroups ? normalizeGroupStats(rawGroups.control) : null;

  const rawWorst =
    rec.worst_agent && typeof rec.worst_agent === "object" && !Array.isArray(rec.worst_agent)
      ? (rec.worst_agent as Record<string, unknown>)
      : null;
  const worstNetR = rawWorst ? toFiniteNumber(rawWorst.net_r) : null;
  const worstAgent =
    rawWorst && typeof rawWorst.slug === "string" && worstNetR !== null
      ? { slug: rawWorst.slug, net_r: worstNetR }
      : null;

  return {
    mode:
      rec.mode === "backtest" || rec.mode === "forward"
        ? rec.mode
        : fallbackMode,
    active_agents: toFiniteNumber(rec.active_agents) ?? leaderboard.length,
    live_since_utc:
      typeof rec.live_since_utc === "string" && rec.live_since_utc.trim()
        ? rec.live_since_utc
        : null,
    live_uptime_hours: toFiniteNumber(rec.live_uptime_hours),
    total_signals: toFiniteNumber(rec.total_signals) ?? 0,
    blocked_count: toFiniteNumber(rec.blocked_count) ?? 0,
    ai_rejected_count: toFiniteNumber(rec.ai_rejected_count) ?? undefined,
    blocked_summary:
      typeof rec.blocked_summary === "string" && rec.blocked_summary.trim()
        ? rec.blocked_summary.trim()
        : null,
    blocked_counterfactual_r: blockedCounterfactualR,
    blocked_counterfactual_n: blockedCounterfactualN,
    counterfactual: normalizeCounterfactualOverview(rec.counterfactual),
    groups:
      guardedGroup && controlGroup
        ? { guarded: guardedGroup, control: controlGroup }
        : null,
    worst_agent: worstAgent,
    runs_summary: normalizeRunsSummary(rec.runs_summary),
    risk_at_stake_pct: riskAtStakePct,
    risk_at_stake_basis:
      typeof rec.risk_at_stake_basis === "string" &&
      rec.risk_at_stake_basis.trim()
        ? rec.risk_at_stake_basis.trim()
        : null,
    estimated_risk_saved_pct: riskAtStakePct ?? 0,
    onchain_proofs_count: toFiniteNumber(rec.onchain_proofs_count) ?? 0,
    last_run_at:
      typeof rec.last_run_at === "string" && rec.last_run_at.trim()
        ? rec.last_run_at
        : null,
    small_sample: anySmallSample,
    note: typeof rec.note === "string" ? rec.note : null,
    leaderboard,
    attribution: rec.attribution as ArenaOverviewResponse["attribution"],
    attributions: rec.attributions as ArenaOverviewResponse["attributions"],
  };
}

/** Extracts normalized equity series from { series }, { curves }, { agents }, or bare array. */
export function extractEquitySeries(raw: unknown): ArenaEquitySeries[] {
  const candidate = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? ((raw as ArenaEquityCurvesResponse).series ??
          (raw as ArenaEquityCurvesResponse).curves ??
          (raw as ArenaEquityCurvesResponse).agents ??
          [])
      : [];

  if (!Array.isArray(candidate)) return [];

  return candidate.map((entry) => {
    const rec = (entry && typeof entry === "object" ? entry : {}) as Record<
      string,
      unknown
    >;
    const rawPoints = Array.isArray(rec.points) ? rec.points : [];
    const points: ArenaEquityPoint[] = rawPoints
      .map((pt): ArenaEquityPoint | null => {
        const p = (pt && typeof pt === "object" ? pt : {}) as Record<
          string,
          unknown
        >;
        const t = typeof p.t === "string" ? p.t : typeof p.timestamp === "string" ? p.timestamp : "";
        const equityUsd = toFiniteNumber(p.equity_usd);
        const cumulativeR = toFiniteNumber(p.cumulative_r);
        if (!t || (equityUsd === null && cumulativeR === null)) return null;
        return {
          t,
          equity_usd: equityUsd ?? 10000 + (cumulativeR ?? 0) * 100,
          cumulative_r: cumulativeR ?? (equityUsd !== null ? (equityUsd - 10000) / 100 : 0),
          drawdown_r: toFiniteNumber(p.drawdown_r),
        };
      })
      .filter((p): p is ArenaEquityPoint => p !== null);

    return {
      slug: typeof rec.slug === "string" ? rec.slug : "unknown",
      name:
        typeof rec.name === "string" && rec.name.trim()
          ? rec.name.trim()
          : String(rec.slug ?? "Agent"),
      guardrail_enabled: toBoolean(rec.guardrail_enabled, false),
      points,
    };
  });
}

/** Extracts normalized feed signals from { signals }, { items }, or bare array. */
export function extractFeedSignals(raw: unknown): ArenaSignalItem[] {
  const candidate = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? ((raw as ArenaFeedResponse).signals ??
          (raw as ArenaFeedResponse).items ??
          [])
      : [];
  if (!Array.isArray(candidate)) return [];
  return candidate.map(normalizeArenaSignal);
}

function normalizeAgentKpi(raw: unknown): ArenaAgentKpi | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const equityUsd = toFiniteNumber(rec.equity_usd);
  const netR = toFiniteNumber(rec.net_r);
  const tradesCount = toFiniteNumber(rec.trades_count);
  if (equityUsd === null && netR === null && tradesCount === null) return null;
  const count = tradesCount ?? 0;
  return {
    equity_usd: equityUsd ?? 10000,
    net_r: netR ?? 0,
    pnl_pct:
      normalizePnlPct(toFiniteNumber(rec.pnl_pct), equityUsd ?? 10000, 10000) ?? 0,
    tp1_hit_rate: toFiniteNumber(rec.tp1_hit_rate),
    win_rate_net: toFiniteNumber(rec.win_rate_net),
    max_drawdown_r: toFiniteNumber(rec.max_drawdown_r),
    sharpe: toFiniteNumber(rec.sharpe),
    avg_markout_15m_r: toFiniteNumber(rec.avg_markout_15m_r),
    avg_markout_1h_r: toFiniteNumber(rec.avg_markout_1h_r),
    avg_markout_4h_r: toFiniteNumber(rec.avg_markout_4h_r),
    adverse_selection_rate_1h: toFiniteNumber(rec.adverse_selection_rate_1h),
    fees_r_per_trade: toFiniteNumber(rec.fees_r_per_trade),
    funding_r_per_trade: toFiniteNumber(rec.funding_r_per_trade),
    trades_count: count,
    blocked_count: toFiniteNumber(rec.blocked_count) ?? 0,
    small_sample: isSmallSample(
      count,
      rec.small_sample === undefined ? undefined : toBoolean(rec.small_sample)
    ),
  };
}

/** Defensively normalizes /api/arena/agents/{slug} response. */
export function normalizeArenaAgentDetail(
  raw: unknown,
  fallbackSlug: string
): ArenaAgentDetailResponse {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const agentRec = (
    rec.agent && typeof rec.agent === "object" ? rec.agent : rec
  ) as Record<string, unknown>;
  const kpis =
    rec.kpis && typeof rec.kpis === "object"
      ? (rec.kpis as Record<string, unknown>)
      : null;
  const comparison =
    rec.comparison && typeof rec.comparison === "object"
      ? (rec.comparison as Record<string, unknown>)
      : null;

  const backtest = normalizeAgentKpi(
    rec.backtest ?? kpis?.backtest ?? comparison?.backtest
  );
  const forward = normalizeAgentKpi(
    rec.forward ?? kpis?.forward ?? comparison?.forward
  );
  const rawSignals = Array.isArray(rec.signals)
    ? rec.signals
    : Array.isArray(rec.trades)
      ? rec.trades
      : [];

  return {
    mode:
      rec.mode === "backtest" || rec.mode === "forward" ? rec.mode : undefined,
    agent: {
      slug:
        typeof agentRec.slug === "string" && agentRec.slug.trim()
          ? agentRec.slug.trim()
          : fallbackSlug,
      name:
        typeof agentRec.name === "string" && agentRec.name.trim()
          ? agentRec.name.trim()
          : fallbackSlug,
      style:
        typeof agentRec.style === "string" && agentRec.style.trim()
          ? agentRec.style.trim()
          : "Perp Strategy",
      description:
        typeof agentRec.description === "string" ? agentRec.description : null,
      guardrail_enabled: toBoolean(agentRec.guardrail_enabled, false),
      initial_capital: toFiniteNumber(agentRec.initial_capital) ?? 10000,
      strategy_config:
        agentRec.strategy_config &&
        typeof agentRec.strategy_config === "object" &&
        !Array.isArray(agentRec.strategy_config)
          ? (agentRec.strategy_config as Record<string, unknown>)
          : null,
    },
    backtest,
    forward,
    signals: rawSignals.map(normalizeArenaSignal),
    attribution: rec.attribution as ArenaAgentDetailResponse["attribution"],
    attributions: rec.attributions as ArenaAgentDetailResponse["attributions"],
  };
}
