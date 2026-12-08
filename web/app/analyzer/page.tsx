"use client";

import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search,
  AlertTriangle,
  ShieldAlert,
  CheckCircle2,
} from "lucide-react";
import { getAnalyze, getTokenSecurity, API_BASE_URL } from "@/lib/api";
import type {
  AnalyzeResponse,
  Attribution,
  TokenSecurityResponse,
} from "@/lib/types";
import {
  formatInputNumber,
  formatLosingBookGap,
  formatPct,
  formatPrice,
  formatR,
  formatUtcTime,
  getRGapTotal,
} from "@/lib/format";
import {
  BINANCE_ATTRIBUTION,
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
  formatCandleSourceLabel,
  isBinanceSource,
  isOnchainSource,
  resolveAttributions,
} from "@/lib/attribution";
import { normalizeTokenSecurity } from "@/lib/tokenSecurity";
import { AttributionBar } from "@/components/AttributionBar";
import { CandlestickChart } from "@/components/CandlestickChart";
import { TermTooltip } from "@/components/TermTooltip";
import { TokenSecurityBadge } from "@/components/TokenSecurityBadge";

const POPULAR_COINS = ["SOL", "BTC", "ETH", "JUP", "WIF"] as const;
const TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h"] as const;

function AnalyzerContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialSymbol = (searchParams.get("symbol") ?? "SOL").toUpperCase();

  const [symbolInput, setSymbolInput] = useState(initialSymbol);
  const [activeSymbol, setActiveSymbol] = useState(initialSymbol);
  const [tf, setTf] = useState<string>("15m");
  const [lookbackDays, setLookbackDays] = useState<number>(30);
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rawSecurity, setRawSecurity] = useState<TokenSecurityResponse | null>(
    null
  );
  const [secLoading, setSecLoading] = useState(false);

  const loadAnalysis = useCallback(
    async (sym: string, timeframe: string, days: number) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getAnalyze(sym, timeframe, days);
        setData(res);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : `Failed to reach PerpTail API at ${API_BASE_URL}`
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadAnalysis(activeSymbol, tf, lookbackDays);
  }, [activeSymbol, tf, lookbackDays, loadAnalysis]);

  useEffect(() => {
    let active = true;
    setSecLoading(true);
    setRawSecurity(null);
    void (async () => {
      try {
        const res = await getTokenSecurity(activeSymbol);
        if (active) setRawSecurity(res);
      } catch {
        // Security badge is supplemental; never block chart analysis if lookup fails
        if (active) setRawSecurity(null);
      } finally {
        if (active) setSecLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [activeSymbol]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = symbolInput.trim().toUpperCase();
    if (cleaned) {
      setActiveSymbol(cleaned);
    }
  };

  const latestSignal = data?.latest ?? null;
  const fallbackSignal =
    !latestSignal && data && data.signals.length > 0
      ? data.signals[data.signals.length - 1]
      : null;

  const handleCheckRisk = () => {
    if (latestSignal) {
      const entry = latestSignal.entries[0] ?? 0;
      const params = new URLSearchParams({
        symbol: latestSignal.symbol,
        side: latestSignal.side,
        entry: formatInputNumber(entry),
        stop: formatInputNumber(latestSignal.stop),
        targets: latestSignal.targets.map(formatInputNumber).join(","),
        leverage: String(latestSignal.leverage ?? 5),
        from: "analyzer",
        historical: "1",
      });
      router.push(`/trade?${params.toString()}`);
      return;
    }
    if (fallbackSignal && data) {
      const params = new URLSearchParams({
        symbol: data.symbol,
        side: fallbackSignal.side,
        entry: formatInputNumber(fallbackSignal.entry),
        stop: formatInputNumber(fallbackSignal.stop),
        targets: fallbackSignal.targets.map(formatInputNumber).join(","),
        leverage: "5",
        from: "analyzer",
        historical: "1",
      });
      router.push(`/trade?${params.toString()}`);
    }
  };

  const history = data?.history;
  const isNegativeTrackRecord = (history?.real_r_total ?? 0) < 0;
  const hasInflationRatio =
    history !== undefined &&
    history.inflation_x !== null &&
    Number.isFinite(history.inflation_x);

  const isBinanceChart = isBinanceSource(data?.source, data?.source_detail);
  const isOnchainChart =
    !isBinanceChart && isOnchainSource(data?.source, data?.source_detail);
  const candleSourceLabel = data
    ? formatCandleSourceLabel(data.source, data.source_detail)
    : "—";

  const chartFallbackAttributions: Attribution[] = isBinanceChart
    ? [BINANCE_ATTRIBUTION]
    : isOnchainChart
      ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
      : [COINGECKO_API_ATTRIBUTION];

  const chartAttributions = resolveAttributions({
    attributions: data?.attributions,
    attribution: isBinanceChart ? undefined : data?.attribution,
    fallback: chartFallbackAttributions,
    preferFallbackOverLegacy: true,
  });

  const isBinanceHistory = isBinanceSource(data?.history_candles);
  const isOnchainHistory =
    !isBinanceHistory && isOnchainSource(data?.history_candles);
  const historyFallbackAttributions: Attribution[] = data?.history_candles
    ? isBinanceHistory
      ? [BINANCE_ATTRIBUTION]
      : isOnchainHistory
        ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
        : [COINGECKO_API_ATTRIBUTION]
    : chartFallbackAttributions;

  const historyAttributions = resolveAttributions({
    attributions: data?.attributions,
    attribution: isBinanceHistory ? undefined : data?.attribution,
    fallback: historyFallbackAttributions,
    preferFallbackOverLegacy: true,
  });

  const tokenSecurity = normalizeTokenSecurity(activeSymbol, rawSecurity);

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="space-y-4">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-3">
          <span className="pt-stamp">[ CHART ANALYZER ]</span>
          <span className="pt-stamp">B 03</span>
        </div>

        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="pt-display text-[36px] leading-[1.04] sm:text-[48px]">
              PerpTail <em className="pt-accent-word">Confluence</em> Engine
            </h1>
            <p className="mt-2.5 max-w-2xl text-sm text-[var(--text-secondary)]">
              Real candles with PerpTail Confluence signals, entry/stop/target
              levels, and this engine&apos;s own honest historical track record
              on the selected coin.
            </p>
          </div>

          {data && (
            <div className="flex flex-wrap items-center gap-2 self-start">
              <div
                title={data.source_detail ?? data.source}
                className="inline-flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                <span>Candle source</span>
                <span
                  className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                    !isBinanceChart
                      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                  }`}
                >
                  {candleSourceLabel}
                </span>
              </div>
              <AttributionBar items={chartAttributions} bordered />
            </div>
          )}
        </div>

        {/* Compact Solana token security badge (shown for Solana tokens only) */}
        {(tokenSecurity?.isSolana || secLoading) && (
          <TokenSecurityBadge
            security={tokenSecurity}
            loading={secLoading}
            symbol={activeSymbol}
          />
        )}
      </header>

      {/* Controls */}
      <div className="pt-card flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={symbolInput}
                onChange={(e) => setSymbolInput(e.target.value)}
                placeholder="Coin (SOL)"
                aria-label="Search coin symbol"
                className="pt-input w-36 pl-9 font-mono uppercase"
              />
            </div>
            <button type="submit" className="pt-btn-outline px-3.5 py-2 text-xs">
              Load
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-1">
            {POPULAR_COINS.map((coin) => (
              <button
                key={coin}
                type="button"
                onClick={() => {
                  setSymbolInput(coin);
                  setActiveSymbol(coin);
                }}
                className={`rounded-[4px] border px-2.5 py-1.5 font-mono text-xs font-medium transition-colors duration-150 ${
                  activeSymbol === coin
                    ? "border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {coin}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-0.5">
            {TIMEFRAMES.map((frame) => (
              <button
                key={frame}
                type="button"
                onClick={() => setTf(frame)}
                className={`px-2.5 py-1 font-mono text-xs font-medium transition-colors duration-150 ${
                  tf === frame
                    ? "bg-[var(--bg-void)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {frame}
              </button>
            ))}
          </div>

          <select
            aria-label="Lookback window"
            value={lookbackDays}
            onChange={(e) => setLookbackDays(Number(e.target.value))}
            className="pt-input py-1.5 font-mono text-xs"
          >
            <option value={7}>7d lookback</option>
            <option value={30}>30d lookback</option>
            <option value={90}>90d lookback</option>
          </select>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">Unable to load analysis</div>
            <p className="mt-0.5 text-xs text-[var(--text-body)]">{error}</p>
          </div>
        </div>
      )}

      {/* Chart + Right Rail */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Candlestick chart */}
        <section className="pt-card p-5 xl:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="font-mono text-base font-semibold text-[var(--text-primary)]">
                {data?.symbol ?? activeSymbol}-PERP · {tf}
              </h2>
              <span className="pt-stamp">[ PERPTAIL CONFLUENCE ]</span>
              {loading && data && (
                <span className="font-mono text-[11px] text-[var(--accent)]">
                  Updating…
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-[var(--text-primary)]" /> Entry
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dashed border-[var(--loss)]" />{" "}
                Stop
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dotted border-[var(--accent)]" />{" "}
                Targets
              </span>
            </div>
          </div>

          {loading && !data ? (
            <div className="flex h-[448px] items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
              Loading candles and PerpTail Confluence signals…
            </div>
          ) : (
            <CandlestickChart
              candles={data?.candles ?? []}
              signals={data?.signals ?? []}
              latest={data?.latest ?? null}
            />
          )}

          {data && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono">
                <span className="break-all">
                  Chart: {candleSourceLabel}
                  {data.source_detail ? ` (${data.source_detail})` : ""}
                </span>
                {data.history_candles && (
                  <span className="break-all">
                    Replay:{" "}
                    {isBinanceHistory
                      ? `Binance (${data.history_candles})`
                      : data.history_candles}
                  </span>
                )}
              </div>
              <AttributionBar items={chartAttributions} compact />
            </div>
          )}
        </section>

        {/* Right column: Latest setup + Honest Track Record */}
        <div className="space-y-6 xl:col-span-4">
          {/* Latest signal setup */}
          <section className="pt-card p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                {latestSignal ? "Active Setup" : "Latest Signal"}
              </h2>
              {(latestSignal ?? fallbackSignal) && (
                <span
                  className={`rounded-[2px] border px-2 py-0.5 font-mono text-xs font-semibold uppercase ${
                    (latestSignal?.side ?? fallbackSignal?.side) === "long"
                      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                  }`}
                >
                  {latestSignal?.side ?? fallbackSignal?.side}
                </span>
              )}
            </div>

            {latestSignal ? (
              <>
                <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                  Triggered {formatUtcTime(latestSignal.posted_at)} · Open
                </p>

                <dl className="mt-4 divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs">
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Entry
                    </dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatPrice(latestSignal.entries[0])}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Stop-Loss
                    </dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--loss-text)]">
                      {formatPrice(latestSignal.stop)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Targets
                    </dt>
                    <dd className="text-right font-mono font-semibold tabular-nums text-[var(--profit-text)]">
                      {latestSignal.targets
                        .map((tp) => formatPrice(tp))
                        .join(" · ")}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={handleCheckRisk}
                  className="pt-btn-primary mt-4 w-full px-4 py-3 text-sm"
                >
                  Check risk in Trade
                </button>
              </>
            ) : fallbackSignal ? (
              <>
                <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                  No open trade. Last signal {formatUtcTime(fallbackSignal.t)} (
                  {fallbackSignal.outcome ?? "closed"})
                </p>

                <dl className="mt-4 divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs">
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Entry
                    </dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatPrice(fallbackSignal.entry)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Stop-Loss
                    </dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--loss-text)]">
                      {formatPrice(fallbackSignal.stop)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <dt className="uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                      Targets
                    </dt>
                    <dd className="text-right font-mono font-semibold tabular-nums text-[var(--profit-text)]">
                      {fallbackSignal.targets
                        .map((tp) => formatPrice(tp))
                        .join(" · ")}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={handleCheckRisk}
                  className="pt-btn-outline mt-4 w-full px-4 py-2.5 text-xs"
                >
                  Load levels into Risk Check
                </button>
              </>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-muted)]">
                No Confluence setups fired on this window.
              </p>
            )}
          </section>

          {/* Honest Track Record Card */}
          <section
            className={`pt-card p-5 ${
              isNegativeTrackRecord
                ? "border-[var(--loss-border)]"
                : "border-[var(--profit-border)]"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                  Engine Track Record ({data?.symbol ?? activeSymbol})
                </h2>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Self-audited over {lookbackDays}d ({tf}) incl. fees &amp;
                  funding
                </p>
              </div>
              {isNegativeTrackRecord ? (
                <ShieldAlert className="h-5 w-5 shrink-0 text-[var(--loss-text)]" />
              ) : (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--profit-text)]" />
              )}
            </div>

            {history ? (
              <>
                <div className="mt-4 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)]">
                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      <TermTooltip term="r" label="Real Total R" />
                    </div>
                    <div
                      className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                        history.real_r_total >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--loss-text)]"
                      }`}
                    >
                      {formatR(history.real_r_total)}
                    </div>
                  </div>

                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      Avg R / trade
                    </div>
                    <div
                      className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                        history.real_r_per_trade >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--loss-text)]"
                      }`}
                    >
                      {formatR(history.real_r_per_trade)}
                    </div>
                  </div>

                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      TP1 vs Net WR
                    </div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatPct(history.tp1_hit_rate, 0)} /{" "}
                      {formatPct(history.win_rate_net, 0)}
                    </div>
                  </div>

                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      Closed · Max DD
                    </div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                      {history.closed ?? history.filled} ·{" "}
                      {history.max_drawdown_r.toFixed(1)}R
                    </div>
                  </div>
                </div>

                {/* Claimed vs Real comparison (inflation or losing-book gap) */}
                <div className="mt-3 border border-[var(--border-subtle)] bg-[var(--bg-void)] px-3.5 py-2.5 text-xs">
                  <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    Claimed vs Real Audit
                  </div>
                  {hasInflationRatio ? (
                    <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--warn-text)]">
                      {history.inflation_x!.toFixed(1)}× inflated · Claimed{" "}
                      {formatR(history.claimed_r_total)} vs Real{" "}
                      {formatR(history.real_r_total)} (gap{" "}
                      {getRGapTotal(history).toFixed(2)} R)
                    </div>
                  ) : (
                    <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--loss-text)]">
                      {formatLosingBookGap(history)}
                    </div>
                  )}
                </div>

                {isNegativeTrackRecord && (
                  <div className="mt-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs leading-relaxed text-[var(--loss-text)]">
                    <strong>Honesty warning:</strong> PerpTail Confluence is net
                    negative ({formatR(history.real_r_total)}) on {data?.symbol}{" "}
                    {tf} over this window. Check risk carefully before trading.
                  </div>
                )}

                <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                  <AttributionBar items={historyAttributions} compact />
                </div>
              </>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-muted)]">
                Waiting for engine history…
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default function AnalyzerPage() {
  return (
    <Suspense
      fallback={
        <div className="pt-card p-6 text-sm text-[var(--text-muted)]">
          Loading Chart Analyzer…
        </div>
      }
    >
      <AnalyzerContent />
    </Suspense>
  );
}
