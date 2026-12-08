"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { getCaseStudies, API_BASE_URL } from "@/lib/api";
import type { CaseStudiesResponse } from "@/lib/types";
import { formatPct, formatR } from "@/lib/format";

const WORKFLOW_MODULES = [
  {
    index: "01",
    stamp: "[ FUNDING MONITOR ]",
    title: "Cross-Venue Spreads",
    desc: "Compare live funding APR, perp basis, and open interest across Solana venues and major CEXs before opening a hold.",
    href: "/monitor",
    cta: "Open monitor",
  },
  {
    index: "02",
    stamp: "[ SIGNAL AUDIT ]",
    title: "Claimed vs Real R",
    desc: "Paste any plain-text signal log and replay every entry, partial exit, fee, and funding settlement on 1-minute candles.",
    href: "/audit",
    cta: "Audit signals",
  },
  {
    index: "03",
    stamp: "[ CHART ANALYZER ]",
    title: "PerpTail Confluence",
    desc: "Inspect live CoinGecko candles with Confluence signals alongside the engine's own unvarnished historical track record.",
    href: "/analyzer",
    cta: "Open analyzer",
  },
  {
    index: "04",
    stamp: "[ RISK GUARDRAIL ]",
    title: "Size & Sign on Drift",
    desc: "Verify liquidation buffer, funding drag, and 2% risk caps live—Drift devnet execution stays locked until every hard check passes.",
    href: "/trade",
    cta: "Check risk",
  },
] as const;

export default function HomePage() {
  const [data, setData] = useState<CaseStudiesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await getCaseStudies();
        if (active) setData(res);
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : `Unable to reach PerpTail API at ${API_BASE_URL}`
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const indicatorB = data?.studies.find((s) => s.id === "indicator-b");
  const callerA = data?.studies.find((s) => s.id === "caller-a");
  const marketScan = indicatorB?.market_scan;

  return (
    <div className="space-y-14 sm:space-y-20">
      {/* Hero section — Classified Broadsheet × Encrypted Terminal */}
      <section className="pt-2 sm:pt-6">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <span className="pt-stamp">[ PERPTAIL · SIGNAL AUDIT &amp; GUARDRAIL ]</span>
          <span className="pt-stamp shrink-0">A 01</span>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-8">
            <h1 className="pt-display text-[44px] leading-[0.96] tracking-[-0.03em] sm:text-[64px] lg:text-[82px]">
              Which perp signal is telling the{" "}
              <em className="pt-accent-word">truth</em>?
            </h1>
          </div>

          <div className="space-y-6 lg:col-span-4 lg:pb-1">
            <p className="text-[15px] leading-[1.6] text-[var(--text-body)]">
              PerpTail audits perpetual-futures trade signals on CoinGecko
              market data, exposes real fee and funding drag, and lets you sign
              on Solana Drift devnet only when every hard guardrail passes.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/audit"
                className="pt-btn-primary px-6 py-3.5 text-sm"
              >
                Audit a signal
              </Link>
              <Link
                href="/monitor"
                className="pt-btn-outline px-5 py-3.5 text-[13px]"
              >
                Open monitor
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Single full-width 6px neon lime divider bar (once per page max) */}
      <div className="pt-neon-bar" aria-hidden="true" />

      {/* Live proof stats pulled from /api/case-studies */}
      <section className="space-y-6">
        <div className="flex items-center justify-between gap-2">
          <span className="pt-stamp">[ VERIFIED CASE-STUDY EVIDENCE ]</span>
          <span className="pt-stamp shrink-0">A 02</span>
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <h2 className="pt-display text-[32px] leading-[1.08] sm:text-[42px]">
            Channel claims vs <em className="pt-accent-word">audited</em>{" "}
            reality.
          </h2>
          <p className="max-w-md text-sm text-[var(--text-secondary)]">
            Live numbers served from the anonymised research ledger—1-minute
            candle replay, maker/taker fees, partial exits, and worst-case
            ordering.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] md:grid-cols-3">
          {/* Proof 1: Paid indicator B */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6 sm:p-8">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ PAID INDICATOR B ]</span>
                {indicatorB?.real.inflation_x !== undefined && (
                  <span className="pt-pill border border-[var(--warn-border)] text-[var(--warn-text)]">
                    {indicatorB.real.inflation_x.toFixed(1)}× inflated
                  </span>
                )}
              </div>

              <div className="mt-6 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)] sm:text-[26px]">
                {loading ? (
                  <span className="text-[var(--text-muted)]">Loading…</span>
                ) : indicatorB ? (
                  <>
                    <span className="text-[var(--text-muted)] line-through decoration-[var(--border-muted)]">
                      {formatR(indicatorB.claimed.r_total, 2)}
                    </span>
                    <span className="mx-2 text-[var(--text-muted)]">→</span>
                    <span className="text-[var(--accent)]">
                      {formatR(indicatorB.real.r_total, 2)}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>

              <p className="mt-2 font-serif text-lg text-[var(--text-primary)]">
                Claimed vs Real total R
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                {indicatorB
                  ? `${indicatorB.real.trades} trades (${indicatorB.period}). Counting the highest TP on 100% size inflated real return by ${indicatorB.real.inflation_x?.toFixed(1)}×.`
                  : "Waiting for case-study ledger."}
              </p>
            </div>

            {indicatorB && (
              <div className="mt-6 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                Real avg: {formatR(indicatorB.real.r_per_trade, 3)}/trade · Net
                WR {formatPct(indicatorB.real.win_rate_net, 1)}
              </div>
            )}
          </article>

          {/* Proof 2: Caller A */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6 sm:p-8">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ CALLER A ]</span>
                <span className="pt-pill border border-[var(--loss-border)] text-[var(--loss-text)]">
                  Losing book
                </span>
              </div>

              <div className="mt-6 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)] sm:text-[26px]">
                {loading ? (
                  <span className="text-[var(--text-muted)]">Loading…</span>
                ) : callerA ? (
                  <>
                    <span className="text-[var(--text-muted)]">
                      {formatPct(callerA.claimed.win_rate, 0)} WR
                    </span>
                    <span className="mx-2 text-[var(--text-muted)]">→</span>
                    <span className="text-[var(--loss-text)]">
                      {formatR(callerA.real.r_total, 1)}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>

              <p className="mt-2 font-serif text-lg text-[var(--text-primary)]">
                Self-reported win rate vs net book
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                {callerA
                  ? `${callerA.real.filled} filled of ${callerA.real.setups} setups (${callerA.period}). Real net win rate was ${formatPct(callerA.real.win_rate_net, 1)} at ${formatR(callerA.real.r_per_trade, 2)}/trade.`
                  : "Waiting for case-study ledger."}
              </p>
            </div>

            {callerA && (
              <div className="mt-6 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                TP1 before SL: {formatPct(callerA.real.tp1_before_sl_rate, 1)} ·
                Net WR {formatPct(callerA.real.win_rate_net, 1)}
              </div>
            )}
          </article>

          {/* Proof 3: 20-Coin Market Scan */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6 sm:p-8">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ 20-COIN SCAN ]</span>
                <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-secondary)]">
                  30D BASELINE
                </span>
              </div>

              <div className="mt-6 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)] sm:text-[26px]">
                {loading ? (
                  <span className="text-[var(--text-muted)]">Loading…</span>
                ) : marketScan ? (
                  <>
                    <span className="text-[var(--text-body)]">
                      {marketScan.trades.toLocaleString("en-US")}
                    </span>
                    <span className="mx-2 text-[var(--text-muted)]">→</span>
                    <span className="text-[var(--loss-text)]">
                      {formatR(marketScan.r_total, 1)}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>

              <p className="mt-2 font-serif text-lg text-[var(--text-primary)]">
                Full-market reality check
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                {marketScan
                  ? `Across ${marketScan.coins} perp pairs over ${marketScan.days} days, unfiltered signals averaged ${formatR(marketScan.r_per_trade, 2)}/trade with ${marketScan.max_drawdown_r.toFixed(1)}R max drawdown.`
                  : "Waiting for case-study ledger."}
              </p>
            </div>

            {marketScan && (
              <div className="mt-6 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                Max drawdown: {marketScan.max_drawdown_r.toFixed(1)}R · Risk
                checks matter
              </div>
            )}
          </article>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p className="max-w-3xl">
            {data?.note ??
              "Aggregated, anonymised results computed on 1-minute candles with maker 0.02% / taker 0.05% fees and worst-case same-candle ordering."}
          </p>
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)] hover:underline"
          >
            <span>Data provided by CoinGecko</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </section>

      {/* Four-step PerpTail workflow index */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-8">
          <span className="pt-stamp">[ WORKFLOW · FOUR TERMINALS ]</span>
          <span className="pt-stamp">A 03</span>
        </div>

        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-4">
          {WORKFLOW_MODULES.map((mod) => (
            <Link
              key={mod.href}
              href={mod.href}
              className="group flex flex-col justify-between bg-[var(--bg-surface)] p-6 transition-colors duration-150 hover:bg-[var(--bg-surface-2)]"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="pt-stamp">{mod.stamp}</span>
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {mod.index}
                  </span>
                </div>
                <h3 className="mt-4 font-serif text-2xl font-normal text-[var(--text-primary)] transition-colors duration-150 group-hover:text-[var(--accent)]">
                  {mod.title}
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {mod.desc}
                </p>
              </div>
              <div className="mt-6 font-sans text-xs font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
                {mod.cta}
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
