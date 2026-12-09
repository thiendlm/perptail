"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Info,
  ShieldAlert,
  CheckCircle2,
} from "lucide-react";
import { ApiError, getAnalyze, getMonitor, getTokenSecurity, API_BASE_URL } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { buildTokenOptions, normalizeSymbol, suggestBinanceAlias } from "@/lib/analyzerSymbols";
import { TokenPicker } from "@/components/TokenPicker";
import type {
  AnalyzeResponse,
  Attribution,
  TokenSecurityResponse,
} from "@/lib/types";
import {
  formatInputNumber,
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

const POPULAR_COINS = ["BTC", "ETH", "SOL", "DOGE", "XRP", "AVAX", "1000PEPE", "WIF"] as const;
const TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h"] as const;

function AnalyzerContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { t } = useI18n();
  const initialSymbol = normalizeSymbol(searchParams.get("symbol") ?? "SOL") || "SOL";

  const [activeSymbol, setActiveSymbol] = useState(initialSymbol);
  const [monitorSymbols, setMonitorSymbols] = useState<string[]>([]);
  const [tf, setTf] = useState<string>("15m");
  const [lookbackDays, setLookbackDays] = useState<number>(30);
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ notFound: boolean; message: string } | null>(null);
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
        const notFound = err instanceof ApiError && [400, 404, 422].includes(err.status);
        setError({
          notFound,
          message: !notFound && err instanceof Error ? err.message : "",
        });
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Symbols the API already knows (funding monitor rows) feed the token picker.
  useEffect(() => {
    let active = true;
    getMonitor()
      .then((res) => {
        if (active) setMonitorSymbols(res.rows.map((r) => r.symbol));
      })
      .catch(() => {
        // picker still works from the built-in list plus free text
      });
    return () => {
      active = false;
    };
  }, []);

  const tokenOptions = useMemo(() => buildTokenOptions(monitorSymbols), [monitorSymbols]);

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

  const alias = suggestBinanceAlias(activeSymbol);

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

  const card = "border border-[var(--border-subtle)] bg-[var(--bg-surface)]";
  const kv = "flex items-center justify-between px-3.5 py-2.5";
  const kvLabel = "text-xs text-[var(--text-secondary)]";

  const levelsRows = (entry: string, stop: string, targets: string) => (
    <dl className="mt-4 divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-sm">
      <div className={kv}>
        <dt className={kvLabel}>{t("an.entry")}</dt>
        <dd className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">{entry}</dd>
      </div>
      <div className={kv}>
        <dt className={kvLabel}>{t("an.stopLoss")}</dt>
        <dd className="font-mono font-semibold tabular-nums text-[var(--loss-text)]">{stop}</dd>
      </div>
      <div className={`${kv} gap-2`}>
        <dt className={kvLabel}>{t("an.targetsLabel")}</dt>
        <dd className="text-right font-mono font-semibold tabular-nums text-[var(--profit-text)]">{targets}</dd>
      </div>
    </dl>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="pt-display text-[32px] leading-[1.05] sm:text-[44px]">
              {t("an.h1a")} <em className="pt-accent-word">{t("an.h1b")}</em> {t("an.h1c")}
            </h1>
            <p className="mt-2 max-w-[62ch] text-sm text-[var(--text-secondary)]">{t("an.sub")}</p>
          </div>

          {data && (
            <div className="flex flex-wrap items-center gap-2 self-start">
              <div title={data.source_detail ?? data.source} className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>{t("an.candleSource")}</span>
                <span
                  className={`rounded-[2px] px-2 py-0.5 font-mono text-xs font-semibold ${
                    !isBinanceChart
                      ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : "bg-[var(--warn-bg)] text-[var(--warn-text)]"
                  }`}
                >
                  {candleSourceLabel}
                </span>
              </div>
              <AttributionBar items={chartAttributions} bordered />
            </div>
          )}
        </div>

        {(tokenSecurity?.isSolana || secLoading) && (
          <TokenSecurityBadge security={tokenSecurity} loading={secLoading} symbol={activeSymbol} />
        )}
      </header>

      {/* Token picker: any Binance USDT-M perp works, not only Solana */}
      <section className={`${card} p-4`}>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <TokenPicker active={activeSymbol} options={tokenOptions} onSelect={(sym) => setActiveSymbol(normalizeSymbol(sym))} />
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-[var(--text-muted)]">{t("an.popular")}</span>
            {POPULAR_COINS.map((coin) => (
              <button
                key={coin}
                type="button"
                aria-pressed={activeSymbol === coin}
                onClick={() => setActiveSymbol(coin)}
                className={`rounded-[4px] border px-2.5 py-1.5 font-mono text-xs font-medium transition-colors duration-150 ${
                  activeSymbol === coin
                    ? "border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {coin}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-3 flex items-start gap-2 text-xs text-[var(--text-muted)]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("an.anyHint")}</span>
        </p>
      </section>

      {error && (
        <div role="alert" className="flex items-start gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">{t("an.errTitle")}</div>
            <p className="mt-0.5 text-xs text-[var(--text-body)]">
              {error.notFound
                ? t("an.errNotFound", { sym: activeSymbol })
                : error.message || t("an.errGeneric", { url: API_BASE_URL })}
            </p>
            {error.notFound && alias && (
              <p className="mt-2 text-xs text-[var(--text-body)]">
                {t("an.errPrefix")}{" "}
                <button
                  type="button"
                  onClick={() => setActiveSymbol(alias)}
                  className="font-mono font-semibold text-[var(--accent)] underline underline-offset-4"
                >
                  {alias}
                </button>
              </p>
            )}
          </div>
        </div>
      )}

      {/* Chart + right rail */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className={`${card} p-5 xl:col-span-8`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="font-mono text-base font-semibold text-[var(--text-primary)]">
                {data?.symbol ?? activeSymbol}-PERP · {tf}
              </h2>
              {loading && data && <span className="font-mono text-[11px] text-[var(--accent)]">{t("an.updating")}</span>}
            </div>

            {/* Timeframe selector right next to the chart */}
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label={t("an.tf")} className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5">
                {TIMEFRAMES.map((frame) => (
                  <button
                    key={frame}
                    type="button"
                    aria-pressed={tf === frame}
                    onClick={() => setTf(frame)}
                    className={`px-3 py-1.5 font-mono text-xs font-medium transition-colors duration-150 ${
                      tf === frame
                        ? "bg-[var(--accent-strong)] font-semibold text-black"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {frame}
                  </button>
                ))}
              </div>
              <select
                aria-label={t("an.lookback")}
                value={lookbackDays}
                onChange={(e) => setLookbackDays(Number(e.target.value))}
                className="pt-input py-1.5 font-mono text-xs"
              >
                <option value={7}>{t("an.d7")}</option>
                <option value={30}>{t("an.d30")}</option>
                <option value={90}>{t("an.d90")}</option>
              </select>
            </div>
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 bg-[var(--text-primary)]" /> {t("an.entry")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 border-t border-dashed border-[var(--loss)]" /> {t("an.stopLabel")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 border-t border-dotted border-[var(--accent)]" /> {t("an.targetsLabel")}
            </span>
          </div>

          {loading && !data ? (
            <div className="flex h-[448px] items-center justify-center bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
              {t("an.loadingChart")}
            </div>
          ) : (
            <CandlestickChart candles={data?.candles ?? []} signals={data?.signals ?? []} latest={data?.latest ?? null} />
          )}

          {data && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-xs text-[var(--text-muted)]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono">
                <span className="break-all">
                  {t("an.chartLabel", { src: `${candleSourceLabel}${data.source_detail ? ` (${data.source_detail})` : ""}` })}
                </span>
                {data.history_candles && (
                  <span className="break-all">
                    {t("an.replayLabel", {
                      src: isBinanceHistory ? `Binance (${data.history_candles})` : data.history_candles,
                    })}
                  </span>
                )}
              </div>
              <AttributionBar items={chartAttributions} compact />
            </div>
          )}
        </section>

        {/* Right column: latest setup + honest track record */}
        <div className="space-y-6 xl:col-span-4">
          <section className={`${card} p-5`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                {latestSignal ? t("an.activeSetup") : t("an.latestSignal")}
              </h2>
              {(latestSignal ?? fallbackSignal) && (
                <span
                  className={`rounded-[2px] px-2 py-0.5 font-mono text-xs font-semibold uppercase ${
                    (latestSignal?.side ?? fallbackSignal?.side) === "long"
                      ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                  }`}
                >
                  {latestSignal?.side ?? fallbackSignal?.side}
                </span>
              )}
            </div>

            {latestSignal ? (
              <>
                <p className="mt-1 font-mono text-xs text-[var(--text-muted)]">
                  {t("an.triggered", { time: formatUtcTime(latestSignal.posted_at) })}
                </p>
                {levelsRows(
                  formatPrice(latestSignal.entries[0]),
                  formatPrice(latestSignal.stop),
                  latestSignal.targets.map((tp) => formatPrice(tp)).join(" · ")
                )}
                <button type="button" onClick={handleCheckRisk} className="pt-btn-primary mt-4 w-full px-4 py-3 text-sm">
                  {t("an.checkRisk")}
                </button>
              </>
            ) : fallbackSignal ? (
              <>
                <p className="mt-1 font-mono text-xs text-[var(--text-muted)]">
                  {t("an.noOpen", { time: formatUtcTime(fallbackSignal.t), outcome: fallbackSignal.outcome ?? "closed" })}
                </p>
                {levelsRows(
                  formatPrice(fallbackSignal.entry),
                  formatPrice(fallbackSignal.stop),
                  fallbackSignal.targets.map((tp) => formatPrice(tp)).join(" · ")
                )}
                <button type="button" onClick={handleCheckRisk} className="pt-btn-outline mt-4 w-full px-4 py-2.5 text-xs">
                  {t("an.loadLevels")}
                </button>
              </>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-muted)]">{t("an.noSetups")}</p>
            )}
          </section>

          <section className={`${card} p-5 ${isNegativeTrackRecord ? "border-[var(--loss-border)]" : ""}`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                  {t("an.track", { sym: data?.symbol ?? activeSymbol })}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {t("an.selfAudit", { d: lookbackDays, tf })}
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
                <div className="mt-4 grid grid-cols-2 gap-px bg-[var(--border-subtle)]">
                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">
                      <TermTooltip term="r" label={t("an.realTotal")} />
                    </div>
                    <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${history.real_r_total >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"}`}>
                      {formatR(history.real_r_total)}
                    </div>
                  </div>
                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">{t("an.avgR")}</div>
                    <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${history.real_r_per_trade >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"}`}>
                      {formatR(history.real_r_per_trade)}
                    </div>
                  </div>
                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">{t("an.tp1Net")}</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatPct(history.tp1_hit_rate, 0)} / {formatPct(history.win_rate_net, 0)}
                    </div>
                  </div>
                  <div className="bg-[var(--bg-surface-2)] p-3">
                    <div className="text-xs text-[var(--text-secondary)]">{t("an.closedDD")}</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                      {history.closed ?? history.filled} · {history.max_drawdown_r.toFixed(1)}R
                    </div>
                  </div>
                </div>

                <div className="mt-3 bg-[var(--bg-void)] px-3.5 py-2.5 text-xs">
                  <div className="text-[var(--text-secondary)]">{t("an.claimedVsReal")}</div>
                  {hasInflationRatio ? (
                    <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--warn-text)]">
                      {t("an.inflated", {
                        x: history.inflation_x!.toFixed(1),
                        c: formatR(history.claimed_r_total),
                        r: formatR(history.real_r_total),
                        g: getRGapTotal(history).toFixed(2),
                      })}
                    </div>
                  ) : (
                    <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--loss-text)]">
                      {t("an.losingGap", {
                        c: formatR(history.claimed_r_total),
                        r: formatR(history.real_r_total),
                        g: getRGapTotal(history).toFixed(2),
                      })}
                    </div>
                  )}
                </div>

                {isNegativeTrackRecord && (
                  <p className="mt-3 border-l-2 border-[var(--loss)] pl-3 text-xs leading-relaxed text-[var(--loss-text)]">
                    {t("an.honesty", { r: formatR(history.real_r_total), sym: data?.symbol ?? activeSymbol, tf })}
                  </p>
                )}

                <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                  <AttributionBar items={historyAttributions} compact />
                </div>
              </>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-muted)]">{t("an.waiting")}</p>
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
