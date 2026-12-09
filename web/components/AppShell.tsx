"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Sun, Moon, FlaskConical, ExternalLink } from "lucide-react";
import { useTheme } from "@/components/ThemeProvider";
import { LANGUAGES, useI18n, type TranslationKey } from "@/lib/i18n";
import { getArenaFixtureMetadata, isFixtureMode } from "@/lib/api";

const NAV_ITEMS: ReadonlyArray<{ href: string; labelKey: TranslationKey }> = [
  { href: "/arena", labelKey: "nav.arena" },
  { href: "/monitor", labelKey: "nav.monitor" },
  { href: "/audit", labelKey: "nav.audit" },
  { href: "/analyzer", labelKey: "nav.analyzer" },
  { href: "/trade", labelKey: "nav.trade" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();
  const { lang, setLang, t } = useI18n();
  const [mounted, setMounted] = useState(false);
  const fixtureMode = isFixtureMode();
  const isArenaRecordedSnapshot =
    pathname?.startsWith("/arena") &&
    getArenaFixtureMetadata().snapshot_mode === "recorded_snapshot";

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-body)]">
      {fixtureMode && !isArenaRecordedSnapshot && (
        <div
          role="status"
          className="border-b border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-1.5 text-center text-xs font-medium text-[var(--warn-text)]"
        >
          <span className="inline-flex flex-wrap items-center justify-center gap-2">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em]">
              [ DEMO FIXTURE ]
            </span>
            <span className="text-[var(--text-body)]">
              Placeholder round numbers active (NEXT_PUBLIC_USE_FIXTURES=1) — not live market data.
            </span>
          </span>
        </div>
      )}

      <header className="sticky top-0 z-40 border-b border-[var(--border-subtle)] bg-[var(--bg-void)]">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          {/* Brand tile + PT Serif wordmark + Devnet status pill */}
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="group flex items-center gap-2.5 text-[var(--text-primary)]"
            >
              <span
                className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-[var(--accent-strong)] font-serif text-lg leading-none text-black transition-transform duration-150 group-hover:scale-[1.03]"
                style={{ boxShadow: "var(--glow-lime)" }}
              >
                P
              </span>
              <span className="font-serif text-[21px] font-normal tracking-[-0.02em] text-[var(--text-primary)]">
                PerpTail
              </span>
            </Link>
            <span
              title={t("nav.devnetTitle")}
              className="pt-pill hidden border border-[var(--accent-border)] text-[var(--accent)] sm:inline-flex"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              {t("nav.devnet")}
            </span>
          </div>

          {/* Right controls (theme toggle + wallet) */}
          <div className="flex items-center gap-2 sm:order-3">
            <div
              role="group"
              aria-label={t("nav.language")}
              className="inline-flex h-9 items-center rounded-[4px] border border-[var(--border-strong)] p-0.5"
            >
              {LANGUAGES.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => setLang(l.code)}
                  aria-pressed={lang === l.code}
                  lang={l.html}
                  className={`h-full rounded-[3px] px-2 font-sans text-[12px] font-medium transition-colors duration-150 ${
                    lang === l.code
                      ? "bg-[var(--accent-strong)] text-black"
                      : "text-[var(--text-secondary)] hover:text-[var(--accent)]"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === "dark" ? t("nav.toLight") : t("nav.toDark")
              }
              title={
                theme === "dark" ? t("nav.toLight") : t("nav.toDark")
              }
              className="inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-[var(--border-strong)] bg-transparent text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <div className="min-w-[120px]">
              {mounted ? (
                <WalletMultiButton />
              ) : (
                <div className="flex h-9 items-center justify-center rounded-[4px] border border-[var(--accent-border)] px-3 text-[12px] font-medium uppercase tracking-[0.1em] text-[var(--accent)]">
                  {t("nav.selectWallet")}
                </div>
              )}
            </div>
          </div>

          {/* Ghost top-bar navigation (5 tabs + Home logo = 6 items) */}
          <nav
            aria-label={t("nav.primary")}
            className="grid w-full grid-cols-5 border-t border-[var(--border-subtle)] pt-2.5 sm:order-2 sm:flex sm:w-auto sm:items-center sm:gap-6 sm:border-t-0 sm:pt-0 lg:gap-7"
          >
            {NAV_ITEMS.map(({ href, labelKey }) => {
              const active =
                pathname === href || pathname?.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`relative py-1.5 text-center font-sans text-[11px] font-medium uppercase tracking-[0.11em] transition-colors duration-150 sm:text-[13px] sm:tracking-[0.18em] ${
                    active
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-primary)] hover:text-[var(--accent)]"
                  }`}
                >
                  <span>{t(labelKey)}</span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-1 bottom-0 h-[2px] bg-[var(--accent)] sm:inset-x-0"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-8 sm:px-6 sm:py-10">
        {children}
      </main>

      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-void)]">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-3 px-4 py-5 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] underline decoration-[var(--border-muted)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
            >
              <span>Data by CoinGecko API</span>
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href="https://www.geckoterminal.com"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)] underline decoration-[var(--border-muted)] underline-offset-4 transition-colors duration-150 hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
            >
              <span>On-chain data provided by GeckoTerminal</span>
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
              {t("nav.devnetOnly")}
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            {t("nav.footerNote")}
          </p>
        </div>
      </footer>
    </div>
  );
}
