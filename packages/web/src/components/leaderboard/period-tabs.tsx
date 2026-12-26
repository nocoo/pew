"use client";

import { SegmentControl } from "@nocoo/basalt/components/segment-control";
import type { LeaderboardPeriod } from "@/hooks/use-leaderboard";
import type { ProfileDialogTab } from "@/components/user-profile-dialog";

// ---------------------------------------------------------------------------
// Constants (re-exported for consumers)
// ---------------------------------------------------------------------------

const PERIODS: { value: LeaderboardPeriod; label: string; shortLabel: string }[] = [
  { value: "week", label: "Last 7 Days", shortLabel: "7D" },
  { value: "month", label: "Last 30 Days", shortLabel: "30D" },
  { value: "all", label: "All Time", shortLabel: "All" },
];

/** Map leaderboard period to profile dialog tab */
export const PERIOD_TO_TAB: Record<LeaderboardPeriod, ProfileDialogTab> = {
  week: "7d",
  month: "30d",
  all: "total",
};

// ---------------------------------------------------------------------------
// PeriodTabs
// ---------------------------------------------------------------------------

export function PeriodTabs({
  value,
  onChange,
}: {
  value: LeaderboardPeriod;
  onChange: (p: LeaderboardPeriod) => void;
}) {
  return (
    <SegmentControl
      aria-label="Time period"
      appearance="surface"
      fullWidth
      className="flex-1"
      value={value}
      onValueChange={(next) => onChange(next as LeaderboardPeriod)}
      options={PERIODS.map((p) => ({
        value: p.value,
        label: (
          <>
            <span className="sm:hidden">{p.shortLabel}</span>
            <span className="hidden sm:inline">{p.label}</span>
          </>
        ),
      }))}
    />
  );
}
