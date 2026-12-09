"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Database, FlaskConical, Info, RefreshCw } from "lucide-react";
import {
  API_BASE_URL,
  ApiError,
  getArenaAgentDetail,
  getArenaEquityCurves,
  getArenaFeed,
  getArenaFixtureMetadata,
  getArenaOverview,
  getArenaTradePayload,
  isFixtureMode,
} from "@/lib/api";
import type {
  ArenaAgentDetailResponse,
  ArenaEquitySeries,
  ArenaMode,
  ArenaOverviewResponse,
  ArenaSignalItem,
  Attribution,
} from "@/lib/types";
import {
  DEFAULT_LEADERBOARD_SORT,
  SMALL_SAMPLE_THRESHOLD,
  buildArenaTradeHref,
  canSendSignalToTrade,
  describeArenaDataSource,
  describeBlockedCounterfactual,
  formatSignedPctPoints,
  formatUptimeHours,
  isSmallSample,
  orderSeriesByLeaderboard,
  sortAgentSignalsChronologically,
  sortLeaderboard,
  type LeaderboardSortState,
} from "@/lib/arena";
import { formatR } from "@/lib/format";
import { EDGE_MIN_TRADES, computeGuardrailEdge } from "@/lib/arenaKpi";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
  resolveAttributions,
} from "@/lib/attribution";
import { useI18n } from "@/lib/i18n";
import { AttributionBar } from "@/components/AttributionBar";
import { ArenaEquityChart } from "@/components/ArenaEquityChart";
import { ArenaCitationModal } from "@/components/ArenaCitationModal";
import { ArenaProofModal } from "@/components/ArenaProofModal";
import { ArenaAgentDrawer } from "@/components/ArenaAgentDrawer";
import { ArenaDecisionInspector } from "@/components/ArenaDecisionInspector";
import { PanelTabs } from "@/components/PanelTabs";
import { DecisionList, ImpactPanel, LeaderboardTable } from "@/components/ArenaPanels";

const AUTO_REFRESH_MS = 45_000;
const FEED_LIMIT = 100;

/** Everything one Arena mode (forward or backtest) needs to render. */
interface ArenaBundle {
  overview: ArenaOverviewResponse;
  series: ArenaEquitySeries[];
  feed: ArenaSignalItem[];
  attributions: Attribution[];
}

async function fetchBundle(mode: ArenaMode, useFixture: boolean): Promise<ArenaBundle> {
  const [overview, curves, feed] = await Promise.all([
    getArenaOverview(mode, { useFixture }),
    getArenaEquityCurves(mode, { useFixture }),
    getArenaFeed({ mode, limit: FEED_LIMIT }, { useFixture }),
  ]);
  return {
    overview,
    series: curves.series ?? [],
    feed: feed.signals ?? [],
    attributions: resolveAttributions({
      attributions: [
        ...(overview.attributions ?? []),
        ...(curves.attributions ?? []),
        ...(feed.attributions ?? []),
      ],
      attribution: overview.attribution,
      fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
    }),
  };
}

const mean = (xs: number[]): number | null =>
  xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;

function utcHm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** One cell of the KPI row: a quiet label, one heavy number, one muted line. */
function Kpi({
  label,
  value,
  sub,
  valueClass = "text-[var(--text-primary)]",
  title,
}: {
  title?: string;
  label: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) {
  return (
    <div title={title} className="min-w-0 px-4 py-3.5">
      <div className="truncate text-xs text-[var(--text-secondary)]">{label}</div>
      <div className={`mt-1 font-mono text-[26px] font-semibold leading-none tabular-nums ${valueClass}`}>{value}</div>
      {sub && <div className="mt-1.5 font-mono text-xs leading-snug text-[var(--text-muted)]">{sub}</div>}
    </div>
  );
}

export default function ArenaPage() {
  const router = useRouter();
  const { t } = useI18n();
  const envFixtureMode = isFixtureMode();
  const fixtureMeta = useMemo(() => getArenaFixtureMetadata(), []);

  const [useDemoPreview, setUseDemoPreview] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [backendPending, setBackendPending] = useState(false);
  const [provenanceOpen, setProvenanceOpen] = useState(false);

  const [forward, setForward] = useState<ArenaBundle | null>(null);
  const [backtest, setBacktest] = useState<ArenaBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [topTab, setTopTab] = useState("leaderboard");
  const [btTab, setBtTab] = useState("equity");
  const [forwardSort, setForwardSort] = useState<LeaderboardSortState>(DEFAULT_LEADERBOARD_SORT);
  const [btSort, setBtSort] = useState<LeaderboardSortState>(DEFAULT_LEADERBOARD_SORT);

  // Interactive overlays
  const [citationState, setCitationState] = useState<{ signal: ArenaSignalItem; metricLabel?: string } | null>(null);
  const [proofSignal, setProofSignal] = useState<ArenaSignalItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<ArenaMode>("forward");
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [agentDetail, setAgentDetail] = useState<ArenaAgentDetailResponse | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorMode, setInspectorMode] = useState<ArenaMode>("forward");
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorSignals, setInspectorSignals] = useState<ArenaSignalItem[]>([]);
  const [inspectorIndex, setInspectorIndex] = useState(0);
  const [sendingSignalId, setSendingSignalId] = useState<number | string | null>(null);

  const activeFixture = envFixtureMode || useDemoPreview;

  const loadArena = useCallback(
    async (opts?: { silent?: boolean; forceFixture?: boolean }) => {
      const useFixture = opts?.forceFixture ?? activeFixture;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);

      const loadBoth = async (fixture: boolean) => {
        const [fw, bt] = await Promise.all([fetchBundle("forward", fixture), fetchBundle("backtest", fixture)]);
        setForward(fw);
        setBacktest(bt);
      };

      try {
        await loadBoth(useFixture);
        setBackendPending(false);
        if (!useFixture) setApiOffline(false);
      } catch (err) {
        if (!useFixture) {
          // API offline or Arena routes unavailable: fall back to the recorded snapshot
          setApiOffline(true);
          setUseDemoPreview(true);
          setBackendPending(
            err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 501)
          );
          try {
            await loadBoth(true);
          } catch {
            setError(err instanceof Error ? err.message : `Unable to reach PerpTail Arena API at ${API_BASE_URL}`);
          }
        } else {
          setError(err instanceof Error ? err.message : "Unable to load Arena fixture data.");
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeFixture]
  );

  useEffect(() => {
    void loadArena();
  }, [loadArena]);

  // Auto-refresh every 45s when the live API is reachable
  useEffect(() => {
    if (backendPending || activeFixture) return;
    const handle = window.setInterval(() => void loadArena({ silent: true }), AUTO_REFRESH_MS);
    return () => window.clearInterval(handle);
  }, [backendPending, activeFixture, loadArena]);

  const openAgentDrawer = useCallback(
    async (slug: string, targetMode: ArenaMode) => {
      setDrawerMode(targetMode);
      setDrawerOpen(true);
      setDrawerLoading(true);
      setDrawerError(null);
      try {
        setAgentDetail(await getArenaAgentDetail(slug, targetMode, { useFixture: activeFixture }));
      } catch (err) {
        setDrawerError(err instanceof Error ? err.message : "Failed to load agent dossier.");
      } finally {
        setDrawerLoading(false);
      }
    },
    [activeFixture]
  );

  const openDecisionInspector = useCallback(
    async (anchorSignal: ArenaSignalItem, targetMode: ArenaMode) => {
      const agentSlug = anchorSignal.agent_slug;
      setDrawerOpen(false);
      setInspectorMode(targetMode);
      setInspectorOpen(true);
      setInspectorError(null);

      const bundleFeed = (targetMode === "forward" ? forward : backtest)?.feed ?? [];
      const matchingDetail =
        agentDetail &&
        agentDetail.agent.slug === agentSlug &&
        (agentDetail.mode === undefined || agentDetail.mode === targetMode)
          ? agentDetail
          : null;

      const pool: ArenaSignalItem[] = matchingDetail
        ? [...matchingDetail.signals]
        : bundleFeed.filter((s) => s.agent_slug === agentSlug);
      if (!pool.some((s) => String(s.id) === String(anchorSignal.id))) pool.push(anchorSignal);

      const sorted = sortAgentSignalsChronologically(pool);
      const anchorId = String(anchorSignal.id);
      setInspectorSignals(sorted);
      setInspectorIndex(Math.max(0, sorted.findIndex((s) => String(s.id) === anchorId)));

      if (matchingDetail) {
        setInspectorLoading(false);
        return;
      }
      setInspectorLoading(true);
      try {
        const detail = await getArenaAgentDetail(agentSlug, targetMode, { useFixture: activeFixture });
        setAgentDetail(detail);
        const full = [...detail.signals];
        if (!full.some((s) => String(s.id) === anchorId)) full.push(anchorSignal);
        const sortedFull = sortAgentSignalsChronologically(full);
        const idx = sortedFull.findIndex((s) => String(s.id) === anchorId);
        setInspectorSignals(sortedFull);
        setInspectorIndex(idx >= 0 ? idx : Math.max(0, sortedFull.length - 1));
      } catch (err) {
        setInspectorError(
          err instanceof Error ? err.message : "Loaded visible signals; failed to fetch full agent history."
        );
      } finally {
        setInspectorLoading(false);
      }
    },
    [agentDetail, forward, backtest, activeFixture]
  );

  const handleSendToTrade = useCallback(
    async (signal: ArenaSignalItem) => {
      if (!canSendSignalToTrade(signal)) return;
      setSendingSignalId(signal.id);
      try {
        const payload = await getArenaTradePayload(signal.id, { useFixture: activeFixture }).catch(() => null);
        const href = buildArenaTradeHref(signal, payload);
        if (href) router.push(href);
      } finally {
        setSendingSignalId(null);
      }
    },
    [activeFixture, router]
  );

  const overview = forward?.overview ?? null;
  const leaderboard = useMemo(() => overview?.leaderboard ?? [], [overview?.leaderboard]);
  const btLeaderboard = useMemo(() => backtest?.overview.leaderboard ?? [], [backtest?.overview.leaderboard]);
  const rankedForward = useMemo(
    () => sortLeaderboard(leaderboard, forwardSort),
    [leaderboard, forwardSort]
  );
  const rankedBacktest = useMemo(
    () => sortLeaderboard(btLeaderboard, btSort),
    [btLeaderboard, btSort]
  );
  const orderedForwardSeries = useMemo(
    () => orderSeriesByLeaderboard(forward?.series ?? [], rankedForward),
    [forward?.series, rankedForward]
  );
  const orderedBacktestSeries = useMemo(
    () => orderSeriesByLeaderboard(backtest?.series ?? [], rankedBacktest),
    [backtest?.series, rankedBacktest]
  );
  const blockedDisplay = useMemo(() => describeBlockedCounterfactual(overview), [overview]);
  const btBlockedDisplay = useMemo(
    () => describeBlockedCounterfactual(backtest?.overview ?? null),
    [backtest?.overview]
  );

  // KPI numbers: all derived from the leaderboard rows, never invented.
  const kpi = useMemo(() => {
    const on = leaderboard.filter((r) => r.guardrail_enabled);
    const off = leaderboard.filter((r) => !r.guardrail_enabled);
    const start = (rows: typeof leaderboard) => mean(rows.map((r) => r.initial_capital ?? 10000));
    const avgEq = (rows: typeof leaderboard) => mean(rows.map((r) => r.equity_usd));
    const avgR = (rows: typeof leaderboard) => mean(rows.map((r) => r.net_r));
    const pct = (rows: typeof leaderboard) => {
      const eq = avgEq(rows);
      const s = start(rows);
      return eq !== null && s ? (eq / s - 1) * 100 : null;
    };
    const feeRows = leaderboard.filter((r) => r.fees_r_per_trade != null && r.trades_count > 0);
    const feeTrades = feeRows.reduce((a, r) => a + r.trades_count, 0);
    const fees =
      feeTrades > 0
        ? feeRows.reduce((a, r) => a + (r.fees_r_per_trade as number) * r.trades_count, 0) / feeTrades
        : null;
    const openCount = leaderboard.reduce((a, r) => a + (r.open_count ?? r.open_positions_count ?? 0), 0);
    const rOn = avgR(on);
    const rOff = avgR(off);
    return {
      onEq: avgEq(on),
      offEq: avgEq(off),
      onPct: pct(on),
      offPct: pct(off),
      rOn,
      rOff,
      nOn: on.length,
      nOff: off.length,
      edge: computeGuardrailEdge(leaderboard),
      fees,
      openCount,
    };
  }, [leaderboard]);

  const smallSampleAgents = useMemo(
    () => leaderboard.filter((row) => isSmallSample(row.trades_count, row.small_sample)),
    [leaderboard]
  );
  const showSmallSample = overview?.small_sample === true || smallSampleAgents.length > 0;

  const liveReachable = !activeFixture && !apiOffline && !error && overview !== null;
  const dataSourceBadge = useMemo(
    () =>
      describeArenaDataSource({
        liveReachable,
        lastRunAt: overview?.last_run_at,
        fixtureMeta,
      }),
    [liveReachable, overview?.last_run_at, fixtureMeta]
  );

  const attributions = useMemo(
    () => resolveAttributions({
      attributions: [...(forward?.attributions ?? []), ...(backtest?.attributions ?? [])],
      fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
    }),
    [forward?.attributions, backtest?.attributions]
  );

  const usd0 = (v: number | null) =>
    v === null ? "—" : `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const pctText = (v: number | null) => (v === null ? "—" : formatSignedPctPoints(v, 1));
  const rClass = (v: number | null) =>
    v === null ? "" : v >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]";

  const sharedHandlers = {
    onCitation: (signal: ArenaSignalItem, metricLabel?: string) => setCitationState({ signal, metricLabel }),
    onProof: (signal: ArenaSignalItem) => setProofSignal(signal),
    onSend: (signal: ArenaSignalItem) => void handleSendToTrade(signal),
    sendingId: sendingSignalId,
  };

  const card = "border border-[var(--border-subtle)] bg-[var(--bg-surface)]";
  const badgeTime =
    dataSourceBadge.kind === "recorded_snapshot"
      ? utcHm(fixtureMeta?.snapshot_generated_at_utc)
      : utcHm(overview?.last_run_at);

  return (
    <div className="space-y-5">
      {/* Status strip: where the data comes from, how fresh it is. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border-subtle)] pb-3 text-xs">
        {!loading && dataSourceBadge.kind === "live" && (
          <span title={dataSourceBadge.tooltip ?? undefined} className="inline-flex items-center gap-1.5 rounded-[2px] bg-[var(--profit-bg)] px-2 py-1 font-mono font-semibold text-[var(--profit-text)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--profit)]" />
            {t("a.live")}
          </span>
        )}
        {!loading && dataSourceBadge.kind === "recorded_snapshot" && (
          <span className="relative">
            <button
              type="button"
              aria-expanded={provenanceOpen}
              onClick={() => setProvenanceOpen((v) => !v)}
              onMouseEnter={() => setProvenanceOpen(true)}
              onMouseLeave={() => setProvenanceOpen(false)}
              className="inline-flex items-center gap-1.5 rounded-[2px] bg-[var(--warn-bg)] px-2 py-1 font-mono font-semibold text-[var(--warn-text)]"
            >
              <Database className="h-3 w-3" />
              {t("a.recorded")}
              <Info className="h-3 w-3" />
            </button>
            {provenanceOpen && dataSourceBadge.tooltip && (
              <span role="tooltip" className="absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] border border-[var(--border-strong)] bg-[var(--bg-surface-3)] p-3 text-left text-xs font-normal leading-relaxed text-[var(--text-body)]">
                <span className="mb-1 block font-semibold text-[var(--warn-text)]">{t("a.provenance")}</span>
                {dataSourceBadge.tooltip}
              </span>
            )}
          </span>
        )}
        {!loading && dataSourceBadge.kind === "demo_fixture" && (
          <span className="inline-flex items-center gap-1.5 rounded-[2px] bg-[var(--warn-bg)] px-2 py-1 font-mono font-semibold text-[var(--warn-text)]">
            <FlaskConical className="h-3 w-3" />
            {t("a.demo")}
          </span>
        )}
        <span className="font-mono text-[var(--text-secondary)]">
          {badgeTime
            ? dataSourceBadge.kind === "recorded_snapshot"
              ? t("a.captured", { time: badgeTime })
              : t("a.lastSync", { time: badgeTime })
            : t("a.syncing")}
        </span>
        {overview && (
          <>
            <span className="hidden font-mono text-[var(--text-muted)] sm:inline">
              {t("a.uptime", { value: formatUptimeHours(overview.live_uptime_hours ?? null) })}
            </span>
            <span className="hidden font-mono text-[var(--text-muted)] md:inline">
              {t("a.agentsStrip", { n: overview.active_agents, on: kpi.nOn, off: kpi.nOff })}
            </span>
            <span className="hidden font-mono text-[var(--text-muted)] md:inline">
              {t("a.proofs", { n: overview.onchain_proofs_count })}
            </span>
          </>
        )}
        {!envFixtureMode && apiOffline && (
          <button
            type="button"
            onClick={() => {
              setUseDemoPreview(false);
              setApiOffline(false);
              void loadArena({ forceFixture: false });
            }}
            className="pt-btn-ghost px-2 py-0.5 text-[11px]"
          >
            {t("a.retryLive")}
          </button>
        )}
        <button
          type="button"
          onClick={() => void loadArena({ silent: true })}
          disabled={refreshing || loading}
          aria-label={t("a.refresh")}
          title={t("a.refresh")}
          className="pt-btn-ghost ml-auto h-8 px-2.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-[var(--accent)]" : ""}`} />
          <span className="hidden sm:inline">{t("c.refresh")}</span>
        </button>
      </div>

      {!envFixtureMode && useDemoPreview && dataSourceBadge.kind === "demo_fixture" && (
        <p role="status" className="border-l-2 border-[var(--warn)] pl-3 text-xs text-[var(--warn-text)]">
          {t("a.demoNotice", { url: API_BASE_URL })}
        </p>
      )}

      {/* Headline */}
      <header>
        <h1 className="pt-display text-[30px] leading-[1.05] sm:text-[40px]">
          {t("a.h1a")} <em className="pt-accent-word">{t("a.h1b")}</em> {t("a.h1c")}
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">{t("a.sub")}</p>
      </header>

      {error && (
        <div role="alert" className="flex flex-col gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          {backendPending && !activeFixture && (
            <button
              type="button"
              onClick={() => {
                setUseDemoPreview(true);
                void loadArena({ forceFixture: true });
              }}
              className="pt-btn-outline shrink-0 px-3.5 py-2 text-xs"
            >
              {t("a.loadDemo")}
            </button>
          )}
        </div>
      )}

      {/* ONE KPI row */}
      <section aria-label="Key numbers" className={`grid grid-cols-2 divide-x divide-y divide-[var(--border-subtle)] lg:grid-cols-6 lg:divide-y-0 ${card}`}>
        <Kpi
          label={t("k.onEquity")}
          value={loading ? "…" : usd0(kpi.onEq)}
          valueClass={rClass(kpi.rOn)}
          sub={t("k.onEquitySub", { pct: pctText(kpi.onPct), r: formatR(kpi.rOn, 1), n: kpi.nOn })}
        />
        <Kpi
          label={t("k.offEquity")}
          value={loading ? "…" : usd0(kpi.offEq)}
          valueClass={rClass(kpi.rOff)}
          sub={t("k.offEquitySub", { pct: pctText(kpi.offPct), r: formatR(kpi.rOff, 1), n: kpi.nOff })}
        />
        <Kpi
          label={t("k.edge")}
          title={kpi.edge.enough ? undefined : t("k.edgeNeeds", { n: EDGE_MIN_TRADES })}
          value={loading ? "…" : kpi.edge.enough ? formatR(kpi.edge.value, 2) : "—"}
          valueClass={rClass(kpi.edge.value)}
          sub={kpi.edge.enough ? t("k.edgeSub") : t("k.edgeNeeds", { n: EDGE_MIN_TRADES })}
        />
        <Kpi
          label={t("k.blocked")}
          value={loading ? "…" : String(blockedDisplay.blockedCount)}
          sub={
            blockedDisplay.counterfactualLabel
              ? t("k.blockedSub", { r: blockedDisplay.counterfactualLabel })
              : t("k.blockedSubNone")
          }
        />
        <Kpi
          label={t("k.fees")}
          value={loading ? "…" : kpi.fees === null ? "—" : `${kpi.fees.toFixed(2)}R`}
          sub={t("k.feesSub")}
        />
        <Kpi
          label={t("k.open")}
          value={loading ? "…" : String(kpi.openCount)}
          sub={t("k.openSub", { n: overview?.total_signals ?? 0 })}
        />
      </section>

      {!loading && showSmallSample && (
        <p role="status" className="flex items-start gap-2 border-l-2 border-[var(--warn)] pl-3 text-xs text-[var(--warn-text)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <strong className="font-semibold">{t("ss.title", { t: SMALL_SAMPLE_THRESHOLD })}.</strong>{" "}
            {smallSampleAgents.length === leaderboard.length
              ? t("ss.all", { n: leaderboard.length, t: SMALL_SAMPLE_THRESHOLD, mode: t("ss.forward") })
              : t("ss.some", { names: smallSampleAgents.map((a) => a.name).join(", "), t: SMALL_SAMPLE_THRESHOLD })}{" "}
            {t("ss.rest", { t: SMALL_SAMPLE_THRESHOLD })}
          </span>
        </p>
      )}

      {/* Full-width equity curve */}
      <section className={`${card} px-4 py-4`}>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">{t("ch.title")}</h2>
          {overview?.last_run_at && (
            <span className="font-mono text-xs text-[var(--text-muted)]">
              {t("ch.lastCycle", { time: utcHm(overview.last_run_at) ?? "" })}
            </span>
          )}
        </div>
        {loading ? (
          <div className="flex h-56 items-center justify-center text-xs text-[var(--text-muted)]">{t("ch.loading")}</div>
        ) : (
          <ArenaEquityChart series={orderedForwardSeries} />
        )}
      </section>

      {/* Two side-by-side tabbed panels */}
      <div className="grid grid-cols-1 gap-5 lg:min-h-[500px] lg:grid-cols-12 lg:items-stretch">
        <section className={`${card} lg:col-span-8`}>
          <PanelTabs
            idPrefix="top-left"
            ariaLabel={t("p.leaderboard")}
            active={topTab}
            onChange={setTopTab}
            tabs={[
              { key: "leaderboard", label: t("p.leaderboard"), count: rankedForward.length },
              { key: "impact", label: t("p.impact"), count: blockedDisplay.blockedCount },
            ]}
          />
          <div id="top-left-panel" role="tabpanel">
            {topTab === "leaderboard" ? (
              <LeaderboardTable
                rows={rankedForward}
                loading={loading}
                sort={forwardSort}
                onSortChange={setForwardSort}
                onOpenAgent={(slug) => void openAgentDrawer(slug, "forward")}
              />
            ) : (
              <ImpactPanel display={blockedDisplay} loading={loading} rows={rankedForward} />
            )}
          </div>
        </section>

        <section className={`${card} lg:relative lg:col-span-4`}>
          <DecisionList
            fill
            idPrefix="forward-feed"
            signals={forward?.feed ?? []}
            loading={loading}
            agents={rankedForward}
            autoRefreshNote={!backendPending && !activeFixture}
            onInspect={(sig) => void openDecisionInspector(sig, "forward")}
            {...sharedHandlers}
          />
        </section>
      </div>

      {/* Backtest benchmark with sub-tabs */}
      <section className={card} aria-labelledby="bt-heading">
        <div className="px-4 pt-4">
          <h2 id="bt-heading" className="text-[15px] font-semibold text-[var(--text-primary)]">
            {t("bt.title")}
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">{t("bt.sub")}</p>
        </div>
        <div className="mt-2">
          <PanelTabs
            idPrefix="bt"
            ariaLabel={t("bt.title")}
            active={btTab}
            onChange={setBtTab}
            wrap
            tabs={[
              { key: "equity", label: t("bt.equity") },
              { key: "leaderboard", label: t("bt.leaderboard"), count: rankedBacktest.length },
              { key: "impact", label: t("bt.impact"), count: btBlockedDisplay.blockedCount },
              { key: "decisions", label: t("bt.decisions"), count: backtest?.feed.length ?? 0 },
            ]}
          />
        </div>
        <div id="bt-panel" role="tabpanel">
          {btTab === "equity" && (
            <div className="px-4 py-4">
              {loading ? (
                <div className="flex h-56 items-center justify-center text-xs text-[var(--text-muted)]">{t("ch.loading")}</div>
              ) : (
                <ArenaEquityChart series={orderedBacktestSeries} />
              )}
            </div>
          )}
          {btTab === "leaderboard" && (
            <LeaderboardTable
              rows={rankedBacktest}
              loading={loading}
              sort={btSort}
              onSortChange={setBtSort}
              onOpenAgent={(slug) => void openAgentDrawer(slug, "backtest")}
            />
          )}
          {btTab === "impact" && <ImpactPanel display={btBlockedDisplay} loading={loading} rows={rankedBacktest} />}
          {btTab === "decisions" && (
            <DecisionList
              idPrefix="bt-feed"
              signals={backtest?.feed ?? []}
              loading={loading}
              agents={rankedBacktest}
              maxHeightClass="max-h-[640px]"
              onInspect={(sig) => void openDecisionInspector(sig, "backtest")}
              {...sharedHandlers}
            />
          )}
        </div>
      </section>

      {/* Required CoinGecko / GeckoTerminal attribution */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4 text-xs text-[var(--text-muted)]">
        <p className="max-w-[65ch]">{t("a.footnote")}</p>
        <AttributionBar items={attributions} />
      </footer>

      <ArenaAgentDrawer
        open={drawerOpen}
        loading={drawerLoading}
        error={drawerError}
        detail={agentDetail}
        activeMode={drawerMode}
        rankedAgents={drawerMode === "backtest" ? rankedBacktest : rankedForward}
        onSelectAgent={(slug) => void openAgentDrawer(slug, drawerMode)}
        onClose={() => setDrawerOpen(false)}
        onInspectCitation={(sig, label) => setCitationState({ signal: sig, metricLabel: label })}
        onInspectProof={(sig) => setProofSignal(sig)}
        onInspectReplay={(_slug, sig) => {
          if (sig) void openDecisionInspector(sig, drawerMode);
        }}
        onSendToTrade={(sig) => void handleSendToTrade(sig)}
      />

      <ArenaDecisionInspector
        open={inspectorOpen}
        mode={inspectorMode}
        loading={inspectorLoading}
        error={inspectorError}
        signals={inspectorSignals}
        currentIndex={inspectorIndex}
        onIndexChange={setInspectorIndex}
        onClose={() => setInspectorOpen(false)}
        onInspectProof={(sig) => setProofSignal(sig)}
        onSendToTrade={(sig) => void handleSendToTrade(sig)}
      />

      <ArenaCitationModal
        signal={citationState?.signal ?? null}
        focusedMetricLabel={citationState?.metricLabel}
        onClose={() => setCitationState(null)}
      />
      <ArenaProofModal signal={proofSignal} onClose={() => setProofSignal(null)} />
    </div>
  );
}
