"use client";

import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Info,
  RefreshCw,
} from "lucide-react";
import type { NormalizedTokenSecurity } from "@/lib/types";
import { useI18n, type TFunction } from "@/lib/i18n";
import { AttributionBar } from "@/components/AttributionBar";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
} from "@/lib/attribution";

interface TokenSecurityPanelProps {
  symbol: string;
  security: NormalizedTokenSecurity | null;
  loading?: boolean;
  error?: string | null;
}

function formatAuthority(value: boolean | null, t: TFunction): {
  label: string;
  tone: string;
} {
  if (value === null) {
    return { label: t("sec.unknown"), tone: "text-[var(--text-muted)]" };
  }
  if (value) {
    return { label: t("dr.active"), tone: "text-[var(--warn-text)]" };
  }
  return { label: t("sec.revoked"), tone: "text-[var(--profit-text)]" };
}

function truncateAddress(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-6)}`;
}

function formatVerdictHeadline(
  security: NormalizedTokenSecurity,
  t: TFunction
): string | null {
  const raw = security.verdictLines[0];
  if (!raw) return null;
  const cautionMatch = /^CAUTION:\s*(\d+)\s+warning/i.exec(raw);
  if (cautionMatch) {
    return t("sec.verdictCaution", { n: cautionMatch[1]! });
  }
  const blockMatch = /^BLOCK:\s*(\d+)/i.exec(raw);
  if (blockMatch) {
    return t("sec.verdictBlock", { n: blockMatch[1]! });
  }
  if (/^(PASS:|No red flags|No security flags)/i.test(raw)) {
    return t("sec.verdictPass");
  }
  if (security.verdict === "warn") {
    const n = security.checks.filter((c) => !c.ok && !c.info).length;
    if (n > 0) return t("sec.verdictCaution", { n });
  }
  if (security.verdict === "danger") {
    const n = security.checks.filter((c) => !c.ok && c.hard !== false && !c.info).length;
    if (n > 0) return t("sec.verdictBlock", { n });
  }
  return raw;
}

/**
 * Dedicated "Token security (Solana)" panel on the Trade page.
 * Displays on-chain honeypot, mint/freeze authority, GT score, and holder concentration checks,
 * along with explicit CoinGecko API + GeckoTerminal on-chain attribution.
 */
export function TokenSecurityPanel({
  symbol,
  security,
  loading = false,
  error = null,
}: TokenSecurityPanelProps) {
  const { t } = useI18n();
  const cleanSymbol = symbol.trim().toUpperCase() || "SOL";
  const attributions = security?.attributions ?? [
    COINGECKO_API_ATTRIBUTION,
    GECKOTERMINAL_ATTRIBUTION,
  ];

  const mintAuth = formatAuthority(security?.mintAuthority ?? null, t);
  const freezeAuth = formatAuthority(security?.freezeAuthority ?? null, t);

  return (
    <section
      id="token-security"
      className={`pt-card p-5 ${
        security?.verdict === "danger"
          ? "border-[var(--loss-border)]"
          : security?.verdict === "warn"
            ? "border-[var(--warn-border)]"
            : ""
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              {t("sec.title")}
              {security?.tokenName ? (
                <span className="ml-2 font-sans text-sm text-[var(--text-secondary)]">
                  · {security.tokenName}
                </span>
              ) : null}
            </h2>
            {security?.gtVerified && (
              <span className="rounded-[2px] border border-[var(--profit-border)] bg-[var(--profit-bg)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--profit-text)]">
                {t("sec.gtVerified")}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {loading ? (
            <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-secondary)]">
              <RefreshCw className="h-3 w-3 animate-spin" />
              <span>{t("sec.scanning", { sym: cleanSymbol })}</span>
            </span>
          ) : security?.verdict === "danger" ? (
            <span className="pt-pill border border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]">
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>{t("sec.high")}</span>
            </span>
          ) : security?.verdict === "warn" ? (
            <span className="pt-pill border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{t("sec.caution")}</span>
            </span>
          ) : security?.verdict === "pass" ? (
            <span className="pt-pill border border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{t("sec.passed")}</span>
            </span>
          ) : security?.verdict === "not_solana" ? (
            <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-secondary)]">
              <Info className="h-3.5 w-3.5" />
              <span>{t("sec.notSpl")}</span>
            </span>
          ) : (
            <span className="pt-pill border border-[var(--border-strong)] text-[var(--text-muted)]">
              <Info className="h-3.5 w-3.5" />
              <span>{t("tr.unavailable")}</span>
            </span>
          )}
        </div>
      </div>

      {error && (
        <div
          role="status"
          className="mt-4 flex items-start gap-2 border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-xs text-[var(--warn-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("sec.failed", { err: error })}</span>
        </div>
      )}

      {!loading && !error && !security && (
        <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
          {t("sec.noDataA")}{" "}
          <span className="font-mono font-semibold text-[var(--text-primary)]">
            {cleanSymbol}
          </span>{" "}
          {t("sec.noDataB")}{" "}
          <code className="font-mono text-[11px] text-[var(--text-primary)]">
            GET /api/token-security
          </code>{" "}
          {t("sec.noDataC")}
        </div>
      )}

      {security && !security.isSolana && (
        <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
          {security.note ??
            t("sec.notSolana", { sym: security.symbol })}
        </div>
      )}

      {security && security.isSolana && (
        <>
          {/* 4-cell metric summary grid */}
          <div className="mt-4 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)]">
            <div className="bg-[var(--bg-surface-2)] p-3">
              <div className="text-xs text-[var(--text-secondary)]">
                {t("sec.honeypot")}
              </div>
              <div
                className={`mt-1 font-mono text-lg font-semibold ${
                  security.isHoneypot === true
                    ? "text-[var(--loss-text)]"
                    : security.isHoneypot === false
                      ? "text-[var(--profit-text)]"
                      : "text-[var(--text-muted)]"
                }`}
              >
                {security.isHoneypot === null
                  ? t("sec.unknown")
                  : security.isHoneypot
                    ? t("sec.detected")
                    : t("sec.no")}
              </div>
              <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {t("sec.hardBlock")}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-3">
              <div className="text-xs text-[var(--text-secondary)]">
                {t("sec.gtScore")}
              </div>
              <div
                className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                  security.gtScore === null
                    ? "text-[var(--text-muted)]"
                    : security.gtScore >= 70
                      ? "text-[var(--profit-text)]"
                      : security.gtScore >= 50
                        ? "text-[var(--warn-text)]"
                        : "text-[var(--loss-text)]"
                }`}
              >
                {security.gtScore !== null
                  ? `${Math.round(security.gtScore)} / 100`
                  : "—"}
              </div>
              <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {t("sec.gtDesc")}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-3">
              <div className="text-xs text-[var(--text-secondary)]">
                {t("sec.mintFreeze")}
              </div>
              <div className="mt-1 font-mono text-sm font-semibold">
                <span className={mintAuth.tone}>{mintAuth.label}</span>
                <span className="mx-1 text-[var(--text-muted)]">/</span>
                <span className={freezeAuth.tone}>{freezeAuth.label}</span>
              </div>
              <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {t("sec.spl")}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-3">
              <div className="text-xs text-[var(--text-secondary)]">
                {t("sec.top10")}
              </div>
              <div
                className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                  security.top10HoldersPct === null
                    ? "text-[var(--text-muted)]"
                    : security.top10HoldersPct > 50
                      ? "text-[var(--warn-text)]"
                      : "text-[var(--text-primary)]"
                }`}
              >
                {security.top10HoldersPct !== null
                  ? `${security.top10HoldersPct.toFixed(1)}%`
                  : "—"}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                {security.developerHoldingPct !== null
                  ? t("sec.dev", { v: security.developerHoldingPct.toFixed(1) })
                  : security.holdersCount !== null
                    ? t("sec.holders", { n: security.holdersCount.toLocaleString("en-US") })
                    : t("sec.supply")}
              </div>
            </div>
          </div>

          {security.verdictLines.length > 0 && (
            <div
              className={`mt-3 border px-3.5 py-2.5 text-xs leading-relaxed ${
                security.verdict === "danger"
                  ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                  : security.verdict === "warn"
                    ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-void)] text-[var(--text-body)]"
              }`}
            >
              {formatVerdictHeadline(security, t)}
            </div>
          )}

          {/* Individual check rows */}
          {security.checks.length > 0 && (
            <ul className="mt-4 divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)]">
              {security.checks.map((check) => {
                const isInfo = check.info === true;
                const isHard = check.hard !== false;
                const rowTone = isInfo
                  ? "bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                  : check.ok
                    ? "bg-[var(--bg-surface-2)] text-[var(--text-body)]"
                    : isHard
                      ? "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                      : "bg-[var(--warn-bg)] text-[var(--warn-text)]";

                return (
                  <li
                    key={check.id}
                    className={`flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs ${rowTone}`}
                  >
                    <div className="flex items-start gap-2.5">
                      {isInfo ? (
                        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      ) : check.ok ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--profit-text)]" />
                      ) : isHard ? (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--loss-text)]" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn-text)]" />
                      )}
                      <span className="leading-relaxed">{check.message}</span>
                    </div>
                    <span
                      className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${
                        isInfo
                          ? "border-[var(--border-subtle)] text-[var(--text-muted)]"
                          : isHard
                            ? check.ok
                              ? "border-[var(--border-strong)] text-[var(--text-secondary)]"
                              : "border-[var(--loss-border)] text-[var(--loss-text)]"
                            : "border-[var(--warn-border)] text-[var(--warn-text)]"
                      }`}
                    >
                      {isInfo ? t("tr.info") : isHard ? t("tr.hard") : t("tr.soft")}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {security.note && (
            <p className="mt-3 text-xs text-[var(--text-muted)]">
              {security.note}
            </p>
          )}
        </>
      )}

      {/* Footer with mint address + visible CoinGecko API / GeckoTerminal attribution */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        {security?.mint ? (
          <span
            title={security.mint}
            className="font-mono text-xs text-[var(--text-muted)]"
          >
            {t("sec.mint")} {truncateAddress(security.mint)}
          </span>
        ) : (
          <span className="font-mono text-xs text-[var(--text-muted)]">
            {t("sec.network")}
          </span>
        )}
        <AttributionBar items={attributions} compact />
      </div>
    </section>
  );
}
