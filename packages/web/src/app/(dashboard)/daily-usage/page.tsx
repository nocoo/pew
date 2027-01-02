"use client";

import { estimateUsageCost, accountedTotal, displayCounters } from "@/lib/accounting";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronLeft } from "@nocoo/basalt/icons";
import { useUsageData, toDailyPoints, sourceLabel } from "@/hooks/use-usage-data";
import { useDeviceData } from "@/hooks/use-device-data";
import { useTzOffset } from "@/hooks/use-tz-offset";
import { ErrorBanner } from "@/components/error-banner";
import { UsageInformation } from "@/components/dashboard/usage-information";
import { formatTokens } from "@/lib/utils";
import { usePricingMap, formatCost } from "@/hooks/use-pricing";
import type { PricingMap } from "@/hooks/use-pricing";
import { UsageTrendChart } from "@/components/dashboard/usage-trend-chart";
import { DeviceAreaChart } from "@/components/dashboard/device-area-chart";
import { SourceAreaChart } from "@/components/dashboard/source-area-chart";
import { ModelAreaChart } from "@/components/dashboard/model-area-chart";
import {
  DeviceDonutChart,
  AgentDonutChart,
  ModelDonutChart,
} from "@/components/dashboard/compact-donut-charts";
import { DashboardSegment } from "@/components/dashboard/dashboard-segment";
import { ModelInfoTooltip } from "@/components/dashboard/model-info-tooltip";
import { Skeleton } from "@nocoo/basalt/components/skeleton";
import { Button } from "@nocoo/basalt/components/button";
import { LayerCard } from "@nocoo/basalt/components/layer-card";
import { ghostIconClassName } from "@/lib/ghost-icon";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nocoo/basalt/components/table";
import { groupByDate, toSourceTrendPoints } from "@/lib/usage-helpers";
import { MODEL_SERIES_LIMIT, toModelEvolutionPoints } from "@/lib/model-helpers";
import type { DailyGroup } from "@/lib/usage-helpers";
import { getMonthRange, formatMonth, formatDate } from "@/lib/date-helpers";

// ---------------------------------------------------------------------------
// Expandable day row
// ---------------------------------------------------------------------------

function DayRow({ group, pricingMap }: { group: DailyGroup; pricingMap: PricingMap }) {
  const [expanded, setExpanded] = useState(false);

  const modelRows = useMemo(() => {
    const byKey = new Map<
      string,
      {
        source: string;
        model: string;
        input: number;
        output: number;
        cached: number;
        total: number;
        cost: number;
      }
    >();

    for (const r of group.records) {
      const display = displayCounters(r);
      const key = `${r.source}:${r.model}`;
      const existing = byKey.get(key);
      const cost = estimateUsageCost(r, pricingMap);

      if (existing) {
        existing.input += display.input_tokens;
        existing.output += display.output_tokens + display.reasoning_output_tokens;
        existing.cached += display.cached_input_tokens;
        existing.total += accountedTotal(r);
        existing.cost += cost.totalCost;
      } else {
        byKey.set(key, {
          source: r.source,
          model: r.model,
          input: display.input_tokens,
          output: display.output_tokens + display.reasoning_output_tokens,
          cached: display.cached_input_tokens,
          total: accountedTotal(r),
          cost: cost.totalCost,
        });
      }
    }

    return Array.from(byKey.values()).sort((a, b) => b.total - a.total);
  }, [group.records, pricingMap]);

  return (
    <>
      <TableRow className="cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <TableCell className="text-sm">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-expanded={expanded}
              aria-label={expanded ? "Collapse day" : "Expand day"}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(!expanded);
              }}
            >
              {expanded ? <ChevronDown strokeWidth={1.5} /> : <ChevronRight strokeWidth={1.5} />}
            </Button>
            <span className="font-medium">{formatDate(group.date)}</span>
          </div>
        </TableCell>
        <TableCell textAlign="end" className="text-sm">
          {formatTokens(group.inputTokens)}
        </TableCell>
        <TableCell textAlign="end" className="text-sm">
          {formatTokens(group.outputTokens)}
        </TableCell>
        <TableCell textAlign="end" className="text-sm hidden md:table-cell">
          {formatTokens(group.cachedTokens)}
        </TableCell>
        <TableCell textAlign="end" className="text-sm font-medium">
          {formatTokens(group.totalTokens)}
        </TableCell>
        <TableCell textAlign="end" className="text-sm hidden sm:table-cell">
          {formatCost(group.estimatedCost)}
        </TableCell>
      </TableRow>
      {expanded &&
        modelRows.map((row) => (
          <TableRow key={`${row.source}:${row.model}`} className="bg-basalt-accent/30">
            <TableCell className="pl-10 text-xs text-basalt-muted-foreground">
              <span className="text-basalt-foreground/70">{sourceLabel(row.source)}</span>
              <span className="mx-2 text-basalt-border">/</span>
              <span className="font-mono text-basalt-foreground/60">{row.model}</span>
              <ModelInfoTooltip model={row.model} className="ml-2" />
            </TableCell>
            <TableCell textAlign="end" className="text-xs text-basalt-muted-foreground">
              {formatTokens(row.input)}
            </TableCell>
            <TableCell textAlign="end" className="text-xs text-basalt-muted-foreground">
              {formatTokens(row.output)}
            </TableCell>
            <TableCell
              textAlign="end"
              className="text-xs text-basalt-muted-foreground hidden md:table-cell"
            >
              {formatTokens(row.cached)}
            </TableCell>
            <TableCell textAlign="end" className="text-xs text-basalt-muted-foreground">
              {formatTokens(row.total)}
            </TableCell>
            <TableCell
              textAlign="end"
              className="text-xs text-basalt-muted-foreground hidden sm:table-cell"
            >
              {formatCost(row.cost)}
            </TableCell>
          </TableRow>
        ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

function ChartSkeleton() {
  return (
    <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
      <div className="mb-4 flex items-center justify-between">
        <Skeleton style={{ width: undefined }} className="h-3 w-20" />
        <div className="flex items-center gap-4">
          <Skeleton style={{ width: undefined }} className="h-2 w-2 rounded-full" />
          <Skeleton style={{ width: undefined }} className="h-2 w-12" />
        </div>
      </div>
      <Skeleton style={{ width: undefined }} className="h-50 w-full rounded-basalt-md" />
    </div>
  );
}

function DonutSkeleton() {
  return (
    <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-3">
      <Skeleton style={{ width: undefined }} className="h-3 w-16 mb-2" />
      <div className="flex items-center gap-3">
        {/* Donut placeholder */}
        <Skeleton style={{ width: undefined }} className="w-20 h-20 rounded-full shrink-0" />
        {/* Legend */}
        <div className="flex-1 space-y-1">
          {Array.from({ length: 5 }).map((_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
            <div key={`slot-${i}`} className="flex items-center gap-2">
              <Skeleton style={{ width: undefined }} className="h-2 w-2 rounded-full shrink-0" />
              <Skeleton style={{ width: undefined }} className="h-3 flex-1" />
              <Skeleton style={{ width: undefined }} className="h-3 w-8 shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DailySkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 md:gap-6 xl:grid-cols-4">
      {/* Left column skeleton: 4 charts + table */}
      <div className="min-w-0 xl:col-span-3 space-y-4 md:space-y-6">
        <div className="rounded-card border border-basalt-secondary bg-basalt-background ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
          <div className="flex items-center gap-2 mb-4">
            <Skeleton style={{ width: undefined }} className="h-4 w-32" />
          </div>
          <div className="space-y-4">
            <ChartSkeleton />
            <ChartSkeleton />
            <ChartSkeleton />
            <ChartSkeleton />
          </div>
          {/* Table skeleton */}
          <div
            data-basalt-table-container
            data-edge="attached"
            className="mt-6 rounded-basalt-card bg-basalt-background/50 overflow-x-auto"
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Skeleton style={{ width: undefined }} className="h-3 w-12" />
                  </TableHead>
                  <TableHead textAlign="end">
                    <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
                  </TableHead>
                  <TableHead textAlign="end">
                    <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
                  </TableHead>
                  <TableHead textAlign="end" className="hidden md:table-cell">
                    <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
                  </TableHead>
                  <TableHead textAlign="end">
                    <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
                  </TableHead>
                  <TableHead textAlign="end" className="hidden sm:table-cell">
                    <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {Array.from({ length: 5 }).map((_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
                  <TableRow key={`slot-${i}`}>
                    <TableCell>
                      <Skeleton style={{ width: undefined }} className="h-4 w-20" />
                    </TableCell>
                    <TableCell>
                      <Skeleton style={{ width: undefined }} className="h-4 w-12 ml-auto" />
                    </TableCell>
                    <TableCell>
                      <Skeleton style={{ width: undefined }} className="h-4 w-12 ml-auto" />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Skeleton style={{ width: undefined }} className="h-4 w-12 ml-auto" />
                    </TableCell>
                    <TableCell>
                      <Skeleton style={{ width: undefined }} className="h-4 w-12 ml-auto" />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Skeleton style={{ width: undefined }} className="h-4 w-12 ml-auto" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      </div>

      {/* Right column skeleton: 3 donut charts */}
      <div className="min-w-0 xl:col-span-1 space-y-4 md:space-y-6">
        <div className="rounded-card border border-basalt-secondary bg-basalt-background ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
          <div className="flex items-center gap-2 mb-4">
            <Skeleton style={{ width: undefined }} className="h-4 w-32" />
          </div>
          <div className="space-y-4">
            <DonutSkeleton />
            <DonutSkeleton />
            <DonutSkeleton />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function DailyUsagePage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());

  const { from, to } = getMonthRange(year, month);

  const { data, loading: usageLoading, error } = useUsageData({ from, to });

  // Fetch device data for the same period
  const { data: deviceData, loading: deviceLoading } = useDeviceData({ from, to });

  // Wait for all data before showing content
  const loading = usageLoading || deviceLoading;

  const { pricingMap, loading: pricingLoading } = usePricingMap();

  const tzOffset = useTzOffset();

  // Daily points for the main chart (padded to full month)
  const daily = useMemo(() => {
    if (!data) return [];
    const raw = toDailyPoints(data.records, tzOffset);
    const byDate = new Map(raw.map((d) => [d.date, d]));
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const padded: typeof raw = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      padded.push(
        byDate.get(date) ?? {
          date,
          input: 0,
          output: 0,
          cached: 0,
          reasoning: 0,
          total: 0,
        },
      );
    }
    return padded;
  }, [data, year, month, tzOffset]);

  // Last day of month for chart padding
  const lastDayOfMonth = useMemo(() => {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}`;
  }, [year, month]);

  // Source trend data
  const sourceTrend = useMemo(
    () => (data ? toSourceTrendPoints(data.records, tzOffset) : []),
    [data, tzOffset],
  );

  // Recent models plus Other, shared by the timeline and donut.
  const modelEvolution = useMemo(
    () => (data ? toModelEvolutionPoints(data.records, MODEL_SERIES_LIMIT, tzOffset) : []),
    [data, tzOffset],
  );

  // Daily groups for the table
  const dailyGroups = useMemo(
    () => (data ? groupByDate(data.records, pricingMap, tzOffset) : []),
    [data, pricingMap, tzOffset],
  );

  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();

  function goToPrevMonth() {
    if (month === 0) {
      setYear(year - 1);
      setMonth(11);
    } else {
      setMonth(month - 1);
    }
  }

  function goToNextMonth() {
    if (isCurrentMonth) return;
    if (month === 11) {
      setYear(year + 1);
      setMonth(0);
    } else {
      setMonth(month + 1);
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title="Daily Usage"
        description={`Token usage for ${formatMonth(year, month)}.`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={`${ghostIconClassName} h-8 w-8`}
              onClick={goToPrevMonth}
              aria-label="Previous month"
            >
              <ChevronLeft strokeWidth={1.5} />
            </Button>
            <span className="min-w-35 text-center text-sm font-medium">
              {formatMonth(year, month)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={`${ghostIconClassName} h-8 w-8`}
              onClick={goToNextMonth}
              disabled={isCurrentMonth}
              aria-label="Next month"
            >
              <ChevronRight strokeWidth={1.5} />
            </Button>
            <UsageInformation
              records={data?.records ?? []}
              pricingMap={pricingMap}
              loading={pricingLoading}
            />
          </div>
        }
      />

      {/* Error */}
      <ErrorBanner messagePrefix="Failed to load usage data" error={error} />

      {/* Loading */}
      {loading && <DailySkeleton />}

      {/* Content */}
      {!loading &&
        data &&
        (data.summary.total_tokens > 0 ? (
          <div className="grid grid-cols-1 gap-4 md:gap-6 xl:grid-cols-4">
            {/* Left column: Daily charts + Detail table (3/4) */}
            <div className="min-w-0 xl:col-span-3 space-y-4 md:space-y-6">
              <DashboardSegment title="Monthly Timeline">
                <div className="space-y-4">
                  {/* Input / Output */}
                  <UsageTrendChart data={daily} />

                  {/* By Device */}
                  {deviceData?.timeline && deviceData?.devices && (
                    <DeviceAreaChart
                      timeline={deviceData.timeline}
                      devices={deviceData.devices}
                      padToDate={lastDayOfMonth}
                    />
                  )}

                  {/* By Agent */}
                  <SourceAreaChart data={sourceTrend} padToDate={lastDayOfMonth} />

                  {/* By Model */}
                  <ModelAreaChart data={modelEvolution} padToDate={lastDayOfMonth} />
                </div>

                {/* Per-day detail table */}
                {dailyGroups.length > 0 && (
                  <div
                    data-basalt-table-container
                    data-edge="attached"
                    className="mt-6 rounded-basalt-card bg-basalt-background/50 overflow-x-auto"
                  >
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead textAlign="end">Input</TableHead>
                          <TableHead textAlign="end">Output</TableHead>
                          <TableHead textAlign="end" className="hidden md:table-cell">
                            Cached
                          </TableHead>
                          <TableHead textAlign="end">Total</TableHead>
                          <TableHead textAlign="end" className="hidden sm:table-cell">
                            Est. Cost
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {dailyGroups.map((group) => (
                          <DayRow key={group.date} group={group} pricingMap={pricingMap} />
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </DashboardSegment>
            </div>

            {/* Right column: Monthly breakdown donut charts (1/4) */}
            <div className="min-w-0 xl:col-span-1 space-y-4 md:space-y-6">
              <DashboardSegment title="Monthly Breakdown">
                <div className="space-y-4">
                  {/* Device donut chart */}
                  {deviceData?.devices && deviceData.devices.length > 0 && (
                    <DeviceDonutChart devices={deviceData.devices} />
                  )}

                  {/* Agent donut chart */}
                  {sourceTrend.length > 0 && <AgentDonutChart sourceTrend={sourceTrend} />}

                  {/* Model donut chart */}
                  {modelEvolution.length > 0 && <ModelDonutChart modelEvolution={modelEvolution} />}
                </div>
              </DashboardSegment>
            </div>
          </div>
        ) : (
          <LayerCard>
            <LayerCard.Empty title={`No usage data for ${formatMonth(year, month)}.`} />
          </LayerCard>
        ))}
    </div>
  );
}
