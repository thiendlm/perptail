"use client";

import { AGENT_AVATARS, agentInitials } from "@/lib/agentAvatars";
import { useI18n } from "@/lib/i18n";

/**
 * Square slot for the agent mascot: 28px in tables, 64px in the agent drawer.
 * Shows the registered image when there is one, otherwise the initials.
 */
export function AgentAvatar({
  slug,
  name,
  size = 28,
}: {
  slug: string;
  name: string;
  size?: number;
}) {
  const { t } = useI18n();
  const src = AGENT_AVATARS[slug];
  return (
    <span
      data-agent-avatar={slug}
      title={t("p.avatarSlot")}
      style={{ width: size, height: size, fontSize: size >= 48 ? 18 : 11 }}
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface-2)] font-mono font-medium text-[var(--text-secondary)]"
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" width={size} height={size} className="h-full w-full object-cover" />
      ) : (
        agentInitials(name)
      )}
    </span>
  );
}
