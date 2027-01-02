"use client";

import { useMemo, useState } from "react";
import { useDeviceData } from "@/hooks/use-device-data";
import { useTzOffset } from "@/hooks/use-tz-offset";
import { ErrorBanner } from "@/components/error-banner";
import { useUsageData } from "@/hooks/use-usage-data";
import { formatTokens } from "@/lib/utils";
import { formatCost, usePricingMap } from "@/hooks/use-pricing";
import { sourceLabel } from "@/hooks/use-usage-data";
import {
  deviceLabel,
  shortDeviceId,
  toDeviceAgentBreakdown,
  toDeviceModelBreakdown,
} from "@/lib/device-helpers";
import { toSourceTrendPoints } from "@/lib/usage-helpers";
import { Skeleton } from "@nocoo/basalt/components/skeleton";
import { ChartCardSkeleton } from "@/components/dashboard/chart-card-skeleton";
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
import { CHART_COLORS } from "@/lib/palette";
import { DeviceTrendChart } from "@/components/dashboard/device-trend-chart";
import { UsageInformation } from "@/components/dashboard/usage-information";
import { DeviceShareChart } from "@/components/dashboard/device-share-chart";
import { DeviceBreakdownChart } from "@/components/dashboard/device-breakdown-chart";
import { DeviceAgentChart } from "@/components/dashboard/device-agent-chart";
import { DeviceModelChart } from "@/components/dashboard/device-model-chart";
import { SourceTrendChart } from "@/components/dashboard/source-trend-chart";
import { ModelEvolutionChart } from "@/components/dashboard/model-evolution-chart";
import { DashboardSegment } from "@/components/dashboard/dashboard-segment";
import { FilterDropdown } from "@/components/dashboard/filter-dropdown";
import { PeriodSelector } from "@/components/dashboard/period-selector";
import {
  periodToDateRange,
  periodLabel,
  getLocalToday,
  fillTimelineGaps,
} from "@/lib/date-helpers";
import type { Period } from "@/lib/date-helpers";
import type { DeviceAggregate } from "@pew/core";

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

function DevicesSkeleton() {
  return (
    <div className="space-y-4 md:space-y-6">
      {/* Stat grid (3 cols) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
            key={`slot-${i}`}
            className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 space-y-2"
          >
            <Skeleton style={{ width: undefined }} className="h-3 w-20" />
            <Skeleton style={{ width: undefined }} className="h-7 w-24" />
          </div>
        ))}
      </div>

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
                <Skeleton style={{ width: undefined }} className="h-3 w-14" />
              </TableHead>
              <TableHead className="hidden lg:table-cell">
                <Skeleton style={{ width: undefined }} className="h-3 w-10" />
              </TableHead>
              <TableHead className="hidden xl:table-cell">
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
                <Skeleton style={{ width: undefined }} className="h-3 w-14 ml-auto" />
              </TableHead>
              <TableHead textAlign="end" className="hidden md:table-cell">
                <Skeleton style={{ width: undefined }} className="h-3 w-10 ml-auto" />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 4 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
              <TableRow key={`slot-${i}`}>
                <TableCell>
                  <Skeleton style={{ width: undefined }} className="h-4 w-28" />
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  <Skeleton style={{ width: undefined }} className="h-4 w-16" />
                </TableCell>
                <TableCell className="hidden xl:table-cell">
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

      {/* Deep Dive skeleton */}
      <div className="space-y-3 md:space-y-4">
        <div className="flex items-center gap-3">
          <Skeleton style={{ width: undefined }} className="h-3 w-20" />
          <div className="h-px flex-1 bg-basalt-border/60" />
          <Skeleton style={{ width: undefined }} className="h-8 w-40" />
        </div>
        <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
            <ChartCardSkeleton key={`slot-${i}`} titleWidth="w-20" chartHeight="h-50" />
          ))}
        </div>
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
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stat Grid
// ---------------------------------------------------------------------------

function StatGrid({ devices }: { devices: DeviceAggregate[] }) {
  const deviceCount = devices.length;
  const mostActive = devices.length > 0 ? (devices[0] as (typeof devices)[number]) : null;
  const recentDays = 7;
  const recentCutoff = new Date();
  recentCutoff.setDate(recentCutoff.getDate() - recentDays);
  const recentCutoffStr = recentCutoff.toISOString();
  const recentlyActive = devices.filter((d) => d.last_seen >= recentCutoffStr).length;

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4">
        <p className="text-xs text-basalt-muted-foreground">Devices</p>
        <p className="mt-1 text-2xl font-bold tabular-nums">{deviceCount}</p>
      </div>
      <div className="min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4">
        <p className="text-xs text-basalt-muted-foreground">Most Active</p>
        <p className="mt-1 text-lg font-bold truncate">
          {mostActive ? deviceLabel(mostActive) : "—"}
        </p>
      </div>
      <div className="min-w-0 rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4">
        <p className="text-xs text-basalt-muted-foreground">Active (7d)</p>
        <p className="mt-1 text-2xl font-bold tabular-nums">{recentlyActive}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function ByDevicePage() {
  const [period, setPeriod] = useState<Period>("all");
  const [selectedDevice, setSelectedDevice] = useState("");
  const tzOffset = useTzOffset();
  const { from, to } = periodToDateRange(period, tzOffset);
  const { pricingMap, loading: pricingLoading } = usePricingMap();

  const { data, loading, error } = useDeviceData({
    from,
    ...(to ? { to } : {}),
  });

  const devices = useMemo(() => data?.devices ?? [], [data]);

  const today = useMemo(() => getLocalToday(tzOffset), [tzOffset]);

  // Fill date gaps in device timeline so charts extend to today
  const timeline = useMemo(() => {
    const raw = data?.timeline ?? [];
    if (raw.length === 0) return raw;
    const deviceIds = [...new Set(raw.map((r) => r.device_id))];
    return fillTimelineGaps(
      raw,
      "date",
      (d) =>
        deviceIds.map((id) => ({
          date: d,
          device_id: id,
          total_tokens: 0,
          input_tokens: 0,
          output_tokens: 0,
          cached_input_tokens: 0,
          reasoning_output_tokens: 0,
        })),
      today,
    );
  }, [data, today]);

  const grandTotal = useMemo(() => devices.reduce((sum, d) => sum + d.total_tokens, 0), [devices]);

  // Deep Dive: device dropdown options
  const deviceOptions = useMemo(
    () =>
      devices.map((d) => ({
        value: d.device_id,
        label: deviceLabel(d),
      })),
    [devices],
  );

  // Auto-select first device when data loads (and clear stale selection)
  const effectiveDevice = useMemo(() => {
    if (selectedDevice && devices.some((d) => d.device_id === selectedDevice)) {
      return selectedDevice;
    }
    return devices.length > 0 ? (devices[0] as DeviceAggregate).device_id : "";
  }, [selectedDevice, devices]);

  // Deep Dive: filter + aggregate detail rows for selected device
  const deviceDetails = useMemo(() => data?.deviceDetails ?? [], [data]);

  const filteredDetails = useMemo(
    () => (effectiveDevice ? deviceDetails.filter((d) => d.device_id === effectiveDevice) : []),
    [deviceDetails, effectiveDevice],
  );

  const agentBreakdown = useMemo(() => toDeviceAgentBreakdown(filteredDetails), [filteredDetails]);

  const modelBreakdown = useMemo(() => toDeviceModelBreakdown(filteredDetails), [filteredDetails]);

  // Deep Dive: time-series data for selected device (reuse usage.get with deviceId filter)
  const { data: deviceUsage, error: deviceUsageError } = useUsageData({
    from,
    ...(to ? { to } : {}),
    ...(effectiveDevice ? { deviceId: effectiveDevice } : {}),
    granularity: "day",
    enabled: Boolean(effectiveDevice),
    derive: false,
    includeAccounting: false,
  });

  const agentTrend = useMemo(
    () => (deviceUsage ? toSourceTrendPoints(deviceUsage.records, tzOffset) : []),
    [deviceUsage, tzOffset],
  );

  const subtitle = periodLabel(period);

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title="By Device"
        description={`Compare usage across your devices (${subtitle}).`}
        actions={
          <>
            <PeriodSelector value={period} onChange={setPeriod} />
            <UsageInformation
              records={deviceDetails}
              pricingMap={pricingMap}
              loading={pricingLoading}
            />
          </>
        }
      />

      {/* Error */}
      <ErrorBanner messagePrefix="Failed to load device data" error={error} />

      {/* Loading */}
      {loading && <DevicesSkeleton />}

      {/* Content */}
      {!loading &&
        data &&
        (devices.length === 0 ? (
          <LayerCard>
            <LayerCard.Empty
              title="No device data yet."
              description="Sync from multiple devices to compare usage."
            />
          </LayerCard>
        ) : (
          <>
            {/* Overview */}
            <DashboardSegment title="Overview">
              <StatGrid devices={devices} />
            </DashboardSegment>

            {/* Trend & Share */}
            <DashboardSegment title="Trend & Share">
              <div className="grid grid-cols-1 gap-4 md:gap-6">
                <DeviceTrendChart timeline={timeline} devices={devices} />
                <DeviceShareChart timeline={timeline} devices={devices} />
              </div>
            </DashboardSegment>

            {/* Breakdown */}
            <DashboardSegment title="Breakdown">
              <DeviceBreakdownChart devices={devices} />
            </DashboardSegment>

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
                    <TableHead>Device</TableHead>
                    <TableHead className="hidden lg:table-cell">Tools</TableHead>
                    <TableHead className="hidden xl:table-cell">Models</TableHead>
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
                  {devices.map((device, i) => {
                    const pct = grandTotal > 0 ? (device.total_tokens / grandTotal) * 100 : 0;
                    return (
                      <TableRow key={device.device_id}>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <div
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: CHART_COLORS[i % CHART_COLORS.length],
                              }}
                            />
                            <div>
                              <span className="text-sm font-medium text-basalt-foreground">
                                {deviceLabel(device)}
                              </span>
                              {device.device_id !== "default" && (
                                <span className="ml-2 text-basalt-xs font-mono text-basalt-muted-foreground/60">
                                  {shortDeviceId(device.device_id)}
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          <div className="flex gap-2">
                            {device.sources.map((s) => (
                              <span
                                key={s}
                                className="rounded-full bg-basalt-accent px-2 py-1 text-basalt-xs font-medium text-basalt-muted-foreground"
                              >
                                {sourceLabel(s)}
                              </span>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="hidden xl:table-cell">
                          <span className="text-xs text-basalt-muted-foreground truncate block max-w-50">
                            {device.models.length > 0 ? device.models.join(", ") : "—"}
                          </span>
                        </TableCell>
                        <TableCell textAlign="end" className="text-sm">
                          {formatTokens(device.input_tokens)}
                        </TableCell>
                        <TableCell textAlign="end" className="text-sm">
                          {formatTokens(device.output_tokens + device.reasoning_output_tokens)}
                        </TableCell>
                        <TableCell textAlign="end" className="text-sm hidden md:table-cell">
                          {formatTokens(device.cached_input_tokens)}
                        </TableCell>
                        <TableCell textAlign="end" className="text-sm font-medium">
                          {formatTokens(device.total_tokens)}
                        </TableCell>
                        <TableCell textAlign="end" className="text-sm hidden sm:table-cell">
                          {formatCost(device.estimated_cost)}
                          {device.estimated_cost_complete !== true && (
                            <span className="block text-basalt-xs text-basalt-muted-foreground">
                              Includes assumptions
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-2 rounded-full bg-basalt-background overflow-hidden">
                              <div
                                key={pct}
                                className="chart-animate chart-grow-x h-full rounded-full"
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: CHART_COLORS[i % CHART_COLORS.length],
                                }}
                              />
                            </div>
                            <span className="text-basalt-xs tabular-nums text-basalt-muted-foreground w-8 text-right">
                              {pct.toFixed(0)}%
                            </span>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow className="border-t border-basalt-border">
                    <TableCell className="text-sm font-medium" colSpan={3}>
                      Total
                    </TableCell>
                    <TableCell textAlign="end" className="text-sm font-medium" />
                    <TableCell textAlign="end" className="text-sm font-medium" />
                    <TableCell
                      textAlign="end"
                      className="text-sm font-medium hidden md:table-cell"
                    />
                    <TableCell textAlign="end" className="text-sm font-bold">
                      {formatTokens(grandTotal)}
                    </TableCell>
                    <TableCell textAlign="end" className="text-sm font-medium hidden sm:table-cell">
                      {formatCost(devices.reduce((s, d) => s + d.estimated_cost, 0))}
                    </TableCell>
                    <TableCell className="hidden md:table-cell" />
                  </TableRow>
                </TableFooter>
              </Table>
            </LayerCard>

            {/* Deep Dive — agent × model drill-down */}
            <DashboardSegment
              title="Deep Dive"
              action={
                <FilterDropdown
                  label="Device"
                  value={effectiveDevice}
                  onChange={setSelectedDevice}
                  options={deviceOptions}
                  allLabel="All Devices"
                />
              }
            >
              <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
                <DeviceAgentChart data={agentBreakdown} />
                <DeviceModelChart data={modelBreakdown} />
              </div>
              <ErrorBanner messagePrefix="Failed to load device trends" error={deviceUsageError} />
              <div className="grid grid-cols-1 gap-4 md:gap-6">
                <SourceTrendChart data={agentTrend} title="Agent Trend" />
                <ModelEvolutionChart
                  records={deviceUsage?.records ?? []}
                  tzOffset={tzOffset}
                  title="Model Mix"
                />
              </div>
            </DashboardSegment>
          </>
        ))}
    </div>
  );
}
