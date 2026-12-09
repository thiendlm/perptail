"use client";

import { useState, useRef, useEffect } from "react";
import { HelpCircle } from "lucide-react";
import { useI18n, type TranslationKey } from "@/lib/i18n";

export type GlossaryKey =
  | "r"
  | "funding"
  | "basis"
  | "liquidation"
  | "inflation"
  | "markout"
  | "adverse_selection";

const GLOSSARY_KEYS: Record<GlossaryKey, { title: TranslationKey; body: TranslationKey }> = {
  r: { title: "g.r.title", body: "g.r.body" },
  funding: { title: "g.funding.title", body: "g.funding.body" },
  basis: { title: "g.basis.title", body: "g.basis.body" },
  liquidation: { title: "g.liquidation.title", body: "g.liquidation.body" },
  inflation: { title: "g.inflation.title", body: "g.inflation.body" },
  markout: { title: "g.markout.title", body: "g.markout.body" },
  adverse_selection: { title: "g.adverse.title", body: "g.adverse.body" },
};

interface TermTooltipProps {
  term: GlossaryKey;
  label?: string;
}

export function TermTooltip({ term, label }: TermTooltipProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);
  const { t } = useI18n();
  const entry = {
    title: t(GLOSSARY_KEYS[term].title),
    body: t(GLOSSARY_KEYS[term].body),
  };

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
