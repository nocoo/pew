"use client";

import { useMemo, useState } from "react";
import { useUsageData, sourceLabel } from "@/hooks/use-usage-data";
import { useTzOffset } from "@/hooks/use-tz-offset";
import { ErrorBanner } from "@/components/error-banner";
import { formatTokens } from "@/lib/utils";
import { usePricingMap, formatCost } from "@/hooks/use-pricing";
import { UsageInformation } from "@/components/dashboard/usage-information";
import { groupByModel, toSourceTrendPoints } from "@/lib/usage-helpers";
import { Skeleton } from "@nocoo/basalt/components/skeleton";
import { ChartCardSkeleton } from "@/components/dashboard/chart-card-skeleton";
import { modelColor, agentColor, withAlpha } from "@/lib/palette";
import { ModelBreakdownChart } from "@/components/dashboard/model-breakdown-chart";
import { SourceTrendChart } from "@/components/dashboard/source-trend-chart";
import { ModelEvolutionChart } from "@/components/dashboard/model-evolution-chart";
import { ModelInfoTooltip } from "@/components/dashboard/model-info-tooltip";
import { PeriodSelector } from "@/components/dashboard/period-selector";
import { periodToDateRange, periodLabel, getLocalToday, fillDateRange } from "@/lib/date-helpers";
import type { Period } from "@/lib/date-helpers";
import { LayerCard } from "@nocoo/basalt/components/layer-card";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@nocoo/basalt/components/table";

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

function ModelsSkeleton() {
  return (
    <div className="space-y-4 md:space-y-6">
      <div className="grid grid-cols-1 gap-4 md:gap-6">
        {Array.from({ length: 2 }).map((_, i) => (
          <ChartCardSkeleton
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
            key={`slot-${i}`}
            titleWidth="w-24"
            chartHeight="h-60 md:h-70"
          />
        ))}
      </div>

      {/* Breakdown chart */}
      <ChartCardSkeleton titleWidth="w-28" chartHeight="h-50 md:h-60" />

      {/* Summary table */}
      <LayerCard
        padding="none"
        data-basalt-table-container
        data-edge="attached"
        className="overflow-x-auto"
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <Skeleton style={{ width: undefined }} className="h-3 w-12" />
              </TableHead>
              <TableHead className="hidden lg:table-cell">
                <Skeleton style={{ width: undefined }} className="h-3 w-10" />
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
                <Skeleton style={{ width: undefined }} className="h-3 w-14 ml-auto" />
              </TableHead>
              <TableHead textAlign="end" className="hidden md:table-cell">
                <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 5 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
              <TableRow key={`slot-${i}`}>
                <TableCell>
                  <Skeleton style={{ width: undefined }} className="h-4 w-32" />
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  <Skeleton style={{ width: undefined }} className="h-4 w-16" />
                </TableCell>
                <TableCell>
                  <Skeleton style={{ width: undefined }} className="h-4 w-14 ml-auto" />
                </TableCell>
                <TableCell>
                  <Skeleton style={{ width: undefined }} className="h-4 w-14 ml-auto" />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <Skeleton style={{ width: undefined }} className="h-4 w-14 ml-auto" />
                </TableCell>
                <TableCell>
                  <Skeleton style={{ width: undefined }} className="h-4 w-14 ml-auto" />
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <Skeleton style={{ width: undefined }} className="h-4 w-14 ml-auto" />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <Skeleton style={{ width: undefined }} className="h-2 w-full rounded-full" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </LayerCard>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function ModelsPage() {
  const [period, setPeriod] = useState<Period>("all");
  const tzOffset = useTzOffset();
  const { from, to } = periodToDateRange(period, tzOffset);

  const { data, models, loading, error } = useUsageData({
    from,
    ...(to ? { to } : {}),
  });

  const { pricingMap, loading: pricingLoading } = usePricingMap();
  const today = useMemo(() => getLocalToday(tzOffset), [tzOffset]);

  const modelGroups = useMemo(
    () => (data ? groupByModel(data.records, pricingMap) : []),
    [data, pricingMap],
  );

  const grandTotal = useMemo(
    () => modelGroups.reduce((sum, g) => sum + g.totalTokens, 0),
    [modelGroups],
  );

  const sourceTrendData = useMemo(() => {
    if (!data) return [];
    const sparse = toSourceTrendPoints(data.records, tzOffset);
    if (sparse.length === 0) return sparse;
    // Collect all source keys for zero-fill factory
    const allSources = Object.keys((sparse[0] as (typeof sparse)[number]).sources);
    const zeroSources: Record<string, number> = {};
    for (const s of allSources) zeroSources[s] = 0;
    return fillDateRange(sparse, "date", (d) => ({ date: d, sources: { ...zeroSources } }), today);
  }, [data, tzOffset, today]);

  const subtitle = periodLabel(period);

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title="By Model"
        description={`Token usage grouped by AI model (${subtitle}).`}
        actions={
          <>
            <PeriodSelector value={period} onChange={setPeriod} />
            <UsageInformation
              records={data?.records ?? []}
              pricingMap={pricingMap}
              loading={pricingLoading}
            />
          </>
        }
      />

      {/* Error */}
      <ErrorBanner messagePrefix="Failed to load usage data" error={error} />

      {/* Loading */}
      {loading && <ModelsSkeleton />}

      {/* Content */}
      {!loading &&
        data &&
        (modelGroups.length === 0 ? (
          <LayerCard>
            <LayerCard.Empty
              title="No usage data yet."
              description="Start using your AI coding tools and sync with pew!"
            />
          </LayerCard>
        ) : (
          <>
            {/* Evolution charts */}
            <div className="grid grid-cols-1 gap-4 md:gap-6">
              <SourceTrendChart data={sourceTrendData} />
              <ModelEvolutionChart records={data.records} tzOffset={tzOffset} end={today} />
            </div>

            {/* Chart */}
            <ModelBreakdownChart data={models} />

            {/* Summary table */}
            <LayerCard
              padding="none"
              data-basalt-table-container
              data-edge="attached"
              className="overflow-x-auto"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead className="hidden lg:table-cell">Agent</TableHead>
                    <TableHead textAlign="end">Input</TableHead>
                    <TableHead textAlign="end">Output</TableHead>
                    <TableHead textAlign="end" className="hidden md:table-cell">
                      Cached
                    </TableHead>
                    <TableHead textAlign="end">Total</TableHead>
                    <TableHead textAlign="end" className="hidden sm:table-cell">
                      Est. Cost
                    </TableHead>
                    <TableHead textAlign="end" className="w-32 hidden md:table-cell">
                      Share
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {modelGroups.map((group) => (
                    <TableRow key={group.model}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <div
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: modelColor(group.model).color }}
                          />
                          <span className="text-sm font-mono font-medium text-basalt-foreground">
                            {group.model}
                          </span>
                          <ModelInfoTooltip model={group.model} className="ml-1" />
                        </div>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        <div className="flex gap-2">
                          {group.sources.map((s) => {
                            const ac = agentColor(s);
                            return (
                              <span
                                key={s}
                                className="rounded-full px-2 py-1 text-basalt-xs font-medium"
                                style={{
                                  backgroundColor: withAlpha(ac.token, 0.12),
                                  color: ac.color,
                                }}
                              >
                                {sourceLabel(s)}
                              </span>
                            );
                          })}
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
                      <TableCell className="hidden md:table-cell">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-basalt-background overflow-hidden">
                            <div
                              key={group.pctOfTotal}
                              className="chart-animate chart-grow-x h-full rounded-full"
                              style={{
                                width: `${group.pctOfTotal}%`,
                                backgroundColor: modelColor(group.model).color,
                              }}
                            />
                          </div>
                          <span className="text-basalt-xs tabular-nums text-basalt-muted-foreground w-8 text-right">
                            {group.pctOfTotal.toFixed(0)}%
                          </span>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow className="border-t border-basalt-border">
                    <TableCell className="text-sm font-medium" colSpan={2}>
                      Total
                    </TableCell>
                    <TableCell
                      textAlign="end"
                      className="text-sm font-medium hidden lg:table-cell"
                    />
                    <TableCell textAlign="end" className="text-sm font-medium" />
                    <TableCell
                      textAlign="end"
                      className="text-sm font-medium hidden md:table-cell"
                    />
                    <TableCell textAlign="end" className="text-sm font-bold">
                      {formatTokens(grandTotal)}
                    </TableCell>
                    <TableCell textAlign="end" className="text-sm font-medium hidden sm:table-cell">
                      {formatCost(modelGroups.reduce((s, g) => s + g.estimatedCost, 0))}
                    </TableCell>
                    <TableCell className="hidden md:table-cell" />
                  </TableRow>
                </TableFooter>
              </Table>
            </LayerCard>
          </>
        ))}
    </div>
  );
}
