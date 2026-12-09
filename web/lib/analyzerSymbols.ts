/**
 * Pure helpers for the Analyzer token picker. No React and no "@/..." imports so `node --test` can load it.
 */

/** Well-known Binance USDT-M perps, shown next to the symbols the API already tracks. */
export const MORE_PERPS: readonly string[] = [
  "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TON", "SUI", "APT", "ARB", "OP",
  "NEAR", "LTC", "DOT", "BCH", "ATOM", "INJ", "TIA", "SEI", "WLD", "HYPE", "ENA", "AAVE", "UNI",
  "FIL", "TRX", "WIF", "JUP", "1000PEPE", "1000BONK", "1000SHIB", "1000FLOKI",
];

/** Binance lists these memecoins with a 1000x multiplier prefix. */
export const THOUSAND_PREFIX_BASES: readonly string[] = [
  "PEPE", "BONK", "SHIB", "FLOKI", "LUNC", "XEC", "SATS", "RATS", "CAT", "CHEEMS", "X", "WHY",
];

/** Normalise user input: "doge", "DOGEUSDT", "doge-perp" -> "DOGE". */
export function normalizeSymbol(input: string): string {
  return input.trim().toUpperCase().replace(/[-_ ]?(USDT|PERP)$/, "");
}

/**
 * If a lookup failed, suggest the symbol Binance probably uses.
 * "PEPE" -> "1000PEPE", "1000PEPE" -> "PEPE"; null when no suggestion applies.
 */
export function suggestBinanceAlias(symbol: string): string | null {
  const clean = normalizeSymbol(symbol);
  if (THOUSAND_PREFIX_BASES.includes(clean)) return `1000${clean}`;
  const stripped = clean.replace(/^1000(?=[A-Z])/, "");
  if (stripped !== clean && stripped.length > 0) return stripped;
  return null;
}

/** Merge monitor symbols (first) with the well-known list, deduplicated. */
export function buildTokenOptions(
  monitorSymbols: readonly string[]
): Array<{ symbol: string; group: "monitor" | "more" }> {
  const seen = new Set<string>();
  const out: Array<{ symbol: string; group: "monitor" | "more" }> = [];
  for (const raw of monitorSymbols) {
    const symbol = normalizeSymbol(raw);
    if (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      out.push({ symbol, group: "monitor" });
    }
  }
  for (const symbol of MORE_PERPS) {
    if (!seen.has(symbol)) {
      seen.add(symbol);
      out.push({ symbol, group: "more" });
    }
  }
  return out;
}
