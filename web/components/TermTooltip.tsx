"use client";

import { useState, useRef, useEffect } from "react";
import { HelpCircle } from "lucide-react";

export type GlossaryKey =
  | "r"
  | "funding"
  | "basis"
  | "liquidation"
  | "inflation"
  | "markout"
  | "adverse_selection";

const GLOSSARY: Record<GlossaryKey, { title: string; body: string }> = {
  r: {
    title: "What is R (Risk Unit)?",
    body: "1R is the dollar amount you risk if your stop-loss hits. A +2R win earns twice your planned risk; -1R loses your planned risk. Measuring in R lets you compare setups fairly across coin prices and account sizes.",
  },
  funding: {
    title: "What is Funding?",
    body: "A periodic payment between longs and shorts (1h, 4h, or 8h depending on the venue) that keeps perpetual futures anchored to spot. Positive funding means longs pay shorts; high APR can quietly eat your R if you hold for days.",
  },
  basis: {
    title: "What is Basis?",
    body: "The percentage difference between the perpetual futures price and the spot index price: (Perp - Index) / Index. Positive basis means perps trade at a premium to spot.",
  },
  liquidation: {
    title: "What is Liquidation?",
    body: "The price where your margin is depleted and the exchange forcibly closes your position with extra penalty fees. Your stop-loss must always sit safely before the liquidation price.",
  },
  inflation: {
    title: "What is Claimed vs Real Inflation?",
    body: "Signal channels often count the highest target touched on 100% of the position with zero fees or funding. Real R accounts for partial take-profits, fees, funding, and worst-case same-minute ordering.",
  },
  markout: {
    title: "What is Markout?",
    body: "Where price sits 15m, 1h, or 4h after the fill, measured in R and independent of your TP/SL. Positive markout means price moved in your favor after entry; negative means price immediately moved against you.",
  },
  adverse_selection: {
    title: "What is Adverse Selection?",
    body: "The share of fills where price moved against your trade within the first hour (1h markout < 0). Above 50% means entries are being picked off right after filling.",
  },
};

interface TermTooltipProps {
  term: GlossaryKey;
  label?: string;
}

export function TermTooltip({ term, label }: TermTooltipProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);
  const entry = GLOSSARY[term];

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  return (
    <span ref={containerRef} className="relative inline-flex items-center gap-1">
      {label && <span>{label}</span>}
      <button
        type="button"
        aria-label={entry.title}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className="inline-flex h-4 w-4 items-center justify-center text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--accent)]"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute bottom-full left-1/2 z-50 mb-2 w-64 max-w-[calc(100vw-2rem)] -translate-x-1/2 border border-[var(--border-strong)] bg-[var(--bg-surface-3)] p-3 text-left font-sans text-xs font-normal leading-relaxed tracking-normal normal-case text-[var(--text-body)]"
        >
          <span className="mb-1 block font-semibold text-[var(--text-primary)]">
            {entry.title}
          </span>
          {entry.body}
        </span>
      )}
    </span>
  );
}
