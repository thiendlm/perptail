"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  Info,
  Play,
  ShieldAlert,
} from "lucide-react";
import type {
  ArenaLeaderboardRow,
  ArenaSignalItem,
} from "@/lib/types";
import {
  DEFAULT_LEADERBOARD_SORT,
  SMALL_SAMPLE_THRESHOLD,
  buildSolanaDevnetTxUrl,
  canSendSignalToTrade,
  formatMarkoutR,
  formatSignedPctPoints,
  getMarkoutTone,
  isAiFallbackSignal,
  isSmallSample,
  isSolanaSpotCandleSignal,
  nextLeaderboardSort,
  normalizeGuardrailReasons,
  sortLeaderboard,
  type BlockedCounterfactualDisplay,
  type LeaderboardSortKey,
  type LeaderboardSortState,
} from "@/lib/arena";
import {
  formatPct,
  formatPrice,
  formatR,
  formatUsd,
  formatUtcTime,
} from "@/lib/format";
import { useI18n, type TFunction, type TranslationKey } from "@/lib/i18n";
import { TermTooltip } from "@/components/TermTooltip";
import { PanelTabs } from "@/components/PanelTabs";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AiGateBadge } from "@/components/ArenaHonestyPanels";

const AGENT_STYLE_KEYS: Record<string, TranslationKey> = {
  "confluence-raw": "agent.style.confluence-raw",
  "confluence-guarded": "agent.style.confluence-guarded",
  "limit-pullback-raw": "agent.style.limit-pullback-raw",
  "limit-pullback-regime": "agent.style.limit-pullback-regime",
  "funding-longtail": "agent.style.funding-longtail",
};

/** Translates known agent strategy subtitle lines into the active UI language. */
export function translateAgentStyle(
  slug: string,
  fallback: string,
  t: TFunction
): string {
  const key = AGENT_STYLE_KEYS[slug];
  return key ? t(key) : fallback;
}

/* ───────────────────────── Shared bits ───────────────────────── */

function toneClass(value: number | null | undefined): string {
  if (value === null || value === undefined) return "text-[var(--text-muted)]";
  return value >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]";
}

function markoutClass(value: number | null | undefined): string {
  const tone = getMarkoutTone(value);
  if (tone === "positive") return "text-[var(--profit-text)]";
  if (tone === "negative") return "text-[var(--loss-text)]";
  if (tone === "neutral") return "text-[var(--text-secondary)]";
  return "text-[var(--text-muted)]";
}

function GuardrailTag({ on }: { on: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 font-mono text-xs font-medium ${
        on
          ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
          : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
      }`}
    >
      {on ? t("ch.on") : t("ch.off")}
    </span>
  );
}

/* ───────────────────────── Leaderboard ───────────────────────── */

interface LeaderboardTableProps {
  rows: ArenaLeaderboardRow[];
  loading: boolean;
  onOpenAgent: (slug: string) => void;
  sort?: LeaderboardSortState;
  onSortChange?: (next: LeaderboardSortState) => void;
}

/** Compact ranked leaderboard: sortable headers, #1 highlight, equity and net R stand out. */
export function LeaderboardTable({
  rows,
  loading,
  onOpenAgent,
  sort,
  onSortChange,
}: LeaderboardTableProps) {
  const { t } = useI18n();
  const [localSort, setLocalSort] = useState<LeaderboardSortState>(DEFAULT_LEADERBOARD_SORT);
  const activeSort = sort ?? localSort;

  const handleSort = (key: LeaderboardSortKey) => {
    const next = nextLeaderboardSort(activeSort, key);
    if (onSortChange) onSortChange(next);
    else setLocalSort(next);
  };

  const rankedRows = useMemo(
    () => sortLeaderboard(rows, activeSort),
    [rows, activeSort]
  );

  const th =
    "px-1.5 py-2.5 text-right align-bottom text-xs leading-tight font-medium text-[var(--text-secondary)]";

  const renderSortHeader = (
    colKey: LeaderboardSortKey,
    label: string,
    extra?: React.ReactNode,
    className = th
  ) => {
    const isActive = activeSort.key === colKey;
    const ariaSort = isActive
      ? activeSort.direction === "asc"
        ? "ascending"
        : "descending"
      : "none";
    const dirLabel =
      activeSort.direction === "asc" ? t("th.sortedAsc") : t("th.sortedDesc");

    return (
      <th scope="col" aria-sort={ariaSort} className={className}>
        <div className="inline-flex items-center justify-end gap-0.5">
          <button
            type="button"
            onClick={() => handleSort(colKey)}
            aria-label={
              isActive
                ? `${t("th.sortBy", { col: label })} (${dirLabel})`
                : t("th.sortBy", { col: label })
            }
            className={`inline-flex items-center justify-end gap-0.5 rounded-[2px] py-0.5 text-right transition-colors hover:text-[var(--accent)] ${
              isActive
                ? "font-semibold text-[var(--accent)]"
                : "text-[var(--text-secondary)] hover:underline hover:underline-offset-4"
            }`}
          >
            <span>{label}</span>
            {isActive &&
              (activeSort.direction === "asc" ? (
                <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ))}
          </button>
          {extra}
        </div>
      </th>
    );
  };

  return (
    <div>
      {/* Mobile stacked leaderboard (390px: Net R + n prominently visible beside Equity, zero clipped columns) */}
      <div className="sm:hidden">
        {loading ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
            {t("c.loading")}
          </div>
        ) : rankedRows.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
            {t("p.noAgents")}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)]">
            {rankedRows.map((row, idx) => {
              const rank = idx + 1;
              const isTop = rank === 1;
              const small = isSmallSample(row.trades_count, row.small_sample);
              const subtitle = translateAgentStyle(row.slug, row.style, t);
              const gBlocked = row.blocked_count;
              const aiBlocked = row.ai_rejected_count ?? 0;
              const totalBlocked = gBlocked + aiBlocked;
              return (
                <li key={row.slug} className={isTop ? "bg-[var(--accent-bg)]" : ""}>
                  <button
                    type="button"
                    onClick={() => onOpenAgent(row.slug)}
                    aria-label={`#${rank} ${row.name}: ${t("p.rowHint")}`}
                    className="w-full px-3.5 py-3 text-left hover:bg-[var(--bg-surface-2)]"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`w-5 shrink-0 font-mono text-xs tabular-nums ${
                            isTop ? "font-semibold text-[var(--accent)]" : "text-[var(--text-muted)]"
                          }`}
                        >
                          #{rank}
                        </span>
                        <AgentAvatar slug={row.slug} name={row.name} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                              {row.name}
                            </span>
                            <GuardrailTag on={row.guardrail_enabled} />
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                            {subtitle}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className={`text-[15px] font-semibold leading-tight ${toneClass(row.net_r)}`}>
                          {formatR(row.net_r, 2)}
                        </div>
                        <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-[var(--text-muted)]">
                          <span>n={row.trades_count}</span>
                          {small && (
                            <span className="rounded-[2px] bg-[var(--warn-bg)] px-1 py-0.5 text-[10px] font-medium leading-none text-[var(--warn-text)]">
                              {t("th.sampleChip")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                          {formatUsd(row.equity_usd)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-7 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      <span>
                        {t("th.winShort")} {formatPct(row.win_rate_net, 0)}
                      </span>
                      <span>
                        {t("th.maxDD")} {row.max_drawdown_r !== null ? `${row.max_drawdown_r.toFixed(1)}R` : "—"}
                      </span>
                      <span className={markoutClass(row.avg_markout_4h_r)}>
                        4h {formatMarkoutR(row.avg_markout_4h_r, 2)}
                      </span>
                      <span
                        title={t("th.blockedSplitTip", { g: gBlocked, a: aiBlocked })}
                        className="text-[var(--warn-text)]"
                      >
                        {t("th.blocked")} {totalBlocked}
                        {totalBlocked > 0 && (
                          <span className="ml-1 text-[10px] text-[var(--text-muted)]">
                            ({t("th.blockedSplit", { g: gBlocked, a: aiBlocked })})
                          </span>
                        )}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Desktop / tablet table */}
      <div className="pt-scroll hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[660px] border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-b border-[var(--border-subtle)]">
              <th scope="col" className="w-8 py-2.5 pl-3 pr-1 align-bottom text-xs font-medium text-[var(--text-secondary)]">
                #
              </th>
              <th scope="col" className="px-1.5 py-2.5 align-bottom text-xs font-medium text-[var(--text-secondary)]">
                {t("th.agent")}
              </th>
              {renderSortHeader("net_r", t("th.netR"))}
              {renderSortHeader("equity_usd", t("th.equity"))}
              {renderSortHeader("win_rate_net", t("th.win"))}
              {renderSortHeader("max_drawdown_r", t("th.maxDD"))}
              {renderSortHeader("avg_markout_1h_r", t("th.mk1"), <TermTooltip term="markout" />)}
              {renderSortHeader("avg_markout_4h_r", t("th.mk4"))}
              {renderSortHeader("blocked_count", t("th.blocked"), undefined, `${th} pr-3`)}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                  {t("c.loading")}
                </td>
              </tr>
            ) : rankedRows.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                  {t("p.noAgents")}
                </td>
              </tr>
            ) : (
              rankedRows.map((row, idx) => {
                const rank = idx + 1;
                const isTop = rank === 1;
                const small = isSmallSample(row.trades_count, row.small_sample);
                const subtitle = translateAgentStyle(row.slug, row.style, t);
                const gBlocked = row.blocked_count;
                const aiBlocked = row.ai_rejected_count ?? 0;
                const totalBlocked = gBlocked + aiBlocked;
                return (
                  <tr
                    key={row.slug}
                    onClick={() => onOpenAgent(row.slug)}
                    className={`group cursor-pointer border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-surface-2)] focus-within:bg-[var(--bg-surface-2)] ${
                      isTop ? "bg-[var(--accent-bg)]" : ""
                    }`}
                  >
                    <td className="py-2.5 pl-3 pr-1 align-middle font-mono text-xs tabular-nums">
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
                    <td className="px-1.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <AgentAvatar slug={row.slug} name={row.name} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {/* Real button: Tab reaches it, Enter/Space open the dossier (click bubbles to the row) */}
                            <button
                              type="button"
                              aria-label={`#${rank} ${row.name}: ${t("p.rowHint")}`}
                              className="max-w-[165px] truncate text-left text-[13px] font-medium text-[var(--text-primary)] outline-offset-4 group-hover:text-[var(--accent)] focus-visible:text-[var(--accent)]"
                            >
                              {row.name}
                            </button>
                            <GuardrailTag on={row.guardrail_enabled} />
                          </div>
                          <div className={`hidden max-w-[190px] truncate text-xs sm:block ${isTop ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"}`}>
                            {subtitle}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className={`px-1.5 py-2.5 text-right font-mono text-[13px] font-semibold tabular-nums ${toneClass(row.net_r)}`}>
                      {formatR(row.net_r, 2)}
                      <div className={`flex items-center justify-end gap-1 text-xs font-normal ${isTop ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"}`}>
                        <span>n={row.trades_count}</span>
                        {small && (
                          <span
                            title={t("th.sampleTitle", { n: row.trades_count, t: SMALL_SAMPLE_THRESHOLD })}
                            className="rounded-[2px] bg-[var(--warn-bg)] px-1 py-0.5 text-[11px] font-medium leading-none text-[var(--warn-text)]"
                          >
                            {t("th.sampleChip")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-1.5 py-2.5 text-right font-mono text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatUsd(row.equity_usd)}
                      <div className={`text-xs font-normal ${toneClass(row.pnl_pct)}`}>
                        {formatSignedPctPoints(row.pnl_pct, 1)}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatPct(row.tp1_hit_rate, 0)} / {formatPct(row.win_rate_net, 0)}
                    </td>
                    <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {row.max_drawdown_r !== null ? `${row.max_drawdown_r.toFixed(1)}R` : "—"}
                    </td>
                    <td
                      title={row.avg_markout_1h_r == null ? t("g.waiting") : undefined}
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${markoutClass(row.avg_markout_1h_r)}`}
                    >
                      {formatMarkoutR(row.avg_markout_1h_r, 2)}
                    </td>
                    <td
                      title={row.avg_markout_4h_r == null ? t("g.waiting") : undefined}
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${markoutClass(row.avg_markout_4h_r)}`}
                    >
                      {formatMarkoutR(row.avg_markout_4h_r, 2)}
                    </td>
                    <td
                      title={t("th.blockedSplitTip", { g: gBlocked, a: aiBlocked })}
                      className="whitespace-nowrap px-1.5 py-2.5 pr-3 text-right font-mono tabular-nums text-[var(--warn-text)]"
                    >
                      <div className="font-semibold">{totalBlocked}</div>
                      {totalBlocked > 0 && (
                        <div className="text-[10px] font-normal text-[var(--text-muted)]">
                          {t("th.blockedSplit", { g: gBlocked, a: aiBlocked })}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5 text-xs text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <ChevronRight className="h-3.5 w-3.5" />
          {t("p.rowHint")}
        </span>
        <span className="inline-flex flex-wrap items-center gap-3">
          <TermTooltip term="r" label={t("g.helpR")} />
          <TermTooltip term="adverse_selection" label={t("g.helpAdverse")} />
        </span>
      </div>
      <div className="flex items-start gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5 text-xs text-[var(--text-muted)]">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{t("a.spotCaveat")}</span>
      </div>
    </div>
  );
}

/* ───────────────────────── Guardrail impact ───────────────────────── */

export function ImpactPanel({
  display,
  loading,
  rows = [],
  aiRejectedCount,
  totalCounterfactualR,
  totalCounterfactualN,
}: {
  display: BlockedCounterfactualDisplay;
  loading: boolean;
  rows?: ArenaLeaderboardRow[];
  aiRejectedCount?: number;
  totalCounterfactualR?: number | null;
  totalCounterfactualN?: number | null;
}) {
  const { t } = useI18n();
  const aiCount =
    aiRejectedCount ?? rows.reduce((acc, r) => acc + (r.ai_rejected_count ?? 0), 0);
  const totalBlocked = display.blockedCount + aiCount;
  const cfR = totalCounterfactualR !== undefined ? totalCounterfactualR : display.counterfactualR;
  const cfN = totalCounterfactualN !== undefined ? totalCounterfactualN : display.counterfactualN;
  const cfLabel = cfR !== null && cfR !== undefined ? formatR(cfR, 2) : null;
  const tone =
    cfR !== null && cfR !== undefined
      ? cfR < 0
        ? "text-[var(--profit-text)]"
        : cfR > 0
          ? "text-[var(--warn-text)]"
          : "text-[var(--text-secondary)]"
      : "text-[var(--text-secondary)]";
  return (
    <div className="space-y-3 px-4 py-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-[28px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
          {loading ? "…" : totalBlocked}
        </span>
        <span className="text-sm text-[var(--text-secondary)]">
          {t("im.blocked")}
        </span>
        {!loading && totalBlocked > 0 && (
          <span className="font-mono text-xs text-[var(--text-muted)]">
            ({t("th.blockedSplitTip", { g: display.blockedCount, a: aiCount })})
          </span>
        )}
        {!loading && cfLabel && (
          <span className={`font-mono text-sm font-semibold tabular-nums ${tone}`}>
            {t("im.cf", { r: cfLabel })}
            {cfN ? ` (n=${cfN})` : ""}
            {cfR !== null && cfR !== undefined && cfR < 0 ? ` · ${t("im.avoided")}` : ""}
          </span>
        )}
      </div>
      <p className="max-w-prose text-[13px] leading-relaxed text-[var(--text-body)]">
        {loading
          ? t("im.evaluating")
          : totalBlocked === 0
            ? t("im.noneBlocked")
            : cfLabel
              ? t("im.blockedSettled", {
                  n: totalBlocked,
                  r: `${cfLabel}${cfN ? ` (n=${cfN})` : ""}`,
                })
              : t("im.blockedUnknown", { n: totalBlocked })}
      </p>
      {!loading && display.riskAtStakePct !== null && (
        <p title={display.riskAtStakeBasis ?? undefined} className="text-xs text-[var(--text-muted)]">
          {t("im.risk", { pct: display.riskAtStakePct.toFixed(1) })}
        </p>
      )}
      {rows.length > 0 && (
        <div className="pt-scroll overflow-x-auto pt-2">
          <table className="w-full min-w-[460px] text-left text-[13px]">
            <caption className="pb-1.5 text-left text-xs font-medium text-[var(--text-muted)]">
              {t("im.byAgent")}
            </caption>
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
                <th className="w-9 py-1.5 pr-1 font-medium">#</th>
                <th className="py-1.5 pr-2 font-medium">{t("th.agent")}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t("th.blocked")}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t("cf.blockerGuardrail")}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t("im.aiRejected")}</th>
                <th className="py-1.5 pl-2 text-right font-medium">{t("f.hold")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => {
                const aiRow = row.ai_rejected_count ?? 0;
                const rowTotal = row.blocked_count + aiRow;
                return (
                  <tr key={row.slug} className={`border-b border-[var(--border-subtle)] last:border-b-0 ${idx === 0 ? "bg-[var(--accent-bg)]" : ""}`}>
                    <td className={`py-2 pr-1 font-mono text-xs tabular-nums ${idx === 0 ? "font-semibold text-[var(--accent)]" : "text-[var(--text-muted)]"}`}>
                      #{idx + 1}
                    </td>
                    <td className="py-2 pr-2">
                      <span className="inline-flex items-center gap-2">
                        <AgentAvatar slug={row.slug} name={row.name} size={20} />
                        <span className="text-[var(--text-primary)]">{row.name}</span>
                        <GuardrailTag on={row.guardrail_enabled} />
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums text-[var(--warn-text)]">{rowTotal}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">{row.blocked_count}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">{aiRow}</td>
                    <td className="py-2 pl-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">{row.hold_count ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Decision list ───────────────────────── */

function statusBadge(sig: ArenaSignalItem, t: TFunction): { label: string; className: string } {
  const status = sig.status.toUpperCase();
  const good = "bg-[var(--profit-bg)] text-[var(--profit-text)]";
  const bad = "bg-[var(--loss-bg)] text-[var(--loss-text)]";
  const neutral = "bg-[var(--bg-surface-3)] text-[var(--text-secondary)]";
  if (status === "BLOCKED") return { label: t("s.blocked"), className: bad };
  if (status === "OPEN") {
    return sig.guardrail_passed
      ? { label: t("s.opened"), className: good }
      : { label: t("s.wouldBlock"), className: bad };
  }
  if (status.startsWith("CLOSED")) {
    const r = sig.realized_r;
    return {
      label:
        r !== null && r !== undefined
          ? t("s.closed", { r: formatR(r, 2) })
          : status.replace("_", " "),
      className: (r ?? 0) >= 0 ? good : bad,
    };
  }
  if (status === "EXPIRED") return { label: t("s.expired"), className: neutral };
  return { label: t("s.hold"), className: neutral };
}

function matchesStatus(sig: ArenaSignalItem, key: string): boolean {
  const s = sig.status.toUpperCase();
  if (key === "") return true;
  if (key === "CLOSED") return s.startsWith("CLOSED");
  return s === key;
}

export interface DecisionListHandlers {
  onInspect: (sig: ArenaSignalItem) => void;
  onCitation: (sig: ArenaSignalItem, metricLabel?: string) => void;
  onProof: (sig: ArenaSignalItem) => void;
  onSend: (sig: ArenaSignalItem) => void;
  sendingId: number | string | null;
}

/** Rows shown on phones before "Show more": no scroll area inside the page scroll. */
const MOBILE_ROW_CAP = 10;

/** True from the lg breakpoint (1024px) up. Starts true so the server render matches desktop. */
function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return desktop;
}

interface DecisionListProps extends DecisionListHandlers {
  signals: ArenaSignalItem[];
  loading: boolean;
  agents: ArenaLeaderboardRow[];
  idPrefix: string;
  autoRefreshNote?: boolean;
  /**
   * `fill`: on desktop the list fills the height its parent gives it and scrolls inside
   * (parent must be `relative` with a height set by a sibling). Otherwise `maxHeightClass` applies.
   */
  fill?: boolean;
  maxHeightClass?: string;
}

/** Compact decision tape: one two-line row per decision, details open on click. */
export function DecisionList({
  signals,
  loading,
  agents,
  idPrefix,
  autoRefreshNote,
  fill = false,
  maxHeightClass = "max-h-[560px]",
  ...handlers
}: DecisionListProps) {
  const { t } = useI18n();
  const desktop = useIsDesktop();
  const [showAllMobile, setShowAllMobile] = useState(false);
  const [atBottom, setAtBottom] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [statusKey, setStatusKey] = useState("");
  const [agentSlug, setAgentSlug] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const byAgent = useMemo(
    () => signals.filter((s) => !agentSlug || s.agent_slug === agentSlug),
    [signals, agentSlug]
  );
  const count = (key: string) => byAgent.filter((s) => matchesStatus(s, key)).length;
  const filtered = byAgent.filter((s) => matchesStatus(s, statusKey));
  const capped = !desktop && !showAllMobile && filtered.length > MOBILE_ROW_CAP;
  const visible = capped ? filtered.slice(0, MOBILE_ROW_CAP) : filtered;
  const scrollable = desktop; // phones: the page scrolls, never a nested scroll area
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) setAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 8);
  };

  const tabs = [
    { key: "", label: t("f.all"), count: count("") },
    { key: "OPEN", label: t("f.open"), count: count("OPEN") },
    { key: "BLOCKED", label: t("f.blocked"), count: count("BLOCKED") },
    { key: "CLOSED", label: t("f.closed"), count: count("CLOSED") },
    { key: "HOLD", label: t("f.hold"), count: count("HOLD") },
  ];

  return (
    <div className={fill ? "flex flex-col lg:absolute lg:inset-0" : undefined}>
      <PanelTabs
        idPrefix={idPrefix}
        ariaLabel={t("p.decisions")}
        tabs={tabs}
        active={statusKey}
        onChange={setStatusKey}
        wrap
      />
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
        <select
          aria-label={t("f.filterAgent")}
          value={agentSlug}
          onChange={(e) => setAgentSlug(e.target.value)}
          className="pt-input w-full max-w-[220px] py-1 text-xs"
        >
          <option value="">{t("f.allAgents")}</option>
          {agents.map((row, idx) => (
            <option key={row.slug} value={row.slug}>
              #{idx + 1} · {row.name}
            </option>
          ))}
        </select>
        <span className="font-mono text-xs text-[var(--text-muted)]">{filtered.length}/{signals.length}</span>
      </div>
      <div className={`relative ${fill ? "lg:min-h-0 lg:flex-1" : ""}`}>
      <div
        id={`${idPrefix}-panel`}
        role="tabpanel"
        ref={scrollRef}
        onScroll={onScroll}
        tabIndex={scrollable ? 0 : undefined}
        aria-label={scrollable ? t("p.decisions") : undefined}
        className={
          scrollable
            ? `pt-scroll overflow-y-auto ${fill ? "h-full" : maxHeightClass}`
            : ""
        }
      >
        {loading ? (
          <p className="p-6 text-center text-xs text-[var(--text-muted)]">{t("f.loading")}</p>
        ) : visible.length === 0 ? (
          <p className="p-6 text-center text-xs text-[var(--text-muted)]">{t("f.empty")}</p>
        ) : (
          <ul>
            {visible.map((sig) => (
              <DecisionRow
                key={sig.id}
                sig={sig}
                expanded={expandedId === String(sig.id)}
                onToggle={() =>
                  setExpandedId((cur) => (cur === String(sig.id) ? null : String(sig.id)))
                }
                {...handlers}
              />
            ))}
          </ul>
        )}
      </div>
      {/* Soft fade tells the reader there is more below; it disappears at the end of the list */}
      {scrollable && filtered.length > 4 && !atBottom && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[var(--bg-surface)] to-transparent"
        />
      )}
      </div>
      {!desktop && filtered.length > MOBILE_ROW_CAP && (
        <button
          type="button"
          onClick={() => setShowAllMobile((v) => !v)}
          className="w-full border-t border-[var(--border-subtle)] px-4 py-3 text-center text-xs font-medium text-[var(--accent)] hover:bg-[var(--bg-surface-2)]"
        >
          {showAllMobile
            ? t("f.showFewer")
            : t("f.showMore", { n: filtered.length - MOBILE_ROW_CAP })}
        </button>
      )}
      {autoRefreshNote && (
        <p className="border-t border-[var(--border-subtle)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          {t("f.auto")}
        </p>
      )}
    </div>
  );
}

function DecisionRow({
  sig,
  expanded,
  onToggle,
  onInspect,
  onCitation,
  onProof,
  onSend,
  sendingId,
}: { sig: ArenaSignalItem; expanded: boolean; onToggle: () => void } & DecisionListHandlers) {
  const { t } = useI18n();
  const badge = statusBadge(sig, t);
  const status = sig.status.toUpperCase();
  const isBlocked = status === "BLOCKED";
  const reasons = normalizeGuardrailReasons(sig.guardrail_reasons);
  const canTrade = canSendSignalToTrade(sig);
  const sources = sig.coingecko_sources?.length ?? 0;
  const isSending = sendingId === sig.id;
  const unfilteredViolation = status === "OPEN" && sig.guardrail_passed === false;
  const cfR = sig.counterfactual?.net_r ?? null;
  const hardReasons = reasons.filter((r) => r.hard !== false);
  const softOnly = sig.guardrail_passed !== false && hardReasons.length === 0 && reasons.length > 0;

  // The one number on the right of the row: what happened, in R.
  let rightValue: string;
  let rightClass: string;
  if (isBlocked) {
    rightValue = cfR !== null ? formatR(cfR, 2) : "—";
    rightClass = cfR === null ? "text-[var(--text-muted)]" : cfR < 0 ? "text-[var(--profit-text)]" : "text-[var(--warn-text)]";
  } else if (sig.realized_r !== null && sig.realized_r !== undefined) {
    rightValue = formatR(sig.realized_r, 2);
    rightClass = toneClass(sig.realized_r);
  } else {
    rightValue = status === "OPEN" ? t("f.openStatus") : "—";
    rightClass = "text-[var(--text-muted)]";
  }

  const cite = (label: string, children: React.ReactNode, cls: string) => (
    <button
      type="button"
      onClick={() => onCitation(sig, label)}
      title={t("f.clickCitation")}
      className={`text-left underline decoration-[var(--border-muted)] decoration-dotted underline-offset-4 hover:text-[var(--accent)] ${cls}`}
    >
      {children}
    </button>
  );

  const actionBtn =
    "inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-strong)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]";

  return (
    <li className={`border-b border-[var(--border-subtle)] last:border-b-0 ${expanded ? "bg-[var(--bg-surface-2)]" : ""}`}>
      <button
        type="button"
        aria-expanded={expanded}
        title={expanded ? t("f.collapse") : t("f.expand")}
        onClick={onToggle}
        className="grid w-full grid-cols-[1fr_auto_16px] items-center gap-x-3 px-4 py-2.5 text-left hover:bg-[var(--bg-surface-2)]"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-[14px] font-semibold text-[var(--text-primary)]">{sig.symbol}</span>
            <span
              className={`font-mono text-xs font-semibold uppercase ${
                sig.side === "long" ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"
              }`}
            >
              {sig.side}
            </span>
            <span className={`rounded-[2px] px-1.5 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
            {isAiFallbackSignal(sig) && <AiGateBadge signal={sig} compact />}
          </span>
          <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">
            {sig.agent_name ?? sig.agent_slug} · <span className="font-mono">{formatUtcTime(sig.opened_at)}</span>
          </span>
        </span>
        <span className={`font-mono text-[14px] font-semibold tabular-nums ${rightClass}`}>{rightValue}</span>
        {expanded ? (
          <ChevronDown className="h-4 w-4 text-[var(--accent)]" />
        ) : (
          <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
        )}
      </button>

      {expanded && (
        <div className="space-y-3 px-4 pb-4 pt-1">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-xs tabular-nums sm:grid-cols-3">
            <div>
              <dt className="text-[11px] text-[var(--text-muted)]">{t("f.entry")}</dt>
              <dd>{cite("Entry Price", formatPrice(sig.entry_price), "font-semibold text-[var(--text-primary)]")}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--text-muted)]">{t("f.stop")}</dt>
              <dd>{cite("Stop Loss", formatPrice(sig.stop_loss), "font-semibold text-[var(--loss-text)]")}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--text-muted)]">{t("f.targets")}</dt>
              <dd>
                {cite(
                  "Take-Profit Targets",
                  sig.targets.length > 0 ? sig.targets.map((x) => formatPrice(x)).join(" / ") : "—",
                  "font-semibold text-[var(--profit-text)]"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--text-muted)]">{t("f.levSize")}</dt>
              <dd>
                {cite(
                  "Leverage & Position Size",
                  `${sig.leverage ? `${sig.leverage}x` : "—"} · ${sig.position_size_usd ? formatUsd(sig.position_size_usd) : "—"}`,
                  "text-[var(--text-body)]"
                )}
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[11px] text-[var(--text-muted)]">
                {isBlocked ? (cfR !== null ? t("f.cf") : t("f.risk")) : t("f.realized")}
              </dt>
              <dd>
                {cite(
                  isBlocked ? (cfR !== null ? "Blocked Counterfactual R" : "Risk at Stake") : "Realized R / PnL",
                  isBlocked
                    ? cfR !== null
                      ? `${formatR(cfR, 2)}${cfR > 0 ? ` (${t("f.wouldHave")})` : ""}`
                      : t("f.exposure", {
                          pct: (sig.estimated_risk_saved_pct ?? (sig.risk_pct ? sig.risk_pct * 100 : 1.0)).toFixed(1),
                        })
                    : sig.realized_r !== null && sig.realized_r !== undefined
                      ? `${formatR(sig.realized_r, 2)}${
                          sig.realized_pnl_usd !== null && sig.realized_pnl_usd !== undefined
                            ? ` (${formatUsd(sig.realized_pnl_usd)})`
                            : ""
                        }`
                      : t("f.mtm"),
                  `font-semibold ${rightClass}`
                )}
              </dd>
            </div>
          </dl>

          {(sig.ai_rationale || isAiFallbackSignal(sig) || sig.ai_decision) && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <AiGateBadge signal={sig} compact />
              </div>
              {sig.ai_rationale && (
                <p className="text-[13px] leading-relaxed text-[var(--text-body)]">
                  {sig.ai_rationale}
                </p>
              )}
            </div>
          )}

          {isSolanaSpotCandleSignal(sig.symbol, sig.coingecko_sources) && (
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Info className="h-3 w-3 shrink-0" />
              {t("f.spot", { sym: sig.symbol })}
            </p>
          )}

          {reasons.length > 0 && (
            <div
              className={`border-l-2 py-1 pl-3 text-xs ${
                softOnly ? "border-[var(--warn)]" : "border-[var(--loss)]"
              }`}
            >
              <div
                className={`flex items-center gap-1.5 font-medium ${
                  softOnly ? "text-[var(--warn-text)]" : "text-[var(--loss-text)]"
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                {isBlocked ? t("f.gBlocked") : softOnly ? t("f.gSoft") : t("f.gUnfiltered")}
              </div>
              <ul className="mt-1 space-y-0.5 text-[var(--text-body)]">
                {reasons.map((r, i) => (
                  <li key={i}>
                    {r.check_id && (
                      <code className={`mr-1.5 font-mono text-[11px] ${r.hard === false ? "text-[var(--warn-text)]" : "text-[var(--loss-text)]"}`}>
                        {r.check_id}
                      </code>
                    )}
                    {r.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="button" onClick={() => onInspect(sig)} className={actionBtn}>
              <Play className="h-3 w-3 text-[var(--accent)]" />
              {t("f.inspect")}
            </button>
            <button type="button" onClick={() => onCitation(sig)} className={`${actionBtn} text-[var(--accent)]`}>
              <Database className="h-3 w-3" />
              {t("f.cgJson", { n: sources })}
            </button>
            {sig.solana_tx_sig ? (
              <>
                <a
                  href={buildSolanaDevnetTxUrl(sig.solana_tx_sig)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={actionBtn}
                >
                  {t("f.explorer")}
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button type="button" onClick={() => onProof(sig)} className={actionBtn}>
                  {t("f.verify")}
                </button>
              </>
            ) : sig.proof_hash ? (
              <button type="button" onClick={() => onProof(sig)} className={actionBtn}>
                {t("f.verifyHash", { h: sig.proof_hash.slice(0, 8) })}
              </button>
            ) : null}
            <span className="ml-auto">
              {canTrade ? (
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => onSend(sig)}
                  className="pt-btn-primary px-3.5 py-1.5 text-xs"
                >
                  {isSending ? t("f.opening") : t("f.send")}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)]">
                  {isBlocked ? t("f.notExec") : unfilteredViolation ? t("f.locked") : t("f.inactive")}
                </span>
              )}
            </span>
          </div>
        </div>
      )}
    </li>
  );
}
