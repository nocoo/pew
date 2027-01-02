"use client";

import { CHART_ANIMATION } from "@/lib/chart-animation";
import { AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { cn } from "@/lib/utils";
import { formatCost } from "@/lib/pricing";
import { chart, chartAxis, CHART_COLORS, chartMuted } from "@/lib/palette";
import type { DailyCostPoint } from "@/lib/cost-helpers";
import { DashboardResponsiveContainer } from "./dashboard-responsive-container";
import { ChartTooltip, ChartTooltipRow, ChartTooltipSummary } from "./chart-tooltip";

// Stable color references
const colorOutput = CHART_COLORS[1] as string;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CostTrendChartProps {
  data: DailyCostPoint[];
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

/** Format Y-axis cost: $0, $0.50, $1.20, $1.2K */
function fmtAxisCost(value: number): string {
  if (value === 0) return "$0";
  if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
  if (value < 1) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(1)}`;
}

// ---------------------------------------------------------------------------
// Custom tooltip
// ---------------------------------------------------------------------------

function CostTrendTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ dataKey: string; value: number; color: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;

  const labels: Record<string, string> = {
    inputCost: "Non-cache input",
    outputCost: "Output incl. reasoning",
    cachedCost: "Cache read",
    cacheWriteCost: "Cache write",
  };

  const total = payload.reduce((sum, e) => sum + e.value, 0);
  const orderedKeys = ["inputCost", "cacheWriteCost", "outputCost", "cachedCost"] as const;

  return (
    <ChartTooltip title={label ? fmtDate(label) : undefined}>
      {orderedKeys.map((key) => {
        const entry = payload.find((e) => e.dataKey === key);
        if (!entry) return null;
        return (
          <ChartTooltipRow
            key={entry.dataKey}
            color={entry.color}
            label={labels[entry.dataKey] ?? entry.dataKey}
            value={formatCost(entry.value)}
          />
        );
      })}
      <ChartTooltipSummary label="Total" value={formatCost(total)} />
    </ChartTooltip>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Stacked area chart showing estimated daily cost breakdown:
 * input cost (teal), output cost (sky), cached cost (muted).
 */
export function CostTrendChart({ data, className }: CostTrendChartProps) {
  if (!data.length) {
    return (
      <div
        className={cn(
          "flex min-w-0 items-center justify-center rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-8 text-sm text-basalt-muted-foreground",
          className,
        )}
      >
        No cost data yet
      </div>
    );
  }

  return (
    <div
      className={cn(
        "min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5",
        className,
      )}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs md:text-sm text-basalt-muted-foreground">Daily Cost</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {[
            { key: "inputCost", label: "Input", color: chart.violet },
            { key: "outputCost", label: "Output", color: colorOutput },
            { key: "cachedCost", label: "Cache read", color: chartMuted },
            { key: "cacheWriteCost", label: "Cache write", color: CHART_COLORS[3] as string },
          ].map(({ key, label, color }) => (
            <div key={key} className="flex items-center gap-2">
              <div className="h-2 w-2 rounded-full" style={{ background: color }} />
              <span className="text-xs text-basalt-muted-foreground">{label}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="h-60 md:h-70">
        <DashboardResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data.map((d) => ({ ...d, cacheWriteCost: d.cacheWriteCost ?? 0 }))}
            margin={{ top: 4, right: 4, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id="gradCostInput" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={chart.violet} stopOpacity={0.3} />
                <stop offset="100%" stopColor={chart.violet} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradCostOutput" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colorOutput} stopOpacity={0.3} />
                <stop offset="100%" stopColor={colorOutput} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradCostCached" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={chartMuted} stopOpacity={0.3} />
                <stop offset="100%" stopColor={chartMuted} stopOpacity={0} />
              </linearGradient>
            </defs>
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
              tickFormatter={fmtAxisCost}
              tick={{ fill: chartAxis, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              width={52}
            />
            <Tooltip content={<CostTrendTooltip />} isAnimationActive={false} />
            <Area
              {...CHART_ANIMATION}
              type="monotone"
              dataKey="inputCost"
              stackId="1"
              stroke={chart.violet}
              strokeWidth={2}
              fill="url(#gradCostInput)"
            />
            <Area
              {...CHART_ANIMATION}
              type="monotone"
              dataKey="outputCost"
              stackId="1"
              stroke={colorOutput}
              strokeWidth={2}
              fill="url(#gradCostOutput)"
            />
            <Area
              {...CHART_ANIMATION}
              type="monotone"
              dataKey="cachedCost"
              stackId="1"
              stroke={chartMuted}
              strokeWidth={2}
              fill="url(#gradCostCached)"
            />
            <Area
              {...CHART_ANIMATION}
              type="monotone"
              dataKey="cacheWriteCost"
              stackId="1"
              stroke={CHART_COLORS[3] as string}
              fill={CHART_COLORS[3] as string}
              fillOpacity={0.18}
              strokeWidth={1.5}
            />
          </AreaChart>
        </DashboardResponsiveContainer>
      </div>
    </div>
  );
}
