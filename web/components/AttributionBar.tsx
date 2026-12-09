"use client";

import { ExternalLink } from "lucide-react";
import type { Attribution } from "@/lib/types";
import { dedupeAttributions } from "@/lib/attribution";

interface AttributionBarProps {
  items: Attribution[];
  compact?: boolean;
  bordered?: boolean;
  className?: string;
}

/**
 * Renders one or more API-provided attributions ({ text, url }) generically.
 * Keeps CoinGecko / GeckoTerminal links prominent and Binance-fallback labels distinct.
 */
export function AttributionBar({
  items,
  compact = false,
  bordered = false,
  className = "",
}: AttributionBarProps) {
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
              <span>{item.text}</span>
              <ExternalLink className="ml-1 inline-block h-3 w-3 align-[-2px]" />
            </a>
          );
        }

        return (
          <span
            key={item.text}
            className={`inline-flex items-center gap-1 font-sans font-medium ${colorClass} ${boxClass}`}
          >
            <span>{item.text}</span>
          </span>
        );
      })}
    </div>
  );
}
