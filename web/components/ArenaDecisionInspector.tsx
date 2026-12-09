"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  X,
  XCircle,
} from "lucide-react";
import type { ArenaMode, ArenaSignalItem } from "@/lib/types";
import {
  SOLANA_SPOT_CANDLE_CAVEAT,
  WAITING_FOR_MARKOUT_TOOLTIP,
  buildSolanaDevnetTxUrl,
  buildSolscanDevnetTxUrl,
  canSendSignalToTrade,
  describeAiGateSource,
  formatMarkoutR,
  getMarkoutTone,
  isSolanaSpotCandleSignal,
  normalizeCoinGeckoSources,
  normalizeGuardrailReasons,
} from "@/lib/arena";
import {
  formatPrice,
  formatR,
  formatShortDate,
  formatUsd,
  formatUtcTime,
} from "@/lib/format";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
} from "@/lib/attribution";
import { sha256Hex } from "@/lib/proofOfCheck";
import { AttributionBar } from "@/components/AttributionBar";
import { ProofVerifyView } from "@/components/ProofVerifyView";
import { TermTooltip } from "@/components/TermTooltip";

interface ArenaDecisionInspectorProps {
  open: boolean;
  mode: ArenaMode;
  loading: boolean;
  error: string | null;
  /** Chronologically ordered signals (oldest -> newest) for this agent in the active mode. */
  signals: ArenaSignalItem[];
  currentIndex: number;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onInspectProof?: (signal: ArenaSignalItem) => void;
  onSendToTrade?: (signal: ArenaSignalItem) => void;
}

function formatMetricValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    if (Math.abs(value) >= 1000) {
      return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
    }
    if (Math.abs(value) >= 1) return value.toFixed(4).replace(/\.?0+$/, "");
    if (value === 0) return "0";
    return value.toFixed(6).replace(/\.?0+$/, "");
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return value.map((v) => String(v)).join("; ");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function getAiDecisionBadgeClass(decision: string | null | undefined): string {
  const normalized = (decision ?? "").trim().toUpperCase();
  if (normalized === "APPROVE") {
    return "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]";
  }
  if (normalized === "REJECT") {
    return "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]";
  }
  if (normalized === "REDUCE_SIZE") {
    return "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]";
  }
  return "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]";
}

function getMarkoutTextClass(value: number | null | undefined): string {
  const tone = getMarkoutTone(value);
  if (tone === "positive") return "text-[var(--profit-text)]";
  if (tone === "negative") return "text-[var(--loss-text)]";
  if (tone === "neutral") return "text-[var(--text-secondary)]";
  return "text-[var(--text-muted)]";
}

function getOutcomeStatusClass(signal: ArenaSignalItem): string {
  const status = signal.status.toUpperCase();
  if (status === "BLOCKED") {
    return "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]";
  }
  if (status === "OPEN") {
    return signal.guardrail_passed
      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
      : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]";
  }
  if (status.startsWith("CLOSED")) {
    return (signal.realized_r ?? 0) >= 0
      ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
      : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]";
  }
  return "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]";
}

/**
 * Step-through replay drawer showing a single Arena agent decision across 4 audit steps:
 * 1) Market snapshot, 2) AI gate, 3) Guardrail checks, 4) Outcome, markouts & on-chain proof.
 * Supports keyboard Left/Right stepping chronologically within the agent.
 */
export function ArenaDecisionInspector({
  open,
  mode,
  loading,
  error,
  signals,
  currentIndex,
  onIndexChange,
  onClose,
  onInspectProof,
  onSendToTrade,
}: ArenaDecisionInspectorProps) {
  const safeIndex =
    signals.length > 0
      ? Math.min(Math.max(currentIndex, 0), signals.length - 1)
      : 0;
  const signal = signals[safeIndex] ?? null;

  const [localHash, setLocalHash] = useState<string | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [showVerifier, setShowVerifier] = useState(false);

  const hasPrev = safeIndex > 0;
  const hasNext = safeIndex < signals.length - 1;

  // Keyboard navigation: Left / Right to step, Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() ?? "";
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && hasPrev) {
        e.preventDefault();
        onIndexChange(safeIndex - 1);
      } else if (e.key === "ArrowRight" && hasNext) {
        e.preventDefault();
        onIndexChange(safeIndex + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, hasPrev, hasNext, safeIndex, onIndexChange, onClose]);

  // Recompute local SHA-256 whenever the active decision changes
  useEffect(() => {
    let active = true;
    setCopiedPayload(false);
    setShowVerifier(false);
    if (!signal?.canonical_payload_json) {
      setLocalHash(null);
      return;
    }
    void sha256Hex(signal.canonical_payload_json).then((digest) => {
      if (active) setLocalHash(digest);
    });
    return () => {
      active = false;
    };
  }, [signal?.id, signal?.canonical_payload_json]);

  if (!open) return null;

  const sources = normalizeCoinGeckoSources(signal?.coingecko_sources);
  const reasons = normalizeGuardrailReasons(signal?.guardrail_reasons);
  const hardReasons = reasons.filter((r) => r.hard !== false);
  const isRawAgent =
    signal !== null &&
    (signal.guardrail_enabled === false || signal.unfiltered === true);
  const rawWouldHaveBlocked =
    isRawAgent &&
    signal !== null &&
    (signal.guardrail_passed === false || hardReasons.length > 0);
  const aiSource = signal ? describeAiGateSource(signal) : null;
  const isSpotCandle = signal
    ? isSolanaSpotCandleSignal(signal.symbol, sources)
    : false;
  const hasOnchain = sources.some(
    (s) =>
      (s.source ?? "").toLowerCase() === "geckoterminal" ||
      s.endpoint.toLowerCase().includes("onchain") ||
      s.endpoint.toLowerCase().includes("pool") ||
      s.endpoint.toLowerCase().includes("geckoterminal")
  );
  const canTrade = signal ? canSendSignalToTrade(signal) : false;

  const solscanUrl = signal?.solana_tx_sig
    ? buildSolscanDevnetTxUrl(signal.solana_tx_sig, signal.solscan_url)
    : null;
  const explorerUrl = signal?.solana_tx_sig
    ? buildSolanaDevnetTxUrl(signal.solana_tx_sig)
    : null;
  const localHashMatches =
    Boolean(localHash && signal?.proof_hash) &&
    localHash!.toLowerCase() === signal!.proof_hash!.toLowerCase();

  const signalTimestamp = signal?.signal_time ?? signal?.opened_at ?? null;

  const handleCopyPayload = async () => {
    if (!signal?.canonical_payload_json) return;
    try {
      await navigator.clipboard.writeText(signal.canonical_payload_json);
      setCopiedPayload(true);
      window.setTimeout(() => setCopiedPayload(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="decision-inspector-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-full flex-col overflow-x-hidden border-l border-[var(--border-strong)] bg-[var(--bg-surface)] sm:max-w-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Drawer Header */}
        <div className="border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="pt-stamp">[ DECISION STEP-THROUGH ]</span>
                <span className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                  {mode === "forward" ? "Live Forward" : "30d Backtest"}
                </span>
                {signal && (
                  <span
                    className={`pt-pill border ${
                      signal.guardrail_enabled === false
                        ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        : "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                    }`}
                  >
                    {signal.guardrail_enabled === false ? (
                      <>
                        <ShieldOff className="h-3 w-3" />
                        <span>Guardrail OFF</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3 w-3" />
                        <span>Guardrail ON</span>
                      </>
                    )}
                  </span>
                )}
              </div>

              <h2
                id="decision-inspector-title"
                className="mt-1.5 break-words font-serif text-xl font-normal text-[var(--text-primary)] sm:text-2xl"
              >
                {signal ? (
                  <>
                    {signal.symbol} {signal.side.toUpperCase()} —{" "}
                    {signal.agent_name ?? signal.agent_slug}
                  </>
                ) : (
                  "Decision replay"
                )}
              </h2>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close decision step-through inspector"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Chronological Prev / Next bar */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => hasPrev && onIndexChange(safeIndex - 1)}
              disabled={!hasPrev}
              className="pt-btn-ghost px-3 py-1.5 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Prev</span>
            </button>

            <div className="min-w-0 text-center font-mono text-[11px] tabular-nums">
              {signals.length > 0 ? (
                <>
                  <div className="font-semibold text-[var(--text-primary)]">
                    Decision {safeIndex + 1} / {signals.length}
                    {loading && (
                      <RefreshCw className="ml-1.5 inline h-3 w-3 animate-spin text-[var(--accent)]" />
                    )}
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-muted)]">
                    {signalTimestamp
                      ? `${formatShortDate(signalTimestamp)} UTC`
                      : "Chronological"}
                    <span className="hidden sm:inline"> · ← / → keys</span>
                  </div>
                </>
              ) : (
                <span className="text-[var(--text-muted)]">
                  {loading ? "Loading agent history…" : "No decisions"}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => hasNext && onIndexChange(safeIndex + 1)}
              disabled={!hasNext}
              className="pt-btn-ghost px-3 py-1.5 font-mono text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span>Next</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable 4-Step Body */}
        <div className="pt-scroll flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-4 py-4 text-xs sm:px-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-[var(--loss-text)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}

          {!signal ? (
            <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-6 text-center text-[var(--text-muted)]">
              {loading
                ? "Loading agent decision history…"
                : "No decisions recorded for this agent in the selected mode."}
            </div>
          ) : (
            <>
              {/* STEP 1: Market Snapshot */}
              <section
                aria-label="Step 1: Market snapshot"
                className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                  <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
                    <Database className="h-3 w-3 shrink-0" />
                    <span>[ STEP 01 · MARKET SNAPSHOT ]</span>
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                    Signal time:{" "}
                    {signalTimestamp ? formatUtcTime(signalTimestamp) : "—"}
                  </span>
                </div>

                <div className="space-y-3 p-3.5">
                  {/* Setup levels summary */}
                  <div className="grid grid-cols-2 gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] tabular-nums sm:grid-cols-4">
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Entry
                      </div>
                      <div className="mt-0.5 truncate font-semibold text-[var(--text-primary)]">
                        {formatPrice(signal.entry_price)}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Stop Loss
                      </div>
                      <div className="mt-0.5 truncate font-semibold text-[var(--loss-text)]">
                        {formatPrice(signal.stop_loss)}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Targets
                      </div>
                      <div className="mt-0.5 break-words font-semibold text-[var(--profit-text)]">
                        {signal.targets.length > 0
                          ? signal.targets.map((t) => formatPrice(t)).join(" / ")
                          : "—"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Lev / Size
                      </div>
                      <div className="mt-0.5 truncate text-[var(--text-body)]">
                        {signal.leverage ? `${signal.leverage}x` : "—"} ·{" "}
                        {signal.position_size_usd
                          ? formatUsd(signal.position_size_usd)
                          : "—"}
                      </div>
                    </div>
                  </div>

                  {isSpotCandle && (
                    <div className="flex items-start gap-2 border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      <span>{SOLANA_SPOT_CANDLE_CAVEAT}</span>
                    </div>
                  )}

                  {/* coingecko_sources table (desktop table, mobile stacked — zero horizontal scroll) */}
                  {sources.length === 0 ? (
                    <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[11px] text-[var(--text-muted)]">
                      No CoinGecko source rows attached to this decision.
                    </div>
                  ) : (
                    <>
                      {/* Desktop / tablet table */}
                      <div className="hidden border border-[var(--border-subtle)] bg-[var(--bg-surface)] sm:block">
                        <table className="w-full table-fixed border-collapse text-left font-mono text-[11px]">
                          <thead>
                            <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                              <th className="w-[34%] px-3 py-2 font-medium">
                                Endpoint
                              </th>
                              <th className="w-[24%] px-3 py-2 font-medium">
                                Fetched (UTC)
                              </th>
                              <th className="w-[42%] px-3 py-2 font-medium">
                                Metrics
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)] align-top">
                            {sources.map((src, idx) => {
                              const entries = src.metrics
                                ? Object.entries(src.metrics)
                                : [];
                              return (
                                <tr key={`${src.endpoint}-${idx}`}>
                                  <td className="break-all px-3 py-2 text-[var(--accent)]">
                                    {src.source && (
                                      <span className="mb-1 mr-1.5 inline-block rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-1 py-0.5 text-[9px] uppercase text-[var(--text-muted)]">
                                        {src.source}
                                      </span>
                                    )}
                                    <span className="block break-all">
                                      {src.endpoint}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 tabular-nums text-[var(--text-secondary)]">
                                    {src.fetched_at_utc
                                      ? formatUtcTime(src.fetched_at_utc)
                                      : "—"}
                                  </td>
                                  <td className="px-3 py-2 text-[var(--text-body)]">
                                    {entries.length === 0 ? (
                                      <span className="text-[var(--text-muted)]">
                                        —
                                      </span>
                                    ) : (
                                      <dl className="space-y-1">
                                        {entries.map(([k, v]) => (
                                          <div
                                            key={k}
                                            className="flex flex-wrap gap-x-1.5 break-words"
                                          >
                                            <dt className="text-[var(--text-muted)]">
                                              {k}:
                                            </dt>
                                            <dd className="break-all text-[var(--text-primary)]">
                                              {formatMetricValue(v)}
                                            </dd>
                                          </div>
                                        ))}
                                      </dl>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile stacked source rows (zero horizontal scroll) */}
                      <div className="space-y-2 sm:hidden">
                        {sources.map((src, idx) => {
                          const entries = src.metrics
                            ? Object.entries(src.metrics)
                            : [];
                          return (
                            <div
                              key={`${src.endpoint}-${idx}`}
                              className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 font-mono text-[11px]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                {src.source && (
                                  <span className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 text-[9px] uppercase text-[var(--text-muted)]">
                                    {src.source}
                                  </span>
                                )}
                                <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                                  {src.fetched_at_utc
                                    ? formatUtcTime(src.fetched_at_utc)
                                    : "—"}
                                </span>
                              </div>
                              <div className="mt-1 break-all font-semibold text-[var(--accent)]">
                                {src.endpoint}
                              </div>
                              {entries.length > 0 && (
                                <dl className="mt-2 grid grid-cols-1 gap-1 border-t border-[var(--border-subtle)] pt-2">
                                  {entries.map(([k, v]) => (
                                    <div
                                      key={k}
                                      className="flex flex-wrap gap-x-1.5 break-words text-[10px]"
                                    >
                                      <dt className="text-[var(--text-muted)]">
                                        {k}:
                                      </dt>
                                      <dd className="break-all text-[var(--text-primary)]">
                                        {formatMetricValue(v)}
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </section>

              {/* STEP 2: AI Gate */}
              <section
                aria-label="Step 2: AI gate"
                className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                  <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
                    <Cpu className="h-3 w-3 shrink-0" />
                    <span>[ STEP 02 · AI GATE ]</span>
                  </span>
                  {aiSource && (
                    <span
                      className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] ${
                        aiSource.tone === "ai"
                          ? "border-[var(--accent-border)] bg-[var(--accent-bg)] text-[var(--accent)]"
                          : aiSource.tone === "fallback"
                            ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                            : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                      }`}
                    >
                      {aiSource.label}
                    </span>
                  )}
                </div>

                <div className="space-y-2.5 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                      Decision:
                    </span>
                    <span
                      className={`pt-pill border font-mono ${getAiDecisionBadgeClass(
                        signal.ai_decision
                      )}`}
                    >
                      {signal.ai_decision ?? "BYPASSED"}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {signal.ai_fallback
                        ? "[ deterministic ]"
                        : signal.ai_model
                          ? `[ ${signal.ai_model} ]`
                          : signal.ai_decision &&
                              signal.ai_decision !== "BYPASSED"
                            ? "[ deterministic ]"
                            : ""}
                    </span>
                  </div>

                  <p className="break-words text-xs leading-relaxed text-[var(--text-body)]">
                    {signal.ai_rationale
                      ? signal.ai_rationale
                      : "No AI rationale recorded — this agent or signal bypassed the AI gate."}
                  </p>
                </div>
              </section>

              {/* STEP 3: Guardrail */}
              <section
                aria-label="Step 3: Guardrail checks"
                className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                  <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
                    <ShieldAlert className="h-3 w-3 shrink-0" />
                    <span>[ STEP 03 · RISK GUARDRAIL ]</span>
                  </span>
                  <span className="font-mono text-[10px] uppercase text-[var(--text-muted)]">
                    {reasons.length} {reasons.length === 1 ? "note" : "notes"}
                  </span>
                </div>

                <div className="space-y-2.5 p-3.5">
                  {rawWouldHaveBlocked && (
                    <div className="flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] px-3 py-2.5 text-[var(--loss-text)]">
                      <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em]">
                          Unfiltered agent: would have been blocked
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-body)]">
                          This control runs with Risk Guardrails OFF, so the
                          order was allowed through while the failed hard checks
                          below were recorded for A/B comparison.
                        </p>
                      </div>
                    </div>
                  )}

                  {isRawAgent && !rawWouldHaveBlocked && (
                    <div className="border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                      Unfiltered control agent (Guardrail OFF) — checks logged
                      passively.
                    </div>
                  )}

                  {reasons.length === 0 ? (
                    signal.guardrail_passed === false &&
                    signal.blocked_by !== "ai" ? (
                      <div className="flex items-center gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] px-3 py-2.5 text-[var(--loss-text)]">
                        <XCircle className="h-4 w-4 shrink-0" />
                        <span className="font-medium">
                          Guardrail blocked this setup (no individual check
                          reasons attached).
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 border border-[var(--profit-border)] bg-[var(--profit-bg)] px-3 py-2.5 text-[var(--profit-text)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span className="font-medium">
                          All hard checks passed
                          {signal.blocked_by === "ai"
                            ? " (setup rejected upstream by AI gate)."
                            : "."}
                        </span>
                      </div>
                    )
                  ) : (
                    <>
                      {hardReasons.length === 0 &&
                        signal.guardrail_passed === true && (
                          <div className="flex items-center gap-2 border border-[var(--profit-border)] bg-[var(--profit-bg)] px-3 py-2 text-[var(--profit-text)]">
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            <span className="font-medium">
                              All hard checks passed (non-blocking soft warnings
                              below).
                            </span>
                          </div>
                        )}
                      {hardReasons.length === 0 &&
                        signal.guardrail_passed === null && (
                          <div className="border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                            Setup held before risk guardrail execution (strategy
                            filter notes below).
                          </div>
                        )}
                      <ul className="space-y-2">
                        {reasons.map((r, i) => {
                          const isSoft = r.hard === false;
                          return (
                            <li
                              key={`${r.check_id ?? "check"}-${i}`}
                              className={`flex flex-wrap items-start gap-2 border px-3 py-2 ${
                                isSoft
                                  ? "border-[var(--warn-border)] bg-[var(--warn-bg)]"
                                  : "border-[var(--loss-border)] bg-[var(--loss-bg)]"
                              }`}
                            >
                              <span
                                className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                  isSoft
                                    ? "border-[var(--warn-border)] text-[var(--warn-text)]"
                                    : "border-[var(--loss-border)] text-[var(--loss-text)]"
                                }`}
                              >
                                {isSoft ? "WARN" : "BLOCK"}
                              </span>
                              <div className="min-w-0 flex-1 break-words text-[11px] text-[var(--text-body)]">
                                {r.check_id && (
                                  <code
                                    className={`mr-1.5 font-mono text-[10px] font-semibold ${
                                      isSoft
                                        ? "text-[var(--warn-text)]"
                                        : "text-[var(--loss-text)]"
                                    }`}
                                  >
                                    [{r.check_id}]
                                  </code>
                                )}
                                <span>{r.message}</span>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                </div>
              </section>

              {/* STEP 4: Outcome, Markouts & Proof */}
              <section
                aria-label="Step 4: Outcome and on-chain proof"
                className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
                  <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    <span>[ STEP 04 · OUTCOME &amp; PROOF ]</span>
                  </span>
                  <span
                    className={`pt-pill border font-mono ${getOutcomeStatusClass(
                      signal
                    )}`}
                  >
                    {signal.status}
                  </span>
                </div>

                <div className="space-y-3 p-3.5">
                  {/* Status / Realized R / Fees R / Funding R */}
                  <div className="grid grid-cols-2 gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 font-mono tabular-nums sm:grid-cols-4">
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Status
                      </div>
                      <div className="mt-0.5 truncate font-semibold text-[var(--text-primary)]">
                        {signal.status}
                      </div>
                      {signal.closed_at && (
                        <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                          {formatShortDate(signal.closed_at)} UTC
                        </div>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        {signal.status.toUpperCase() === "BLOCKED" &&
                        signal.counterfactual?.net_r !== null &&
                        signal.counterfactual?.net_r !== undefined
                          ? "Counterfactual R"
                          : "Realized R"}
                      </div>
                      <div
                        className={`mt-0.5 font-semibold ${
                          signal.status.toUpperCase() === "BLOCKED" &&
                          signal.counterfactual?.net_r !== null &&
                          signal.counterfactual?.net_r !== undefined
                            ? signal.counterfactual.net_r < 0
                              ? "text-[var(--profit-text)]"
                              : "text-[var(--warn-text)]"
                            : signal.realized_r !== null &&
                                signal.realized_r !== undefined
                              ? signal.realized_r >= 0
                                ? "text-[var(--profit-text)]"
                                : "text-[var(--loss-text)]"
                              : "text-[var(--text-muted)]"
                        }`}
                      >
                        {signal.status.toUpperCase() === "BLOCKED" &&
                        signal.counterfactual?.net_r !== null &&
                        signal.counterfactual?.net_r !== undefined
                          ? formatR(signal.counterfactual.net_r, 2)
                          : formatR(signal.realized_r, 2)}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Fees R
                      </div>
                      <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                        {signal.fees_r !== null && signal.fees_r !== undefined
                          ? `${signal.fees_r.toFixed(3)}R`
                          : "—"}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-[var(--text-muted)]">
                        Funding R
                      </div>
                      <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                        {signal.funding_r !== null &&
                        signal.funding_r !== undefined
                          ? formatR(signal.funding_r, 3)
                          : "—"}
                      </div>
                    </div>
                  </div>

                  {/* 15m / 1h / 4h Markouts */}
                  <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                        Post-Trade Markouts (R)
                      </span>
                      <TermTooltip term="markout" label="What is Markout?" />
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                      {[
                        { label: "15m", value: signal.markout_15m_r },
                        { label: "1h", value: signal.markout_1h_r },
                        { label: "4h", value: signal.markout_4h_r },
                      ].map((item) => {
                        const missing =
                          item.value === null ||
                          item.value === undefined ||
                          !Number.isFinite(item.value);
                        return (
                          <div
                            key={item.label}
                            title={
                              missing ? WAITING_FOR_MARKOUT_TOOLTIP : undefined
                            }
                            className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2.5 py-2"
                          >
                            <div className="text-[10px] uppercase text-[var(--text-muted)]">
                              {item.label} markout
                            </div>
                            <div
                              className={`mt-0.5 text-sm font-semibold ${getMarkoutTextClass(
                                item.value
                              )}`}
                            >
                              {formatMarkoutR(item.value, 2)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* On-chain proof SHA-256 + Solscan devnet link + reusable ProofVerifyView */}
                  <div className="space-y-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                        Proof SHA-256 &amp; Solana Devnet Anchor
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {solscanUrl && (
                          <a
                            href={solscanUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--accent)] hover:underline"
                          >
                            <span>Solscan (Devnet)</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        )}
                        {explorerUrl && (
                          <a
                            href={explorerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:underline"
                          >
                            <span>Explorer</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        )}
                      </div>
                    </div>

                    {signal.proof_hash ? (
                      <div className="break-all font-mono text-[11px] text-[var(--text-body)]">
                        <span className="text-[var(--text-muted)]">
                          sha256:{" "}
                        </span>
                        {signal.proof_hash}
                      </div>
                    ) : (
                      <div className="font-mono text-[11px] text-[var(--text-muted)]">
                        No proof hash anchored (backtest replay or pending memo
                        retry).
                      </div>
                    )}

                    {localHash && signal.proof_hash && (
                      <div
                        className={`flex items-center gap-2 border px-2.5 py-2 text-[11px] ${
                          localHashMatches
                            ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                            : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        }`}
                      >
                        {localHashMatches ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Local SHA-256 of canonical JSON matches proof
                              hash.
                            </span>
                          </>
                        ) : (
                          <>
                            <XCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Local SHA-256 mismatch ({localHash.slice(0, 12)}…).
                            </span>
                          </>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {signal.canonical_payload_json && (
                        <button
                          type="button"
                          onClick={() => void handleCopyPayload()}
                          className="pt-btn-ghost px-2.5 py-1 font-mono text-[10px]"
                        >
                          {copiedPayload ? (
                            <>
                              <Check className="h-3 w-3 text-[var(--accent)]" />
                              <span>Copied JSON</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy canonical JSON</span>
                            </>
                          )}
                        </button>
                      )}

                      {(signal.solana_tx_sig || signal.proof_hash) && (
                        <button
                          type="button"
                          onClick={() => setShowVerifier((v) => !v)}
                          className="pt-btn-outline px-2.5 py-1 font-mono text-[10px]"
                        >
                          {showVerifier
                            ? "Hide on-chain verifier"
                            : "Verify on-chain (Devnet)"}
                        </button>
                      )}

                      {onInspectProof &&
                        (signal.solana_tx_sig || signal.proof_hash) && (
                          <button
                            type="button"
                            onClick={() => onInspectProof(signal)}
                            className="pt-btn-ghost px-2.5 py-1 font-mono text-[10px]"
                          >
                            Open proof modal
                          </button>
                        )}
                    </div>

                    {showVerifier && (
                      <ProofVerifyView
                        key={String(signal.id)}
                        initialSignature={signal.solana_tx_sig}
                        initialCanonicalPayload={signal.canonical_payload_json}
                      />
                    )}
                  </div>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Sticky Footer: Attribution + Send to Trade */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
          <AttributionBar
            compact
            items={
              hasOnchain
                ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
                : [COINGECKO_API_ATTRIBUTION]
            }
          />
          <div className="flex items-center gap-2">
            {signal && canTrade && onSendToTrade && (
              <button
                type="button"
                onClick={() => onSendToTrade(signal)}
                className="pt-btn-primary px-3 py-1.5 text-xs"
              >
                <span>Send to Trade</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="pt-btn-ghost px-3 py-1.5 text-xs"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
