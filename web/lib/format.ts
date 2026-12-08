/** Formatting and locale-safe numeric input helpers for PerpTail. */

import type { AuditSummary, AuditedTrade } from "@/lib/types";

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return `$${value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (abs >= 1) {
    return `$${value.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    })}`;
  }
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
  })}`;
}

export function formatUsdCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `$${(value / 1_000_000_000).toFixed(2)}B`;
  }
  if (abs >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    return `$${(value / 1_000).toFixed(1)}K`;
  }
  return `$${value.toFixed(0)}`;
}

export function formatPct(
  decimalRate: number | null | undefined,
  digits = 2,
  signed = false
): string {
  if (decimalRate === null || decimalRate === undefined || Number.isNaN(decimalRate)) {
    return "—";
  }
  const pct = decimalRate * 100;
  const sign = signed && pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(digits)}%`;
}

export function formatR(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}R`;
}

/** Formats signed R with a non-breaking space before "R" and typographic minus for negative values. */
export function formatSpacedR(value: number, digits = 2): string {
  const abs = Math.abs(value).toFixed(digits);
  if (value < 0) return `−${abs}\u00A0R`;
  if (value > 0) return `+${abs}\u00A0R`;
  return `0.${"0".repeat(digits)}\u00A0R`;
}

/** Returns the R gap between claimed and real totals, preferring the API field when present. */
export function getRGapTotal(summary: AuditSummary): number {
  if (
    typeof summary.r_gap_total === "number" &&
    Number.isFinite(summary.r_gap_total)
  ) {
    return summary.r_gap_total;
  }
  return summary.claimed_r_total - summary.real_r_total;
}

/**
 * Formats the losing-book comparison line required when inflation_x is null:
 * "Claimed +X R vs Real −Y R (gap Z R)".
 */
export function formatLosingBookGap(summary: AuditSummary): string {
  const gap = getRGapTotal(summary);
  return `Claimed ${formatSpacedR(summary.claimed_r_total)} vs Real ${formatSpacedR(summary.real_r_total)} (gap\u00A0${gap.toFixed(2)}\u00A0R)`;
}

/** Formats a price cleanly for pre-filling text inputs or URL params without float noise. */
export function formatInputNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return String(Number(value.toFixed(digits)));
}

/**
 * Locale-independent decimal input parser: always accepts "." decimals
 * regardless of browser locale (and also tolerates a single "," decimal).
 */
export function parseDecimal(raw: string): number {
  const trimmed = raw.trim().replace(/\s+/g, "");
  if (!trimmed) return Number.NaN;
  const normalized =
    trimmed.includes(",") && !trimmed.includes(".")
      ? trimmed.replace(",", ".")
      : trimmed;
  if (!/^[+-]?\d*(?:\.\d*)?$/.test(normalized) || normalized === "." || normalized === "-" || normalized === "+") {
    return Number.NaN;
  }
  return Number(normalized);
}

/** Keeps user typing smooth for locale-independent decimal text fields. */
export function sanitizeDecimalInput(raw: string): string {
  return raw.replace(/[^0-9.,]/g, "");
}

/** Computes weighted exit price from non-entry fills when available. */
export function getTradeExitPrice(trade: AuditedTrade): number | null {
  const exits = (trade.fills ?? []).filter((f) => f.kind !== "entry");
  if (exits.length === 0) return null;
  const totalSize = exits.reduce((acc, f) => acc + f.size, 0);
  if (totalSize <= 0) return exits[exits.length - 1]?.price ?? null;
  return exits.reduce((acc, f) => acc + f.price * f.size, 0) / totalSize;
}

/** Computes hold duration in hours between first entry fill (or posted_at) and exit_at. */
export function getTradeHoldHours(trade: AuditedTrade): number | null {
  if (!trade.exit_at) return null;
  const firstEntry = (trade.fills ?? []).find((f) => f.kind === "entry")?.t;
  const startMs = Date.parse(firstEntry ?? trade.posted_at);
  const endMs = Date.parse(trade.exit_at);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    return null;
  }
  return (endMs - startMs) / 3_600_000;
}

export function formatHoldDuration(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${Math.round(hours)}h`;
}

export function formatUtcTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatShortDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toISOString().slice(5, 16).replace("T", " ");
}

/** Converts ISO-8601 UTC string or unix seconds to UTCTimestamp seconds for lightweight-charts. */
export function toUnixSeconds(t: string | number): number {
  if (typeof t === "number") {
    return t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
  }
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
}
