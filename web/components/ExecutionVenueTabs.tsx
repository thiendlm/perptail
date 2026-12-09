"use client";

import { useI18n } from "@/lib/i18n";
import type { ComponentProps } from "react";
import { DriftExecutionPanel } from "@/components/DriftExecutionPanel";
import { PacificaExecutionPanel } from "@/components/PacificaExecutionPanel";

type Venue = "pacifica" | "drift";

const VENUES: { id: Venue; label: string }[] = [
  { id: "pacifica", label: "Pacifica testnet" },
  { id: "drift", label: "Drift devnet" },
];

type ExecutionVenueTabsProps = ComponentProps<typeof DriftExecutionPanel> & {
  /** Venue selected in the risk form; it picks the tab, so the checks match the executing venue. */
  riskVenue: string;
  /** Called when the user picks a tab, so the risk form switches to the same venue. */
  onVenueChange: (venue: Venue) => void;
};

/** The execution tab for a risk-form venue (a venue we cannot execute on shows Pacifica). */
function executionTabFor(riskVenue: string): Venue {
  return riskVenue === "drift" ? "drift" : "pacifica";
}

/**
 * Execution venues for the Trade page. Pacifica testnet is the primary venue
 * (live testnet oracles); Drift devnet stays available as the second tab.
 * The active tab and the risk form's venue are one value, owned by the page.
 */
export function ExecutionVenueTabs({
  riskVenue,
  onVenueChange,
  ...props
}: ExecutionVenueTabsProps) {
  const { t } = useI18n();
  const venue = executionTabFor(riskVenue);

  return (
    <div>
      <div
        role="tablist"
        aria-label={t("tr.venueAria")}
        className="mb-3 inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
      >
        {VENUES.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={venue === v.id}
            onClick={() => onVenueChange(v.id)}
            className={`px-3.5 py-1.5 font-sans text-xs transition-colors ${
              venue === v.id
                ? "bg-[var(--accent-strong)] font-semibold text-black"
                : "font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>
      {venue === "pacifica" ? (
        <PacificaExecutionPanel
          blocked={props.blocked}
          blockedReasons={props.blockedReasons}
          symbol={props.symbol}
          side={props.side}
          suggestedBaseSize={props.suggestedBaseSize}
          leverage={props.leverage}
          riskVenue={riskVenue}
          onRecheckRisk={props.onRecheckRisk}
        />
      ) : (
        <DriftExecutionPanel {...props} />
      )}
    </div>
  );
}
