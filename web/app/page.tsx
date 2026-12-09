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
  describeBlockedCounterfactual,
  formatSignedPctPoints,
  formatUptimeHours,
  isSmallSample,
  orderSeriesByLeaderboard,
  sortLeaderboard,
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
import { useI18n, type TranslationKey } from "@/lib/i18n";

const WORKFLOW_MODULES = [
  {
    index: "01",
    stamp: "h.m1.stamp",
    title: "h.m1.title",
    desc: "h.m1.desc",
    href: "/arena",
    cta: "h.m1.cta",
  },
  {
    index: "02",
    stamp: "h.m2.stamp",
    title: "h.m2.title",
    desc: "h.m2.desc",
    href: "/monitor",
    cta: "h.m2.cta",
  },
  {
    index: "03",
    stamp: "h.m3.stamp",
    title: "h.m3.title",
    desc: "h.m3.desc",
    href: "/audit",
    cta: "h.m3.cta",
  },
  {
    index: "04",
    stamp: "h.m4.stamp",
    title: "h.m4.title",
    desc: "h.m4.desc",
    href: "/analyzer",
    cta: "h.m4.cta",
  },
  {
    index: "05",
    stamp: "h.m5.stamp",
    title: "h.m5.title",
    desc: "h.m5.desc",
    href: "/trade",
    cta: "h.m5.cta",
  },
] as ReadonlyArray<{
  index: string;
  stamp: TranslationKey;
  title: TranslationKey;
  desc: TranslationKey;
  href: string;
  cta: TranslationKey;
}>;

export default function HomePage() {
  const { t: tr } = useI18n();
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
    () => sortLeaderboard(arenaOverview?.leaderboard ?? []),
    [arenaOverview?.leaderboard]
  );
  const orderedSeries = useMemo(
    () => orderSeriesByLeaderboard(arenaSeries, leaderboard),
    [arenaSeries, leaderboard]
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
    <div className="space-y-12 sm:space-y-16">
      {/* Hero section — Classified Broadsheet × Encrypted Terminal */}
      <section className="pt-2 sm:pt-4">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-8">
            <h1 className="pt-display text-[42px] leading-[0.98] tracking-[-0.03em] sm:text-[62px] lg:text-[78px]">
              {tr("h.h1a")}{" "}
              <em className="pt-accent-word">{tr("h.h1b")}</em>{tr("h.h1c")}
            </h1>
          </div>

          <div className="space-y-6 lg:col-span-4 lg:pb-1">
            <p className="max-w-[52ch] text-[15px] leading-[1.6] text-[var(--text-body)]">
              {tr("h.lead")}
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/arena"
                className="pt-btn-primary px-6 py-3.5 text-sm"
              >
                <span>{tr("h.enter")}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/audit"
                className="pt-btn-outline px-5 py-3.5 text-[13px]"
              >
                {tr("h.audit")}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Single full-width 6px neon lime divider bar (once per page max) */}
      <div className="pt-neon-bar" aria-hidden="true" />

      {/* Lead section: Live Agent Arena (live, regenerable numbers) */}
      <section className="space-y-6">
        <div className="space-y-2.5">
          {arenaOverview?.live_since_utc && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                {tr("h.liveSince", { time: formatUtcTime(arenaOverview.live_since_utc) })}
              </span>
            </div>
          )}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <h2 className="pt-display text-[32px] leading-[1.08] sm:text-[42px]">
              {tr("a.h1a")} <em className="pt-accent-word">{tr("a.h1b")}</em> {tr("a.h1c")}
            </h2>
            <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
              <div
                role="group"
                aria-label={tr("h.previewMode")}
                className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setArenaMode("forward")}
                  aria-pressed={arenaMode === "forward"}
                  className={`px-3 py-1.5 font-sans text-xs font-semibold transition-colors ${
                    arenaMode === "forward"
                      ? "bg-[var(--accent-strong)] text-black"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tr("h.forward")}
                </button>
                <button
                  type="button"
                  onClick={() => setArenaMode("backtest")}
                  aria-pressed={arenaMode === "backtest"}
                  className={`px-3 py-1.5 font-sans text-xs font-semibold transition-colors ${
                    arenaMode === "backtest"
                      ? "bg-[var(--accent-strong)] text-black"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tr("bt.title")}
                </button>
              </div>
              <Link
                href="/arena"
                className="pt-btn-outline shrink-0 px-4 py-2 text-xs"
              >
                <span>{tr("h.fullArena")}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
          <p className="max-w-[65ch] text-sm text-[var(--text-secondary)]">
            {tr("h.figures")}
          </p>
        </div>

        {!envFixtureMode && arenaDemoPreview && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-2 text-xs text-[var(--warn-text)]"
          >
            <span className="inline-flex items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em]">
                {tr("h.demoPreview")}
              </span>
              <span className="text-[var(--text-body)]">
                {tr("h.placeholder")}{" "}
                <code className="font-mono">web/fixtures/arena.json</code>.
              </span>
            </span>
            <button
              type="button"
              onClick={() => setArenaDemoPreview(false)}
              className="pt-btn-ghost px-2.5 py-1 text-[11px]"
            >
              {tr("a.retryLive")}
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
                {tr("a.loadDemo")}
              </button>
            )}
          </div>
        )}

        {/* Compact Arena KPI strip (Blocked card headlines counterfactual R) */}
        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-12">
          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
            <div className="text-xs text-[var(--text-secondary)]">{tr("h.activeAgents")}</div>
            <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
              {arenaLoading ? "…" : arenaOverview?.active_agents ?? 5}
            </div>
            <div className="mt-1 font-mono text-xs text-[var(--text-muted)]">
              {tr("h.onOff")}
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-3">
            <div className="text-xs text-[var(--text-secondary)]">{tr("h.uptime")}</div>
            <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
              {arenaLoading
                ? "…"
                : formatUptimeHours(arenaOverview?.live_uptime_hours ?? null)}
            </div>
            <div className="mt-1 font-mono text-xs text-[var(--text-muted)]">
              {arenaOverview?.live_since_utc
                ? tr("h.since", { time: formatShortDate(arenaOverview.live_since_utc) })
                : arenaMode === "backtest"
                  ? tr("h.replayWindow")
                  : tr("h.awaiting")}
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 sm:col-span-2 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--text-secondary)]">
                {tr("h.blockedCf")}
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
              <span className="font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                {arenaLoading ? "…" : blockedDisplay.blockedCount}
                <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                  {tr("im.blocked")}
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
                    ? ` ${tr("im.avoided")}`
                    : blockedDisplay.tone === "missed_gain"
                      ? ` — ${tr("im.missedGain")}`
                      : blockedDisplay.caveat
                        ? ` — ${blockedDisplay.caveat}`
                        : ""}
                </span>
              )}
            </div>

            <p className="mt-1.5 text-xs leading-snug text-[var(--text-body)]">
              {arenaLoading
                ? tr("im.evaluating")
                : blockedDisplay.blockedCount === 0
                  ? tr("im.noneBlocked")
                  : blockedDisplay.counterfactualLabel
                    ? tr("im.blockedSettled", {
                        n: blockedDisplay.blockedCount,
                        r: `${blockedDisplay.counterfactualLabel}${blockedDisplay.counterfactualN ? ` (n=${blockedDisplay.counterfactualN})` : ""}`,
                      })
                    : tr("im.blockedUnknown", { n: blockedDisplay.blockedCount })}
            </p>

            {!arenaLoading && blockedDisplay.riskAtStakePct !== null && (
              <div
                title={blockedDisplay.riskAtStakeBasis ?? undefined}
                className="mt-1 font-mono text-xs text-[var(--text-muted)]"
              >
                {tr("h.riskAtStake", { pct: blockedDisplay.riskAtStakePct.toFixed(1) })}{" "}
                <span className="font-sans">
                  {tr("h.notSaved")}
                </span>
              </div>
            )}
          </div>

          <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
            <div className="text-xs text-[var(--text-secondary)]">{tr("h.proofs")}</div>
            <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
              {arenaLoading ? "…" : arenaOverview?.onchain_proofs_count ?? 0}
            </div>
            <div className="mt-1 font-mono text-xs text-[var(--text-muted)]">
              {tr("h.memoTxs")}
            </div>
          </div>
        </div>

        {!arenaLoading && hasSmallSample && (
          <p
            role="status"
            className="flex items-start gap-2 border-l-2 border-[var(--warn)] pl-3 text-xs text-[var(--warn-text)]"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <strong className="font-semibold">
                {tr("ss.title", { t: SMALL_SAMPLE_THRESHOLD })}.
              </strong>{" "}
              {tr("h.smallA")}{" "}
              <Link href="/arena" className="underline hover:text-[var(--accent)]">
                /arena
              </Link>{" "}
              {tr("h.smallB")}
            </span>
          </p>
        )}

        {/* Live Equity Curve + Ranked Leaderboard Preview */}
        {orderedSeries.length > 0 && (
          <div className="pt-card p-4 sm:p-5">
            <ArenaEquityChart series={orderedSeries} tradesBySlug={tradesBySlug} />
          </div>
        )}

        {leaderboard.length > 0 && (
          <div className="pt-card">
            <div className="pt-scroll overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-secondary)]">
                    <th className="w-11 py-2.5 pl-4 pr-1 font-medium">#</th>
                    <th className="px-3 py-2.5 font-medium">{tr("th.agent")}</th>
                    <th className="px-3 py-2.5 font-medium">{tr("th.guardrail")}</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      {tr("th.equity")}
                    </th>
                    <th className="px-3 py-2.5 text-right font-medium text-[var(--accent)]">
                      {tr("th.netR")} ↓
                    </th>
                    <th className="px-3 py-2.5 text-right font-medium">PnL</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      {tr("h.netWr")}
                    </th>
                    <th className="px-4 py-2.5 text-right font-medium">
                      {tr("h.tradesBlocked")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {leaderboard.map((row, idx) => {
                    const rank = idx + 1;
                    const isTop = rank === 1;
                    const small = isSmallSample(
                      row.trades_count,
                      row.small_sample
                    );
                    return (
                      <tr
                        key={row.slug}
                        className={`hover:bg-[var(--bg-surface-2)] ${
                          isTop ? "bg-[var(--accent-bg)]" : ""
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-1 font-mono text-xs tabular-nums">
                          <span
                            className={
                              isTop
                                ? "font-semibold text-[var(--accent)]"
                                : "text-[var(--text-muted)]"
                            }
                          >
                            #{rank}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <Link
                            href="/arena"
                            className="font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                          >
                            {row.name}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-[2px] px-2 py-0.5 font-mono text-xs font-medium ${
                              row.guardrail_enabled
                                ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
                                : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                            }`}
                          >
                            {row.guardrail_enabled ? (
                              <>
                                <ShieldCheck className="h-3 w-3" />
                                <span>{tr("ch.on")}</span>
                              </>
                            ) : (
                              <>
                                <ShieldOff className="h-3 w-3" />
                                <span>{tr("ch.off")}</span>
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
                          <span className={`ml-1.5 text-xs font-normal ${isTop ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"}`}>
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
                            <span className="ml-1.5 rounded-[2px] bg-[var(--warn-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warn-text)]">
                              {tr("th.sampleChip")}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>{tr("a.spotCaveat")}</span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p className="max-w-[65ch]">
            {tr("h.regen")}{" "}
            <code className="font-mono">api/src/perptail/arena/</code>.
          </p>
          <AttributionBar items={arenaAttributions} />
        </div>
      </section>

      {/* Five-terminal PerpTail workflow index */}
      <section className="space-y-5 border-t border-[var(--border-subtle)] pt-8">
        <h2 className="font-serif text-2xl font-normal text-[var(--text-primary)]">
          {tr("h.workflow")}
        </h2>

        <div className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-5">
          {WORKFLOW_MODULES.map((mod) => (
            <Link
              key={mod.href}
              href={mod.href}
              className="group flex flex-col justify-between bg-[var(--bg-surface)] p-5 transition-colors duration-150 hover:bg-[var(--bg-surface-2)]"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-muted)]">{tr(mod.stamp)}</span>
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {mod.index}
                  </span>
                </div>
                <h3 className="mt-3 font-serif text-xl font-normal text-[var(--text-primary)] transition-colors duration-150 group-hover:text-[var(--accent)]">
                  {tr(mod.title)}
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {tr(mod.desc)}
                </p>
              </div>
              <div className="mt-5 font-sans text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
                {tr(mod.cta)}
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Historical Case Studies — kept lower and clearly labelled */}
      <section className="space-y-5 border-t border-[var(--border-subtle)] pt-8">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="pt-display text-[28px] leading-[1.08] sm:text-[36px]">
              {tr("h.whyA")}{" "}
              <em className="pt-accent-word">{tr("h.whyB")}</em> {tr("h.whyC")}
            </h2>
          </div>
          <p className="max-w-[52ch] text-xs leading-relaxed text-[var(--text-secondary)]">
            {tr("h.whyNote")}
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
                <span className="text-xs font-medium text-[var(--text-muted)]">{tr("h.paidB")}</span>
                {indicatorB?.real.inflation_x !== undefined && (
                  <span className="pt-pill border border-[var(--warn-border)] text-[var(--warn-text)]">
                    {tr("au.inflatedX", { x: indicatorB.real.inflation_x.toFixed(1) })}
                  </span>
                )}
              </div>

              <div className="mt-4 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
                  <span className="text-[var(--text-muted)]">{tr("c.loading")}</span>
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
                {tr("h.cvr")}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {indicatorB
                  ? tr("h.bText", { n: indicatorB.real.trades ?? 0, period: indicatorB.period, x: indicatorB.real.inflation_x?.toFixed(1) ?? "?" })
                  : tr("h.waitLedger")}
              </p>
            </div>

            {indicatorB && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                {tr("h.realAvg", { r: formatR(indicatorB.real.r_per_trade, 3), wr: formatPct(indicatorB.real.win_rate_net, 1) })}
              </div>
            )}
          </article>

          {/* Case Study 2: Caller A */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">{tr("h.callerA")}</span>
                <span className="pt-pill border border-[var(--loss-border)] text-[var(--loss-text)]">
                  {tr("au.losing")}
                </span>
              </div>

              <div className="mt-4 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
                  <span className="text-[var(--text-muted)]">{tr("c.loading")}</span>
                ) : callerA ? (
                  <>
                    <span className="text-[var(--text-muted)]">
                      {tr("au.wr", { v: formatPct(callerA.claimed.win_rate, 0) })}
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
                {tr("h.selfReported")}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {callerA
                  ? tr("h.aText", { n: callerA.real.filled ?? 0, s: callerA.real.setups ?? 0, period: callerA.period, wr: formatPct(callerA.real.win_rate_net, 1), r: formatR(callerA.real.r_per_trade, 2) })
                  : tr("h.waitLedger")}
              </p>
              {callerA?.notes?.[0] && (
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-muted)]">
                  {tr("cs.callerA.note")}
                </p>
              )}
            </div>

            {callerA && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                {tr("h.tp1Before", { a: formatPct(callerA.real.tp1_before_sl_rate, 1), b: formatPct(callerA.real.win_rate_net, 1) })}
              </div>
            )}
          </article>

          {/* Case Study 3: 20-Coin Market Scan */}
          <article className="flex flex-col justify-between bg-[var(--bg-surface)] p-6">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">{tr("h.scan")}</span>
                <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-secondary)]">
                  {tr("h.baseline")}
                </span>
              </div>

              <div className="mt-4 font-mono text-2xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">
                {caseLoading ? (
                  <span className="text-[var(--text-muted)]">{tr("c.loading")}</span>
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
                {tr("h.reality")}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {marketScan
                  ? tr("h.scanText", { coins: marketScan.coins, days: marketScan.days, r: formatR(marketScan.r_per_trade, 2), dd: marketScan.max_drawdown_r.toFixed(1) })
                  : tr("h.waitLedger")}
              </p>
            </div>

            {marketScan && (
              <div className="mt-5 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                {tr("h.maxDd", { v: marketScan.max_drawdown_r.toFixed(1) })}
              </div>
            )}
          </article>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p className="max-w-[65ch]">
            {tr("h.aggregated")}.{" "}
            {tr("h.anonNote")}
          </p>
          <AttributionBar items={[COINGECKO_API_ATTRIBUTION]} />
        </div>
      </section>
    </div>
  );
}
