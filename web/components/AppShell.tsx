"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import {
  Activity,
  FileSearch,
  LineChart,
  ShieldCheck,
  Sun,
  Moon,
  FlaskConical,
  ExternalLink,
} from "lucide-react";
import { useTheme } from "@/components/ThemeProvider";
import { isFixtureMode } from "@/lib/api";

const NAV_ITEMS = [
  { href: "/monitor", label: "Monitor", icon: Activity },
  { href: "/audit", label: "Audit", icon: FileSearch },
  { href: "/analyzer", label: "Analyzer", icon: LineChart },
  { href: "/trade", label: "Trade", icon: ShieldCheck },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const fixtureMode = isFixtureMode();

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {fixtureMode && (
        <div
          role="status"
          className="border-b border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-1.5 text-center text-xs font-medium text-[var(--warn-text)]"
        >
          <span className="inline-flex flex-wrap items-center justify-center gap-1.5">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span className="font-mono font-bold tracking-wide">
              DEMO FIXTURE
            </span>
            <span className="text-[var(--text-primary)]">
              Placeholder round numbers active (NEXT_PUBLIC_USE_FIXTURES=1) — not live market data.
            </span>
          </span>
        </div>
      )}

      <header className="sticky top-0 z-40 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
          {/* Brand + Devnet badge */}
          <div className="flex items-center gap-2.5">
            <Link
              href="/monitor"
              className="flex items-center gap-2 text-base font-bold tracking-tight text-[var(--text-primary)]"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--accent-border)] bg-[var(--accent-bg)] font-mono text-xs font-extrabold text-[var(--accent)]">
                PT
              </span>
              <span>PerpTail</span>
            </Link>
            <span
              title="Solana Devnet only — no real funds"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--solana-border)] bg-[var(--solana-bg)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--solana-text)]"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--solana)]" />
              DEVNET
            </span>
          </div>

          {/* Right controls (theme + wallet) */}
          <div className="flex items-center gap-2 sm:order-3">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              title={
                theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <div className="min-w-[116px]">
              {mounted ? (
                <WalletMultiButton />
              ) : (
                <div className="flex h-9 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 text-xs font-semibold text-[var(--text-secondary)]">
                  Select Wallet
                </div>
              )}
            </div>
          </div>

          {/* Navigation */}
          <nav
            aria-label="Primary navigation"
            className="grid w-full grid-cols-4 gap-1 border-t border-[var(--border-subtle)] pt-2 sm:order-2 sm:flex sm:w-auto sm:border-t-0 sm:pt-0"
          >
            {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
              const active =
                pathname === href || pathname?.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-3 sm:text-sm ${
                    active
                      ? "border border-[var(--accent-border)] bg-[var(--accent-bg)] text-[var(--accent)]"
                      : "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6">
        {children}
      </main>

      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-3 px-4 py-4 text-xs text-[var(--text-secondary)] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)] underline decoration-[var(--border-strong)] underline-offset-4 transition-colors hover:text-[var(--accent)]"
            >
              <span>Data provided by CoinGecko</span>
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--warn-text)]">
              Devnet only — no real funds
            </span>
          </div>
          <p className="text-[var(--text-muted)]">
            PerpTail audits perp signals honestly. Never mainnet, never real funds.
          </p>
        </div>
      </footer>
    </div>
  );
}
