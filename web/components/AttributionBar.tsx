"use client";

import { ExternalLink } from "lucide-react";
import type { Attribution } from "@/lib/types";
import { dedupeAttributions } from "@/lib/attribution";
import { useI18n, type TFunction } from "@/lib/i18n";

interface AttributionBarProps {
  items: Attribution[];
  compact?: boolean;
  bordered?: boolean;
  className?: string;
}

/**
 * Translates complementary non-CoinGecko API labels while keeping required
 * CoinGecko and GeckoTerminal attributions verbatim in English.
 */
function formatAttributionText(item: Attribution, t: TFunction): string {
  const lower = item.text.toLowerCase();
  if (lower.includes("coingecko api") || lower.includes("geckoterminal")) {
    return item.text;
  }
  if (
    item.source === "venue-api" ||
    lower.includes("funding intervals from the binance")
  ) {
    return t("attr.venueApi");
  }
  if (lower.includes("complementary data from the binance")) {
    return t("attr.binance");
  }
  if (lower.includes("fallback candles by binance")) {
    return t("attr.binanceFallback");
  }
  if (lower.includes("funding by binance")) {
    return t("attr.fundingBinance");
  }
  return item.text;
}

/**
 * Renders one or more API-provided attributions ({ text, url }) generically.
 * Keeps CoinGecko / GeckoTerminal links verbatim in English and translates complementary labels.
 */
export function AttributionBar({
  items,
  compact = false,
  bordered = false,
  className = "",
}: AttributionBarProps) {
  const { t } = useI18n();
  const deduped = dedupeAttributions(items);
  if (deduped.length === 0) return null;

  return (
    <div
      className={`flex flex-wrap items-center gap-y-1 text-xs ${
        compact ? "gap-x-2.5" : "gap-x-3.5"
      } ${className}`}
    >
      {deduped.map((item) => {
        const isNonCoinGecko =
          item.source === "binance" ||
          item.source === "venue-api" ||
          item.text.toLowerCase().includes("binance") ||
          item.text.toLowerCase().includes("not coingecko");
        const label = formatAttributionText(item, t);
        const colorClass = isNonCoinGecko
          ? "text-[var(--warn-text)]"
          : "text-[var(--accent)]";
        const boxClass = bordered
          ? "border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1"
          : "";

        if (item.url) {
          return (
            <a
              key={`${item.text}|${item.url}`}
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline font-sans font-medium leading-snug transition-opacity duration-150 hover:underline ${colorClass} ${boxClass}`}
            >
              <span>{label}</span>
              <ExternalLink className="ml-1 inline-block h-3 w-3 align-[-2px]" />
            </a>
          );
        }

        return (
          <span
            key={item.text}
            className={`inline-flex items-center gap-1 font-sans font-medium ${colorClass} ${boxClass}`}
          >
            <span>{label}</span>
          </span>
        );
      })}
    </div>
  );
}
