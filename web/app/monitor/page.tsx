"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  RefreshCw,
  ArrowRight,
  ArrowUpDown,
  Search,
  AlertTriangle,
  Pause,
  Play,
} from "lucide-react";
import { getMonitor, API_BASE_URL } from "@/lib/api";
import type { MonitorResponse, MonitorRow, VenueFunding } from "@/lib/types";
import {
  formatPct,
  formatPrice,
  formatUsdCompact,
  formatUtcTime,
} from "@/lib/format";
import {
  COINGECKO_API_ATTRIBUTION,
  resolveAttributions,
} from "@/lib/attribution";
import { AttributionBar } from "@/components/AttributionBar";
import { TermTooltip } from "@/components/TermTooltip";
import { useI18n } from "@/lib/i18n";

type SortMode = "spread" | "symbol" | "solana_apr";

const DEFAULT_SYMBOLS = ["BTC", "ETH", "SOL", "JUP", "HYPE", "WIF"];
const AUTO_REFRESH_SECONDS = 60;
/** Tooltip for thin venues: translated prefix, then the API reason (data, not translated). */
function formatIlliquidTooltip(prefix: string, reason?: string | null): string {
  return reason ? `${prefix}: ${reason}` : prefix;
}

/** Returns heatmap cell tones strictly within monochrome + Signal Lime + Muted Red (+ soft amber). */
function fundingHeatStyle(
  apr: number | null,
  isIlliquid: boolean
): {
  bg: string;
  text: string;
  border: string;
} {
  if (isIlliquid || apr === null) {
    return {
      bg: "var(--bg-surface-2)",
      text: "var(--text-muted)",
      border: "var(--border-subtle)",
    };
  }
  if (apr >= 0.35) {
    return {
      bg: "var(--loss-bg)",
      text: "var(--loss-text)",
      border: "var(--loss-border)",
    };
  }
  if (apr >= 0.15) {
    return {
      bg: "var(--warn-bg)",
      text: "var(--warn-text)",
      border: "var(--warn-border)",
    };
  }
  if (apr <= -0.1) {
    return {
      bg: "var(--profit-bg)",
      text: "var(--profit-text)",
      border: "var(--profit-border)",
    };
  }
  if (apr < 0) {
    return {
      bg: "var(--solana-bg)",
      text: "var(--profit-text)",
      border: "var(--border-strong)",
    };
  }
  return {
    bg: "var(--bg-surface-2)",
    text: "var(--text-primary)",
    border: "var(--border-subtle)",
  };
}

export default function MonitorPage() {
  const { t } = useI18n();
  const [data, setData] = useState<MonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("spread");
  const [solanaOnly, setSolanaOnly] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [countdown, setCountdown] = useState(AUTO_REFRESH_SECONDS);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const matrixWrapRef = useRef<HTMLDivElement | null>(null);
  const [matrixOverflows, setMatrixOverflows] = useState(false);

  const loadMonitor = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMonitor(DEFAULT_SYMBOLS);
      setData(res);
      setCountdown(AUTO_REFRESH_SECONDS);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to reach PerpTail API at ${API_BASE_URL}`
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMonitor();
  }, [loadMonitor]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void loadMonitor();
          return AUTO_REFRESH_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadMonitor]);

  const allVenueColumns = useMemo(() => {
    if (!data) return [];
    const seen = new Map<
      string,
      { venue: string; exchange_id: string; is_solana: boolean }
    >();
    for (const row of data.rows) {
      for (const v of row.venues) {
        if (!seen.has(v.exchange_id)) {
          seen.set(v.exchange_id, {
            venue: v.venue,
            exchange_id: v.exchange_id,
            is_solana: v.is_solana,
          });
        }
      }
    }
    return Array.from(seen.values()).sort((a, b) => {
      if (a.is_solana !== b.is_solana) return a.is_solana ? -1 : 1;
      return a.venue.localeCompare(b.venue);
    });
  }, [data]);

  const venueColumns = useMemo(
    () =>
      solanaOnly
        ? allVenueColumns.filter((v) => v.is_solana)
        : allVenueColumns,
    [allVenueColumns, solanaOnly]
  );

  const solanaVenues = useMemo(
    () => allVenueColumns.filter((v) => v.is_solana),
    [allVenueColumns]
  );

  const sortedRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const filtered = data.rows.filter(
      (r) =>
        !q ||
        r.symbol.toLowerCase().includes(q) ||
        (r.coin_id ?? "").toLowerCase().includes(q)
    );

    const maxSolanaApr = (row: MonitorRow) => {
      const solAprs = row.venues
        .filter((v) => v.is_solana && v.funding_apr !== null && v.liquid !== false)
        .map((v) => Math.abs(v.funding_apr as number));
      if (solAprs.length === 0) return -Infinity;
      return Math.max(...solAprs);
    };

    return [...filtered].sort((a, b) => {
      if (sortMode === "symbol") return a.symbol.localeCompare(b.symbol);
      if (sortMode === "solana_apr") return maxSolanaApr(b) - maxSolanaApr(a);
      const aSpread = a.max_funding_spread_apr;
      const bSpread = b.max_funding_spread_apr;
      if (aSpread === null && bSpread === null) return 0;
      if (aSpread === null) return 1;
      if (bSpread === null) return -1;
      return bSpread - aSpread;
    });
  }, [data, search, sortMode]);

  const activeRow = useMemo(() => {
    if (sortedRows.length === 0) return null;
    if (selectedSymbol) {
      const match = sortedRows.find((r) => r.symbol === selectedSymbol);
      if (match) return match;
    }
    return sortedRows[0] ?? null;
  }, [sortedRows, selectedSymbol]);

  const topSpread = sortedRows[0];
  const attributions = resolveAttributions({
    attributions: data?.attributions,
    attribution: data?.attribution,
    fallback: [COINGECKO_API_ATTRIBUTION],
  });

  useEffect(() => {
    const el = matrixWrapRef.current;
    if (!el) return;
    const check = () => setMatrixOverflows(el.scrollWidth > el.clientWidth + 4);
    check();
    const obs = new ResizeObserver(check);
    obs.observe(el);
    return () => obs.disconnect();
  }, [venueColumns.length, sortedRows.length]);

  return (
    <div className="space-y-8">
      {/* Page header */}
      <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="pt-display text-[32px] leading-[1.05] sm:text-[44px]">
            {t("m.h1a")} <em className="pt-accent-word">{t("m.h1b")}</em>
          </h1>
          <p className="mt-2 max-w-[65ch] text-sm text-[var(--text-secondary)]">
            {t("m.subA")}{" "}
            <TermTooltip term="funding" label={t("m.fundingApr")} />{" "}
            {t("m.subB")}{" "}
            <TermTooltip term="basis" label={t("m.perpBasis")} />{" "}
            {t("m.subC")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)]">
            <span>{t("m.updated")} </span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {data ? formatUtcTime(data.as_of) : "—"}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className="pt-btn-ghost px-3 py-2 text-xs"
          >
            {autoRefresh ? (
              <Pause className="h-3.5 w-3.5 text-[var(--accent)]" />
            ) : (
              <Play className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            )}
            <span className="font-mono tabular-nums">
              {autoRefresh ? t("m.auto", { s: countdown }) : t("m.paused")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void loadMonitor()}
            disabled={loading}
            className="pt-btn-outline px-3.5 py-2 text-xs disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            <span>{t("c.refresh")}</span>
          </button>
        </div>
      </header>

      {/* Summary strip — hairline grid */}
      <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-3">
        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="text-xs text-[var(--text-secondary)]">{t("m.widest")}</div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-mono text-[28px] font-semibold leading-none tabular-nums text-[var(--accent)]">
              {topSpread ? formatPct(topSpread.max_funding_spread_apr, 1) : "—"}
            </span>
            <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
              {topSpread ? topSpread.symbol : "—"}
            </span>
          </div>
          <p className="mt-1.5 truncate text-xs text-[var(--text-secondary)]">
            {topSpread?.note ??
              (loading
                ? t("m.loadingFeed")
                : t("m.noRows"))}
          </p>
        </div>

        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="text-xs text-[var(--text-secondary)]">{t("m.solVenues")}</div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="font-mono text-[28px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
              {solanaVenues.length}
            </span>
            <span className="font-mono text-xs text-[var(--accent)]">
              {t("m.highlightedLeft")}
            </span>
          </div>
          <p className="mt-1.5 truncate text-xs text-[var(--text-secondary)]">
            {solanaVenues.length > 0
              ? solanaVenues.map((v) => v.venue).join(" · ")
              : "Pacifica · GMX Perpetuals V2 (Solana)"}
          </p>
        </div>

        <div className="bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="text-xs text-[var(--text-secondary)]">{t("m.markets")}</div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="font-mono text-[28px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
              {sortedRows.length}
            </span>
            <span className="font-mono text-xs text-[var(--text-muted)]">
              {t("m.source", { s: data?.source ?? "coingecko" })}
            </span>
          </div>
          <div className="mt-1.5">
            <AttributionBar items={attributions} />
          </div>
        </div>
      </div>

      {/* Controls bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("m.filterPh")}
            aria-label={t("m.filterAria")}
            className="pt-input w-full pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={solanaOnly}
            onClick={() => setSolanaOnly((v) => !v)}
            className={`rounded-[4px] border px-3 py-2 font-sans text-xs font-medium transition-colors duration-150 ${
              solanaOnly
                ? "border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]"
                : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--text-primary)]"
            }`}
          >
            {t("m.solOnly")}
          </button>

          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <ArrowUpDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="uppercase tracking-[0.12em]">{t("m.sort")}</span>
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="pt-input py-1.5 text-xs"
            >
              <option value="spread">{t("m.sortSpread")}</option>
              <option value="solana_apr">{t("m.sortSol")}</option>
              <option value="symbol">{t("m.sortAz")}</option>
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">{t("m.errTitle")}</div>
              <p className="mt-0.5 text-xs text-[var(--text-body)]">
                {error}. {t("m.errHintA")}{" "}
                <code className="font-mono">{API_BASE_URL}</code>{" "}
                {t("m.errHintB")}{" "}
                <code className="font-mono">NEXT_PUBLIC_USE_FIXTURES=1</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadMonitor()}
            className="pt-btn-ghost shrink-0 px-3 py-1.5 text-xs"
          >
            {t("m.retry")}
          </button>
        </div>
      )}

      {data?.errors && data.errors.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2.5 text-xs text-[var(--warn-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("m.partialErrors")} {data.errors.join(" · ")}</span>
        </div>
      )}

      {/* Funding APR Heatmap Table */}
      <section className="pt-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              {t("m.matrix")}
            </h2>
            {matrixOverflows && (
              <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
                <span>{t("m.scrollHint")}</span>
                <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 border border-[var(--profit-border)] bg-[var(--profit-bg)]" />
              {t("m.legNeg")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 border border-[var(--warn-border)] bg-[var(--warn-bg)]" />
              {t("m.legMid")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 border border-[var(--loss-border)] bg-[var(--loss-bg)]" />
              {t("m.legHigh")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 border border-dashed border-[var(--border-muted)] bg-[var(--bg-surface-2)]" />
              {t("m.legLow")}
            </span>
          </div>
        </div>

        {loading && !data ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-14 text-sm text-[var(--text-muted)]">
            <RefreshCw className="h-5 w-5 animate-spin text-[var(--accent)]" />
            <span>{t("m.fetching")}</span>
          </div>
        ) : (
          <div ref={matrixWrapRef} className="pt-scroll overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-secondary)]">
                  <th className="sticky left-0 z-10 border-r border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-3 font-medium">
                    {t("m.coin")}
                  </th>
                  <th className="whitespace-nowrap px-2.5 py-3 text-right font-medium">
                    {t("m.maxSpread")}
                  </th>
                  {venueColumns.map((col) => (
                    <th
                      key={col.exchange_id}
                      className={`px-2 py-3 text-right font-medium ${
                        col.is_solana
                          ? "border-x border-[var(--solana-border)] bg-[var(--solana-bg)]"
                          : ""
                      }`}
                    >
                      <div className="inline-flex flex-col items-end gap-1">
                        <span className="whitespace-nowrap font-sans text-xs text-[var(--text-primary)]">
                          {col.venue}
                        </span>
                        {col.is_solana && (
                          <span className="rounded-[2px] bg-[var(--accent-bg)] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-[var(--accent)]">
                            Solana
                          </span>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="whitespace-nowrap px-4 py-3 text-right font-medium sm:sticky sm:right-0 sm:z-10 sm:border-l sm:border-[var(--border-subtle)] sm:bg-[var(--bg-surface-2)]">
                    {t("m.chart")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {sortedRows.map((row) => {
                  const venueById = new Map<string, VenueFunding>(
                    row.venues.map((v) => [v.exchange_id, v])
                  );
                  const isSelected = activeRow?.symbol === row.symbol;
                  const stickyRowBg = isSelected
                    ? "bg-[var(--bg-surface-2)]"
                    : "bg-[var(--bg-surface)] group-hover:bg-[var(--bg-surface-2)]";
                  return (
                    <tr
                      key={row.symbol}
                      onClick={() => setSelectedSymbol(row.symbol)}
                      className={`group cursor-pointer transition-colors duration-150 focus-within:bg-[var(--bg-surface-2)] ${
                        isSelected
                          ? "bg-[var(--bg-surface-2)]"
                          : "hover:bg-[var(--bg-surface-2)]"
                      }`}
                    >
                      <td className={`sticky left-0 z-10 border-r border-[var(--border-subtle)] px-4 py-3 ${stickyRowBg}`}>
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedSymbol(row.symbol)}
                          className="text-left font-mono text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] focus-visible:text-[var(--accent)]"
                        >
                          {row.symbol}
                        </button>
                        <div className="max-w-[140px] truncate text-xs text-[var(--text-muted)]">
                          {row.note}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-2.5 py-3 text-right font-mono text-sm font-semibold tabular-nums text-[var(--accent)]">
                        {formatPct(row.max_funding_spread_apr, 1)}
                      </td>

                      {venueColumns.map((col) => {
                        const v = venueById.get(col.exchange_id);
                        if (!v || v.funding_apr === null) {
                          return (
                            <td
                              key={col.exchange_id}
                              className={`px-2 py-3 text-right font-mono text-xs text-[var(--text-muted)] ${
                                col.is_solana ? "border-x border-[var(--border-subtle)]" : ""
                              }`}
                            >
                              —
                            </td>
                          );
                        }
                        const isIlliquid = v.liquid === false;
                        const illiquidTip = isIlliquid
                          ? formatIlliquidTooltip(t("m.lowLiqTip"), v.liquidity_reason)
                          : undefined;
                        const style = fundingHeatStyle(
                          v.funding_apr,
                          isIlliquid
                        );
                        return (
                          <td
                            key={col.exchange_id}
                            className={`px-1.5 py-2 text-right ${
                              col.is_solana ? "border-x border-[var(--border-subtle)]" : ""
                            }`}
                          >
                            <div
                              title={illiquidTip}
                              aria-label={
                                illiquidTip
                                  ? `${v.venue} ${formatPct(v.funding_apr, 1, true)} — ${illiquidTip}`
                                  : undefined
                              }
                              style={{
                                backgroundColor: style.bg,
                                color: style.text,
                                borderColor: isIlliquid
                                  ? "var(--border-muted)"
                                  : style.border,
                              }}
                              className={`inline-block min-w-[98px] border px-2 py-1.5 text-right ${
                                isIlliquid ? "border-dashed" : ""
                              }`}
                            >
                              <div className="whitespace-nowrap font-mono text-xs font-semibold tabular-nums">
                                {formatPct(v.funding_apr, 1, true)}
                              </div>
                              <div className="whitespace-nowrap font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                {isIlliquid
                                  ? t("m.lowLiq")
                                  : `${formatPct(v.funding_rate, 4, true)} / ${v.funding_interval_h}h`}
                              </div>
                            </div>
                          </td>
                        );
                      })}

                      <td className={`whitespace-nowrap px-4 py-3 text-right sm:sticky sm:right-0 sm:z-10 sm:border-l sm:border-[var(--border-subtle)] ${stickyRowBg}`}>
                        <Link
                          href={`/analyzer?symbol=${encodeURIComponent(row.symbol)}`}
                          onClick={(e) => e.stopPropagation()}
                          className="pt-btn-ghost px-2.5 py-1.5 text-xs uppercase tracking-[0.06em]"
                        >
                          {t("m.analyze")}
                        </Link>
                      </td>
                    </tr>
                  );
                })}

                {!loading && sortedRows.length === 0 && (
                  <tr>
                    <td
                      colSpan={venueColumns.length + 3}
                      className="px-5 py-10 text-center text-sm text-[var(--text-muted)]"
                    >
                      {search.trim()
                        ? t("m.noMatch", { q: search.trim() })
                        : t("m.noMarkets")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-5 py-2.5 text-xs text-[var(--text-muted)]">
          <span>
            {t("m.footMatrix")}
          </span>
          <AttributionBar items={attributions} compact />
        </div>
      </section>

      {/* Selected coin venue breakdown */}
      {activeRow && (
        <section className="pt-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div>
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                {t("m.breakdown", { sym: activeRow.symbol })}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {activeRow.note}
              </p>
            </div>
            <Link
              href={`/analyzer?symbol=${encodeURIComponent(activeRow.symbol)}`}
              className="pt-btn-outline px-3.5 py-1.5 text-xs"
            >
              {t("m.openChart", { sym: activeRow.symbol })}
            </Link>
          </div>

          <div className="pt-scroll overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-secondary)]">
                  <th className="px-5 py-3 font-medium">{t("m.venue")}</th>
                  <th className="px-3 py-3 text-right font-medium">
                    {t("m.perpPrice")}
                  </th>
                  <th className="px-3 py-3 text-right font-medium">{t("m.index")}</th>
                  <th className="px-3 py-3 text-right font-medium">
                    <TermTooltip term="basis" label={t("m.basis")} />
                  </th>
                  <th className="px-3 py-3 text-right font-medium">
                    {t("m.fundingInt")}
                  </th>
                  <th className="px-3 py-3 text-right font-medium">
                    {t("m.fundingApr")}
                  </th>
                  <th className="px-3 py-3 text-right font-medium">
                    {t("m.oi")}
                  </th>
                  <th className="px-5 py-3 text-right font-medium">
                    {t("m.vol24")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                {activeRow.venues.map((v) => {
                  const isIlliquid = v.liquid === false;
                  const illiquidTip = isIlliquid
                    ? formatIlliquidTooltip(t("m.lowLiqTip"), v.liquidity_reason)
                    : undefined;
                  return (
                    <tr
                      key={v.exchange_id}
                      title={illiquidTip}
                      className={
                        isIlliquid
                          ? "bg-[var(--bg-surface-2)]/60"
                          : v.is_solana
                            ? "bg-[var(--solana-bg)]"
                            : ""
                      }
                    >
                      <td className="px-5 py-3 font-sans">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={isIlliquid ? "font-medium text-[var(--text-secondary)]" : "font-medium text-[var(--text-primary)]"}>
                            {v.venue}
                          </span>
                          {v.is_solana && (
                            <span className="whitespace-nowrap rounded-[2px] bg-[var(--accent-bg)] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-[var(--accent)]">
                              Solana
                            </span>
                          )}
                          {isIlliquid && (
                            <span
                              title={illiquidTip}
                              className="whitespace-nowrap rounded-[2px] border border-dashed border-[var(--border-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                            >
                              {t("m.illiquid")}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right text-[var(--text-primary)]">
                        {formatPrice(v.price)}
                      </td>
                      <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                        {formatPrice(v.index)}
                      </td>
                      <td
                        className={`px-3 py-3 text-right ${
                          v.basis !== null && v.basis > 0
                            ? "text-[var(--profit-text)]"
                            : v.basis !== null && v.basis < 0
                              ? "text-[var(--loss-text)]"
                              : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {formatPct(v.basis, 3, true)}
                      </td>
                      <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                        {v.funding_rate !== null
                          ? `${formatPct(v.funding_rate, 4, true)} / ${v.funding_interval_h}h`
                          : "—"}
                      </td>
                      <td
                        className={`px-3 py-3 text-right font-semibold ${
                          isIlliquid || v.funding_apr === null
                            ? "text-[var(--text-muted)]"
                            : v.funding_apr >= 0.35
                              ? "text-[var(--loss-text)]"
                              : v.funding_apr >= 0.15
                                ? "text-[var(--warn-text)]"
                                : v.funding_apr < 0
                                  ? "text-[var(--profit-text)]"
                                  : "text-[var(--text-primary)]"
                        }`}
                      >
                        {formatPct(v.funding_apr, 1, true)}
                      </td>
                      <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                        {formatUsdCompact(v.open_interest_usd)}
                      </td>
                      <td className="px-5 py-3 text-right text-[var(--text-secondary)]">
                        {formatUsdCompact(v.volume_24h_usd)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-5 py-2.5 text-xs text-[var(--text-muted)]">
            <span>
              {t("m.footBreakdown", { sym: activeRow.symbol })}
            </span>
            <AttributionBar items={attributions} compact />
          </div>
        </section>
      )}
    </div>
  );
}
