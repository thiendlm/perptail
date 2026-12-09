"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  FlaskConical,
  Info,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import {
  API_BASE_URL,
  ApiError,
  getArenaEquityCurves,
  getArenaOverview,
  getCaseStudies,
  isFixtureMode,
} from "@/lib/api";
import type {
  ArenaEquitySeries,
  ArenaMode,
  ArenaOverviewResponse,
  CaseStudiesResponse,
} from "@/lib/types";
import {
  SMALL_SAMPLE_THRESHOLD,
  SOLANA_SPOT_CANDLE_CAVEAT,
  describeBlockedCounterfactual,
  formatSignedPctPoints,
  formatUptimeHours,
  isSmallSample,
} from "@/lib/arena";
import {
  formatPct,
  formatR,
  formatShortDate,
  formatUsd,
  formatUtcTime,
} from "@/lib/format";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
  resolveAttributions,
} from "@/lib/attribution";
import { AttributionBar } from "@/components/AttributionBar";
import { ArenaEquityChart } from "@/components/ArenaEquityChart";

const WORKFLOW_MODULES = [
  {
    index: "01",
    stamp: "[ AGENT ARENA ]",
    title: "5 Autonomous Agents",
    desc: "Compare 3 guardrailed agents against 2 unfiltered controls on the same CoinGecko feed, 1-minute simulator, and Solana Devnet proofs.",
    href: "/arena",
    cta: "Enter arena",
  },
  {
    index: "02",
    stamp: "[ FUNDING MONITOR ]",
    title: "Cross-Venue Spreads",
    desc: "Compare live funding APR, perp basis, and open interest across Solana venues and major CEXs before opening a hold.",
    href: "/monitor",
    cta: "Open monitor",
  },
  {
    index: "03",
    stamp: "[ SIGNAL AUDIT ]",
    title: "Claimed vs Real R",
    desc: "Paste any plain-text signal log and replay every entry, partial exit, fee, and funding settlement on 1-minute candles.",
    href: "/audit",
    cta: "Audit signals",
  },
  {
    index: "04",
    stamp: "[ CHART ANALYZER ]",
    title: "PerpTail Confluence",
    desc: "Inspect live CoinGecko candles with Confluence signals alongside the engine's own unvarnished historical track record.",
    href: "/analyzer",
    cta: "Open analyzer",
  },
  {
    index: "05",
    stamp: "[ RISK GUARDRAIL ]",
    title: "Size & Sign on Solana",
    desc: "Verify liquidation buffer, funding drag, and 2% risk caps live—Pacifica testnet (default) and Drift devnet (stale-oracle notice) stay locked until every hard check passes.",
    href: "/trade",
    cta: "Check risk",
  },
] as const;

export default function HomePage() {
  const envFixtureMode = isFixtureMode();

  const [arenaMode, setArenaMode] = useState<ArenaMode>("forward");
  const [arenaOverview, setArenaOverview] =
    useState<ArenaOverviewResponse | null>(null);
  const [arenaSeries, setArenaSeries] = useState<ArenaEquitySeries[]>([]);
  const [arenaLoading, setArenaLoading] = useState(true);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [arenaBackendPending, setArenaBackendPending] = useState(false);
  const [arenaDemoPreview, setArenaDemoPreview] = useState(false);

  const [caseStudies, setCaseStudies] = useState<CaseStudiesResponse | null>(
    null
  );
  const [caseLoading, setCaseLoading] = useState(true);
  const [caseError, setCaseError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const useFixture = envFixtureMode || arenaDemoPreview;
    setArenaLoading(true);
    setArenaError(null);

    void (async () => {
      try {
        const [ov, curves] = await Promise.all([
          getArenaOverview(arenaMode, { useFixture }),
          getArenaEquityCurves(arenaMode, { useFixture }),
        ]);
        if (!active) return;
        setArenaOverview(ov);
        setArenaSeries(curves.series ?? []);
        setArenaBackendPending(false);
      } catch (err) {
        if (!active) return;
        if (
          err instanceof ApiError &&
          (err.status === 404 || err.status === 405 || err.status === 501)
        ) {
          setArenaBackendPending(true);
          setArenaError(
            `Live Arena endpoints (/api/arena/*) are not deployed yet at ${API_BASE_URL}.`
          );
        } else {
          setArenaError(
            err instanceof Error
              ? err.message
              : `Unable to reach PerpTail Arena API at ${API_BASE_URL}`
          );
        }
      } finally {
        if (active) setArenaLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [arenaMode, envFixtureMode, arenaDemoPreview]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await getCaseStudies();
        if (active) setCaseStudies(res);
      } catch (err) {
        if (active) {
          setCaseError(
            err instanceof Error
              ? err.message
              : `Unable to reach PerpTail API at ${API_BASE_URL}`
          );
        }
      } finally {
        if (active) setCaseLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const leaderboard = useMemo(
    () => arenaOverview?.leaderboard ?? [],
    [arenaOverview?.leaderboard]
  );
  const tradesBySlug = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of leaderboard) {
      map[row.slug] = row.trades_count;
    }
    return map;
  }, [leaderboard]);
  const blockedDisplay = useMemo(
    () => describeBlockedCounterfactual(arenaOverview),
    [arenaOverview]
  );
  const hasSmallSample =
    arenaOverview?.small_sample === true ||
    leaderboard.some((r) => isSmallSample(r.trades_count, r.small_sample));
  const arenaAttributions = resolveAttributions({
    attributions: arenaOverview?.attributions,
    attribution: arenaOverview?.attribution,
    fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
  });

  const indicatorB = caseStudies?.studies.find((s) => s.id === "indicator-b");
  const callerA = caseStudies?.studies.find((s) => s.id === "caller-a");
  const marketScan = indicatorB?.market_scan;

  return (
    <div className="space-y-14 sm:space-y-20">
      {/* Hero section — Classified Broadsheet × Encrypted Terminal */}
      <section className="pt-2 sm:pt-6">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <span className="pt-stamp">
            [ PERPTAIL · AGENT ARENA &amp; RISK GUARDRAIL ]
          </span>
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
              PerpTail runs 5 autonomous perp agents live on the same CoinGecko
              feed and 1-minute simulator—guardrail ON vs OFF—with verifiable
              CoinGecko citations, Solana Devnet proofs, and execution on
              Pacifica testnet (default; Drift devnet tab shows a stale-oracle
              notice) only when every hard guardrail passes.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/arena"
                className="pt-btn-primary px-6 py-3.5 text-sm"
              >
                <span>Enter Agent Arena</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/audit"
                className="pt-btn-outline px-5 py-3.5 text-[13px]"
              >
                Audit a signal
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Single full-width 6px neon lime divider bar (once per page max) */}
      <div className="pt-neon-bar" aria-hidden="true" />

      {/* Lead section: Live Agent Arena (live, regenerable numbers) */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="pt-stamp">
              [ LIVE AGENT ARENA · REGENERABLE ON 1M SIMULATOR ]
            </span>
            {arenaOverview?.live_since_utc && (
              <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                Live since {formatUtcTime(arenaOverview.live_since_utc)}
              </span>
            )}
          </div>
          <span className="pt-stamp shrink-0">A 02</span>
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="pt-display text-[32px] leading-[1.08] sm:text-[42px]">
              5 agents, same data, guardrail{" "}
              <em className="pt-accent-word">ON</em> vs OFF.
            </h2>
            <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
              Every figure below is computed directly by this repo&apos;s
              1-minute candle simulator and risk engine from CoinGecko market
              data—solid curves run hard guardrails ON, dashed controls run OFF.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Landing Arena preview mode"
              className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
            >
              <button
                type="button"
                onClick={() => setArenaMode("forward")}
                aria-pressed={arenaMode === "forward"}
                className={`px-2.5 py-1.5 font-sans text-xs font-semibold transition-colors ${
                  arenaMode === "forward"
                    ? "bg-[var(--accent-strong)] text-black"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Live Forward
              </button>
              <button
                type="button"
                onClick={() => setArenaMode("backtest")}
                aria-pressed={arenaMode === "backtest"}
                className={`px-2.5 py-1.5 font-sans text-xs font-semibold transition-colors ${
                  arenaMode === "backtest"
                    ? "bg-[var(--accent-strong)] text-black"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                30d Backtest
              </button>
            </div>
            <Link
              href="/arena"
              className="pt-btn-outline shrink-0 px-4 py-2 text-xs"
            >
              <span>Full Arena, Citations &amp; Proofs</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {!envFixtureMode && arenaDemoPreview && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-2 text-xs text-[var(--warn-text)]"
          >
            <span className="inline-flex items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em]">
                [ DEMO FIXTURE PREVIEW ]
              </span>
              <span className="text-[var(--text-body)]">
                Placeholder round numbers from{" "}
                <code className="font-mono">web/fixtures/arena.json</code>.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setArenaDemoPreview(false)}
              className="pt-btn-ghost px-2.5 py-1 text-[11px]"
            >
              Retry live API
            </button>
          </div>
        )}

        {arenaError && (
          <div
            role="alert"
            className="flex flex-col gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{arenaError}</span>
            </div>
            {arenaBackendPending && !envFixtureMode && !arenaDemoPreview && (
              <button
                type="button"
                onClick={() => setArenaDemoPreview(true)}
                className="pt-btn-outline shrink-0 px-3.5 py-2 text-xs"
              >
                Preview with DEMO FIXTURE
              </button>
            )}
          </div>
        )}

        {/* Compact Arena KPI strip (Blocked card headlines counterfactual R) */}
        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-12">
          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
            <div className="pt-stamp">[ ACTIVE AGENTS ]</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {arenaLoading ? "…" : arenaOverview?.active_agents ?? 5}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              3 Guardrail ON · 2 OFF
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-3">
            <div className="pt-stamp">[ LIVE UPTIME ]</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {arenaLoading
                ? "…"
                : formatUptimeHours(arenaOverview?.live_uptime_hours ?? null)}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              {arenaOverview?.live_since_utc
                ? `Since ${formatShortDate(arenaOverview.live_since_utc)} UTC`
                : arenaMode === "backtest"
                  ? "30-day 1m replay window"
                  : "Awaiting live cycle"}
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 sm:col-span-2 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="pt-stamp">
                [ BLOCKED BY GUARDRAIL · COUNTERFACTUAL ]
              </span>
              {!arenaLoading && blockedDisplay.counterfactualLabel && (
                <span
                  className={`pt-pill border font-mono ${
                    blockedDisplay.tone === "avoided_loss"
                      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : blockedDisplay.tone === "missed_gain"
                        ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                        : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                  }`}
                >
                  {blockedDisplay.counterfactualLabel}
                  {blockedDisplay.counterfactualN
                    ? ` (n=${blockedDisplay.counterfactualN})`
                    : ""}
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                {arenaLoading ? "…" : blockedDisplay.blockedCount}
                <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                  blocked
                </span>
              </span>
              {!arenaLoading && blockedDisplay.counterfactualLabel && (
                <span
                  className={`font-mono text-sm font-semibold tabular-nums ${
                    blockedDisplay.tone === "avoided_loss"
                      ? "text-[var(--profit-text)]"
                      : blockedDisplay.tone === "missed_gain"
                        ? "text-[var(--warn-text)]"
                        : "text-[var(--text-secondary)]"
                  }`}
                >
                  {blockedDisplay.counterfactualLabel}
                  {blockedDisplay.tone === "avoided_loss"
                    ? " avoided losses"
                    : blockedDisplay.caveat
                      ? ` — ${blockedDisplay.caveat}`
                      : ""}
                </span>
              )}
            </div>

            <p className="mt-1 text-[11px] leading-snug text-[var(--text-body)]">
              {arenaLoading
                ? "Evaluating guardrail counterfactual…"
                : blockedDisplay.summary}
            </p>

            {!arenaLoading && blockedDisplay.riskAtStakePct !== null && (
              <div
                title={blockedDisplay.riskAtStakeBasis ?? undefined}
                className="mt-1 font-mono text-[10px] text-[var(--text-muted)]"
              >
                Risk at stake: {blockedDisplay.riskAtStakePct.toFixed(1)}%{" "}
                <span className="font-sans">
                  (exposure avoided, not money saved)
                </span>
              </div>
            )}
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
            <div className="pt-stamp">[ ON-CHAIN PROOFS ]</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {arenaLoading ? "…" : arenaOverview?.onchain_proofs_count ?? 0}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              Solana Devnet Memo txs
            </div>
          </div>
        </div>

        {!arenaLoading && hasSmallSample && (
          <div
            role="status"
            className="flex items-center gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-2 text-xs text-[var(--warn-text)]"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong className="font-mono uppercase">
                Small sample (n &lt; {SMALL_SAMPLE_THRESHOLD}):
              </strong>{" "}
              Live forward testing is accumulating real 1-minute trades; switch
              to the 30-day backtest inside{" "}
              <Link href="/arena" className="underline hover:text-[var(--accent)]">
                /arena
              </Link>{" "}
              for larger samples.
            </span>
          </div>
        )}

        {/* Live Equity Curve + Leaderboard Preview */}
        {arenaSeries.length > 0 && (
          <div className="pt-card p-4 sm:p-5">
            <ArenaEquityChart series={arenaSeries} tradesBySlug={tradesBySlug} />
          </div>
        )}

        {leaderboard.length > 0 && (
          <div className="pt-card">
            <div className="pt-scroll overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                    <th className="px-4 py-2.5 font-medium">Agent</th>
                    <th className="px-3 py-2.5 font-medium">Guardrail</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      Equity
                    </th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      Net R (n)
                    </th>
                    <th className="px-3 py-2.5 text-right font-medium">PnL</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      Net WR
                    </th>
                    <th className="px-4 py-2.5 text-right font-medium">
                      Trades / Blocked
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {leaderboard.map((row) => {
                    const small = isSmallSample(
                      row.trades_count,
                      row.small_sample
                    );
                    return (
                      <tr key={row.slug} className="hover:bg-[var(--bg-surface-2)]">
                        <td className="px-4 py-2.5">
                          <Link
                            href="/arena"
                            className="font-serif text-[15px] text-[var(--text-primary)] hover:text-[var(--accent)]"
                          >
                            {row.name}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`pt-pill border ${
                              row.guardrail_enabled
                                ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                                : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                            }`}
                          >
                            {row.guardrail_enabled ? (
                              <>
                                <ShieldCheck className="h-3 w-3" />
                                <span>ON</span>
                              </>
                            ) : (
                              <>
                                <ShieldOff className="h-3 w-3" />
                                <span>OFF</span>
                              </>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatUsd(row.equity_usd)}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                            row.net_r >= 0
                              ? "text-[var(--profit-text)]"
                              : "text-[var(--loss-text)]"
                          }`}
                        >
                          <span>{formatR(row.net_r, 2)}</span>
                          <span className="ml-1.5 text-[10px] font-normal text-[var(--text-muted)]">
                            n={row.trades_count}
                          </span>
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                            row.pnl_pct >= 0
                              ? "text-[var(--profit-text)]"
                              : "text-[var(--loss-text)]"
                          }`}
                        >
                          {formatSignedPctPoints(row.pnl_pct, 1)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--text-body)]">
                          {formatPct(row.win_rate_net, 0)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          <span>{row.trades_count}</span>
                          <span className="mx-1 text-[var(--text-muted)]">/</span>
                          <span className="text-[var(--warn-text)]">
                            {row.blocked_count}
                          </span>
                          {small && (
                            <span className="ml-1.5 rounded-[2px] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-1 py-0.5 text-[9px] uppercase text-[var(--warn-text)]">
                              n&lt;30
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2.5 text-[11px] text-[var(--text-secondary)]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>{SOLANA_SPOT_CANDLE_CAVEAT}</span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p>
            Regenerable from scratch via the 1-minute simulator in{" "}
            <code className="font-mono">api/src/perptail/arena/</code>.
          </p>
          <AttributionBar items={arenaAttributions} />
        </div>
      </section>

      {/* Five-terminal PerpTail workflow index */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-8">
          <span className="pt-stamp">[ WORKFLOW · FIVE TERMINALS ]</span>
          <span className="pt-stamp">A 03</span>
        </div>

        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-5">
          {WORKFLOW_MODULES.map((mod) => (
            <Link
              key={mod.href}
              href={mod.href}
              className="group flex flex-col justify-between bg-[var(--bg-surface)] p-5 transition-colors duration-150 hover:bg-[var(--bg-surface-2)]"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="pt-stamp">{mod.stamp}</span>
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {mod.index}
                  </span>
                </div>
                <h3 className="mt-4 font-serif text-xl font-normal text-[var(--text-primary)] transition-colors duration-150 group-hover:text-[var(--accent)]">
                  {mod.title}
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {mod.desc}
                </p>
              </div>
              <div className="mt-5 font-sans text-xs font-semibold uppercase tracking-[0.16em] text-[var(--accent)]">
                {mod.cta}
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Historical Case Studies — kept lower and clearly labelled */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-8">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="pt-stamp">[ BACKGROUND RESEARCH LEDGER ]</span>
            <span className="pt-pill border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]">
              Aggregated research, not regenerable here
            </span>
          </div>
          <span className="pt-stamp shrink-0">A 04</span>
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <h2 className="pt-display text-[28px] leading-[1.08] sm:text-[36px]">
            Why we built the guardrail: historical{" "}
            <em className="pt-accent-word">audit</em> findings.
          </h2>
          <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            Aggregated research, not regenerable here—anonymised summary totals
            from <code className="font-mono">docs/data/case-studies.json</code>{" "}
            retained as historical motivation. For live, regenerable numbers
            with CoinGecko citations, see the Agent Arena above.
          </p>
        </div>

        {caseError && (
          <div
            role="alert"
            className="flex items-start gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{caseError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] md:grid-cols-3">
          {/* Case Study 1: Paid indicator B */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ PAID INDICATOR B ]</span>
                {indicatorB?.real.inflation_x !== undefined && (
                  <span className="pt-pill border border-[var(--warn-border)] text-[var(--warn-text)]">
                    {indicatorB.real.inflation_x.toFixed(1)}× inflated
                  </span>
                )}
              </div>

              <div className="mt-5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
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
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {indicatorB
                  ? `${indicatorB.real.trades} trades (${indicatorB.period}). Counting the highest TP on 100% size inflated real return by ${indicatorB.real.inflation_x?.toFixed(1)}×.`
                  : "Waiting for case-study ledger."}
              </p>
            </div>

            {indicatorB && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                Real avg: {formatR(indicatorB.real.r_per_trade, 3)}/trade · Net
                WR {formatPct(indicatorB.real.win_rate_net, 1)}
              </div>
            )}
          </article>

          {/* Case Study 2: Caller A */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ CALLER A ]</span>
                <span className="pt-pill border border-[var(--loss-border)] text-[var(--loss-text)]">
                  Losing book
                </span>
              </div>

              <div className="mt-5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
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
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {callerA
                  ? `${callerA.real.filled} filled of ${callerA.real.setups} setups (${callerA.period}). Real net win rate was ${formatPct(callerA.real.win_rate_net, 1)} at ${formatR(callerA.real.r_per_trade, 2)}/trade.`
                  : "Waiting for case-study ledger."}
              </p>
              {callerA?.notes?.[0] && (
                <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {callerA.notes[0]}
                </p>
              )}
            </div>

            {callerA && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                TP1 before SL: {formatPct(callerA.real.tp1_before_sl_rate, 1)} ·
                Net WR {formatPct(callerA.real.win_rate_net, 1)}
              </div>
            )}
          </article>

          {/* Case Study 3: 20-Coin Market Scan */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="pt-stamp">[ 20-COIN SCAN ]</span>
                <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-secondary)]">
                  30D BASELINE
                </span>
              </div>

              <div className="mt-5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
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
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {marketScan
                  ? `Across ${marketScan.coins} perp pairs over ${marketScan.days} days, unfiltered signals averaged ${formatR(marketScan.r_per_trade, 2)}/trade with ${marketScan.max_drawdown_r.toFixed(1)}R max drawdown.`
                  : "Waiting for case-study ledger."}
              </p>
            </div>

            {marketScan && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                Max drawdown: {marketScan.max_drawdown_r.toFixed(1)}R · Risk
                checks matter
              </div>
            )}
          </article>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p className="max-w-3xl">
            Aggregated research, not regenerable here.{" "}
            {caseStudies?.note ??
              "Anonymised results computed on 1-minute candles with maker 0.02% / taker 0.05% fees and worst-case same-candle ordering."}
          </p>
          <AttributionBar items={[COINGECKO_API_ATTRIBUTION]} />
        </div>
      </section>
    </div>
  );
}
