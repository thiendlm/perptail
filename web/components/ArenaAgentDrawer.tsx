"use client";

import { useEffect } from "react";
import {
  X,
  ShieldCheck,
  ShieldOff,
  AlertTriangle,
  Database,
  ExternalLink,
  ArrowRight,
  RefreshCw,
  Play,
} from "lucide-react";
import type {
  ArenaAgentDetailResponse,
  ArenaAgentKpi,
  ArenaMode,
  ArenaSignalItem,
} from "@/lib/types";
import {
  WAITING_FOR_MARKOUT_TOOLTIP,
  buildSolanaDevnetTxUrl,
  canSendSignalToTrade,
  formatAdverseSelectionSummary,
  formatMarkoutR,
  formatSignedPctPoints,
  getMarkoutTone,
  isSmallSample,
  isSolanaSpotCandleSignal,
} from "@/lib/arena";
import {
  formatPct,
  formatPrice,
  formatR,
  formatShortDate,
  formatUsd,
} from "@/lib/format";
import { AgentAvatar } from "@/components/AgentAvatar";
import { TermTooltip } from "@/components/TermTooltip";

interface ArenaAgentDrawerProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  detail: ArenaAgentDetailResponse | null;
  activeMode: ArenaMode;
  onClose: () => void;
  onInspectCitation: (signal: ArenaSignalItem, metricLabel?: string) => void;
  onInspectProof: (signal: ArenaSignalItem) => void;
  onInspectReplay: (agentSlug: string, signal?: ArenaSignalItem | null) => void;
  onSendToTrade: (signal: ArenaSignalItem) => void;
}

function getMarkoutColorClass(value: number | null | undefined): string {
  const tone = getMarkoutTone(value);
  if (tone === "positive") return "text-[var(--profit-text)]";
  if (tone === "negative") return "text-[var(--loss-text)]";
  if (tone === "neutral") return "text-[var(--text-secondary)]";
  return "text-[var(--text-muted)]";
}

function renderKpiValue(
  kpi: ArenaAgentKpi | null | undefined,
  render: (k: ArenaAgentKpi) => string
): string {
  if (!kpi) return "—";
  return render(kpi);
}

/**
 * Slide-over Agent Detail Drawer comparing 30-Day Backtest vs. Live Forward Test
 * KPIs side-by-side and listing the agent's complete signal history.
 */
export function ArenaAgentDrawer({
  open,
  loading,
  error,
  detail,
  activeMode,
  onClose,
  onInspectCitation,
  onInspectProof,
  onInspectReplay,
  onSendToTrade,
}: ArenaAgentDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const agent = detail?.agent;
  const forward =
    detail?.forward ?? detail?.kpis?.forward ?? detail?.comparison?.forward ?? null;
  const backtest =
    detail?.backtest ?? detail?.kpis?.backtest ?? detail?.comparison?.backtest ?? null;
  const signals = detail?.signals ?? [];

  const comparisonRows: Array<{
    label: string;
    backtestVal: string;
    forwardVal: string;
    backtestClass?: string;
    forwardClass?: string;
    backtestTitle?: string;
    forwardTitle?: string;
  }> = [
    {
      label: "Equity ($)",
      backtestVal: renderKpiValue(backtest, (k) => formatUsd(k.equity_usd)),
      forwardVal: renderKpiValue(forward, (k) => formatUsd(k.equity_usd)),
    },
    {
      label: "Net R (n)",
      backtestVal: renderKpiValue(
        backtest,
        (k) => `${formatR(k.net_r, 2)} (n=${k.trades_count})`
      ),
      forwardVal: renderKpiValue(
        forward,
        (k) => `${formatR(k.net_r, 2)} (n=${k.trades_count})`
      ),
    },
    {
      label: "PnL (%)",
      backtestVal: renderKpiValue(backtest, (k) =>
        formatSignedPctPoints(k.pnl_pct, 1)
      ),
      forwardVal: renderKpiValue(forward, (k) =>
        formatSignedPctPoints(k.pnl_pct, 1)
      ),
    },
    {
      label: "TP1 Hit Rate",
      backtestVal: renderKpiValue(backtest, (k) =>
        formatPct(k.tp1_hit_rate, 1)
      ),
      forwardVal: renderKpiValue(forward, (k) => formatPct(k.tp1_hit_rate, 1)),
    },
    {
      label: "Net Win Rate",
      backtestVal: renderKpiValue(backtest, (k) =>
        formatPct(k.win_rate_net, 1)
      ),
      forwardVal: renderKpiValue(forward, (k) => formatPct(k.win_rate_net, 1)),
    },
    {
      label: "Max Drawdown",
      backtestVal: renderKpiValue(backtest, (k) =>
        k.max_drawdown_r !== null ? `${k.max_drawdown_r.toFixed(1)}R` : "—"
      ),
      forwardVal: renderKpiValue(forward, (k) =>
        k.max_drawdown_r !== null ? `${k.max_drawdown_r.toFixed(1)}R` : "—"
      ),
    },
    {
      label: "15m Avg Markout (R)",
      backtestVal: formatMarkoutR(backtest?.avg_markout_15m_r, 2),
      forwardVal: formatMarkoutR(forward?.avg_markout_15m_r, 2),
      backtestClass: getMarkoutColorClass(backtest?.avg_markout_15m_r),
      forwardClass: getMarkoutColorClass(forward?.avg_markout_15m_r),
      backtestTitle:
        backtest?.avg_markout_15m_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
      forwardTitle:
        forward?.avg_markout_15m_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
    },
    {
      label: "1h Avg Markout (R)",
      backtestVal: formatMarkoutR(backtest?.avg_markout_1h_r, 2),
      forwardVal: formatMarkoutR(forward?.avg_markout_1h_r, 2),
      backtestClass: getMarkoutColorClass(backtest?.avg_markout_1h_r),
      forwardClass: getMarkoutColorClass(forward?.avg_markout_1h_r),
      backtestTitle:
        backtest?.avg_markout_1h_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
      forwardTitle:
        forward?.avg_markout_1h_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
    },
    {
      label: "4h Avg Markout (R)",
      backtestVal: formatMarkoutR(backtest?.avg_markout_4h_r, 2),
      forwardVal: formatMarkoutR(forward?.avg_markout_4h_r, 2),
      backtestClass: getMarkoutColorClass(backtest?.avg_markout_4h_r),
      forwardClass: getMarkoutColorClass(forward?.avg_markout_4h_r),
      backtestTitle:
        backtest?.avg_markout_4h_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
      forwardTitle:
        forward?.avg_markout_4h_r == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
    },
    {
      label: "Adverse Selection (1h)",
      backtestVal: formatAdverseSelectionSummary(
        backtest?.adverse_selection_rate_1h
      ).pctLabel,
      forwardVal: formatAdverseSelectionSummary(
        forward?.adverse_selection_rate_1h
      ).pctLabel,
      backtestClass:
        backtest?.adverse_selection_rate_1h == null
          ? "text-[var(--text-muted)]"
          : backtest.adverse_selection_rate_1h > 0.5
            ? "text-[var(--loss-text)]"
            : "text-[var(--profit-text)]",
      forwardClass:
        forward?.adverse_selection_rate_1h == null
          ? "text-[var(--text-muted)]"
          : forward.adverse_selection_rate_1h > 0.5
            ? "text-[var(--loss-text)]"
            : "text-[var(--profit-text)]",
      backtestTitle:
        backtest?.adverse_selection_rate_1h == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
      forwardTitle:
        forward?.adverse_selection_rate_1h == null
          ? WAITING_FOR_MARKOUT_TOOLTIP
          : undefined,
    },
    {
      label: "Trades / Blocked",
      backtestVal: renderKpiValue(
        backtest,
        (k) => `${k.trades_count} / ${k.blocked_count}`
      ),
      forwardVal: renderKpiValue(
        forward,
        (k) => `${k.trades_count} / ${k.blocked_count}`
      ),
    },
  ];

  const activeKpi = activeMode === "backtest" ? backtest : forward;
  const activeAdverse = formatAdverseSelectionSummary(
    activeKpi?.adverse_selection_rate_1h
  );
  const showSmallSample = activeKpi
    ? isSmallSample(activeKpi.trades_count, activeKpi.small_sample)
    : false;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-drawer-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-strong)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex min-w-0 items-start gap-4">
          {agent && <AgentAvatar slug={agent.slug} name={agent.name} size={64} />}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="pt-stamp">[ AGENT DOSSIER ]</span>
              {agent && (
                <span
                  className={`pt-pill border ${
                    agent.guardrail_enabled
                      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                      : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                  }`}
                >
                  {agent.guardrail_enabled ? (
                    <>
                      <ShieldCheck className="h-3 w-3" />
                      <span>Guardrail ON</span>
                    </>
                  ) : (
                    <>
                      <ShieldOff className="h-3 w-3" />
                      <span>Guardrail OFF</span>
                    </>
                  )}
                </span>
              )}
            </div>
            <h2
              id="agent-drawer-title"
              className="mt-1.5 font-serif text-2xl font-normal text-[var(--text-primary)]"
            >
              {agent?.name ?? "Loading agent…"}
            </h2>
            {agent?.style && (
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {agent.style}
              </p>
            )}
          </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close agent detail drawer"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="pt-scroll flex-1 space-y-5 overflow-y-auto px-5 py-4 text-xs">
          {loading && (
            <div className="flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 text-[var(--text-secondary)]">
              <RefreshCw className="h-4 w-4 animate-spin text-[var(--accent)]" />
              <span>Loading agent dossier…</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3.5 text-[var(--loss-text)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {agent?.description && (
            <p className="leading-relaxed text-[var(--text-body)]">
              {agent.description}
            </p>
          )}

          {showSmallSample && activeKpi && (
            <div className="flex items-start gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[var(--warn-text)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Small sample (n = {activeKpi.trades_count} &lt; 30):</strong>{" "}
                Treat live forward stats cautiously until at least 30 trades
                settle on the 1-minute simulator.
              </span>
            </div>
          )}

          {/* Backtest vs Forward side-by-side table */}
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]">
            <div className="border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <span className="pt-stamp">
                [ 30-DAY BACKTEST VS. LIVE FORWARD TEST ]
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    <th className="px-3.5 py-2 font-medium">Metric</th>
                    <th className="px-3.5 py-2 text-right font-medium">
                      30d Backtest
                    </th>
                    <th className="px-3.5 py-2 text-right font-medium text-[var(--accent)]">
                      Live Forward
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {comparisonRows.map((row) => (
                    <tr key={row.label}>
                      <td className="px-3.5 py-2 font-sans text-[var(--text-secondary)]">
                        {row.label}
                      </td>
                      <td
                        title={row.backtestTitle}
                        className={`px-3.5 py-2 text-right ${
                          row.backtestClass ?? "text-[var(--text-primary)]"
                        }`}
                      >
                        {row.backtestVal}
                      </td>
                      <td
                        title={row.forwardTitle}
                        className={`px-3.5 py-2 text-right font-semibold ${
                          row.forwardClass ?? "text-[var(--text-primary)]"
                        }`}
                      >
                        {row.forwardVal}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Entry Quality: 15m / 1h / 4h Markout + Adverse Selection (active mode) */}
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <span className="pt-stamp">
                [ ENTRY QUALITY ·{" "}
                {activeMode === "forward" ? "LIVE FORWARD" : "30D BACKTEST"} ]
              </span>
              <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                <TermTooltip term="markout" label="Markout" />
                <TermTooltip term="adverse_selection" label="Adverse selection" />
              </div>
            </div>

            <div className="space-y-3 p-3.5">
              <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                {[
                  { label: "15m avg", value: activeKpi?.avg_markout_15m_r },
                  { label: "1h avg", value: activeKpi?.avg_markout_1h_r },
                  { label: "4h avg", value: activeKpi?.avg_markout_4h_r },
                ].map((m) => {
                  const isMissing =
                    m.value === null ||
                    m.value === undefined ||
                    !Number.isFinite(m.value);
                  return (
                    <div
                      key={m.label}
                      title={isMissing ? WAITING_FOR_MARKOUT_TOOLTIP : undefined}
                      className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                    >
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        {m.label}
                      </div>
                      <div
                        className={`mt-0.5 text-sm font-semibold ${getMarkoutColorClass(
                          m.value
                        )}`}
                      >
                        {formatMarkoutR(m.value, 2)}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5">
                <div className="min-w-0">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    Adverse selection (1h)
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--text-body)]">
                    {activeAdverse.caption ?? WAITING_FOR_MARKOUT_TOOLTIP}
                  </p>
                </div>
                <span
                  title={
                    activeAdverse.caption === null
                      ? WAITING_FOR_MARKOUT_TOOLTIP
                      : undefined
                  }
                  className={`font-mono text-lg font-semibold tabular-nums ${
                    activeAdverse.caption === null
                      ? "text-[var(--text-muted)]"
                      : activeAdverse.elevated
                        ? "text-[var(--loss-text)]"
                        : "text-[var(--profit-text)]"
                  }`}
                >
                  {activeAdverse.pctLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Agent Signal History */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="pt-stamp">
                [ SIGNAL HISTORY ({signals.length}) ·{" "}
                {activeMode === "forward" ? "FORWARD" : "BACKTEST"} ]
              </span>
              {agent && signals.length > 0 && (
                <button
                  type="button"
                  onClick={() => onInspectReplay(agent.slug, signals[0])}
                  className="pt-btn-outline px-2.5 py-1 text-[11px]"
                >
                  <Play className="h-3 w-3" />
                  <span>Inspect replay</span>
                </button>
              )}
            </div>

            {signals.length === 0 ? (
              <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 text-[var(--text-muted)]">
                No signals recorded for this agent in {activeMode} mode yet.
              </div>
            ) : (
              <div className="space-y-2">
                {signals.map((sig) => {
                  const canTrade = canSendSignalToTrade(sig);
                  return (
                    <div
                      key={sig.id}
                      className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                            {sig.symbol}
                          </span>
                          <span
                            className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                              sig.side === "long"
                                ? "border-[var(--profit-border)] text-[var(--profit-text)]"
                                : "border-[var(--loss-border)] text-[var(--loss-text)]"
                            }`}
                          >
                            {sig.side}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                            {sig.status}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                          {formatShortDate(sig.opened_at)} UTC
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums">
                        <button
                          type="button"
                          onClick={() => onInspectCitation(sig, "Entry")}
                          className="underline decoration-dotted underline-offset-4 hover:text-[var(--accent)]"
                          title="Inspect CoinGecko source JSON"
                        >
                          Entry: {formatPrice(sig.entry_price)}
                        </button>
                        <button
                          type="button"
                          onClick={() => onInspectCitation(sig, "Stop Loss")}
                          className="text-[var(--loss-text)] underline decoration-dotted underline-offset-4 hover:text-[var(--accent)]"
                          title="Inspect CoinGecko source JSON"
                        >
                          SL: {formatPrice(sig.stop_loss)}
                        </button>
                        {sig.realized_r !== null && sig.realized_r !== undefined && (
                          <button
                            type="button"
                            onClick={() => onInspectCitation(sig, "Realized R")}
                            className={`font-semibold underline decoration-dotted underline-offset-4 ${
                              sig.realized_r >= 0
                                ? "text-[var(--profit-text)]"
                                : "text-[var(--loss-text)]"
                            }`}
                            title="Inspect CoinGecko source JSON"
                          >
                            {formatR(sig.realized_r, 2)}
                          </button>
                        )}
                      </div>

                        {sig.ai_rationale && (
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {sig.ai_rationale}
                            <span className="ml-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                              {sig.ai_fallback ? "[ deterministic ]" : sig.ai_model ? `[ ${sig.ai_model} ]` : ""}
                            </span>
                          </p>
                        )}
                        {isSolanaSpotCandleSignal(
                          sig.symbol,
                          sig.coingecko_sources
                        ) && (
                          <p className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                            Note: {sig.symbol} candles are DEX spot prices from
                            GeckoTerminal.
                          </p>
                        )}

                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                        {agent && (
                          <button
                            type="button"
                            onClick={() => onInspectReplay(agent.slug, sig)}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-border)] bg-[var(--accent-bg)] px-2 py-1 font-mono text-[10px] font-semibold text-[var(--accent)] hover:brightness-110"
                          >
                            <Play className="h-3 w-3" />
                            <span>Inspect replay</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectCitation(sig)}
                          className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-body)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <Database className="h-3 w-3 text-[var(--accent)]" />
                          <span>
                            CoinGecko ({sig.coingecko_sources?.length ?? 0})
                          </span>
                        </button>

                        {sig.solana_tx_sig && (
                          <>
                            <a
                              href={buildSolanaDevnetTxUrl(sig.solana_tx_sig)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--accent)] hover:border-[var(--accent)]"
                            >
                              <span>Explorer (Devnet)</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            <button
                              type="button"
                              onClick={() => onInspectProof(sig)}
                              className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                              Verify proof
                            </button>
                          </>
                        )}

                        {canTrade && (
                          <button
                            type="button"
                            onClick={() => onSendToTrade(sig)}
                            className="ml-auto inline-flex items-center gap-1 rounded-[4px] bg-[var(--accent-strong)] px-2.5 py-1 font-sans text-[11px] font-semibold text-black hover:brightness-105"
                          >
                            <span>Send to Trade</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
