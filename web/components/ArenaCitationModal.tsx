"use client";

import { useI18n, type TranslationKey } from "@/lib/i18n";

import { useEffect, useState } from "react";
import { X, Copy, Check, Database, Info } from "lucide-react";
import type { ArenaSignalItem } from "@/lib/types";
import {
  isSolanaSpotCandleSignal,
} from "@/lib/arena";
import { formatPrice, formatR, formatUtcTime } from "@/lib/format";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
} from "@/lib/attribution";
import { AttributionBar } from "@/components/AttributionBar";

interface ArenaCitationModalProps {
  signal: ArenaSignalItem | null;
  focusedMetricLabel?: string | null;
  onClose: () => void;
}

/**
 * Displays the stored CoinGecko / GeckoTerminal source JSON backing every number
 * in an Arena signal so judges can verify zero fabricated data.
 */
/** Metric labels sent by the Arena UI (English ids) mapped to translated names. */
const FIELD_KEYS: Record<string, TranslationKey> = {
  "Entry Price": "f.entry",
  Entry: "f.entry",
  "Stop Loss": "f.stop",
  "Take-Profit Targets": "f.targets",
  "Leverage & Position Size": "f.levSize",
  "Blocked Counterfactual R": "f.cf",
  "Risk at Stake": "f.risk",
  "Realized R / PnL": "f.realized",
  "Realized R": "f.realized",
};

export function ArenaCitationModal({
  signal,
  focusedMetricLabel,
  onClose,
}: ArenaCitationModalProps) {
  const { t: tr } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!signal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [signal, onClose]);

  if (!signal) return null;

  const sources = signal.coingecko_sources ?? [];
  const rawJson = JSON.stringify(
    {
      signal_id: signal.id,
      agent_slug: signal.agent_slug,
      symbol: signal.symbol,
      side: signal.side,
      status: signal.status,
      opened_at: signal.opened_at,
      entry_price: signal.entry_price,
      stop_loss: signal.stop_loss,
      targets: signal.targets,
      realized_r: signal.realized_r,
      coingecko_sources: sources,
    },
    null,
    2
  );

  const hasOnchain = sources.some(
    (s) =>
      s.endpoint.toLowerCase().includes("onchain") ||
      s.endpoint.toLowerCase().includes("pool") ||
      s.endpoint.toLowerCase().includes("geckoterminal")
  );
  const isSpotCandle = isSolanaSpotCandleSignal(signal.symbol, sources);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure in restricted contexts
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="arena-citation-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="pt-card flex max-h-[88vh] w-full max-w-2xl flex-col border-[var(--border-strong)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
                <Database className="h-3 w-3" />
                {tr("cm.stamp")}
              </span>
              {focusedMetricLabel && (
                <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
                  {tr("cm.field")} {FIELD_KEYS[focusedMetricLabel] ? tr(FIELD_KEYS[focusedMetricLabel]) : focusedMetricLabel}
                </span>
              )}
            </div>
            <h2
              id="arena-citation-title"
              className="mt-1.5 font-serif text-xl font-normal text-[var(--text-primary)]"
            >
              {signal.symbol} {signal.side.toUpperCase()} —{" "}
              {signal.agent_name ?? signal.agent_slug}
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              {tr("cm.opened", { id: signal.id, time: formatUtcTime(signal.opened_at) })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("cm.closeAria")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="pt-scroll flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {/* Signal numbers summary */}
          {isSpotCandle && (
            <div className="flex items-start gap-2 border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span>{tr("a.spotCaveat")}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 font-mono tabular-nums sm:grid-cols-4">
            <div>
              <div className="text-[10px] uppercase text-[var(--text-muted)]">
                {tr("f.entry")}
              </div>
              <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {formatPrice(signal.entry_price)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--text-muted)]">
                {tr("f.stop")}
              </div>
              <div className="mt-0.5 font-semibold text-[var(--loss-text)]">
                {formatPrice(signal.stop_loss)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--text-muted)]">
                {tr("f.targets")}
              </div>
              <div className="mt-0.5 font-semibold text-[var(--profit-text)]">
                {signal.targets.length > 0
                  ? signal.targets.map((t) => formatPrice(t)).join(" / ")
                  : "—"}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--text-muted)]">
                {tr("f.realized")}
              </div>
              <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {signal.realized_r !== null && signal.realized_r !== undefined
                  ? formatR(signal.realized_r)
                  : signal.status}
              </div>
            </div>
          </div>

          {/* Structured endpoints */}
          {sources.length > 0 ? (
            <div className="space-y-2.5">
              <div className="pt-stamp">
                {tr("cm.snapshots", { n: sources.length })}
              </div>
              {sources.map((src, i) => (
                <div
                  key={`${src.endpoint}-${i}`}
                  className="border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="break-all font-mono text-[11px] font-semibold text-[var(--accent)]">
                      {src.endpoint}
                    </code>
                    {src.fetched_at_utc && (
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {formatUtcTime(src.fetched_at_utc)}
                      </span>
                    )}
                  </div>
                  {src.metrics && Object.keys(src.metrics).length > 0 && (
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] pt-2 font-mono text-[11px] sm:grid-cols-3">
                      {Object.entries(src.metrics).map(([k, v]) => (
                        <div key={k} className="min-w-0">
                          <dt className="truncate text-[10px] text-[var(--text-muted)]">
                            {k}
                          </dt>
                          <dd className="truncate text-[var(--text-primary)]">
                            {typeof v === "object" && v !== null
                              ? JSON.stringify(v)
                              : String(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[var(--warn-text)]">
              {tr("cm.noSnapshot")}
            </div>
          )}

          {/* Raw JSON viewer */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="pt-stamp">{tr("cm.json")}</span>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="pt-btn-ghost px-2.5 py-1 text-[11px]"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--accent)]" />
                    <span>{tr("ap.copied")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>{tr("cm.copy")}</span>
                  </>
                )}
              </button>
            </div>
            <pre className="pt-scroll max-h-60 overflow-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
              {rawJson}
            </pre>
          </div>
        </div>

        {/* Footer attribution */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <AttributionBar
            compact
            items={
              hasOnchain
                ? [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION]
                : [COINGECKO_API_ATTRIBUTION]
            }
          />
          <button
            type="button"
            onClick={onClose}
            className="pt-btn-outline px-3 py-1.5 text-[11px]"
          >
            {tr("cm.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
