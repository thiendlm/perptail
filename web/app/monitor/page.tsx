"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  RefreshCw,
  ArrowUpDown,
  Search,
  Sparkles,
  ArrowRight,
  AlertTriangle,
  Pause,
  Play,
  ExternalLink,
} from "lucide-react";
import { getMonitor, API_BASE_URL } from "@/lib/api";
import type { MonitorResponse, MonitorRow, VenueFunding } from "@/lib/types";
import {
  formatPct,
  formatPrice,
  formatUsdCompact,
  formatUtcTime,
} from "@/lib/format";
import { TermTooltip } from "@/components/TermTooltip";

type SortMode = "spread" | "symbol" | "solana_apr";

const DEFAULT_SYMBOLS = ["BTC", "ETH", "SOL", "JUP", "HYPE", "WIF"];
const AUTO_REFRESH_SECONDS = 60;

/** Returns subtle heatmap cell background/text styles based on annualized funding APR. */
function fundingHeatStyle(apr: number | null): {
  bg: string;
  text: string;
  border: string;
} {
  if (apr === null) {
    return {
      bg: "var(--bg-surface-2)",
      text: "var(--text-muted)",
      border: "var(--border-subtle)",
    };
  }
  if (apr >= 0.35) {
    return {
      bg: "rgba(239, 68, 68, 0.22)",
      text: "var(--loss-text)",
      border: "rgba(248, 113, 113, 0.42)",
    };
  }
  if (apr >= 0.15) {
    return {
      bg: "rgba(245, 158, 11, 0.18)",
      text: "var(--warn-text)",
      border: "rgba(251, 191, 36, 0.38)",
    };
  }
  if (apr <= -0.1) {
    return {
      bg: "rgba(34, 197, 94, 0.20)",
      text: "var(--profit-text)",
      border: "rgba(74, 222, 128, 0.38)",
    };
  }
  if (apr < 0) {
    return {
      bg: "rgba(34, 197, 94, 0.10)",
      text: "var(--profit-text)",
      border: "var(--border-subtle)",
    };
  }
  return {
    bg: "var(--bg-surface-2)",
    text: "var(--text-primary)",
    border: "var(--border-subtle)",
  };
}

export default function MonitorPage() {
  const [data, setData] = useState<MonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("spread");
  const [solanaOnly, setSolanaOnly] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [countdown, setCountdown] = useState(AUTO_REFRESH_SECONDS);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);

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

  // Unique venue list with Solana venues placed first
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
        .filter((v) => v.is_solana && v.funding_apr !== null)
        .map((v) => Math.abs(v.funding_apr as number));
      if (solAprs.length === 0) return -Infinity;
      return Math.max(...solAprs);
    };

    return [...filtered].sort((a, b) => {
      if (sortMode === "symbol") return a.symbol.localeCompare(b.symbol);
      if (sortMode === "solana_apr") return maxSolanaApr(b) - maxSolanaApr(a);
      return b.max_funding_spread_apr - a.max_funding_spread_apr;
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
  const attribution = data?.attribution ?? {
    text: "Data provided by CoinGecko",
    url: "https://www.coingecko.com/en/api",
  };

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
            01 · Funding &amp; Basis Monitor
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            Cross-Venue Perpetual Funding Heatmap
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Compare annualized{" "}
            <TermTooltip term="funding" label="funding APR" /> and{" "}
            <TermTooltip term="basis" label="perp basis" /> across Solana and
            major CEX venues, sorted by the widest cross-venue funding spread.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
            <span>Updated: </span>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {data ? formatUtcTime(data.as_of) : "—"}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            {autoRefresh ? (
              <Pause className="h-3.5 w-3.5 text-[var(--accent)]" />
            ) : (
              <Play className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            )}
            <span className="tabular-nums">
              {autoRefresh ? `Auto ${countdown}s` : "Paused"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void loadMonitor()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] transition-colors hover:brightness-110 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="pt-card p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            Widest Funding Spread
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-bold tabular-nums text-[var(--warn-text)]">
              {topSpread ? formatPct(topSpread.max_funding_spread_apr, 1) : "—"}
            </span>
            <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
              {topSpread ? topSpread.symbol : "—"}
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">
            {topSpread?.note ?? (loading ? "Loading live funding feed…" : "No funding rows available")}
          </p>
        </div>

        <div className="pt-card p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            Solana Perp Venues Tracked
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tabular-nums text-[var(--solana-text)]">
              {solanaVenues.length}
            </span>
            <span className="text-xs text-[var(--text-secondary)]">
              highlighted in purple
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">
            {solanaVenues.length > 0
              ? solanaVenues.map((v) => v.venue).join(" · ")
              : "Pacifica · GMX Perpetuals V2 (Solana)"}
          </p>
        </div>

        <div className="pt-card p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            Markets Monitored
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tabular-nums text-[var(--text-primary)]">
              {sortedRows.length}
            </span>
            <span className="font-mono text-xs text-[var(--text-secondary)]">
              source: {data?.source ?? "coingecko"}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            <a
              href={attribution.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
            >
              <span>{attribution.text}</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </p>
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
            placeholder="Filter coin (SOL, BTC, JUP, HYPE...)"
            aria-label="Filter coin"
            className="pt-input w-full pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSolanaOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
              solanaOnly
                ? "border-[var(--solana-border)] bg-[var(--solana-bg)] text-[var(--solana-text)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Solana venues only</span>
          </button>

          <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span>Sort:</span>
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="pt-input py-1 text-xs"
            >
              <option value="spread">Biggest spread</option>
              <option value="solana_apr">Highest Solana APR</option>
              <option value="symbol">Coin A–Z</option>
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">Unable to load monitor data</div>
              <p className="mt-0.5 text-xs text-[var(--text-primary)]">
                {error}. Check that the FastAPI server is running at{" "}
                <code className="font-mono">{API_BASE_URL}</code> or enable
                offline fixtures with{" "}
                <code className="font-mono">NEXT_PUBLIC_USE_FIXTURES=1</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadMonitor()}
            className="shrink-0 rounded-md border border-[var(--loss-border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
          >
            Retry
          </button>
        </div>
      )}

      {data?.errors && data.errors.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--warn-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Partial upstream venue errors: {data.errors.join(" · ")}</span>
        </div>
      )}

      {/* Funding APR Heatmap Table */}
      <section className="pt-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Funding APR Matrix (Coin × Venue)
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-[rgba(34,197,94,0.28)]" />
              Negative APR (longs paid)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-[rgba(245,158,11,0.28)]" />
              15–35% APR
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm bg-[rgba(239,68,68,0.30)]" />
              &ge; 35% APR (heavy drag)
            </span>
          </div>
        </div>

        {loading && !data ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-sm text-[var(--text-muted)]">
            <RefreshCw className="h-5 w-5 animate-spin text-[var(--accent)]" />
            <span>Fetching live cross-venue funding rates from CoinGecko…</span>
          </div>
        ) : (
          <div className="pt-scroll overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-secondary)]">
                  <th className="px-4 py-3 font-semibold">Coin</th>
                  <th className="px-3 py-3 text-right font-semibold">
                    Max Spread (APR)
                  </th>
                  {venueColumns.map((col) => (
                    <th
                      key={col.exchange_id}
                      className={`px-3 py-3 text-right font-semibold ${
                        col.is_solana ? "bg-[var(--solana-bg)]" : ""
                      }`}
                    >
                      <div className="inline-flex flex-col items-end">
                        <span className="whitespace-nowrap text-[var(--text-primary)]">
                          {col.venue}
                        </span>
                        {col.is_solana && (
                          <span className="mt-0.5 rounded bg-[var(--solana-bg)] px-1.5 py-0.2 font-mono text-[10px] font-bold text-[var(--solana-text)]">
                            SOLANA
                          </span>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {sortedRows.map((row) => {
                  const venueById = new Map<string, VenueFunding>(
                    row.venues.map((v) => [v.exchange_id, v])
                  );
                  const isSelected = activeRow?.symbol === row.symbol;
                  return (
                    <tr
                      key={row.symbol}
                      onClick={() => setSelectedSymbol(row.symbol)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? "bg-[var(--bg-surface-2)]"
                          : "hover:bg-[var(--bg-surface-2)]/60"
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-mono text-sm font-bold text-[var(--text-primary)]">
                          {row.symbol}
                        </div>
                        <div className="max-w-[190px] truncate text-xs text-[var(--text-muted)]">
                          {row.note}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono font-bold tabular-nums text-[var(--warn-text)]">
                        {formatPct(row.max_funding_spread_apr, 1)}
                      </td>

                      {venueColumns.map((col) => {
                        const v = venueById.get(col.exchange_id);
                        if (!v || v.funding_apr === null) {
                          return (
                            <td
                              key={col.exchange_id}
                              className={`px-3 py-3 text-right font-mono text-xs text-[var(--text-muted)] ${
                                col.is_solana ? "bg-[var(--solana-bg)]/40" : ""
                              }`}
                            >
                              —
                            </td>
                          );
                        }
                        const style = fundingHeatStyle(v.funding_apr);
                        return (
                          <td
                            key={col.exchange_id}
                            className={`px-2 py-2 text-right ${
                              col.is_solana ? "bg-[var(--solana-bg)]/40" : ""
                            }`}
                          >
                            <div
                              style={{
                                backgroundColor: style.bg,
                                color: style.text,
                                borderColor: style.border,
                              }}
                              className="inline-block min-w-[92px] rounded border px-2 py-1 text-right"
                            >
                              <div className="font-mono text-xs font-bold tabular-nums">
                                {formatPct(v.funding_apr, 1, true)}
                              </div>
                              <div className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                                {formatPct(v.funding_rate, 4, true)} /{" "}
                                {v.funding_interval_h}h
                              </div>
                            </div>
                          </td>
                        );
                      })}

                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/analyzer?symbol=${encodeURIComponent(row.symbol)}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <span>Analyze</span>
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}

                {!loading && sortedRows.length === 0 && (
                  <tr>
                    <td
                      colSpan={venueColumns.length + 3}
                      className="px-4 py-8 text-center text-sm text-[var(--text-muted)]"
                    >
                      {search.trim()
                        ? `No markets match "${search.trim()}".`
                        : "No perpetual markets returned by the API."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Selected coin venue breakdown */}
      {activeRow && (
        <section className="pt-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {activeRow.symbol} Venue Breakdown — Basis, Price &amp; Open
                Interest
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {activeRow.note}
              </p>
            </div>
            <Link
              href={`/analyzer?symbol=${encodeURIComponent(activeRow.symbol)}`}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              <span>Open {activeRow.symbol} in Analyzer</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="pt-scroll overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]">
                  <th className="px-4 py-2.5 font-semibold">Venue</th>
                  <th className="px-3 py-2.5 text-right font-semibold">
                    Perp Price
                  </th>
                  <th className="px-3 py-2.5 text-right font-semibold">Index</th>
                  <th className="px-3 py-2.5 text-right font-semibold">
                    <TermTooltip term="basis" label="Basis" />
                  </th>
                  <th className="px-3 py-2.5 text-right font-semibold">
                    Funding / Interval
                  </th>
                  <th className="px-3 py-2.5 text-right font-semibold">
                    Funding APR
                  </th>
                  <th className="px-3 py-2.5 text-right font-semibold">
                    Open Interest
                  </th>
                  <th className="px-4 py-2.5 text-right font-semibold">
                    24h Volume
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
                {activeRow.venues.map((v) => (
                  <tr
                    key={v.exchange_id}
                    className={v.is_solana ? "bg-[var(--solana-bg)]/35" : ""}
                  >
                    <td className="px-4 py-2.5 font-sans">
                      <span className="font-medium text-[var(--text-primary)]">
                        {v.venue}
                      </span>
                      {v.is_solana && (
                        <span className="ml-2 rounded border border-[var(--solana-border)] bg-[var(--solana-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--solana-text)]">
                          SOLANA
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-primary)]">
                      {formatPrice(v.price)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">
                      {formatPrice(v.index)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right ${
                        v.basis !== null && v.basis > 0
                          ? "text-[var(--profit-text)]"
                          : v.basis !== null && v.basis < 0
                            ? "text-[var(--loss-text)]"
                            : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {formatPct(v.basis, 3, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">
                      {v.funding_rate !== null
                        ? `${formatPct(v.funding_rate, 4, true)} / ${v.funding_interval_h}h`
                        : "—"}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-semibold ${
                        v.funding_apr === null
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
                    <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">
                      {formatUsdCompact(v.open_interest_usd)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-[var(--text-secondary)]">
                      {formatUsdCompact(v.volume_24h_usd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
