"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  Database,
  ExternalLink,
  FlaskConical,
  Info,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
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
  SMALL_SAMPLE_THRESHOLD,
  SOLANA_SPOT_CANDLE_CAVEAT,
  WAITING_FOR_MARKOUT_TOOLTIP,
  buildArenaTradeHref,
  buildSolanaDevnetTxUrl,
  canSendSignalToTrade,
  describeArenaDataSource,
  describeBlockedCounterfactual,
  formatMarkoutR,
  formatSignedPctPoints,
  formatUptimeHours,
  getMarkoutTone,
  isSmallSample,
  isSolanaSpotCandleSignal,
  normalizeGuardrailReasons,
  sortAgentSignalsChronologically,
} from "@/lib/arena";
import {
  formatPct,
  formatPrice,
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
import { TermTooltip } from "@/components/TermTooltip";
import { ArenaEquityChart } from "@/components/ArenaEquityChart";
import { ArenaCitationModal } from "@/components/ArenaCitationModal";
import { ArenaProofModal } from "@/components/ArenaProofModal";
import { ArenaAgentDrawer } from "@/components/ArenaAgentDrawer";
import { ArenaDecisionInspector } from "@/components/ArenaDecisionInspector";

const AUTO_REFRESH_MS = 45_000;

const STATUS_FILTERS = [
  { key: "", label: "All" },
  { key: "OPEN", label: "Open" },
  { key: "BLOCKED", label: "Blocked" },
  { key: "CLOSED", label: "Closed" },
  { key: "HOLD", label: "Hold" },
] as const;

function getSignalStatusBadge(sig: ArenaSignalItem): {
  label: string;
  className: string;
} {
  const status = sig.status.toUpperCase();
  if (status === "BLOCKED") {
    return {
      label: "BLOCKED BY GUARDRAIL",
      className:
        "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]",
    };
  }
  if (status === "OPEN" && sig.guardrail_passed) {
    return {
      label: "OPENED (PASS)",
      className:
        "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]",
    };
  }
  if (status === "OPEN" && !sig.guardrail_passed) {
    return {
      label: "UNFILTERED · WOULD BLOCK",
      className:
        "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]",
    };
  }
  if (status.startsWith("CLOSED")) {
    const r = sig.realized_r;
    const positive = (r ?? 0) >= 0;
    return {
      label:
        r !== null && r !== undefined
          ? `CLOSED ${formatR(r, 2)}`
          : status.replace("_", " "),
      className: positive
        ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
        : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]",
    };
  }
  if (status === "EXPIRED") {
    return {
      label: "EXPIRED",
      className:
        "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]",
    };
  }
  return {
    label: status || "HOLD",
    className:
      "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]",
  };
}

function getMarkoutCellClass(value: number | null | undefined): string {
  const tone = getMarkoutTone(value);
  if (tone === "positive") return "text-[var(--profit-text)]";
  if (tone === "negative") return "text-[var(--loss-text)]";
  if (tone === "neutral") return "text-[var(--text-secondary)]";
  return "text-[var(--text-muted)]";
}

export default function ArenaPage() {
  const router = useRouter();
  const envFixtureMode = isFixtureMode();
  const fixtureMeta = useMemo(() => getArenaFixtureMetadata(), []);

  const [mode, setMode] = useState<ArenaMode>("forward");
  const [useDemoPreview, setUseDemoPreview] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [backendPending, setBackendPending] = useState(false);
  const [provenanceOpen, setProvenanceOpen] = useState(false);

  const [overview, setOverview] = useState<ArenaOverviewResponse | null>(null);
  const [series, setSeries] = useState<ArenaEquitySeries[]>([]);
  const [feed, setFeed] = useState<ArenaSignalItem[]>([]);
  const [attributions, setAttributions] = useState<Attribution[]>([
    COINGECKO_API_ATTRIBUTION,
    GECKOTERMINAL_ATTRIBUTION,
  ]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Feed filters
  const [agentFilter, setAgentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  // Interactive overlays
  const [citationState, setCitationState] = useState<{
    signal: ArenaSignalItem;
    metricLabel?: string;
  } | null>(null);
  const [proofSignal, setProofSignal] = useState<ArenaSignalItem | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [agentDetail, setAgentDetail] =
    useState<ArenaAgentDetailResponse | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorSignals, setInspectorSignals] = useState<ArenaSignalItem[]>(
    []
  );
  const [inspectorIndex, setInspectorIndex] = useState(0);
  const [sendingSignalId, setSendingSignalId] = useState<
    number | string | null
  >(null);

  const activeFixture = envFixtureMode || useDemoPreview;

  const loadArena = useCallback(
    async (
      targetMode: ArenaMode,
      opts?: { silent?: boolean; forceFixture?: boolean }
    ) => {
      const useFixture = opts?.forceFixture ?? activeFixture;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const [ov, curves, fd] = await Promise.all([
          getArenaOverview(targetMode, { useFixture }),
          getArenaEquityCurves(targetMode, { useFixture }),
          getArenaFeed(
            {
              mode: targetMode,
              agent: agentFilter || undefined,
              status: statusFilter || undefined,
              limit: 50,
            },
            { useFixture }
          ),
        ]);

        setOverview(ov);
        setSeries(curves.series ?? []);
        setFeed(fd.signals ?? []);
        setBackendPending(false);
        if (!useFixture) {
          setApiOffline(false);
        }

        const resolved = resolveAttributions({
          attributions: [
            ...(ov.attributions ?? []),
            ...(curves.attributions ?? []),
            ...(fd.attributions ?? []),
          ],
          attribution: ov.attribution,
          fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
        });
        setAttributions(resolved);
      } catch (err) {
        if (!useFixture) {
          // API offline or Arena routes unavailable: fall back cleanly to snapshot / fixture
          setApiOffline(true);
          setUseDemoPreview(true);
          setBackendPending(
            err instanceof ApiError &&
              (err.status === 404 || err.status === 405 || err.status === 501)
          );
          try {
            const [ov, curves, fd] = await Promise.all([
              getArenaOverview(targetMode, { useFixture: true }),
              getArenaEquityCurves(targetMode, { useFixture: true }),
              getArenaFeed(
                {
                  mode: targetMode,
                  agent: agentFilter || undefined,
                  status: statusFilter || undefined,
                  limit: 50,
                },
                { useFixture: true }
              ),
            ]);
            setOverview(ov);
            setSeries(curves.series ?? []);
            setFeed(fd.signals ?? []);
            const resolved = resolveAttributions({
              attributions: [
                ...(ov.attributions ?? []),
                ...(curves.attributions ?? []),
                ...(fd.attributions ?? []),
              ],
              attribution: ov.attribution,
              fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
            });
            setAttributions(resolved);
          } catch {
            setError(
              err instanceof Error
                ? err.message
                : `Unable to reach PerpTail Arena API at ${API_BASE_URL}`
            );
          }
        } else {
          setError(
            err instanceof Error
              ? err.message
              : `Unable to load Arena fixture data.`
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeFixture, agentFilter, statusFilter]
  );

  useEffect(() => {
    void loadArena(mode);
  }, [mode, loadArena]);

  // Auto-refresh every 45s in Live Forward Test mode when live API is reachable
  useEffect(() => {
    if (mode !== "forward" || backendPending || activeFixture) return;
    const handle = window.setInterval(() => {
      void loadArena("forward", { silent: true });
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(handle);
  }, [mode, backendPending, activeFixture, loadArena]);

  const openAgentDrawer = useCallback(
    async (slug: string) => {
      setSelectedSlug(slug);
      setDrawerOpen(true);
      setDrawerLoading(true);
      setDrawerError(null);
      try {
        const detail = await getArenaAgentDetail(slug, mode, {
          useFixture: activeFixture,
        });
        setAgentDetail(detail);
      } catch (err) {
        setDrawerError(
          err instanceof Error ? err.message : "Failed to load agent dossier."
        );
      } finally {
        setDrawerLoading(false);
      }
    },
    [mode, activeFixture]
  );

  const openDecisionInspector = useCallback(
    async (agentSlug: string, anchorSignal?: ArenaSignalItem | null) => {
      setDrawerOpen(false);
      setInspectorOpen(true);
      setInspectorError(null);

      // Seed immediately from cached agent detail or visible feed so there is no blank flash
      const matchingDetail =
        agentDetail &&
        agentDetail.agent.slug === agentSlug &&
        (agentDetail.mode === undefined || agentDetail.mode === mode)
          ? agentDetail
          : null;

      const initialPool: ArenaSignalItem[] = matchingDetail
        ? [...matchingDetail.signals]
        : feed.filter((s) => s.agent_slug === agentSlug);

      if (
        anchorSignal &&
        !initialPool.some((s) => String(s.id) === String(anchorSignal.id))
      ) {
        initialPool.push(anchorSignal);
      }

      const initialSorted = sortAgentSignalsChronologically(initialPool);
      const anchorId = anchorSignal ? String(anchorSignal.id) : null;
      const initialIdx = anchorId
        ? Math.max(
            0,
            initialSorted.findIndex((s) => String(s.id) === anchorId)
          )
        : Math.max(0, initialSorted.length - 1);

      setInspectorSignals(initialSorted);
      setInspectorIndex(initialIdx);

      // Fetch full agent history for current mode if not already cached
      if (matchingDetail) {
        setInspectorLoading(false);
        return;
      }

      setInspectorLoading(true);
      try {
        const detail = await getArenaAgentDetail(agentSlug, mode, {
          useFixture: activeFixture,
        });
        setAgentDetail(detail);
        const fullPool = [...detail.signals];
        if (
          anchorSignal &&
          !fullPool.some((s) => String(s.id) === String(anchorSignal.id))
        ) {
          fullPool.push(anchorSignal);
        }
        const sortedFull = sortAgentSignalsChronologically(fullPool);
        const nextIdx = anchorId
          ? sortedFull.findIndex((s) => String(s.id) === anchorId)
          : sortedFull.length - 1;
        setInspectorSignals(sortedFull);
        setInspectorIndex(nextIdx >= 0 ? nextIdx : Math.max(0, sortedFull.length - 1));
      } catch (err) {
        setInspectorError(
          err instanceof Error
            ? err.message
            : "Loaded visible signals; failed to fetch full agent history."
        );
      } finally {
        setInspectorLoading(false);
      }
    },
    [agentDetail, feed, mode, activeFixture]
  );

  const handleSendToTrade = useCallback(
    async (signal: ArenaSignalItem) => {
      if (!canSendSignalToTrade(signal)) return;
      setSendingSignalId(signal.id);
      try {
        const payload = await getArenaTradePayload(signal.id, {
          useFixture: activeFixture,
        }).catch(() => null);
        const href = buildArenaTradeHref(signal, payload);
        if (href) {
          router.push(href);
        }
      } finally {
        setSendingSignalId(null);
      }
    },
    [activeFixture, router]
  );

  const leaderboard = useMemo(
    () => overview?.leaderboard ?? [],
    [overview?.leaderboard]
  );

  const tradesBySlug = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of leaderboard) {
      map[row.slug] = row.trades_count;
    }
    return map;
  }, [leaderboard]);

  const blockedDisplay = useMemo(
    () => describeBlockedCounterfactual(overview),
    [overview]
  );

  const smallSampleAgents = useMemo(
    () =>
      leaderboard.filter((row) =>
        isSmallSample(row.trades_count, row.small_sample)
      ),
    [leaderboard]
  );

  const showGlobalSmallSample =
    overview?.small_sample === true || smallSampleAgents.length > 0;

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

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Explicit DEMO FIXTURE ribbon when API is offline and fixture is NOT a recorded snapshot */}
      {!envFixtureMode &&
        useDemoPreview &&
        dataSourceBadge.kind === "demo_fixture" && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-2 text-xs text-[var(--warn-text)]"
          >
            <span className="inline-flex flex-wrap items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em]">
                [ DEMO FIXTURE ]
              </span>
              <span className="text-[var(--text-body)]">
                Live API offline ({API_BASE_URL}) — showing placeholder round
                numbers from <code className="font-mono">web/fixtures/arena.json</code>.
              </span>
            </span>
            <button
              type="button"
              onClick={() => {
                setUseDemoPreview(false);
                setApiOffline(false);
                void loadArena(mode, { forceFixture: false });
              }}
              className="pt-btn-ghost px-2.5 py-1 text-[11px]"
            >
              Retry live API
            </button>
          </div>
        )}

      {/* 1. First-screen Header & Mode Toggle — tells the story in 5 seconds */}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="pt-stamp">[ PERPTAIL AGENT ARENA ]</span>

            {/* Data-source badge: LIVE SHADOW-MODE / RECORDED SNAPSHOT / DEMO FIXTURE */}
            {!loading && dataSourceBadge.kind === "live" && (
              <span
                title={dataSourceBadge.tooltip ?? undefined}
                className="pt-pill border border-[var(--profit-border)] bg-[var(--profit-bg)] font-mono text-[var(--profit-text)]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--profit)]" />
                {dataSourceBadge.label}
              </span>
            )}

            {!loading && dataSourceBadge.kind === "recorded_snapshot" && (
              <span className="relative inline-flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  title={dataSourceBadge.tooltip ?? undefined}
                  aria-expanded={provenanceOpen}
                  onClick={() => setProvenanceOpen((v) => !v)}
                  onMouseEnter={() => setProvenanceOpen(true)}
                  onMouseLeave={() => setProvenanceOpen(false)}
                  className="pt-pill border border-[var(--warn-border)] bg-[var(--warn-bg)] font-mono text-[var(--warn-text)]"
                >
                  <Database className="h-3 w-3 shrink-0" />
                  <span>{dataSourceBadge.label}</span>
                  <Info className="h-3 w-3 shrink-0" />
                </button>
                {provenanceOpen && dataSourceBadge.tooltip && (
                  <span
                    role="tooltip"
                    className="absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] border border-[var(--border-strong)] bg-[var(--bg-surface-3)] p-3 text-left font-sans text-xs font-normal leading-relaxed text-[var(--text-body)]"
                  >
                    <span className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--warn-text)]">
                      Snapshot Provenance
                    </span>
                    {dataSourceBadge.tooltip}
                  </span>
                )}
                {!envFixtureMode && apiOffline && (
                  <button
                    type="button"
                    onClick={() => {
                      setUseDemoPreview(false);
                      setApiOffline(false);
                      void loadArena(mode, { forceFixture: false });
                    }}
                    className="pt-btn-ghost px-2 py-0.5 font-mono text-[10px]"
                  >
                    Retry live API
                  </button>
                )}
              </span>
            )}

            {overview?.live_since_utc && dataSourceBadge.kind === "live" && (
              <span className="hidden font-mono text-[11px] text-[var(--text-muted)] sm:inline">
                Since {formatUtcTime(overview.live_since_utc)}
              </span>
            )}
          </div>
          <span className="pt-stamp">B 01</span>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-3xl">
            <h1 className="pt-display text-[32px] leading-[1.03] sm:text-[42px]">
              5 agents, same data, guardrail{" "}
              <em className="pt-accent-word">ON</em> vs OFF.
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              Same CoinGecko feed, same 1-minute worst-case simulator ($10,000
              starting capital, 1R = 1%) — compare 3 guardrailed agents (
              <span className="font-medium text-[var(--text-primary)]">
                solid lines
              </span>
              ) against 2 unfiltered controls (
              <span className="font-medium text-[var(--text-primary)]">
                dashed lines
              </span>
              ). Every signal number links directly to its stored CoinGecko JSON
              and Solana Devnet proof.
            </p>
          </div>

          {/* Instant Mode Toggle + Refresh */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Arena evaluation mode"
              className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
            >
              <button
                type="button"
                onClick={() => setMode("forward")}
                aria-pressed={mode === "forward"}
                className={`px-3 py-2 font-sans text-xs font-semibold transition-colors ${
                  mode === "forward"
                    ? "bg-[var(--accent-strong)] text-black"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Live Forward Test (24/7)
              </button>
              <button
                type="button"
                onClick={() => setMode("backtest")}
                aria-pressed={mode === "backtest"}
                className={`px-3 py-2 font-sans text-xs font-semibold transition-colors ${
                  mode === "backtest"
                    ? "bg-[var(--accent-strong)] text-black"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                30-Day Backtest (1m)
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadArena(mode, { silent: true })}
              disabled={refreshing || loading}
              aria-label="Refresh Arena data"
              title="Refresh Arena data"
              className="pt-btn-ghost h-[38px] px-3 text-xs"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-[var(--accent)]" : ""}`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>
      </header>

      {/* Error / Backend Pending Notice */}
      {error && (
        <div
          role="alert"
          className="flex flex-col gap-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-4 text-sm text-[var(--loss-text)] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          {backendPending && !activeFixture && (
            <button
              type="button"
              onClick={() => {
                setUseDemoPreview(true);
                void loadArena(mode, { forceFixture: true });
              }}
              className="pt-btn-outline shrink-0 px-3.5 py-2 text-xs"
            >
              Load DEMO FIXTURE preview
            </button>
          )}
        </div>
      )}

      {/* 2. Guardrail Impact Strip (4 KPI cards; Blocked card headlines counterfactual R) */}
      <section
        aria-label="Arena guardrail impact summary"
        className="grid grid-cols-1 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-2 lg:grid-cols-12"
      >
        <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
          <div className="pt-stamp">[ ACTIVE AGENTS ]</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {loading ? "…" : overview?.active_agents ?? 5}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
            3 Guardrail ON · 2 OFF
          </div>
        </div>

        <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-3">
          <div className="pt-stamp">[ LIVE UPTIME ]</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {loading
              ? "…"
              : formatUptimeHours(overview?.live_uptime_hours ?? null)}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
            {overview?.live_since_utc
              ? `Since ${formatShortDate(overview.live_since_utc)} UTC`
              : mode === "backtest"
                ? "30-day 1m replay window"
                : "Awaiting first daemon cycle"}
          </div>
        </div>

        <div className="bg-[var(--bg-surface)] px-4 py-3.5 sm:col-span-2 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="pt-stamp">[ BLOCKED BY GUARDRAIL · COUNTERFACTUAL ]</span>
            {!loading && blockedDisplay.counterfactualLabel && (
              <span
                className={`pt-pill border font-mono ${
                  blockedDisplay.tone === "avoided_loss"
                    ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                    : blockedDisplay.tone === "missed_gain"
                      ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                      : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                }`}
              >
                Counterfactual {blockedDisplay.counterfactualLabel}
                {blockedDisplay.counterfactualN
                  ? ` (n=${blockedDisplay.counterfactualN})`
                  : ""}
              </span>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
              {loading ? "…" : blockedDisplay.blockedCount}
              <span className="ml-1.5 text-sm font-normal text-[var(--text-secondary)]">
                blocked
              </span>
            </span>
            {!loading && blockedDisplay.counterfactualLabel && (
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
            {loading ? "Evaluating guardrail counterfactual…" : blockedDisplay.summary}
          </p>

          {!loading && blockedDisplay.riskAtStakePct !== null && (
            <div
              title={blockedDisplay.riskAtStakeBasis ?? undefined}
              className="mt-1 font-mono text-[10px] text-[var(--text-muted)]"
            >
              Risk at stake: {blockedDisplay.riskAtStakePct.toFixed(1)}%{" "}
              <span className="font-sans">
                (planned capital exposure avoided, not money saved)
              </span>
            </div>
          )}
        </div>

        <div className="bg-[var(--bg-surface)] px-4 py-3.5 lg:col-span-2">
          <div className="pt-stamp">[ ON-CHAIN PROOFS ]</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {loading ? "…" : overview?.onchain_proofs_count ?? 0}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
            Solana Devnet Memo txs
          </div>
        </div>
      </section>

      {/* Small-sample warning (required whenever n < 30) */}
      {!loading && showGlobalSmallSample && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-2.5 text-xs text-[var(--warn-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            <strong className="font-mono uppercase tracking-[0.08em]">
              SMALL SAMPLE (n &lt; {SMALL_SAMPLE_THRESHOLD}):
            </strong>{" "}
            {smallSampleAgents.length === leaderboard.length
              ? `All ${leaderboard.length} agents currently have fewer than ${SMALL_SAMPLE_THRESHOLD} trades in ${mode === "forward" ? "Live Forward" : "Backtest"} mode.`
              : `${smallSampleAgents.map((a) => a.name).join(", ")} currently has fewer than ${SMALL_SAMPLE_THRESHOLD} trades.`}{" "}
            Statistical significance requires n ≥ {SMALL_SAMPLE_THRESHOLD} settled
            trades on the 1-minute simulator.
          </span>
        </div>
      )}

      {/* 3. Multi-Agent Equity Curves (Solid = Guardrail ON, Dashed = Guardrail OFF) */}
      <section className="pt-card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
          <div>
            <span className="pt-stamp">
              [ MULTI-AGENT EQUITY CURVES · 1M SIMULATOR ]
            </span>
          </div>
          <span className="font-mono text-[11px] text-[var(--text-muted)]">
            {overview?.last_run_at
              ? `Last cycle: ${formatUtcTime(overview.last_run_at)}`
              : "Click any agent pill to open dossier"}
          </span>
        </div>

        {loading ? (
          <div className="flex h-56 items-center justify-center text-xs text-[var(--text-muted)]">
            Loading 5-agent equity curves…
          </div>
        ) : (
          <ArenaEquityChart
            series={series}
            tradesBySlug={tradesBySlug}
            selectedSlug={selectedSlug}
            onSelectAgent={(slug) => void openAgentDrawer(slug)}
          />
        )}
      </section>

      {/* 4. Leaderboard Table (click row -> Agent Detail Drawer) */}
      <section className="pt-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="pt-stamp">[ AGENT LEADERBOARD ]</span>
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              Start $10,000 · 1R = $100 · Click a row for Backtest vs Forward
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
            <TermTooltip term="r" label="What is R?" />
            <TermTooltip term="markout" label="Markout" />
            <TermTooltip term="adverse_selection" label="Adverse selection" />
          </div>
        </div>

        <div className="pt-scroll overflow-x-auto">
          <table className="w-full min-w-[940px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                <th className="px-4 py-2.5 font-medium">Agent &amp; Style</th>
                <th className="px-3 py-2.5 font-medium">Guardrail</th>
                <th className="px-3 py-2.5 text-right font-medium">Equity</th>
                <th className="px-3 py-2.5 text-right font-medium">Net R (n)</th>
                <th className="px-3 py-2.5 text-right font-medium">PnL</th>
                <th className="px-3 py-2.5 text-right font-medium">
                  WR (TP1 / Net)
                </th>
                <th className="px-3 py-2.5 text-right font-medium">Max DD</th>
                <th className="px-3 py-2.5 text-right font-medium">
                  1h markout (R)
                </th>
                <th className="px-3 py-2.5 text-right font-medium">
                  4h markout (R)
                </th>
                <th className="px-4 py-2.5 text-right font-medium">
                  Trades / Blocked
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading ? (
                <tr>
                  <td
                    colSpan={10}
                    className="px-4 py-8 text-center text-[var(--text-muted)]"
                  >
                    Loading leaderboard…
                  </td>
                </tr>
              ) : leaderboard.length === 0 ? (
                <tr>
                  <td
                    colSpan={10}
                    className="px-4 py-8 text-center text-[var(--text-muted)]"
                  >
                    No agents reported for this mode yet.
                  </td>
                </tr>
              ) : (
                leaderboard.map((row) => {
                  const smallSample = isSmallSample(
                    row.trades_count,
                    row.small_sample
                  );
                  return (
                    <tr
                      key={row.slug}
                      onClick={() => void openAgentDrawer(row.slug)}
                      className="group cursor-pointer transition-colors hover:bg-[var(--bg-surface-2)]"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-serif text-[15px] text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                            {row.name}
                          </span>
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)]" />
                        </div>
                        <div className="mt-0.5 max-w-xs truncate text-[11px] text-[var(--text-muted)]">
                          {row.style}
                        </div>
                      </td>

                      <td className="px-3 py-3">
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

                      <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {formatUsd(row.equity_usd)}
                      </td>

                      <td
                        className={`px-3 py-3 text-right font-mono font-semibold tabular-nums ${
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
                        className={`px-3 py-3 text-right font-mono tabular-nums ${
                          row.pnl_pct >= 0
                            ? "text-[var(--profit-text)]"
                            : "text-[var(--loss-text)]"
                        }`}
                      >
                        {formatSignedPctPoints(row.pnl_pct, 1)}
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-body)]">
                        {formatPct(row.tp1_hit_rate, 0)} /{" "}
                        {formatPct(row.win_rate_net, 0)}
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--loss-text)]">
                        {row.max_drawdown_r !== null
                          ? `${row.max_drawdown_r.toFixed(1)}R`
                          : "—"}
                      </td>

                      <td
                        title={
                          row.avg_markout_1h_r == null
                            ? WAITING_FOR_MARKOUT_TOOLTIP
                            : undefined
                        }
                        className={`px-3 py-3 text-right font-mono font-semibold tabular-nums ${getMarkoutCellClass(
                          row.avg_markout_1h_r
                        )}`}
                      >
                        {formatMarkoutR(row.avg_markout_1h_r, 2)}
                      </td>

                      <td
                        title={
                          row.avg_markout_4h_r == null
                            ? WAITING_FOR_MARKOUT_TOOLTIP
                            : undefined
                        }
                        className={`px-3 py-3 text-right font-mono font-semibold tabular-nums ${getMarkoutCellClass(
                          row.avg_markout_4h_r
                        )}`}
                      >
                        {formatMarkoutR(row.avg_markout_4h_r, 2)}
                      </td>

                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <span className="text-[var(--text-primary)]">
                            {row.trades_count}
                          </span>
                          <span className="text-[var(--text-muted)]">/</span>
                          <span className="text-[var(--warn-text)]">
                            {row.blocked_count}
                          </span>
                          {smallSample && (
                            <span
                              title={`Small sample: n = ${row.trades_count} < ${SMALL_SAMPLE_THRESHOLD}`}
                              className="rounded-[2px] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-1 py-0.5 text-[9px] font-semibold uppercase text-[var(--warn-text)]"
                            >
                              n&lt;30
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {/* Solana DEX spot candle caveat for JUP / WIF */}
        <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2.5 text-[11px] text-[var(--text-secondary)] sm:px-5">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span>{SOLANA_SPOT_CANDLE_CAVEAT}</span>
        </div>
      </section>
      <section className="space-y-4">
        <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="pt-stamp">[ LIVE GROUNDED DECISION FEED ]</span>
              {mode === "forward" && !backendPending && (
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                  Auto-refresh 45s
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Every price, target, and R figure links directly to the stored
              CoinGecko source JSON.{" "}
              <strong className="text-[var(--text-primary)]">
                Send to Trade →
              </strong>{" "}
              unlocks strictly for <code className="font-mono">OPEN</code>{" "}
              setups that passed hard guardrails and re-anchors on live market
              price via <code className="font-mono">carryOver.ts</code>.
            </p>
          </div>

          {/* Agent & Status Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter feed by agent"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="pt-input py-1.5 text-xs"
            >
              <option value="">All 5 agents</option>
              {leaderboard.map((row) => (
                <option key={row.slug} value={row.slug}>
                  {row.name} ({row.guardrail_enabled ? "ON" : "OFF"})
                </option>
              ))}
            </select>

            <div
              role="group"
              aria-label="Filter feed by signal status"
              className="inline-flex flex-wrap border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
            >
              {STATUS_FILTERS.map((f) => (
                <button
                  key={f.key || "all"}
                  type="button"
                  onClick={() => setStatusFilter(f.key)}
                  aria-pressed={statusFilter === f.key}
                  className={`px-2 py-1 font-mono text-[10px] uppercase tracking-[0.1em] transition-colors ${
                    statusFilter === f.key
                      ? "bg-[var(--accent-strong)] font-semibold text-black"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
          <div className="pt-card p-6 text-center text-xs text-[var(--text-muted)]">
            Loading grounded agent decisions…
          </div>
        ) : feed.length === 0 ? (
          <div className="pt-card p-6 text-center text-xs text-[var(--text-muted)]">
            No signals match the active filters in {mode} mode.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {feed.map((sig) => {
              const badge = getSignalStatusBadge(sig);
              const reasons = normalizeGuardrailReasons(sig.guardrail_reasons);
              const canTrade = canSendSignalToTrade(sig);
              const sourcesCount = sig.coingecko_sources?.length ?? 0;
              const isSending = sendingSignalId === sig.id;
              const isUnguardedViolation =
                sig.status.toUpperCase() === "OPEN" &&
                sig.guardrail_passed === false;
              const isSpotCandle = isSolanaSpotCandleSignal(
                sig.symbol,
                sig.coingecko_sources
              );
              const hardReasons = reasons.filter((r) => r.hard !== false);
              const softOnlyReasons =
                sig.guardrail_passed !== false &&
                hardReasons.length === 0 &&
                reasons.length > 0;
              const signalCfR = sig.counterfactual?.net_r ?? null;

              return (
                <article
                  key={sig.id}
                  onClick={() =>
                    void openDecisionInspector(sig.agent_slug, sig)
                  }
                  className={`pt-card cursor-pointer p-4 transition-colors hover:bg-[var(--bg-surface-2)]/40 ${
                    sig.status.toUpperCase() === "BLOCKED" ||
                    isUnguardedViolation
                      ? "border-[var(--loss-border)]"
                      : canTrade
                        ? "border-[var(--accent-border)]"
                        : ""
                  }`}
                >
                  {/* Card Top Row: Symbol, Side, Agent, Status, Timestamp */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-semibold text-[var(--text-primary)]">
                        {sig.symbol}
                      </span>
                      <span
                        className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                          sig.side === "long"
                            ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                            : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        }`}
                      >
                        {sig.side}
                      </span>
                      <span className={`pt-pill border ${badge.className}`}>
                        {badge.label}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void openAgentDrawer(sig.agent_slug);
                        }}
                        className="font-sans text-xs font-medium text-[var(--text-secondary)] underline decoration-[var(--border-muted)] underline-offset-4 hover:text-[var(--accent)]"
                      >
                        {sig.agent_name ?? sig.agent_slug}
                      </button>
                      {sig.ai_decision && (
                        <span className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">
                          AI: {sig.ai_decision}
                        </span>
                      )}
                    </div>

                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {formatUtcTime(sig.opened_at)}
                    </span>
                  </div>

                  {/* Clickable Signal Numbers -> every signal number links to CoinGecko Citation Modal */}
                  <div className="mt-3 grid grid-cols-2 gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 font-mono text-xs tabular-nums sm:grid-cols-5">
                    <div>
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Entry
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({
                            signal: sig,
                            metricLabel: "Entry Price",
                          });
                        }}
                        title="Click to inspect stored CoinGecko source JSON"
                        className="mt-0.5 font-semibold text-[var(--text-primary)] underline decoration-[var(--border-muted)] decoration-dotted underline-offset-4 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
                      >
                        {formatPrice(sig.entry_price)}
                      </button>
                    </div>

                    <div>
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Stop Loss
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({
                            signal: sig,
                            metricLabel: "Stop Loss",
                          });
                        }}
                        title="Click to inspect stored CoinGecko source JSON"
                        className="mt-0.5 font-semibold text-[var(--loss-text)] underline decoration-[var(--loss-border)] decoration-dotted underline-offset-4 hover:text-[var(--accent)]"
                      >
                        {formatPrice(sig.stop_loss)}
                      </button>
                    </div>

                    <div className="col-span-2 sm:col-span-1">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Targets
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({
                            signal: sig,
                            metricLabel: "Take-Profit Targets",
                          });
                        }}
                        title="Click to inspect stored CoinGecko source JSON"
                        className="mt-0.5 text-left font-semibold text-[var(--profit-text)] underline decoration-[var(--profit-border)] decoration-dotted underline-offset-4 hover:text-[var(--accent)]"
                      >
                        {sig.targets.length > 0
                          ? sig.targets.map((t) => formatPrice(t)).join(" / ")
                          : "—"}
                      </button>
                    </div>

                    <div>
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Lev / Size
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({
                            signal: sig,
                            metricLabel: "Leverage & Position Size",
                          });
                        }}
                        title="Click to inspect stored CoinGecko source JSON"
                        className="mt-0.5 text-[var(--text-body)] underline decoration-[var(--border-muted)] decoration-dotted underline-offset-4 hover:text-[var(--accent)]"
                      >
                        {sig.leverage ? `${sig.leverage}x` : "—"} ·{" "}
                        {sig.position_size_usd
                          ? formatUsd(sig.position_size_usd)
                          : "—"}
                      </button>
                    </div>

                    <div>
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        {sig.status.toUpperCase() === "BLOCKED"
                          ? signalCfR !== null
                            ? "Counterfactual R"
                            : "Risk at Stake"
                          : "Realized R"}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({
                            signal: sig,
                            metricLabel:
                              sig.status.toUpperCase() === "BLOCKED"
                                ? signalCfR !== null
                                  ? "Blocked Counterfactual R"
                                  : "Risk at Stake"
                                : "Realized R / PnL",
                          });
                        }}
                        title="Click to inspect stored CoinGecko source JSON"
                        className={`mt-0.5 font-semibold underline decoration-dotted underline-offset-4 hover:text-[var(--accent)] ${
                          sig.status.toUpperCase() === "BLOCKED"
                            ? signalCfR !== null
                              ? signalCfR < 0
                                ? "text-[var(--profit-text)]"
                                : signalCfR > 0
                                  ? "text-[var(--warn-text)]"
                                  : "text-[var(--text-secondary)]"
                              : "text-[var(--text-secondary)]"
                            : sig.realized_r !== null &&
                                sig.realized_r !== undefined
                              ? sig.realized_r >= 0
                                ? "text-[var(--profit-text)]"
                                : "text-[var(--loss-text)]"
                              : "text-[var(--text-muted)]"
                        }`}
                      >
                        {sig.status.toUpperCase() === "BLOCKED"
                          ? signalCfR !== null
                            ? `${formatR(signalCfR, 2)}${signalCfR > 0 ? " (would have made money)" : ""}`
                            : `${(sig.estimated_risk_saved_pct ?? (sig.risk_pct ? sig.risk_pct * 100 : 1.0)).toFixed(1)}% exposure`
                          : sig.realized_r !== null &&
                              sig.realized_r !== undefined
                            ? `${formatR(sig.realized_r, 2)}${
                                sig.realized_pnl_usd !== null &&
                                sig.realized_pnl_usd !== undefined
                                  ? ` (${formatUsd(sig.realized_pnl_usd)})`
                                  : ""
                              }`
                            : "Open (1m MTM)"}
                      </button>
                    </div>
                  </div>

                  {/* Grounded Rationale & Solana DEX spot candle caveat */}
                  {sig.ai_rationale && (
                    <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-body)]">
                      {sig.ai_rationale}
                      <span className="ml-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                              {sig.ai_fallback ? "[ deterministic ]" : sig.ai_model ? `[ ${sig.ai_model} ]` : ""}
                            </span>
                    </p>
                  )}

                  {isSpotCandle && (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                      <Info className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                      <span>
                        {sig.symbol} candles are DEX spot prices from
                        GeckoTerminal (not perp mark prices).
                      </span>
                    </p>
                  )}

                  {/* Guardrail Checks: muted red for hard blocks/violations, muted amber for soft warnings on passing trades */}
                  {reasons.length > 0 && (
                    <div
                      className={`mt-2.5 border px-3 py-2 text-xs ${
                        softOnlyReasons
                          ? "border-[var(--warn-border)] bg-[var(--warn-bg)]"
                          : "border-[var(--loss-border)] bg-[var(--loss-bg)]"
                      }`}
                    >
                      <div
                        className={`flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${
                          softOnlyReasons
                            ? "text-[var(--warn-text)]"
                            : "text-[var(--loss-text)]"
                        }`}
                      >
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {sig.status.toUpperCase() === "BLOCKED"
                            ? "Guardrail Blocked Execution"
                            : softOnlyReasons
                              ? "Soft Guardrail Warnings (Non-Blocking)"
                              : "Unfiltered Control — Failed Guardrail Checks"}
                        </span>
                      </div>
                      <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--text-body)]">
                        {reasons.map((r, i) => (
                          <li key={i} className="flex flex-wrap gap-1.5">
                            {r.check_id && (
                              <code
                                className={`font-mono text-[10px] font-semibold ${
                                  r.hard === false
                                    ? "text-[var(--warn-text)]"
                                    : "text-[var(--loss-text)]"
                                }`}
                              >
                                [{r.check_id}]
                              </code>
                            )}
                            <span>{r.message}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Footer Action Bar: Step-through replay + CoinGecko Citation + Devnet Explorer + Verify + Send to Trade */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Decision Step-Through Replay trigger */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void openDecisionInspector(sig.agent_slug, sig);
                        }}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      >
                        <Play className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                        <span>Inspect replay</span>
                      </button>

                      {/* CoinGecko Citation Chip */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCitationState({ signal: sig });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--accent-border)] bg-[var(--accent-bg)] px-2.5 py-1 font-mono text-[11px] text-[var(--accent)] transition-colors hover:brightness-110"
                      >
                        <Database className="h-3 w-3 shrink-0" />
                        <span>
                          CoinGecko JSON · {sourcesCount}{" "}
                          {sourcesCount === 1 ? "source" : "sources"} ·{" "}
                          {formatShortDate(sig.opened_at)} UTC
                        </span>
                      </button>

                      {/* Solana Explorer Devnet + Verify View */}
                      {sig.solana_tx_sig ? (
                        <>
                          <a
                            href={buildSolanaDevnetTxUrl(sig.solana_tx_sig)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            <span>Solana Explorer (Devnet)</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setProofSignal(sig);
                            }}
                            className="pt-btn-ghost px-2.5 py-1 font-mono text-[11px]"
                          >
                            Verify proof
                          </button>
                        </>
                      ) : sig.proof_hash ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setProofSignal(sig);
                          }}
                          className="pt-btn-ghost px-2.5 py-1 font-mono text-[11px]"
                        >
                          Verify hash ({sig.proof_hash.slice(0, 8)}…)
                        </button>
                      ) : null}
                    </div>

                    {/* Send to Trade -> STRICTLY for OPEN + guardrail_passed === true */}
                    {canTrade ? (
                      <button
                        type="button"
                        disabled={isSending}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSendToTrade(sig);
                        }}
                        className="pt-btn-primary px-3.5 py-1.5 text-xs"
                      >
                        <span>
                          {isSending ? "Opening Trade…" : "Send to Trade"}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                        {sig.status.toUpperCase() === "BLOCKED"
                          ? "Blocked — not executable"
                          : isUnguardedViolation
                            ? "Guardrail failed — locked"
                            : "Closed / inactive"}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Required CoinGecko / GeckoTerminal Attribution Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4 text-xs text-[var(--text-muted)]">
        <p className="max-w-3xl">
          All Arena P&amp;L is simulated on 1-minute candles with maker 0.02% /
          taker 0.05% fees, live funding, and worst-case same-candle ordering.{" "}
          {SOLANA_SPOT_CANDLE_CAVEAT} Solana Devnet / Pacifica Testnet only.
        </p>
        <AttributionBar items={attributions} />
      </footer>

      {/* Agent Detail Drawer (30d Backtest vs Live Forward + Signal History) */}
      <ArenaAgentDrawer
        open={drawerOpen}
        loading={drawerLoading}
        error={drawerError}
        detail={agentDetail}
        activeMode={mode}
        onClose={() => setDrawerOpen(false)}
        onInspectCitation={(sig, label) =>
          setCitationState({ signal: sig, metricLabel: label })
        }
        onInspectProof={(sig) => setProofSignal(sig)}
        onInspectReplay={(slug, sig) => void openDecisionInspector(slug, sig)}
        onSendToTrade={(sig) => void handleSendToTrade(sig)}
      />

      {/* Decision Step-Through Inspector (4-step chronological replay drawer) */}
      <ArenaDecisionInspector
        open={inspectorOpen}
        mode={mode}
        loading={inspectorLoading}
        error={inspectorError}
        signals={inspectorSignals}
        currentIndex={inspectorIndex}
        onIndexChange={setInspectorIndex}
        onClose={() => setInspectorOpen(false)}
        onInspectProof={(sig) => setProofSignal(sig)}
        onSendToTrade={(sig) => void handleSendToTrade(sig)}
      />

      {/* CoinGecko Source Citation Modal (stacked above drawers) */}
      <ArenaCitationModal
        signal={citationState?.signal ?? null}
        focusedMetricLabel={citationState?.metricLabel}
        onClose={() => setCitationState(null)}
      />

      {/* Solana Devnet Proof Modal (stacked above drawers) */}
      <ArenaProofModal
        signal={proofSignal}
        onClose={() => setProofSignal(null)}
      />
    </div>
  );
}
