import monitorFixture from "@/fixtures/monitor.json";
import auditFixture from "@/fixtures/audit.json";
import analyzeFixture from "@/fixtures/analyze.json";
import riskFixture from "@/fixtures/risk.json";
import caseStudiesFixture from "@/fixtures/case-studies.json";
import type {
  AnalyzeResponse,
  AuditRequest,
  AuditResponse,
  CaseStudiesResponse,
  HealthResponse,
  MonitorResponse,
  RiskCheckItem,
  RiskRequest,
  RiskResponse,
} from "@/lib/types";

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
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: string; error?: string };
      detail = body.detail ?? body.error ?? detail;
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
    const base = monitorFixture as MonitorResponse;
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
    return auditFixture as AuditResponse;
  }
  return fetchJson<AuditResponse>("/api/audit", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const DEMO_PRICE_SCALE: Record<string, number> = {
  SOL: 1,
  BTC: 500,
  ETH: 15,
  JUP: 0.005,
  WIF: 0.01,
};

export async function getAnalyze(
  symbol: string,
  tf: string,
  lookbackDays = 30
): Promise<AnalyzeResponse> {
  const cleanSymbol = symbol.trim().toUpperCase() || "SOL";

  if (isFixtureMode()) {
    const base = analyzeFixture as AnalyzeResponse;
    const scale = DEMO_PRICE_SCALE[cleanSymbol] ?? 1;
    const round = (v: number) => Number((v * scale).toPrecision(5));

    return {
      ...base,
      symbol: cleanSymbol,
      tf,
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

const VENUE_MAX_LEVERAGE: Record<string, number> = {
  drift: 20,
  pacifica: 20,
  gmx: 50,
  binance: 50,
};

/**
 * Computes deterministic fixture risk numbers from the user's inputs so the
 * Trade guardrail stays interactive in demo fixture mode.
 */
function computeFixtureRisk(req: RiskRequest): RiskResponse {
  const baseFixture = riskFixture as RiskResponse;
  const entry = Math.max(req.entry, 0.000001);
  const stopDist = Math.abs(entry - req.stop);
  const validStopSide =
    req.side === "long" ? req.stop < entry : req.stop > entry;
  const riskUsd = req.account_usd * req.risk_pct;
  const sizeBase = stopDist > 0 ? riskUsd / stopDist : 0;
  const sizeUsd = sizeBase * entry;
  const leverage = Math.max(req.leverage, 0.1);
  const marginUsd = sizeUsd / leverage;

  // Simplified isolated-margin liquidation estimate (maintenance margin ~ 1%)
  const maintenanceMargin = 0.01;
  const liqPrice =
    req.side === "long"
      ? Math.max(0, entry * (1 - 1 / leverage + maintenanceMargin))
      : entry * (1 + 1 / leverage - maintenanceMargin);

  const stopBeyondLiq =
    req.side === "long" ? req.stop <= liqPrice : req.stop >= liqPrice;

  const fundingRate = baseFixture.funding_rate; // 0.0005 per 8h demo rate
  const fundingPeriods = req.hold_hours / 8;
  // Positive funding hurts longs, helps shorts
  const signedFunding = req.side === "long" ? fundingRate : -fundingRate;
  const fundingCostUsd = sizeUsd * signedFunding * fundingPeriods;
  const fundingDragR = riskUsd > 0 ? fundingCostUsd / riskUsd : 0;

  // Taker round-trip estimate (0.05% each side = 0.10%)
  const feeUsd = sizeUsd * 0.001;
  const feeR = riskUsd > 0 ? feeUsd / riskUsd : 0;

  const rMultipleTargets = req.targets.map((tp) => {
    if (stopDist <= 0) return 0;
    const reward = req.side === "long" ? tp - entry : entry - tp;
    return Number((reward / stopDist).toFixed(2));
  });

  const maxLev = VENUE_MAX_LEVERAGE[req.venue.toLowerCase()] ?? 20;
  const checks: RiskCheckItem[] = [
    {
      id: "stop_direction",
      ok: validStopSide && stopDist > 0,
      message: validStopSide
        ? `Stop price is on the valid side for a ${req.side} position.`
        : `Stop ($${req.stop}) must be ${req.side === "long" ? "below" : "above"} entry ($${entry}).`,
    },
    {
      id: "stop_vs_liq",
      ok: !stopBeyondLiq && validStopSide,
      message: stopBeyondLiq
        ? `Stop ($${req.stop.toFixed(2)}) is beyond estimated liquidation ($${liqPrice.toFixed(2)}). Lower leverage or tighten stop.`
        : `Stop ($${req.stop.toFixed(2)}) triggers safely before estimated liquidation ($${liqPrice.toFixed(2)}).`,
    },
    {
      id: "funding_drag",
      ok: fundingDragR <= 0.25,
      message:
        fundingDragR > 0.25
          ? `Projected ${req.hold_hours}h funding drag is ${(fundingDragR * 100).toFixed(1)}% of 1R (exceeds 25% limit).`
          : `Projected ${req.hold_hours}h funding drag is ${(fundingDragR * 100).toFixed(1)}% of 1R (limit: 25%).`,
    },
    {
      id: "leverage_cap",
      ok: leverage <= maxLev,
      message:
        leverage <= maxLev
          ? `${leverage}x leverage is within ${req.venue} max (${maxLev}x).`
          : `${leverage}x leverage exceeds ${req.venue} maximum (${maxLev}x).`,
    },
    {
      id: "risk_pct_cap",
      ok: req.risk_pct <= 0.02 && req.risk_pct > 0,
      message:
        req.risk_pct <= 0.02 && req.risk_pct > 0
          ? `Account risk ${(req.risk_pct * 100).toFixed(2)}% is within the 2.00% guardrail.`
          : `Account risk ${(req.risk_pct * 100).toFixed(2)}% exceeds the 2.00% maximum guardrail.`,
    },
  ];

  const blocked = checks.some((c) => !c.ok);

  return {
    size_usd: Number(sizeUsd.toFixed(2)),
    size_base: Number(sizeBase.toFixed(4)),
    margin_usd: Number(marginUsd.toFixed(2)),
    liq_price: Number(liqPrice.toFixed(4)),
    stop_beyond_liq: stopBeyondLiq,
    funding_rate: fundingRate,
    funding_drag_r: Number(fundingDragR.toFixed(3)),
    fee_r: Number(feeR.toFixed(3)),
    r_multiple_targets: rMultipleTargets,
    checks,
    blocked,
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

export async function getCaseStudies(): Promise<CaseStudiesResponse> {
  if (isFixtureMode()) {
    return caseStudiesFixture as CaseStudiesResponse;
  }
  return fetchJson<CaseStudiesResponse>("/api/case-studies");
}
