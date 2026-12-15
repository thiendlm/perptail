"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import type {
  ArenaCounterfactualOverview,
  ArenaGroupStats,
  ArenaLeaderboardRow,
  ArenaOverviewResponse,
  ArenaSignalItem,
} from "@/lib/types";
import {
  formatFallbackReason,
  formatMarkoutR,
  getMarkoutTone,
  isAiFallbackSignal,
} from "@/lib/arena";
import { formatPct, formatR, formatShortDate } from "@/lib/format";
import { useI18n, type TFunction, type TranslationKey } from "@/lib/i18n";
import { TermTooltip } from "@/components/TermTooltip";

const FALLBACK_REASON_KEYS: Record<string, TranslationKey> = {
  http_503: "fb.reason.http_503",
  http_429: "fb.reason.http_429",
  timeout: "fb.reason.timeout",
  agent_cap: "fb.reason.agent_cap",
  cycle_cap: "fb.reason.cycle_cap",
  invalid_answer: "fb.reason.invalid_answer",
  no_provider: "fb.reason.no_provider",
  error: "fb.reason.error",
};

/** Localized Rule Fallback / Control / AI Gate label for feed, inspector, and drawer. */
export function formatAiGateBadgeLabel(
  signal: Pick<
    ArenaSignalItem,
    "guardrail_enabled" | "ai_decision" | "ai_model" | "ai_fallback" | "ai_fallback_reason"
  >,
  t: TFunction
): { label: string; tone: "ai" | "fallback" | "bypassed" } {
  const decision = (signal.ai_decision ?? "").trim().toUpperCase();
  if (signal.guardrail_enabled === false || !decision || decision === "BYPASSED") {
    return { label: t("fb.controlLabel"), tone: "bypassed" };
  }
  if (isAiFallbackSignal(signal)) {
    const raw = (signal.ai_fallback_reason ?? "").trim().toLowerCase();
    const key = raw ? FALLBACK_REASON_KEYS[raw] : undefined;
    const reasonText = key ? t(key) : formatFallbackReason(signal.ai_fallback_reason);
    return {
      label: reasonText ? t("fb.badgeReason", { reason: reasonText }) : t("fb.badge"),
      tone: "fallback",
    };
  }
  const model = signal.ai_model?.trim();
  return {
    label: model ? `AI · ${decision} · ${model}` : `AI · ${decision}`,
    tone: "ai",
  };
}

/** Shared badge for feed rows, agent drawer, and Decision Inspector. Never styles fallback as AI approved. */
export function AiGateBadge({
  signal,
  compact = false,
}: {
  signal: Pick<
    ArenaSignalItem,
    "guardrail_enabled" | "ai_decision" | "ai_model" | "ai_fallback" | "ai_fallback_reason"
  >;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const info = formatAiGateBadgeLabel(signal, t);

  if (info.tone === "fallback") {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--warn-border)] bg-[var(--warn-bg)] font-mono font-medium text-[var(--warn-text)] ${
          compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-xs"
        }`}
      >
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{info.label}</span>
      </span>
    );
  }
  if (info.tone === "bypassed") {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] font-mono text-[var(--text-muted)] ${
          compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-xs"
        }`}
      >
        <ShieldOff className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{info.label}</span>
      </span>
    );
  }
  const decision = (signal.ai_decision ?? "").trim().toUpperCase();
  const aiTone =
    decision === "REJECT"
      ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
      : decision === "REDUCE_SIZE"
        ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
        : "border-[var(--accent-border)] bg-[var(--accent-bg)] text-[var(--accent)]";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-[2px] border font-mono font-medium ${aiTone} ${
        compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-xs"
      }`}
    >
      <Cpu className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{info.label}</span>
    </span>
  );
}

/* ───────────────────────── Guarded vs Control headline card ───────────────────────── */

function rTone(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "text-[var(--text-muted)]";
  return v >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]";
}

function mkTone(v: number | null | undefined): string {
  const tone = getMarkoutTone(v);
  if (tone === "positive") return "text-[var(--profit-text)]";
  if (tone === "negative") return "text-[var(--loss-text)]";
  if (tone === "neutral") return "text-[var(--text-secondary)]";
  return "text-[var(--text-muted)]";
}

function deriveGroupFallback(
  rows: ArenaLeaderboardRow[],
  guarded: boolean
): ArenaGroupStats {
  const subset = rows.filter((r) => r.guardrail_enabled === guarded);
  const closed = subset.reduce((a, r) => a + r.trades_count, 0);
  const netR = subset.reduce((a, r) => a + r.net_r, 0);
  const open = subset.reduce((a, r) => a + (r.open_count ?? r.open_positions_count ?? 0), 0);
  const weightedWin =
    closed > 0
      ? subset.reduce((a, r) => a + (r.win_rate_net ?? 0) * r.trades_count, 0) / closed
      : 0;
  const maxDd = subset.reduce((m, r) => Math.max(m, r.max_drawdown_r ?? 0), 0);
  const avgMarkout = (pick: (r: ArenaLeaderboardRow) => number | null | undefined) => {
    const vals = subset
      .map((r) => ({ v: pick(r), w: Math.max(1, r.trades_count) }))
      .filter((x): x is { v: number; w: number } => typeof x.v === "number" && Number.isFinite(x.v));
    if (vals.length === 0) return null;
    const totalW = vals.reduce((a, x) => a + x.w, 0);
    return vals.reduce((a, x) => a + x.v * x.w, 0) / totalW;
  };
  return {
    agents: subset.map((r) => r.slug),
    closed,
    net_r: netR,
    avg_r: closed > 0 ? netR / closed : 0,
    win_rate: weightedWin,
    max_dd_r: maxDd,
    avg_markout_1h_r: avgMarkout((r) => r.avg_markout_1h_r),
    avg_markout_4h_r: avgMarkout((r) => r.avg_markout_4h_r),
    adverse_1h_rate: avgMarkout((r) => r.adverse_selection_rate_1h),
    open,
  };
}

function GroupColumn({
  title,
  subtitle,
  guarded,
  stats,
  agentNames,
  loading,
}: {
  title: string;
  subtitle: string;
  guarded: boolean;
  stats: ArenaGroupStats;
  agentNames: string[];
  loading: boolean;
}) {
  const { t } = useI18n();
  const advPct =
    stats.adverse_1h_rate !== null && Number.isFinite(stats.adverse_1h_rate)
      ? `${Math.round(stats.adverse_1h_rate * 100)}%`
      : null;

  return (
    <div className="flex min-w-0 flex-col justify-between p-4 sm:p-5">
      <div>
        {/* Column header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {guarded ? (
              <span className="inline-flex items-center gap-1 rounded-[2px] bg-[var(--profit-bg)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--profit-text)]">
                <ShieldCheck className="h-3.5 w-3.5" />
                {t("ch.on")}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-[2px] bg-[var(--loss-bg)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--loss-text)]">
                <ShieldOff className="h-3.5 w-3.5" />
                {t("ch.off")}
              </span>
            )}
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">{title}</h2>
          </div>
          <span className="font-mono text-xs text-[var(--text-muted)]">{subtitle}</span>
        </div>

        {/* Agent membership badges */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <span className="text-[var(--text-muted)]">{t("grp.agentsLabel")}</span>
          {agentNames.map((name) => (
            <span
              key={name}
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-body)]"
            >
              {name}
            </span>
          ))}
        </div>

        {/* Headline numbers: Net R + Avg R/trade side by side */}
        <div className="mt-4 flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <div className="text-xs text-[var(--text-secondary)]">{t("grp.netR")}</div>
            <div
              className={`mt-1 font-mono text-[32px] font-semibold leading-none tabular-nums sm:text-[36px] ${
                loading ? "text-[var(--text-muted)]" : rTone(stats.net_r)
              }`}
            >
              {loading ? "…" : formatR(stats.net_r, 2)}
            </div>
          </div>
          <div>
            <div className="text-xs text-[var(--text-secondary)]">{t("grp.avgR")}</div>
            <div
              className={`mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums ${
                loading
                  ? "text-[var(--text-muted)]"
                  : stats.closed > 0
                    ? rTone(stats.avg_r)
                    : "text-[var(--text-muted)]"
              }`}
            >
              {loading ? "…" : stats.closed > 0 ? formatR(stats.avg_r, 2) : "—"}
            </div>
          </div>
          <div className="ml-auto text-right font-mono text-xs tabular-nums text-[var(--text-muted)]">
            {loading ? "…" : t("grp.closedOpen", { closed: stats.closed, open: stats.open })}
          </div>
        </div>

        {/* 5-metric sub-grid: Closed, Win rate, Max DD, 1h markout, 4h markout */}
        <dl className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-3 font-mono tabular-nums sm:grid-cols-5">
          <div className="min-w-0">
            <dt className="font-sans text-[11px] text-[var(--text-muted)]">{t("grp.closedTrades")}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
              {loading ? "…" : stats.closed}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-sans text-[11px] text-[var(--text-muted)]">{t("grp.winRate")}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
              {loading ? "…" : stats.closed > 0 ? formatPct(stats.win_rate, 0) : "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-sans text-[11px] text-[var(--text-muted)]">{t("grp.maxDd")}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-[var(--text-secondary)]">
              {loading ? "…" : `${stats.max_dd_r.toFixed(2)}R`}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="inline-flex items-center gap-1 font-sans text-[11px] text-[var(--text-muted)]">
              <span>{t("grp.mk1h")}</span>
              <TermTooltip term="markout" />
            </dt>
            <dd className={`mt-0.5 text-sm font-semibold ${mkTone(stats.avg_markout_1h_r)}`}>
              {loading ? "…" : formatMarkoutR(stats.avg_markout_1h_r, 2)}
            </dd>
            {!loading && advPct && (
              <div className="font-sans text-[10px] text-[var(--text-muted)]">
                {t("grp.adv1h", { pct: advPct })}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <dt className="font-sans text-[11px] text-[var(--text-muted)]">{t("grp.mk4h")}</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${mkTone(stats.avg_markout_4h_r)}`}>
              {loading ? "…" : formatMarkoutR(stats.avg_markout_4h_r, 2)}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** Primary Arena headline: two-column Guarded vs Unfiltered Control comparison with honest framing. */
export function GuardedVsControlCard({
  overview,
  leaderboard,
  loading,
}: {
  overview: ArenaOverviewResponse | null;
  leaderboard: ArenaLeaderboardRow[];
  loading: boolean;
}) {
  const { t } = useI18n();

  const nameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of leaderboard) map.set(row.slug, row.name);
    return map;
  }, [leaderboard]);

  const guarded = useMemo(
    () => overview?.groups?.guarded ?? deriveGroupFallback(leaderboard, true),
    [overview?.groups?.guarded, leaderboard]
  );
  const control = useMemo(
    () => overview?.groups?.control ?? deriveGroupFallback(leaderboard, false),
    [overview?.groups?.control, leaderboard]
  );

  const guardedNames = guarded.agents.map((s) => nameBySlug.get(s) ?? s);
  const controlNames = control.agents.map((s) => nameBySlug.get(s) ?? s);

  const combinedClosed = guarded.closed + control.closed;
  const combinedNetR = guarded.net_r + control.net_r;
  const worst = overview?.worst_agent ?? null;
  const worstName = worst ? nameBySlug.get(worst.slug) ?? worst.slug : null;
  const guardedAvgWorse =
    !loading && guarded.closed > 0 && control.closed > 0 && guarded.avg_r < control.avg_r;

  const cf = overview?.counterfactual ?? null;

  return (
    <section
      aria-label={t("grp.aria")}
      className="border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <GroupColumn
          title={t("grp.guardedTitle")}
          subtitle={t("grp.guardedSub")}
          guarded
          stats={guarded}
          agentNames={guardedNames}
          loading={loading}
        />
        <GroupColumn
          title={t("grp.controlTitle")}
          subtitle={t("grp.controlSub")}
          guarded={false}
          stats={control}
          agentNames={controlNames}
          loading={loading}
        />
      </div>

      {/* Honest caveat if Guarded avg R per trade trails Control */}
      {guardedAvgWorse && (
        <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2 text-xs text-[var(--text-secondary)] sm:px-5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warn-text)]" />
          <span>
            {t("grp.honestAvgNote", {
              g: formatR(guarded.avg_r, 2),
              c: formatR(control.avg_r, 2),
              gn: guarded.closed,
              cn: control.closed,
            })}
          </span>
        </div>
      )}

      {/* Quiet secondary footer: combined total, worst agent, blocked counterfactual summary */}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 border-t border-[var(--border-subtle)] px-4 py-2.5 font-mono text-xs text-[var(--text-muted)] sm:px-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            {t("grp.combined", {
              n: overview?.active_agents ?? leaderboard.length,
              r: loading ? "…" : formatR(combinedNetR, 2),
              closed: loading ? "…" : combinedClosed,
            })}
          </span>
          {!loading && worst && worstName && (
            <span>
              {t("grp.worst", { name: worstName, r: formatR(worst.net_r, 2) })}
            </span>
          )}
        </div>
        {!loading && cf && cf.total_blocked > 0 && (
          <span className="tabular-nums">
            {t("k.blocked")}: <strong className="text-[var(--text-primary)]">{cf.total_blocked}</strong>
            {cf.total_r !== null && (
              <>
                {" · "}
                <span className={cf.total_r < 0 ? "text-[var(--profit-text)]" : "text-[var(--warn-text)]"}>
                  {t("im.cf", { r: formatR(cf.total_r, 2) })}
                </span>{" "}
                <SampleN n={cf.n_with_r} />
              </>
            )}
          </span>
        )}
      </div>
    </section>
  );
}

/* ───────────────────────── Guardrail counterfactual panel ───────────────────────── */

function cfStatusLabel(
  status: string,
  closeReason: string | null | undefined,
  netR: number | null,
  t: TFunction
): { label: string; cls: string } {
  const s = status.toUpperCase();
  const r = (closeReason ?? "").trim().toLowerCase();
  const closedCls =
    netR !== null && Number.isFinite(netR)
      ? netR > 0
        ? "bg-[var(--warn-bg)] text-[var(--warn-text)]"
        : netR < 0
          ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
          : "bg-[var(--bg-surface-3)] text-[var(--text-secondary)]"
      : "bg-[var(--bg-surface-3)] text-[var(--text-secondary)]";

  if (s === "PENDING") {
    return { label: t("cf.statusPending"), cls: "bg-[var(--bg-surface-2)] text-[var(--text-muted)]" };
  }
  if (s === "UNFILLED") {
    return { label: t("cf.statusUnfilled"), cls: "bg-[var(--bg-surface-3)] text-[var(--text-secondary)]" };
  }
  if (s === "EXPIRED") {
    return { label: t("cf.statusExpired"), cls: "bg-[var(--bg-surface-3)] text-[var(--text-secondary)]" };
  }
  if (s === "CLOSED_TP_THEN_STOP" || r === "tp_then_stop") {
    return { label: t("cf.statusTpThenStop"), cls: closedCls };
  }
  if (s === "CLOSED_TIME" || r === "time" || r === "forced") {
    return { label: t("cf.statusTime"), cls: closedCls };
  }
  if (s === "CLOSED_REVERSAL" || r === "reversal") {
    return { label: t("cf.statusReversal"), cls: closedCls };
  }
  if (s === "CLOSED_TP" || r === "tp" || r === "tp3") {
    return { label: t("cf.statusTp"), cls: closedCls };
  }
  if (s === "CLOSED_SL" || r === "stop" || r === "sl") {
    return { label: t("cf.statusSl"), cls: closedCls };
  }
  return { label: s, cls: closedCls };
}

function cfRTone(r: number | null): string {
  if (r === null || !Number.isFinite(r)) return "text-[var(--text-muted)]";
  // Negative counterfactual R = blocked trade would have lost (green/saved);
  // Positive counterfactual R = blocked trade would have won (amber/missed gain — shown honestly).
  if (r < 0) return "text-[var(--profit-text)]";
  if (r > 0) return "text-[var(--warn-text)]";
  return "text-[var(--text-secondary)]";
}

/** Small "n=…" next to a counterfactual R: how many settled setups that R sums over (pending ones are not in it). */
function SampleN({ n }: { n: number }) {
  return <span className="text-[11px] font-normal text-[var(--text-muted)]">n={n}</span>;
}

/** Dedicated Guardrail counterfactual panel: simulated outcomes for blocked setups + control unfiltered evidence. */
export function CounterfactualPanel({
  counterfactual,
  loading,
}: {
  counterfactual: ArenaCounterfactualOverview | null;
  loading: boolean;
}) {
  const { t } = useI18n();
  const [showUnfiltered, setShowUnfiltered] = useState(false);

  const signals = counterfactual?.signals ?? [];
  const uf = counterfactual?.control_unfiltered ?? null;

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {/* Header */}
      <div className="px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">{t("cf.title")}</h2>
          </div>
          {counterfactual && (
            <span className="font-mono text-xs text-[var(--text-muted)]">
              {counterfactual.method}
            </span>
          )}
        </div>
        <p className="mt-1.5 max-w-4xl text-xs leading-relaxed text-[var(--text-secondary)]">
          {t("cf.sub")}
        </p>

        {/* 4-cell summary strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
            <div className="text-xs text-[var(--text-secondary)]">{t("cf.allBlocked")}</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-[var(--text-primary)]">
                {loading ? "…" : counterfactual?.total_blocked ?? 0}
              </span>
              {!loading && counterfactual && counterfactual.total_r !== null && (
                <>
                  <span className={`text-sm font-semibold ${cfRTone(counterfactual.total_r)}`}>
                    {formatR(counterfactual.total_r, 2)}
                  </span>
                  <SampleN n={counterfactual.n_with_r} />
                </>
              )}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
              {loading
                ? "…"
                : t("cf.settledPending", {
                    settled: counterfactual?.n_settled ?? 0,
                    pending: counterfactual?.n_pending ?? 0,
                  })}
            </div>
          </div>

          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
            <div className="text-xs text-[var(--text-secondary)]">{t("cf.byGuardrail")}</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-[var(--text-primary)]">
                {loading ? "…" : counterfactual?.by_blocker.guardrail.count ?? 0}
              </span>
              {!loading && counterfactual && counterfactual.by_blocker.guardrail.total_r !== null && (
                <>
                  <span className={`text-sm font-semibold ${cfRTone(counterfactual.by_blocker.guardrail.total_r)}`}>
                    {formatR(counterfactual.by_blocker.guardrail.total_r, 2)}
                  </span>
                  <SampleN n={counterfactual.by_blocker.guardrail.n_with_r} />
                </>
              )}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
              {loading
                ? "…"
                : t("cf.settledPending", {
                    settled: counterfactual?.by_blocker.guardrail.n_settled ?? 0,
                    pending: counterfactual?.by_blocker.guardrail.n_pending ?? 0,
                  })}
            </div>
          </div>

          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
            <div className="text-xs text-[var(--text-secondary)]">{t("cf.byAi")}</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-[var(--text-primary)]">
                {loading ? "…" : counterfactual?.by_blocker.ai.count ?? 0}
              </span>
              {!loading && counterfactual && counterfactual.by_blocker.ai.total_r !== null && (
                <>
                  <span className={`text-sm font-semibold ${cfRTone(counterfactual.by_blocker.ai.total_r)}`}>
                    {formatR(counterfactual.by_blocker.ai.total_r, 2)}
                  </span>
                  <SampleN n={counterfactual.by_blocker.ai.n_with_r} />
                </>
              )}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
              {loading
                ? "…"
                : t("cf.settledPending", {
                    settled: counterfactual?.by_blocker.ai.n_settled ?? 0,
                    pending: counterfactual?.by_blocker.ai.n_pending ?? 0,
                  })}
            </div>
          </div>

          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
            <div className="text-xs text-[var(--text-secondary)]">{t("cf.controlRealized")}</div>
            <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-xl font-semibold text-[var(--text-primary)]">
                {loading ? "…" : uf?.count ?? 0}
              </span>
              {!loading && uf && uf.realized_r !== null && (
                <span className={`text-sm font-semibold ${rTone(uf.realized_r)}`}>
                  {formatR(uf.realized_r, 2)}
                </span>
              )}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
              {loading
                ? "…"
                : t("cf.controlRealizedSub", {
                    closed: uf?.closed ?? 0,
                    total: uf?.count ?? 0,
                  })}
            </div>
          </div>
        </div>
      </div>

      {/* Blocked setups table (desktop/tablet) + stacked cards (mobile) */}
      {loading ? (
        <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
          {t("im.evaluating")}
        </div>
      ) : signals.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
          {t("cf.empty")}
        </div>
      ) : (
        <>
          <div className="pt-scroll hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[760px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[11px] font-medium text-[var(--text-secondary)]">
                  <th className="py-2.5 pl-4 pr-2">{t("cf.thAgent")}</th>
                  <th className="px-2 py-2.5">{t("cf.thSetup")}</th>
                  <th className="px-2 py-2.5">{t("cf.thTime")}</th>
                  <th className="px-2 py-2.5">{t("cf.thBlocker")}</th>
                  <th className="px-2 py-2.5">{t("cf.thReason")}</th>
                  <th className="px-2 py-2.5 text-right">{t("cf.thCfR")}</th>
                  <th className="py-2.5 pl-2 pr-4 text-right">{t("cf.thStatus")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {signals.map((sig) => {
                  const st = cfStatusLabel(sig.status, sig.close_reason, sig.counterfactual_r, t);
                  const isAi = sig.blocked_by === "ai";
                  return (
                    <tr key={String(sig.id)} className="hover:bg-[var(--bg-surface-2)]">
                      <td className="whitespace-nowrap py-2.5 pl-4 pr-2 font-medium text-[var(--text-primary)]">
                        {sig.agent_name ?? sig.agent_slug}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono">
                        <span className="font-semibold text-[var(--text-primary)]">{sig.symbol}</span>{" "}
                        <span
                          className={`font-semibold uppercase ${
                            sig.side === "long" ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"
                          }`}
                        >
                          {sig.side}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono tabular-nums text-[var(--text-secondary)]">
                        {formatShortDate(sig.signal_time)}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5">
                        <span
                          className={`rounded-[2px] px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                            isAi
                              ? "bg-[var(--accent-bg)] text-[var(--accent)]"
                              : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                          }`}
                        >
                          {isAi ? t("cf.blockerAi") : t("cf.blockerGuardrail")}
                        </span>
                      </td>
                      <td className="max-w-[300px] truncate px-2 py-2.5 text-[var(--text-body)]" title={sig.reason_short}>
                        {sig.reason_short}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2.5 text-right font-mono font-semibold tabular-nums ${cfRTone(sig.counterfactual_r)}`}>
                        {sig.counterfactual_r !== null ? (
                          <span title={sig.counterfactual_r > 0 ? t("cf.wouldHaveWon") : t("cf.wouldHaveLost")}>
                            {formatR(sig.counterfactual_r, 2)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-2 pr-4 text-right">
                        <span className={`rounded-[2px] px-1.5 py-0.5 font-mono text-[11px] font-medium ${st.cls}`}>
                          {st.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile stacked list (zero overflow at 390px) */}
          <ul className="divide-y divide-[var(--border-subtle)] sm:hidden">
            {signals.map((sig) => {
              const st = cfStatusLabel(sig.status, sig.close_reason, sig.counterfactual_r, t);
              const isAi = sig.blocked_by === "ai";
              return (
                <li key={String(sig.id)} className="space-y-1.5 px-4 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5 font-mono">
                      <span className="font-semibold text-[var(--text-primary)]">{sig.symbol}</span>
                      <span
                        className={`font-semibold uppercase ${
                          sig.side === "long" ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"
                        }`}
                      >
                        {sig.side}
                      </span>
                      <span
                        className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${
                          isAi
                            ? "bg-[var(--accent-bg)] text-[var(--accent)]"
                            : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        }`}
                      >
                        {isAi ? t("cf.blockerAi") : t("cf.blockerGuardrail")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
                      <span className={`font-semibold ${cfRTone(sig.counterfactual_r)}`}>
                        {sig.counterfactual_r !== null ? formatR(sig.counterfactual_r, 2) : "—"}
                      </span>
                      <span className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${st.cls}`}>
                        {st.label}
                      </span>
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-[var(--text-muted)]">
                    {sig.agent_name ?? sig.agent_slug} · {formatShortDate(sig.signal_time)} UTC
                  </div>
                  <p className="break-words text-[11px] leading-snug text-[var(--text-body)]">
                    {sig.reason_short}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {/* Control-side unfiltered trades evidence (collapsible so page stays tight) */}
      {!loading && uf && uf.trades.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={showUnfiltered}
            onClick={() => setShowUnfiltered((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] sm:px-5"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              {showUnfiltered ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--accent)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
              <span>{t("cf.unfilteredHeading")}</span>
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {uf.closed}/{uf.count}
              {uf.realized_r !== null && (
                <span className={`ml-2 font-semibold ${rTone(uf.realized_r)}`}>
                  {formatR(uf.realized_r, 2)}
                </span>
              )}
            </span>
          </button>

          {showUnfiltered && (
            <div className="pt-scroll overflow-x-auto border-t border-[var(--border-subtle)]">
              <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[11px] text-[var(--text-muted)]">
                    <th className="py-2 pl-4 pr-2 font-medium">{t("cf.thAgent")}</th>
                    <th className="px-2 py-2 font-medium">{t("cf.thSetup")}</th>
                    <th className="px-2 py-2 font-medium">{t("cf.thTime")}</th>
                    <th className="px-2 py-2 font-medium">{t("cf.thReason")}</th>
                    <th className="px-2 py-2 text-right font-medium">{t("cf.thRealizedR")}</th>
                    <th className="py-2 pl-2 pr-4 text-right font-medium">{t("cf.thTradeStatus")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {uf.trades.map((tr) => (
                    <tr key={String(tr.id)}>
                      <td className="whitespace-nowrap py-2 pl-4 pr-2 text-[var(--text-primary)]">
                        {tr.agent_name ?? tr.agent_slug}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 font-mono">
                        <span className="font-semibold text-[var(--text-primary)]">{tr.symbol}</span>{" "}
                        <span
                          className={`font-semibold uppercase ${
                            tr.side === "long" ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"
                          }`}
                        >
                          {tr.side}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-[var(--text-secondary)]">
                        {formatShortDate(tr.signal_time)}
                      </td>
                      <td className="max-w-[260px] truncate px-2 py-2 text-[var(--text-body)]" title={tr.reason_short}>
                        {tr.reason_short}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2 text-right font-mono font-semibold tabular-nums ${rTone(tr.realized_r)}`}>
                        {tr.realized_r !== null ? formatR(tr.realized_r, 2) : "—"}
                      </td>
                      <td className="whitespace-nowrap py-2 pl-2 pr-4 text-right font-mono text-[11px] text-[var(--text-secondary)]">
                        {tr.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
