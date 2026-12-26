/**
 * Shared season status configuration.
 *
 * Centralizes status-based colors and labels used across:
 * - status-badge.tsx
 * - seasons/page.tsx (TimelineDot)
 * - seasons/[slug]/page.tsx (live/final pills)
 */

import type { SeasonStatus } from "@pew/core";

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const STATUS_LABELS: Record<SeasonStatus, string> = {
  active: "Active",
  upcoming: "Upcoming",
  ended: "Ended",
};

// ---------------------------------------------------------------------------
// Badge styles (Tailwind classes for StatusBadge)
// ---------------------------------------------------------------------------

export const STATUS_BADGE_STYLES: Record<SeasonStatus, string> = {
  active: "bg-basalt-success-tint text-basalt-success border-basalt-success/25",
  upcoming: "bg-basalt-info-tint text-basalt-info border-basalt-info/25",
  ended: "bg-basalt-muted text-basalt-muted-foreground border-basalt-border",
};

// ---------------------------------------------------------------------------
// Timeline dot colors (for seasons list page)
// ---------------------------------------------------------------------------

export const TIMELINE_DOT_COLORS: Record<SeasonStatus, string> = {
  active: "bg-basalt-success-solid",
  upcoming: "bg-basalt-info-solid",
  ended: "bg-basalt-muted-foreground",
};

// ---------------------------------------------------------------------------
// Pill styles (for live/final indicators on season detail page)
// ---------------------------------------------------------------------------

export const LIVE_PILL_STYLE =
  "border-basalt-success/25 bg-basalt-success-tint text-basalt-success";

export const FINAL_PILL_STYLE = "border-basalt-border bg-basalt-muted text-basalt-muted-foreground";
