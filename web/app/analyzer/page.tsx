"use client";

import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search,
  ArrowRight,
  AlertTriangle,
  ShieldAlert,
  CheckCircle2,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { getAnalyze, API_BASE_URL } from "@/lib/api";
import type { AnalyzeResponse } from "@/lib/types";
import {
  formatInputNumber,
  formatLosingBookGap,
  formatPct,
  formatPrice,
  formatR,
  formatUtcTime,
  getRGapTotal,
} from "@/lib/format";
import { CandlestickChart } from "@/components/CandlestickChart";
import { TermTooltip } from "@/components/TermTooltip";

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
  const attribution = data?.attribution ?? {
    text: "Data provided by CoinGecko",
    url: "https://www.coingecko.com/en/api",
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
            03 · Chart Analyzer
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            PerpTail Confluence Engine
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Candles with PerpTail Confluence signals, entry/SL/TP levels, and
            this engine&apos;s own honest historical track record on the
            selected coin.
          </p>
        </div>

        {data && (
          <div className="flex flex-wrap items-center gap-2 self-start">
            <div
              title={data.source_detail ?? data.source}
              className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
            >
              <span>Candle source:</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono font-semibold ${
                  data.source === "coingecko"
                    ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
                    : "bg-[var(--warn-bg)] text-[var(--warn-text)]"
                }`}
              >
                {data.source}
              </span>
            </div>
            <a
              href={attribution.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              <span>{attribution.text}</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        )}
      </div>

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
                placeholder="Coin (e.g. SOL)"
                aria-label="Search coin symbol"
                className="pt-input w-36 pl-9 font-mono uppercase"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-[var(--accent-strong)] px-3 py-2 text-xs font-semibold text-white transition-colors hover:brightness-110"
            >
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
                className={`rounded-md border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors ${
                  activeSymbol === coin
                    ? "border-[var(--accent-border)] bg-[var(--accent-bg)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {coin}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-0.5">
            {TIMEFRAMES.map((frame) => (
              <button
                key={frame}
                type="button"
                onClick={() => setTf(frame)}
                className={`rounded px-2.5 py-1 font-mono text-xs font-semibold transition-colors ${
                  tf === frame
                    ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-sm"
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
          className="flex items-start gap-3 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">Unable to load analysis</div>
            <p className="mt-0.5 text-xs text-[var(--text-primary)]">{error}</p>
          </div>
        </div>
      )}

      {/* Chart + Right Rail */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Candlestick chart */}
        <section className="pt-card p-4 xl:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-base font-bold text-[var(--text-primary)]">
                {data?.symbol ?? activeSymbol}-PERP · {tf}
              </h2>
              <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                PerpTail Confluence
              </span>
              {loading && data && (
                <span className="font-mono text-[11px] text-[var(--accent)]">
                  Updating…
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-3 bg-[#38bdf8]" /> Entry
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-3 border-t border-dashed border-[#f87171]" />{" "}
                Stop
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-0.5 w-3 border-t border-dotted border-[#4ade80]" />{" "}
                Targets
              </span>
            </div>
          </div>

          {loading && !data ? (
            <div className="flex h-[400px] items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
              Loading candles and PerpTail Confluence signals…
            </div>
          ) : (
            <CandlestickChart
              candles={data?.candles ?? []}
              signals={data?.signals ?? []}
              latest={data?.latest ?? null}
            />
          )}

          {data?.source_detail && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="break-all font-mono">
                Chart: {data.source} ({data.source_detail})
              </span>
              {data.history_candles && (
                <span className="break-all font-mono">
                  Audit replay: {data.history_candles}
                </span>
              )}
            </div>
          )}
        </section>

        {/* Right column: Latest setup + Honest Track Record */}
        <div className="space-y-4 xl:col-span-4">
          {/* Latest signal setup */}
          <section className="pt-card p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {latestSignal
                  ? "Active PerpTail Confluence Setup"
                  : "Latest PerpTail Confluence Signal"}
              </h2>
              {(latestSignal ?? fallbackSignal) && (
                <span
                  className={`rounded px-2 py-0.5 font-mono text-xs font-bold uppercase ${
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
                <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                  Triggered: {formatUtcTime(latestSignal.posted_at)} · Open
                </p>

                <dl className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Entry</dt>
                    <dd className="font-mono font-bold tabular-nums text-[var(--accent)]">
                      {formatPrice(latestSignal.entries[0])}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Stop-Loss</dt>
                    <dd className="font-mono font-bold tabular-nums text-[var(--loss-text)]">
                      {formatPrice(latestSignal.stop)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Targets</dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--profit-text)]">
                      {latestSignal.targets
                        .map((tp) => formatPrice(tp))
                        .join(" · ")}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={handleCheckRisk}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:brightness-110"
                >
                  <span>Check risk in Trade</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </>
            ) : fallbackSignal ? (
              <>
                <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                  No open trade right now. Last signal:{" "}
                  {formatUtcTime(fallbackSignal.t)} (
                  {fallbackSignal.outcome ?? "closed"})
                </p>

                <dl className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Entry</dt>
                    <dd className="font-mono font-bold tabular-nums text-[var(--accent)]">
                      {formatPrice(fallbackSignal.entry)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Stop-Loss</dt>
                    <dd className="font-mono font-bold tabular-nums text-[var(--loss-text)]">
                      {formatPrice(fallbackSignal.stop)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[var(--bg-surface-2)] px-3 py-2">
                    <dt className="text-[var(--text-secondary)]">Targets</dt>
                    <dd className="font-mono font-semibold tabular-nums text-[var(--profit-text)]">
                      {fallbackSignal.targets
                        .map((tp) => formatPrice(tp))
                        .join(" · ")}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={handleCheckRisk}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md border border-[var(--accent-border)] bg-[var(--accent-bg)] px-4 py-2 text-xs font-semibold text-[var(--accent)] transition-colors hover:brightness-110"
                >
                  <span>Load levels into Risk Check</span>
                  <ArrowRight className="h-3.5 w-3.5" />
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
            className={`pt-card p-4 ${
              isNegativeTrackRecord
                ? "border-[var(--loss-border)]"
                : "border-[var(--profit-border)]"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Track record of this engine on {data?.symbol ?? activeSymbol}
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
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  <div className="rounded-md bg-[var(--bg-surface-2)] p-2.5">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      <TermTooltip term="r" label="Real Total R" />
                    </div>
                    <div
                      className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${
                        history.real_r_total >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--loss-text)]"
                      }`}
                    >
                      {formatR(history.real_r_total)}
                    </div>
                  </div>

                  <div className="rounded-md bg-[var(--bg-surface-2)] p-2.5">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Avg R / trade
                    </div>
                    <div
                      className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${
                        history.real_r_per_trade >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--loss-text)]"
                      }`}
                    >
                      {formatR(history.real_r_per_trade)}
                    </div>
                  </div>

                  <div className="rounded-md bg-[var(--bg-surface-2)] p-2.5">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      TP1 vs Net Win Rate
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--text-primary)]">
                      {formatPct(history.tp1_hit_rate, 0)} /{" "}
                      {formatPct(history.win_rate_net, 0)}
                    </div>
                  </div>

                  <div className="rounded-md bg-[var(--bg-surface-2)] p-2.5">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Closed · Max DD
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--text-primary)]">
                      {history.closed ?? history.filled} ·{" "}
                      {history.max_drawdown_r.toFixed(1)}R
                    </div>
                  </div>
                </div>

                {/* Claimed vs Real comparison (inflation or losing-book gap) */}
                <div className="mt-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2 text-xs">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Claimed vs Real Audit
                  </div>
                  {hasInflationRatio ? (
                    <div className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--warn-text)]">
                      {history.inflation_x!.toFixed(1)}× inflated · Claimed{" "}
                      {formatR(history.claimed_r_total)} vs Real{" "}
                      {formatR(history.real_r_total)} (gap{" "}
                      {getRGapTotal(history).toFixed(2)} R)
                    </div>
                  ) : (
                    <div className="mt-0.5 font-mono font-semibold tabular-nums text-[var(--loss-text)]">
                      {formatLosingBookGap(history)}
                    </div>
                  )}
                </div>

                {isNegativeTrackRecord && (
                  <div className="mt-3 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-2.5 text-xs text-[var(--loss-text)]">
                    <strong>Honesty warning:</strong> PerpTail Confluence is net
                    negative ({formatR(history.real_r_total)}) on {data?.symbol}{" "}
                    {tf} over this window. Check risk carefully before trading.
                  </div>
                )}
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
