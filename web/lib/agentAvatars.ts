/**
 * Agent avatar images. The owner will supply gecko mascots later:
 * drop PNG/SVG files in web/public/agents/ and add `slug: "/agents/<file>"` here.
 * Until then a neutral initials tile fills the slot.
 */
export const AGENT_AVATARS: Record<string, string> = {};

/** Two-letter initials from an agent name ("Confluence Baseline" -> "CB"). */
export function agentInitials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  const letters = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : name.slice(0, 2);
  return letters.toUpperCase();
}
