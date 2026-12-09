"use client";

import type { ReactNode } from "react";

export interface PanelTab {
  key: string;
  label: string;
  /** Shown in parentheses after the label, e.g. "Leaderboard (5)". */
  count?: number | null;
}

interface PanelTabsProps {
  tabs: PanelTab[];
  active: string;
  onChange: (key: string) => void;
  ariaLabel: string;
  /** Optional controls aligned to the right of the tab row. */
  right?: ReactNode;
  idPrefix: string;
}

/** Panel header: tab titles with counts and a lime underline on the active one. */
export function PanelTabs({ tabs, active, onChange, ariaLabel, right, idPrefix }: PanelTabsProps) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4">
      <div role="tablist" aria-label={ariaLabel} className="pt-no-scrollbar -mb-px flex min-w-0 gap-4 overflow-x-auto">
        {tabs.map((tab) => {
          const selected = tab.key === active;
          return (
            <button
              key={tab.key}
              id={`${idPrefix}-tab-${tab.key}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`${idPrefix}-panel`}
              onClick={() => onChange(tab.key)}
              className={`shrink-0 whitespace-nowrap border-b-2 py-3 text-[13px] font-medium transition-colors ${
                selected
                  ? "border-[var(--accent)] text-[var(--text-primary)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {tab.label}
              {tab.count !== undefined && tab.count !== null && (
                <span className={`ml-1 font-mono text-[12px] ${selected ? "text-[var(--accent)]" : ""}`}>
                  ({tab.count})
                </span>
              )}
            </button>
          );
        })}
      </div>
      {right}
    </div>
  );
}
