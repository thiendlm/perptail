"use client";

import { useState, type ComponentProps } from "react";
import { DriftExecutionPanel } from "@/components/DriftExecutionPanel";
import { PacificaExecutionPanel } from "@/components/PacificaExecutionPanel";

type Venue = "pacifica" | "drift";

const VENUES: { id: Venue; label: string }[] = [
  { id: "pacifica", label: "Pacifica testnet" },
  { id: "drift", label: "Drift devnet" },
];

type ExecutionVenueTabsProps = ComponentProps<typeof DriftExecutionPanel> & {
  /** Venue selected in the risk form (passed to Pacifica for a mismatch warning). */
  riskVenue?: string;
};

/**
 * Execution venues for the Trade page. Pacifica testnet is the primary venue
 * (live testnet oracles); Drift devnet stays available as the second tab.
 */
export function ExecutionVenueTabs({ riskVenue, ...props }: ExecutionVenueTabsProps) {
  const [venue, setVenue] = useState<Venue>("pacifica");

  return (
    <div>
      <div role="tablist" aria-label="Execution venue" className="mb-2 flex gap-1">
        {VENUES.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={venue === v.id}
            onClick={() => setVenue(v.id)}
            className={`px-3 py-1.5 text-xs font-medium ${
              venue === v.id ? "pt-btn-primary" : "pt-btn-ghost"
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
