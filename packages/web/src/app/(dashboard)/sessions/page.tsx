"use client";

import { useState, useMemo } from "react";
import { Zap, Brain } from "@nocoo/basalt/icons";
import { useSessionData } from "@/hooks/use-session-data";
import { useTzOffset } from "@/hooks/use-tz-offset";
import { ErrorBanner } from "@/components/error-banner";
import { useSessionUsageProfile } from "@/hooks/use-session-usage-profile";
import { useDeviceData } from "@/hooks/use-device-data";
import { SessionOverview } from "@/components/dashboard/session-overview";
import { StatCard, StatGrid } from "@/components/dashboard/stat-card";
import { WorkingHoursHeatmap } from "@/components/dashboard/working-hours-heatmap";
import { DailyActivityChart } from "@/components/dashboard/daily-activity-chart";
import { PeakHoursCard } from "@/components/dashboard/peak-hours-card";
import { ChartCardSkeleton } from "@/components/dashboard/chart-card-skeleton";
import { StatCardSkeleton } from "@/components/dashboard/stat-card-skeleton";
import {
  PeriodSelector,
  periodToDateRange,
  periodLabel,
} from "@/components/dashboard/period-selector";
import type { Period } from "@/components/dashboard/period-selector";
import { computeTokensPerHour } from "@/lib/session-helpers";
import { computeReasoningRatio } from "@/lib/cost-helpers";
import {
  detectPeakHoursFromProfile,
  getLocalToday,
  aggregateHourlyTokensFromProfile,
} from "@/lib/date-helpers";
import { formatTokens } from "@/lib/utils";
import { PageHeader } from "@nocoo/basalt/components/page-header";

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

function SessionsSkeleton() {
  return (
    <div className="space-y-4 md:space-y-6">
      {/* 4-col stat grid (SessionOverview) */}
      <StatGrid columns={4}>
        {Array.from({ length: 4 }).map((_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
          <StatCardSkeleton key={`slot-${i}`} />
        ))}
      </StatGrid>

      {/* 2-col efficiency row */}
      <StatGrid columns={2}>
        {Array.from({ length: 2 }).map((_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
          <StatCardSkeleton key={`slot-${i}`} />
        ))}
      </StatGrid>

      {/* 2-col chart row (heatmap + peak hours) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4">
        <ChartCardSkeleton titleWidth="w-28" chartHeight="h-[200px]" />
        <ChartCardSkeleton titleWidth="w-24" chartHeight="h-[200px]" />
      </div>

      {/* Message chart */}
      <ChartCardSkeleton titleWidth="w-28" chartHeight="h-[240px] md:h-[280px]" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function SessionsPage() {
  const [period, setPeriod] = useState<Period>("all");
  const [activityDim, setActivityDim] = useState<"human-agent" | "source" | "model" | "device">(
    "human-agent",
  );
  const tzOffset = useTzOffset();
  const { from, to } = periodToDateRange(period, tzOffset);

  const sessionData = useSessionData({
    from,
    ...(to ? { to } : {}),
  });

  // Pre-aggregated summary + half-hour peak slots directly from usage_bases (no half-hour raw rows).
  const { data: usageProfile, loading: usageProfileLoading } = useSessionUsageProfile({
    from,
    ...(to ? { to } : {}),
  });

  // Lazy-load daily device timeline only when "By Device" tab is selected
  const { data: deviceData, loading: deviceLoading } = useDeviceData({
    from,
    ...(to ? { to } : {}),
    enabled: activityDim === "device",
  });

  const subtitle = periodLabel(period);

  const efficiency = useMemo(
    () =>
      usageProfile
        ? computeTokensPerHour(usageProfile.summary.total_tokens, sessionData.overview)
        : null,
    [usageProfile, sessionData.overview],
  );

  const reasoning = useMemo(
    () => (usageProfile ? computeReasoningRatio(usageProfile.summary) : null),
    [usageProfile],
  );

  const today = useMemo(() => getLocalToday(tzOffset), [tzOffset]);

  const peakSlots = useMemo(
    () => (usageProfile ? detectPeakHoursFromProfile(usageProfile.slots, 5) : []),
    [usageProfile],
  );

  const peakHourly = useMemo(
    () =>
      usageProfile
        ? aggregateHourlyTokensFromProfile(usageProfile.slots)
        : new Array<number>(24).fill(0),
    [usageProfile],
  );

  // Fill date gaps in message stats so chart extends to today
  // (kept for backwards-compat — DailyActivityChart owns its own filling now)

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title="Sessions"
        description="Session activity across your AI coding tools."
        actions={<PeriodSelector value={period} onChange={setPeriod} />}
      />

      {/* Error state */}
      <ErrorBanner messagePrefix="Failed to load session data" error={sessionData.error} />

      {/* Loading state */}
      {(sessionData.loading || usageProfileLoading) && <SessionsSkeleton />}

      {/* Content */}
      {!sessionData.loading && !usageProfileLoading && (
        <>
          {/* Overview stat cards */}
          <SessionOverview data={sessionData.overview} subtitle={subtitle} />

          {/* Efficiency metrics row */}
          {efficiency && (
            <StatGrid columns={2}>
              <StatCard
                title="Tokens / Hour"
                value={formatTokens(Math.round(efficiency.tokensPerHour))}
                subtitle={`${efficiency.totalCodingHours.toFixed(1)}h coding time`}
                icon={Zap}
                iconColor="text-chart-6"
              />
              <StatCard
                title="Reasoning Ratio"
                value={
                  reasoning && reasoning.reasoningTokens > 0
                    ? `${reasoning.reasoningPercent.toFixed(1)}%`
                    : "N/A"
                }
                subtitle="of output tokens are reasoning"
                icon={Brain}
                iconColor="text-chart-5"
              />
            </StatGrid>
          )}

          {/* Charts row: working hours + peak hours */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4">
            <WorkingHoursHeatmap data={sessionData.hoursGrid} />
            <PeakHoursCard hourly={peakHourly} slots={peakSlots.slice(0, 3)} />
          </div>

          <div className="grid grid-cols-1 gap-3 md:gap-4">
            <DailyActivityChart
              sessions={sessionData.records}
              deviceTimeline={deviceData?.timeline ?? []}
              devices={deviceData?.devices ?? []}
              deviceLoading={deviceLoading}
              onDimensionChange={setActivityDim}
              tzOffset={tzOffset}
              today={today}
            />
          </div>
        </>
      )}
    </div>
  );
}
