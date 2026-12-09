"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Info,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import type { NormalizedTokenSecurity } from "@/lib/types";
import { AttributionBar } from "@/components/AttributionBar";
import { useI18n, type TFunction } from "@/lib/i18n";

interface TokenSecurityBadgeProps {
  security: NormalizedTokenSecurity | null;
  loading?: boolean;
  symbol: string;
}

function formatAuthorityShort(value: boolean | null, t: TFunction): string {
  if (value === null) return t("sec.unknown");
  return value ? t("dr.active") : t("sec.revoked");
}

/**
 * Compact Solana token security badge for the Analyzer page.
 * Renders only for Solana tokens; expands inline to reveal individual on-chain checks
 * and GeckoTerminal / CoinGecko API attribution.
 */
export function TokenSecurityBadge({
  security,
  loading = false,
  symbol,
}: TokenSecurityBadgeProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  if (loading && !security) {
    return (
      <div className="inline-flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[11px] text-[var(--text-muted)]">
        <span>{t("sec.checking")}</span>
      </div>
    );
  }

  if (!security || !security.isSolana) {
    return null;
  }

  const tone =
    security.verdict === "danger"
      ? {
          border: "border-[var(--loss-border)]",
          bg: "bg-[var(--loss-bg)]",
          text: "text-[var(--loss-text)]",
          label: security.isHoneypot ? t("sec.honeypotRisk") : t("sec.high"),
        }
      : security.verdict === "warn"
        ? {
            border: "border-[var(--warn-border)]",
            bg: "bg-[var(--warn-bg)]",
            text: "text-[var(--warn-text)]",
            label: t("sec.caution"),
          }
        : security.verdict === "pass"
          ? {
              border: "border-[var(--profit-border)]",
              bg: "bg-[var(--profit-bg)]",
              text: "text-[var(--profit-text)]",
              label: t("sec.passed"),
            }
          : {
              border: "border-[var(--border-strong)]",
              bg: "bg-[var(--bg-surface)]",
              text: "text-[var(--text-secondary)]",
              label: t("tr.unavailable"),
            };

  return (
    <div className="w-full sm:w-auto">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className={`inline-flex items-center gap-2 border px-3 py-1.5 text-xs transition-colors duration-150 hover:brightness-110 ${tone.border} ${tone.bg} ${tone.text}`}
        >
          {security.verdict === "danger" ? (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          ) : security.verdict === "warn" ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="font-sans font-semibold">{t("sec.solana")}</span>
          <span className="font-mono text-[11px] uppercase tracking-[0.06em]">
            {tone.label}
          </span>
          {security.gtScore !== null && (
            <span className="border-l border-current/30 pl-2 font-mono text-[11px] tabular-nums">
              GT {Math.round(security.gtScore)}
            </span>
          )}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-2 border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="pt-stamp">[ SOLANA TOKEN SECURITY ]</span>
              <span className="font-mono font-semibold text-[var(--text-primary)]">
                {security.symbol}
              </span>
            </div>
            <Link
              href={`/trade?symbol=${encodeURIComponent(symbol)}#token-security`}
              className="font-sans text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--accent)] hover:underline"
            >
              {t("sec.openTrade")}
            </Link>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-4">
            <div className="bg-[var(--bg-surface-2)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                {t("sec.gtScore")}
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {security.gtScore !== null
                  ? `${Math.round(security.gtScore)}/100`
                  : "—"}
              </div>
            </div>
            <div className="bg-[var(--bg-surface-2)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                {t("sec.honeypot")}
              </div>
              <div
                className={`mt-0.5 font-mono text-sm font-semibold ${
                  security.isHoneypot === true
                    ? "text-[var(--loss-text)]"
                    : security.isHoneypot === false
                      ? "text-[var(--profit-text)]"
                      : "text-[var(--text-muted)]"
                }`}
              >
                {security.isHoneypot === null
                  ? "Unknown"
                  : security.isHoneypot
                    ? t("sec.detected")
                    : t("sec.no")}
              </div>
            </div>
            <div className="bg-[var(--bg-surface-2)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                {t("sec.mintFreeze")}
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                {formatAuthorityShort(security.mintAuthority, t)} /{" "}
                {formatAuthorityShort(security.freezeAuthority, t)}
              </div>
            </div>
            <div className="bg-[var(--bg-surface-2)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                {t("sec.top10")}
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[var(--text-primary)]">
                {security.top10HoldersPct !== null
                  ? `${security.top10HoldersPct.toFixed(1)}%`
                  : "—"}
              </div>
            </div>
          </div>

          {security.checks.length > 0 && (
            <ul className="mt-3 divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)]">
              {security.checks.map((check) => {
                const isInfo = check.info === true;
                const isHard = check.hard !== false;
                return (
                  <li
                    key={check.id}
                    className={`flex items-start gap-2 bg-[var(--bg-surface-2)] px-3 py-2 text-[11px] ${
                      isInfo
                        ? "text-[var(--text-secondary)]"
                        : "text-[var(--text-body)]"
                    }`}
                  >
                    {isInfo ? (
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : check.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--profit-text)]" />
                    ) : isHard ? (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--loss-text)]" />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warn-text)]" />
                    )}
                    <span>{check.message}</span>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
            <AttributionBar items={security.attributions} compact />
          </div>
        </div>
      )}
    </div>
  );
}
