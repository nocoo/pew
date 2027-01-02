"use client";

import { CHART_ANIMATION } from "@/lib/chart-animation";
import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine } from "recharts";
import { cn } from "@/lib/utils";
import { formatTokens } from "@/lib/utils";
import { chart, chartAxis } from "@/lib/palette";
import type { DailyCacheRate } from "@/lib/cost-helpers";
import { DashboardResponsiveContainer } from "./dashboard-responsive-container";
import { ChartTooltip, ChartTooltipSubtitle } from "./chart-tooltip";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CacheRateChartProps {
  data: DailyCacheRate[];
  className?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Format date string "2026-03-07" to "Mar 7" */
function fmtDate(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Compute the period-average cache rate across all data points. */
function computeAverage(data: DailyCacheRate[]): number | null {
  const totalCached = data.reduce((sum, d) => sum + d.cachedTokens, 0);
  const denom = data.reduce(
    (sum, d) => sum + (d.coveredInputTokens ?? d.inputTokens + d.cachedTokens),
    0,
  );
  if (denom === 0) return null;
  return (totalCached / denom) * 100;
}

// ---------------------------------------------------------------------------
// Custom tooltip
// ---------------------------------------------------------------------------

function CacheRateTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ value: number; payload: DailyCacheRate }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const point = (payload[0] as (typeof payload)[number]).payload;

  return (
    <ChartTooltip title={label ? fmtDate(label) : undefined}>
      <p className="text-sm font-semibold text-basalt-popover-foreground">
        {point.cacheRate === null ? "Unknown" : `${point.cacheRate.toFixed(1)}%`}
      </p>
      <ChartTooltipSubtitle>
        {formatTokens(point.cachedTokens)} cache reads /{" "}
        {formatTokens(point.coveredInputTokens ?? point.inputTokens + point.cachedTokens)} covered
        input
        {point.coverage !== undefined ? ` · ${Math.round(point.coverage * 100)}% coverage` : ""}
      </ChartTooltipSubtitle>
    </ChartTooltip>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Line chart showing daily cache hit rate (%) with a horizontal reference
 * line at the period average.
 */
export function CacheRateChart({ data, className }: CacheRateChartProps) {
  if (!data.length) {
    return (
      <div
        className={cn(
          "flex min-w-0 items-center justify-center rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-8 text-sm text-basalt-muted-foreground",
          className,
        )}
      >
        No cache data yet
      </div>
    );
  }

  const average = computeAverage(data);

  return (
    <div
      className={cn(
        "min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5",
        className,
      )}
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <p className="text-xs md:text-sm text-basalt-muted-foreground">Daily Cache Hit Rate</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-basalt-muted-foreground">
          <div
            className="h-0.5 w-4"
            style={{
              backgroundColor: chart.pink,
              opacity: 0.5,
              borderTop: `1px dashed ${chart.pink}`,
            }}
          />
          <span>Avg {average === null ? "—" : `${average.toFixed(1)}%`}</span>
        </div>
      </div>

      <div className="h-50 md:h-60">
        <DashboardResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid
              strokeDasharray="3 3"
              stroke={chartAxis}
              strokeOpacity={0.15}
              vertical={false}
            />
            <XAxis
              dataKey="date"
              tickFormatter={fmtDate}
              tick={{ fill: chartAxis, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              domain={[0, 100]}
              tickFormatter={(v: number) => `${v}%`}
              tick={{ fill: chartAxis, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              width={44}
            />
            {average !== null && (
              <ReferenceLine
                y={average}
                stroke={chart.pink}
                strokeDasharray="4 4"
                strokeOpacity={0.6}
              />
            )}
            <Tooltip content={<CacheRateTooltip />} isAnimationActive={false} />
            <Line
              {...CHART_ANIMATION}
              type="monotone"
              dataKey="cacheRate"
              stroke={chart.pink}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, fill: chart.pink }}
            />
          </LineChart>
        </DashboardResponsiveContainer>
      </div>
    </div>
  );
}
