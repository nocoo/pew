"use client";

import { useMemo } from "react";
import type { ByDeviceResponse } from "@pew/core";
import { useFetchData } from "@/hooks/use-fetch-data";
import { useTzOffset } from "@/hooks/use-tz-offset";
import { toDeviceDisplayData } from "@/lib/device-helpers";

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

interface UseDeviceDataOptions {
  /** Explicit start date (ISO date string, e.g. "2026-01-01") */
  from?: string;
  /** Explicit end date (ISO date string). Defaults to today. */
  to?: string;
  /** Timeline granularity: "half-hour" or "day" (default: "day") */
  granularity?: "half-hour" | "day";
  /** When false, skip fetching entirely. Defaults to true. */
  enabled?: boolean;
}

interface UseDeviceDataResult {
  data: ByDeviceResponse | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

/**
 * Fetch per-device usage analytics from GET /api/usage/by-device.
 * Same pattern as useUsageData.
 */
export function useDeviceData(options: UseDeviceDataOptions = {}): UseDeviceDataResult {
  const { from: fromDate, to: toDate, granularity, enabled = true } = options;
  const tzOffset = useTzOffset();

  const url = useMemo(() => {
    if (!enabled) return null;
    const params = new URLSearchParams();
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (granularity) params.set("granularity", granularity);
    params.set("tzOffset", String(tzOffset));

    const qs = params.toString();
    return `/api/usage/by-device${qs ? `?${qs}` : ""}`;
  }, [fromDate, toDate, granularity, tzOffset, enabled]);

  const result = useFetchData<ByDeviceResponse>(url, {
    enabled,
    initialLoading: enabled,
  });
  const data = useMemo(
    () => (result.data ? toDeviceDisplayData(result.data) : null),
    [result.data],
  );
  return { ...result, data };
}
