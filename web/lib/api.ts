import monitorFixture from "@/fixtures/monitor.json";
import auditFixture from "@/fixtures/audit.json";
import analyzeFixture from "@/fixtures/analyze.json";
import riskFixture from "@/fixtures/risk.json";
import caseStudiesFixture from "@/fixtures/case-studies.json";
import tokenSecurityFixture from "@/fixtures/token-security.json";
import arenaFixture from "@/fixtures/arena.json";
import importFixture from "@/fixtures/import-response.json";
import type {
  AnalyzeResponse,
  ArenaAgentDetailResponse,
  ArenaEquityCurvesResponse,
  ArenaFeedResponse,
  ArenaFixtureMetadata,
  ArenaMode,
  ArenaOverviewResponse,
  ArenaTradePayloadResponse,
  AuditRequest,
  AuditResponse,
  CaseStudiesResponse,
  HealthResponse,
  ImportResponse,
  MonitorResponse,
  RiskCheckItem,
  RiskRequest,
  RiskResponse,
  TokenSecurityResponse,
} from "@/lib/types";
import {
  extractEquitySeries,
  extractFeedSignals,
  normalizeArenaAgentDetail,
  normalizeArenaOverview,
} from "@/lib/arena";
import {
  BINANCE_ATTRIBUTION,
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
} from "@/lib/attribution";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000"
).replace(/\/+$/, "");

/** Returns true when the app is configured to serve contract-shaped demo fixtures. */
export function isFixtureMode(): boolean {
  return process.env.NEXT_PUBLIC_USE_FIXTURES === "1";
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(`API ${status}: ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

interface PydanticErrorItem {
  loc?: Array<string | number>;
  msg?: string;
}

function extractApiErrorDetail(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const record = body as { detail?: unknown; error?: unknown };
  if (typeof record.detail === "string" && record.detail.trim()) {
    return record.detail;
  }
  if (Array.isArray(record.detail) && record.detail.length > 0) {
    const messages = (record.detail as PydanticErrorItem[])
      .map((item) => {
        const msg = (item.msg ?? "").replace(/^Value error,\s*/i, "").trim();
        if (!msg) return "";
        const field = item.loc
          ?.filter((part) => part !== "body")
          .join(".");
        return field ? `${field}: ${msg}` : msg;
      })
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  if (typeof record.error === "string" && record.error.trim()) {
    return record.error;
  }
  return fallback;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });

  if (!res.ok) {
    let detail = res.statusText || `HTTP ${res.status}`;
    try {
      const body: unknown = await res.json();
      detail = extractApiErrorDetail(body, detail);
    } catch {
      // keep statusText when response body is not JSON
    }
    throw new ApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

export async function getHealth(): Promise<HealthResponse> {
  if (isFixtureMode()) {
    return { ok: true, coingecko: "ok", version: "0.1.0-fixture" };
  }
  return fetchJson<HealthResponse>("/api/health");
}

export async function getMonitor(symbols?: string[]): Promise<MonitorResponse> {
  if (isFixtureMode()) {
    const base = monitorFixture as unknown as MonitorResponse;
    if (!symbols || symbols.length === 0) {
      return base;
    }
    const wanted = new Set(symbols.map((s) => s.trim().toUpperCase()));
    const filtered = base.rows.filter((r) => wanted.has(r.symbol.toUpperCase()));
    return { ...base, rows: filtered.length > 0 ? filtered : base.rows };
  }

  const query =
    symbols && symbols.length > 0
      ? `?symbols=${encodeURIComponent(symbols.join(","))}`
      : "";
  return fetchJson<MonitorResponse>(`/api/monitor${query}`);
}

export async function postAudit(body: AuditRequest): Promise<AuditResponse> {
  if (isFixtureMode()) {
    return auditFixture as unknown as AuditResponse;
  }
  return fetchJson<AuditResponse>("/api/audit", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export interface ImportOptions {
  file?: File | Blob;
  text?: string;
  timezone?: string;
  chatId?: string;
  senderId?: string;
  useAi?: boolean;
}

/** Upload a Telegram export (or pasted text) to be normalised into rows to confirm. */
export async function postAuditImport(opts: ImportOptions): Promise<ImportResponse> {
  if (isFixtureMode()) {
    return importFixture as unknown as ImportResponse;
  }
  const form = new FormData();
  if (opts.file) form.append("file", opts.file, "result.json");
  if (opts.text) form.append("text", opts.text);
  if (opts.timezone) form.append("timezone", opts.timezone);
  if (opts.chatId) form.append("chat_id", opts.chatId);
  if (opts.senderId) form.append("sender_id", opts.senderId);
  form.append("use_ai", opts.useAi === false ? "false" : "true");
  // No JSON Content-Type here: the browser sets the multipart boundary itself.
  const res = await fetch(`${API_BASE_URL}/api/audit/import`, {
    method: "POST",
    body: form,
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = res.statusText || `HTTP ${res.status}`;
    try {
      detail = extractApiErrorDetail(await res.json(), detail);
    } catch {
      // keep statusText when the body is not JSON
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as ImportResponse;
}

const DEMO_PRICE_SCALE: Record<string, number> = {
  SOL: 1,
  BTC: 500,
  ETH: 15,
  JUP: 0.005,
  WIF: 0.01,
};

const DEMO_SOLANA_SYMBOLS = new Set(["SOL", "JUP", "WIF"]);

export async function getAnalyze(
  symbol: string,
  tf: string,
  lookbackDays = 30
): Promise<AnalyzeResponse> {
  const cleanSymbol = symbol.trim().toUpperCase() || "SOL";

  if (isFixtureMode()) {
    const base = analyzeFixture as unknown as AnalyzeResponse;
    const scale = DEMO_PRICE_SCALE[cleanSymbol] ?? 1;
    const round = (v: number) => Number((v * scale).toPrecision(5));
    const isSolanaDemo = DEMO_SOLANA_SYMBOLS.has(cleanSymbol);
    const isIntraday = tf === "5m" || tf === "15m" || tf === "30m";
    const useBinanceFallback = !isSolanaDemo && isIntraday;

    return {
      ...base,
      symbol: cleanSymbol,
      tf,
      lookback_days: lookbackDays,
      source: useBinanceFallback ? "binance-fallback" : "coingecko",
      source_detail: useBinanceFallback
        ? `binance-usdm:${cleanSymbol}USDT`
        : isSolanaDemo
          ? `coingecko-onchain:solana:demo-${cleanSymbol.toLowerCase()}-pool`
          : `coingecko-ohlc:${cleanSymbol.toLowerCase()}`,
      history_candles: useBinanceFallback
        ? `binance-usdm:${cleanSymbol}USDT`
        : isSolanaDemo
          ? `coingecko-onchain:solana:demo-${cleanSymbol.toLowerCase()}-pool`
          : `coingecko-ohlc:${cleanSymbol.toLowerCase()}`,
      attribution: useBinanceFallback ? undefined : COINGECKO_API_ATTRIBUTION,
      attributions: useBinanceFallback
        ? [BINANCE_ATTRIBUTION]
        : isSolanaDemo
          ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
          : [COINGECKO_API_ATTRIBUTION],
      candles: base.candles.map((c) => ({
        ...c,
        o: round(c.o),
        h: round(c.h),
        l: round(c.l),
        c: round(c.c),
      })),
      signals: base.signals.map((s) => ({
        ...s,
        entry: round(s.entry),
        stop: round(s.stop),
        targets: s.targets.map(round),
      })),
      latest: base.latest
        ? {
            ...base.latest,
            symbol: cleanSymbol,
            entries: base.latest.entries.map(round),
            stop: round(base.latest.stop),
            targets: base.latest.targets.map(round),
          }
        : null,
    };
  }

  const params = new URLSearchParams({
    symbol: cleanSymbol,
    tf,
    lookback_days: String(lookbackDays),
  });
  return fetchJson<AnalyzeResponse>(`/api/analyze?${params.toString()}`);
}

interface FixtureVenueRule {
  name: string;
  maxLeverage: Record<string, number>;
  defaultMaxLeverage: number;
  mmr: Record<string, number>;
  defaultMmr: number;
  taker: number;
}

const DEFAULT_FIXTURE_RULE: FixtureVenueRule = {
  name: "Drift",
  maxLeverage: { BTC: 20, ETH: 20, SOL: 20 },
  defaultMaxLeverage: 10,
  mmr: { BTC: 0.03, ETH: 0.03, SOL: 0.03 },
  defaultMmr: 0.05,
  taker: 0.0005,
};

const FIXTURE_VENUE_RULES: Record<string, FixtureVenueRule> = {
  drift: DEFAULT_FIXTURE_RULE,
  hyperliquid: {
    name: "Hyperliquid",
    maxLeverage: { BTC: 40, ETH: 25, SOL: 20 },
    defaultMaxLeverage: 10,
    mmr: { BTC: 1 / 80, ETH: 1 / 50, SOL: 1 / 40 },
    defaultMmr: 0.05,
    taker: 0.00045,
  },
  pacifica: {
    name: "Pacifica",
    maxLeverage: { BTC: 50, ETH: 50, SOL: 20 },
    defaultMaxLeverage: 10,
    mmr: { BTC: 0.01, ETH: 0.01, SOL: 0.025 },
    defaultMmr: 0.05,
    taker: 0.0004,
  },
};

/**
 * Computes deterministic fixture risk numbers mirroring api/src/perptail/risk.py
 * so the Trade guardrail stays interactive in offline fixture mode.
 */
function computeFixtureRisk(req: RiskRequest): RiskResponse {
  const baseFixture = riskFixture as unknown as RiskResponse;
  const symbol = req.symbol.trim().toUpperCase() || "SOL";
  const venueKey = req.venue.trim().toLowerCase();
  const rules: FixtureVenueRule =
    FIXTURE_VENUE_RULES[venueKey] ?? DEFAULT_FIXTURE_RULE;
  const sign = req.side === "long" ? 1 : -1;

  if (sign * (req.entry - req.stop) <= 0) {
    throw new ApiError(
      422,
      "stop must be below entry for a long and above for a short"
    );
  }

  const distance = Math.abs(req.entry - req.stop);
  const riskUsd = req.account_usd * req.risk_pct;
  const sizeBase = riskUsd / distance;
  const sizeUsd = sizeBase * req.entry;
  const marginUsd = sizeUsd / req.leverage;
  const mmr = rules.mmr[symbol] ?? rules.defaultMmr;
  const liqPrice =
    req.side === "long"
      ? Math.max(0, (req.entry * (1 - 1 / req.leverage)) / (1 - mmr))
      : (req.entry * (1 + 1 / req.leverage)) / (1 + mmr);
  const liqPriceWithFees =
    req.side === "long"
      ? Math.max(
          0,
          (req.entry * (1 - 1 / req.leverage + rules.taker)) /
            (1 - mmr - rules.taker)
        )
      : (req.entry * (1 + 1 / req.leverage - rules.taker)) /
        (1 + mmr + rules.taker);
  const entryToLiq = sign * (req.entry - liqPrice);
  const liqBuffer =
    entryToLiq > 0 ? (sign * (req.stop - liqPrice)) / entryToLiq : 0;
  const feesLiqFirst = sign * (req.stop - liqPriceWithFees) <= 0;
  const stopBeyondLiq = sign * (req.stop - liqPrice) <= 0;

  const hourlyFunding = baseFixture.funding_rate ?? 0.00001;
  const fundingDragR =
    (sign * hourlyFunding * req.hold_hours * sizeUsd) / riskUsd;
  const feeR = (rules.taker * (req.entry + req.stop) * sizeBase) / riskUsd;
  const rMultipleTargets = req.targets.map(
    (tp) => (sign * (tp - req.entry)) / distance
  );
  const cap = rules.maxLeverage[symbol] ?? rules.defaultMaxLeverage;

  const checks: RiskCheckItem[] = [
    {
      id: "stop_before_liquidation",
      ok: !stopBeyondLiq,
      hard: true,
      message: `Liquidation at ${liqPrice.toFixed(4)}; stop at ${req.stop} ${
        !stopBeyondLiq ? "triggers first." : "is beyond it, so you get liquidated."
      }`,
    },
    {
      id: "funding_drag",
      ok: fundingDragR <= 0.25,
      hard: true,
      message: `Funding over ${req.hold_hours}h costs ${fundingDragR.toFixed(3)}R (limit 0.25R).`,
    },
    {
      id: "leverage",
      ok: req.leverage <= cap,
      hard: true,
      message: `Leverage ${req.leverage}x, ${rules.name} max for ${symbol} is ${cap}x.`,
    },
    {
      id: "risk_pct",
      ok: req.risk_pct <= 0.02,
      hard: true,
      message: `Risking ${(req.risk_pct * 100).toFixed(2)}% of the account (limit 2%).`,
    },
    {
      id: "stop_liq_buffer",
      ok: liqBuffer >= 0.1 && !feesLiqFirst,
      hard: false,
      message: `${
        liqBuffer < 0
          ? "Stop is beyond liquidation"
          : `Stop keeps ${Math.round(liqBuffer * 100)}% of the entry-to-liquidation distance`
      } (warning under 10%); with fees, liquidation is at ${liqPriceWithFees.toFixed(4)}${
        feesLiqFirst ? ", before the stop." : "."
      }`,
    },
    {
      id: "margin_fits",
      ok: marginUsd <= req.account_usd,
      hard: false,
      message: `Margin ${marginUsd.toFixed(2)} USD vs account ${req.account_usd.toFixed(2)} USD.`,
    },
    {
      id: "fees",
      ok: feeR <= 0.1,
      hard: false,
      message: `Entry and stop fees cost ${feeR.toFixed(3)}R (warning above 0.1R).`,
    },
  ];

  const fixtureSecurityMap = tokenSecurityFixture as Record<
    string,
    TokenSecurityResponse
  >;
  const tokenSec = fixtureSecurityMap[symbol] ?? null;
  const isSolanaSec = Boolean(tokenSec?.applicable ?? tokenSec?.is_solana);
  const tokenChecks = tokenSec?.checks ?? [];
  const allChecks = [...checks, ...tokenChecks];

  return {
    symbol,
    side: req.side,
    venue: venueKey,
    risk_usd: riskUsd,
    size_usd: sizeUsd,
    size_base: sizeBase,
    margin_usd: marginUsd,
    liq_price: liqPrice,
    liq_price_with_fees: liqPriceWithFees,
    liq_buffer: liqBuffer,
    maintenance_margin_ratio: mmr,
    stop_beyond_liq: stopBeyondLiq,
    funding_rate: hourlyFunding,
    funding_interval_h: 1,
    funding_source: "demo-fixture",
    funding_drag_r: fundingDragR,
    fee_r: feeR,
    r_multiple_targets: rMultipleTargets,
    checks: allChecks,
    blocked: allChecks.some((c) => c.hard !== false && !c.ok),
    token_security: tokenSec,
    attribution: COINGECKO_API_ATTRIBUTION,
    attributions: isSolanaSec
      ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
      : [COINGECKO_API_ATTRIBUTION],
  };
}

export async function postRisk(body: RiskRequest): Promise<RiskResponse> {
  if (isFixtureMode()) {
    return computeFixtureRisk(body);
  }
  return fetchJson<RiskResponse>("/api/risk", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * Fetches Solana on-chain token security checks for a symbol.
 * Returns null gracefully when the backend endpoint is not yet deployed (404/405/501).
 */
export async function getTokenSecurity(
  symbol: string
): Promise<TokenSecurityResponse | null> {
  const cleanSymbol = symbol.trim().toUpperCase();
  if (!cleanSymbol) return null;

  if (isFixtureMode()) {
    const map = tokenSecurityFixture as Record<string, TokenSecurityResponse>;
    if (map[cleanSymbol]) {
      return map[cleanSymbol];
    }
    return {
      symbol: cleanSymbol,
      network: "solana",
      applicable: false,
      address: null,
      blocked: false,
      note: `${cleanSymbol} is not mapped to a Solana SPL mint in demo fixtures.`,
      verdict: [
        `${cleanSymbol} is not mapped to a Solana SPL mint in demo fixtures.`,
      ],
      checks: [
        {
          id: "token_security",
          ok: true,
          hard: false,
          message: `${cleanSymbol} is not mapped to a Solana SPL mint in demo fixtures.`,
        },
      ],
      attributions: [COINGECKO_API_ATTRIBUTION],
    };
  }

  try {
    const params = new URLSearchParams({ symbol: cleanSymbol });
    return await fetchJson<TokenSecurityResponse>(
      `/api/token-security?${params.toString()}`
    );
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.status === 404 || err.status === 405 || err.status === 501)
    ) {
      return null;
    }
    throw err;
  }
}

export async function getCaseStudies(): Promise<CaseStudiesResponse> {
  if (isFixtureMode()) {
    return caseStudiesFixture as unknown as CaseStudiesResponse;
  }
  return fetchJson<CaseStudiesResponse>("/api/case-studies");
}

// ---------------------------------------------------------------------------
// Agent Arena API client (arena-spec.md section 4.5)
// ---------------------------------------------------------------------------

interface ArenaFixtureRoot extends ArenaFixtureMetadata {
  forward: {
    overview: ArenaOverviewResponse;
    equity_curves: ArenaEquityCurvesResponse;
    feed: ArenaFeedResponse;
  };
  backtest: {
    overview: ArenaOverviewResponse;
    equity_curves: ArenaEquityCurvesResponse;
    feed: ArenaFeedResponse;
  };
  agents?: Record<string, Partial<Record<ArenaMode, unknown>>>;
}

/** Reads optional recorded-snapshot metadata from web/fixtures/arena.json. */
export function getArenaFixtureMetadata(): ArenaFixtureMetadata {
  const root = arenaFixture as unknown as ArenaFixtureRoot;
  return {
    snapshot_mode:
      typeof root.snapshot_mode === "string" ? root.snapshot_mode : null,
    snapshot_generated_at_utc:
      typeof root.snapshot_generated_at_utc === "string"
        ? root.snapshot_generated_at_utc
        : null,
    provenance_note:
      typeof root.provenance_note === "string" ? root.provenance_note : null,
    note: typeof root.note === "string" ? root.note : null,
  };
}

function getArenaFixtureBundle(mode: ArenaMode) {
  const root = arenaFixture as unknown as ArenaFixtureRoot;
  return mode === "backtest" ? root.backtest : root.forward;
}

export async function getArenaOverview(
  mode: ArenaMode = "forward",
  options?: { useFixture?: boolean }
): Promise<ArenaOverviewResponse> {
  if (isFixtureMode() || options?.useFixture) {
    return normalizeArenaOverview(getArenaFixtureBundle(mode).overview, mode);
  }
  const params = new URLSearchParams({ mode });
  const raw = await fetchJson<unknown>(`/api/arena/overview?${params.toString()}`);
  return normalizeArenaOverview(raw, mode);
}

export async function getArenaEquityCurves(
  mode: ArenaMode = "forward",
  options?: { useFixture?: boolean }
): Promise<ArenaEquityCurvesResponse> {
  if (isFixtureMode() || options?.useFixture) {
    const raw = getArenaFixtureBundle(mode).equity_curves;
    return {
      ...raw,
      mode,
      series: extractEquitySeries(raw),
    };
  }
  const params = new URLSearchParams({ mode });
  const raw = await fetchJson<ArenaEquityCurvesResponse>(
    `/api/arena/equity-curves?${params.toString()}`
  );
  return {
    ...raw,
    mode,
    series: extractEquitySeries(raw),
  };
}

export async function getArenaFeed(
  query: {
    mode?: ArenaMode;
    agent?: string;
    status?: string;
    limit?: number;
  } = {},
  options?: { useFixture?: boolean }
): Promise<ArenaFeedResponse> {
  const mode: ArenaMode = query.mode ?? "forward";
  const limit = query.limit ?? 50;

  if (isFixtureMode() || options?.useFixture) {
    const raw = getArenaFixtureBundle(mode).feed;
    let signals = extractFeedSignals(raw);
    if (query.agent) {
      signals = signals.filter((s) => s.agent_slug === query.agent);
    }
    if (query.status) {
      const wanted = query.status.toUpperCase();
      signals = signals.filter((s) =>
        wanted === "CLOSED"
          ? s.status.startsWith("CLOSED")
          : s.status.toUpperCase() === wanted
      );
    }
    return {
      ...raw,
      mode,
      signals: signals.slice(0, limit),
      total: signals.length,
    };
  }

  const params = new URLSearchParams({
    mode,
    limit: String(limit),
  });
  if (query.agent) params.set("agent", query.agent);
  if (query.status) params.set("status", query.status);

  const raw = await fetchJson<ArenaFeedResponse>(
    `/api/arena/feed?${params.toString()}`
  );
  const signals = extractFeedSignals(raw);
  return {
    ...raw,
    mode,
    signals,
    total: raw.total ?? signals.length,
  };
}

export async function getArenaAgentDetail(
  slug: string,
  mode: ArenaMode = "forward",
  options?: { useFixture?: boolean }
): Promise<ArenaAgentDetailResponse> {
  const cleanSlug = slug.trim();
  if (isFixtureMode() || options?.useFixture) {
    const root = arenaFixture as unknown as ArenaFixtureRoot;
    const recordedAgent = root.agents?.[cleanSlug]?.[mode];
    if (recordedAgent && typeof recordedAgent === "object") {
      return normalizeArenaAgentDetail(recordedAgent, cleanSlug);
    }

    const forwardBundle = getArenaFixtureBundle("forward");
    const backtestBundle = getArenaFixtureBundle("backtest");
    const forwardRow = forwardBundle.overview.leaderboard.find(
      (r) => r.slug === cleanSlug
    );
    const backtestRow = backtestBundle.overview.leaderboard.find(
      (r) => r.slug === cleanSlug
    );
    const activeRow = mode === "backtest" ? backtestRow ?? forwardRow : forwardRow ?? backtestRow;
    const signals = extractFeedSignals(getArenaFixtureBundle(mode).feed).filter(
      (s) => s.agent_slug === cleanSlug
    );
    return normalizeArenaAgentDetail(
      {
        mode,
        agent: activeRow ?? {
          slug: cleanSlug,
          name: cleanSlug,
          style: "Perp Strategy",
          guardrail_enabled: false,
        },
        forward: forwardRow ?? null,
        backtest: backtestRow ?? null,
        signals,
        attributions: forwardBundle.overview.attributions,
      },
      cleanSlug
    );
  }

  const params = new URLSearchParams({ mode });
  const raw = await fetchJson<unknown>(
    `/api/arena/agents/${encodeURIComponent(cleanSlug)}?${params.toString()}`
  );
  return normalizeArenaAgentDetail(raw, cleanSlug);
}

export async function getArenaTradePayload(
  signalId: number | string,
  options?: { useFixture?: boolean }
): Promise<ArenaTradePayloadResponse | null> {
  if (isFixtureMode() || options?.useFixture) {
    const signals = extractFeedSignals(getArenaFixtureBundle("forward").feed);
    const match = signals.find((s) => String(s.id) === String(signalId));
    if (!match || match.entry_price === null || match.stop_loss === null) {
      return null;
    }
    return {
      signal_id: match.id,
      symbol: match.symbol,
      side: match.side,
      entry: match.entry_price,
      stop: match.stop_loss,
      targets: match.targets,
      leverage: match.leverage ?? 5,
      risk_pct: match.risk_pct ?? 0.01,
      venue: "pacifica",
      hold_hours: 72,
      agent_slug: match.agent_slug,
      opened_at: match.opened_at,
      attributions: [COINGECKO_API_ATTRIBUTION],
    };
  }

  try {
    return await fetchJson<ArenaTradePayloadResponse>(
      `/api/arena/signals/${encodeURIComponent(String(signalId))}/trade-payload`
    );
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.status === 404 || err.status === 405 || err.status === 501)
    ) {
      return null;
    }
    throw err;
  }
}
