/**
 * Attribution helpers enforcing CoinGecko API & GeckoTerminal attribution rules
 * and ensuring Binance-fallback data is clearly labelled as Binance (never CoinGecko).
 */
import type { Attribution } from "@/lib/types";

export const COINGECKO_API_ATTRIBUTION: Attribution = {
  text: "Data by CoinGecko API",
  url: "https://www.coingecko.com/en/api",
};

export const GECKOTERMINAL_ATTRIBUTION: Attribution = {
  text: "On-chain data provided by GeckoTerminal",
  url: "https://www.geckoterminal.com",
};

export const BINANCE_ATTRIBUTION: Attribution = {
  source: "binance",
  text: "Complementary data from the Binance public futures API (not CoinGecko)",
  url: "https://developers.binance.com/docs/derivatives/usds-margined-futures",
};

/** Returns true when a source or detail string indicates CoinGecko on-chain / GeckoTerminal data. */
export function isOnchainSource(
  source?: string | null,
  detail?: string | null
): boolean {
  const combined = `${source ?? ""} ${detail ?? ""}`.toLowerCase();
  return (
    combined.includes("onchain") ||
    combined.includes("on-chain") ||
    combined.includes("geckoterminal") ||
    combined.includes("pool")
  );
}

/** Returns true when a source or detail string indicates Binance data. */
export function isBinanceSource(
  source?: string | null,
  detail?: string | null
): boolean {
  const combined = `${source ?? ""} ${detail ?? ""}`.toLowerCase();
  return combined.includes("binance");
}

/** Formats a human-readable source badge label (Binance fallback is always labelled Binance, never CoinGecko). */
export function formatCandleSourceLabel(
  source?: string | null,
  detail?: string | null
): string {
  if (isBinanceSource(source, detail)) {
    return "Binance";
  }
  if (isOnchainSource(source, detail)) {
    return "GeckoTerminal (On-chain)";
  }
  if ((source ?? "").toLowerCase().includes("coingecko")) {
    return "CoinGecko API";
  }
  return source || "Unknown";
}

/** Formats a funding source string cleanly, ensuring Binance fallback is labelled Binance. */
export function formatFundingSourceLabel(fundingSource?: string | null): string {
  if (!fundingSource) return "Unavailable";
  const lower = fundingSource.toLowerCase();
  if (lower.includes("binance")) {
    return "Binance";
  }
  if (lower.includes("coingecko")) {
    return "CoinGecko API";
  }
  if (lower.includes("drift")) {
    return "Drift";
  }
  return fundingSource;
}

/** Normalizes legacy CoinGecko text while preserving any distinct API-supplied attributions. */
function normalizeAttributionItem(item: Attribution): Attribution | null {
  const text = (item.text ?? "").trim();
  const url = typeof item.url === "string" && item.url.trim() ? item.url.trim() : null;
  if (!text) return null;
  if (text.toLowerCase() === "data provided by coingecko") {
    return {
      source: item.source ?? "coingecko",
      text: COINGECKO_API_ATTRIBUTION.text,
      url: url ?? COINGECKO_API_ATTRIBUTION.url,
    };
  }
  return { source: item.source, text, url };
}

/** Deduplicates attribution entries preserving order. */
export function dedupeAttributions(items: Attribution[]): Attribution[] {
  const seen = new Set<string>();
  const out: Attribution[] = [];
  for (const raw of items) {
    const item = normalizeAttributionItem(raw);
    if (!item) continue;
    const key = `${item.text.toLowerCase()}|${(item.url ?? "").toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * Resolves the attributions to render for an API response block.
 * Priority:
 * 1. Explicit `attributions: [{text, url}]` array from the API (rendered generically).
 * 2. Fallback list computed by the caller (e.g. for on-chain or Binance-fallback responses).
 * 3. Legacy singular `attribution: {text, url}` if no explicit fallback overrides it.
 */
export function resolveAttributions(options: {
  attributions?: Attribution[] | null;
  attribution?: Attribution | null;
  fallback?: Attribution[];
  preferFallbackOverLegacy?: boolean;
}): Attribution[] {
  const { attributions, attribution, fallback, preferFallbackOverLegacy } =
    options;

  if (Array.isArray(attributions) && attributions.length > 0) {
    const cleaned = dedupeAttributions(attributions);
    if (cleaned.length > 0) return cleaned;
  }

  if (preferFallbackOverLegacy && fallback && fallback.length > 0) {
    return dedupeAttributions(fallback);
  }

  if (attribution && attribution.text) {
    return dedupeAttributions([attribution]);
  }

  if (fallback && fallback.length > 0) {
    return dedupeAttributions(fallback);
  }

  return [COINGECKO_API_ATTRIBUTION];
}
