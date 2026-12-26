"use client";

import { UsageInformation } from "@/components/dashboard/usage-information";
import { summarizeAccounting } from "@/lib/accounting";
import { useState, useMemo } from "react";
import {
  Zap,
  ArrowDownToLine,
  ArrowUpFromLine,
  Database,
  DollarSign,
  Calendar,
} from "@nocoo/basalt/icons";
import { Banner } from "@nocoo/basalt/components/banner";
import { Empty } from "@nocoo/basalt/components/empty";
import { cn, formatTokens } from "@/lib/utils";
import { useUserProfile } from "@/hooks/use-user-profile";
import { usePricingMap, formatCost } from "@/hooks/use-pricing";
import { computeTotalCost } from "@/lib/cost-helpers";
import { Skeleton } from "@nocoo/basalt/components/skeleton";
import { StatCard, StatGrid } from "@/components/dashboard/stat-card";
import { UsageTrendChart } from "@/components/dashboard/usage-trend-chart";
import { SourceDonutChart } from "@/components/dashboard/source-donut-chart";
import { ModelBreakdownChart } from "@/components/dashboard/model-breakdown-chart";
import { HeatmapCalendar } from "@/components/dashboard/heatmap-calendar";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProfileTab = "season" | "7d" | "30d" | "total";

interface TabDef {
  id: ProfileTab;
  label: string;
}

export interface ProfileContentProps {
  slug: string;
  defaultTab?: ProfileTab | undefined;
  season?: { name: string; start: string; end: string } | undefined;
  /** Show admin-only tabs (30d, total). Caller resolves via useAdmin(). */
  showAdminTabs?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// Content skeleton
// ---------------------------------------------------------------------------

function ContentSkeleton() {
  return (
    <div className="space-y-4">
      {/* Stats skeleton — 2 rows of 3 */}
      {Array.from({ length: 2 }).map((_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
        <StatGrid key={`row-${row}`} columns={3}>
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
              key={`slot-${i}`}
              className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5 space-y-2"
            >
              <Skeleton style={{ width: undefined }} className="h-4 w-16" />
              <Skeleton style={{ width: undefined }} className="h-8 w-24" />
            </div>
          ))}
        </StatGrid>
      ))}

      {/* Charts skeleton */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-3">
        <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
          <Skeleton style={{ width: undefined }} className="h-4 w-24 mb-3" />
          <Skeleton style={{ width: undefined }} className="h-[220px] w-full" />
        </div>
        <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5 flex flex-col">
          <Skeleton style={{ width: undefined }} className="h-4 w-20 mb-3" />
          <div className="flex flex-1 items-center justify-center">
            <Skeleton style={{ width: undefined }} className="h-[180px] w-[180px] rounded-full" />
          </div>
        </div>
      </div>

      {/* Model breakdown skeleton */}
      <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
        <Skeleton style={{ width: undefined }} className="h-4 w-20 mb-4" />
        <Skeleton style={{ width: undefined }} className="h-[200px] w-full" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProfileContent
// ---------------------------------------------------------------------------

export function ProfileContent({
  slug,
  defaultTab,
  season,
  showAdminTabs = false,
}: ProfileContentProps) {
  // ---- Tabs ----------------------------------------------------------------

  const tabs = useMemo<TabDef[]>(() => {
    const result: TabDef[] = [];

    if (season) {
      result.push({ id: "season", label: season.name });
    }

    result.push({ id: "7d", label: "7 Days" });

    if (showAdminTabs) {
      result.push({ id: "30d", label: "30 Days" });
      result.push({ id: "total", label: "Total" });
    }

    return result;
  }, [season, showAdminTabs]);

  const resolvedDefault = useMemo(() => {
    const wanted = defaultTab ?? "7d";
    return tabs.some((t) => t.id === wanted) ? wanted : (tabs[0]?.id ?? "30d");
  }, [defaultTab, tabs]);

  const [tab, setTab] = useState<ProfileTab>(resolvedDefault);

  // ---- Time range for tab-driven data -------------------------------------

  const timeRange = useMemo(() => {
    switch (tab) {
      case "season":
        return {
          from: (season as NonNullable<typeof season>).start,
          to: (season as NonNullable<typeof season>).end,
        };
      case "7d":
        return { days: 7 };
      case "30d":
        return { days: 30 };
      case "total":
        return { days: 365 };
    }
  }, [tab, season]);

  // ---- Data fetching -------------------------------------------------------

  // Tab-driven data (changes on tab switch)
  const { data, daily, sources, models, loading, error, notFound } = useUserProfile({
    slug,
    ...timeRange,
  });

  // 365-day data for heatmap (stable, fires once)
  const yearData = useUserProfile({ slug, days: 365 });

  // Pricing
  const { pricingMap, loading: pricingLoading } = usePricingMap();
  const accountingSummary = useMemo(() => summarizeAccounting(data?.records ?? []), [data]);
  const estimatedCost = useMemo(() => computeTotalCost(models, pricingMap), [models, pricingMap]);

  // ---- Loading states ------------------------------------------------------

  const isFirstLoad = loading && !data;
  const isRefreshing = loading && !!data;
  const currentYear = new Date().getFullYear();

  // ---- Tab label for subtitle context --------------------------------------

  const tabSubtitle = useMemo(() => {
    switch (tab) {
      case "season":
        return season?.name ?? "Season";
      case "7d":
        return "Last 7 days";
      case "30d":
        return "Last 30 days";
      case "total":
        return "Last 365 days";
    }
  }, [tab, season]);

  // ---- Render --------------------------------------------------------------

  return (
    <>
      <div className="mb-5 flex items-start justify-end gap-2">
        {/* Tab bar — hidden when only 1 tab */}
        {tabs.length > 1 && (
          <div className="flex min-w-0 flex-1 gap-1 rounded-basalt-md bg-basalt-secondary p-1">
            {tabs.map((t) => (
              <button
                type="button"
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex-1 rounded-basalt-sm px-3 py-2 text-sm font-medium transition-colors",
                  tab === t.id
                    ? "bg-basalt-secondary text-basalt-foreground shadow-sm"
                    : "text-basalt-muted-foreground hover:text-basalt-foreground",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
        <UsageInformation
          records={!error && !notFound ? (data?.records ?? []) : []}
          pricingMap={pricingMap}
          loading={pricingLoading}
        />
      </div>

      {/* Season date range indicator */}
      {tab === "season" && season && (
        <div className="flex items-center gap-1.5 text-sm text-basalt-muted-foreground mb-5">
          <Calendar className="h-3.5 w-3.5" />
          <span>
            {new Date(season.start).toLocaleDateString()} –{" "}
            {new Date(season.end).toLocaleDateString()}
          </span>
        </div>
      )}

      {/* Error state */}
      {error && <Banner tone="danger" className="mb-4" description={error} />}

      {/* Not found state */}
      {notFound && <Empty title="User profile not found or not public." className="mb-4" />}

      {/* Content area */}
      {!error &&
        !notFound &&
        (isFirstLoad ? (
          <ContentSkeleton />
        ) : data ? (
          <div
            className={cn(
              "space-y-4 transition-opacity duration-200",
              isRefreshing && "opacity-50",
            )}
          >
            {/* Stat cards — row 1: Total, Est. Cost, Cache Savings */}
            <StatGrid columns={3}>
              <StatCard
                title="Total Tokens"
                value={formatTokens(accountingSummary.totalTokens)}
                subtitle={tabSubtitle}
                icon={Zap}
                iconColor="text-basalt-primary"
              />
              <StatCard
                title="Est. Cost"
                value={pricingLoading ? "…" : formatCost(estimatedCost)}
                subtitle="Based on public pricing"
                icon={DollarSign}
                iconColor="text-chart-6"
              />
              <StatCard
                title="Cache Read Rate"
                value={
                  accountingSummary.readCoverage === 0
                    ? "—"
                    : `${Math.round(accountingSummary.cacheReadRate)}%`
                }
                subtitle={`${formatTokens(accountingSummary.cacheReadTokens)} known read tokens`}
                icon={Database}
                iconColor="text-success"
              />
            </StatGrid>

            {/* Stat cards — row 2: Input, Output, Cached */}
            <StatGrid columns={3}>
              <StatCard
                title="Input Tokens"
                value={formatTokens(accountingSummary.inputTokens)}
                subtitle="Prompts & context"
                icon={ArrowDownToLine}
              />
              <StatCard
                title="Output Tokens"
                value={formatTokens(accountingSummary.outputTokens)}
                subtitle="Responses & reasoning"
                icon={ArrowUpFromLine}
              />
              <StatCard
                title="Cache Write Tokens"
                value={formatTokens(accountingSummary.cacheWriteTokens)}
                subtitle={`${Math.round(accountingSummary.writeCoverage * 100)}% of input covered`}
                icon={Database}
              />
            </StatGrid>

            {/* Charts row */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-3">
              <UsageTrendChart data={daily} />
              <SourceDonutChart data={sources} />
            </div>

            {/* Model breakdown */}
            <ModelBreakdownChart data={models} />

            {/* Activity heatmap */}
            <div className="rounded-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4 md:p-5">
              <p className="mb-3 text-xs md:text-sm text-basalt-muted-foreground">
                {currentYear} Activity
              </p>
              {yearData.loading ? (
                <Skeleton style={{ width: undefined }} className="h-[120px] w-full" />
              ) : (
                <HeatmapCalendar
                  data={yearData.heatmap}
                  year={currentYear}
                  valueFormatter={(v) => formatTokens(v)}
                />
              )}
            </div>
          </div>
        ) : null)}
    </>
  );
}
