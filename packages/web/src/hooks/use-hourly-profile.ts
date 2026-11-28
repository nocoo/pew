"use client";

import { useMemo } from "react";
import type { HourlyProfileRow } from "@/lib/rpc-types";
import { useFetchData } from "@/hooks/use-fetch-data";
import { useTzOffset } from "@/hooks/use-tz-offset";

interface HourlyProfileData {
  buckets: HourlyProfileRow[];
}

interface UseHourlyProfileOptions {
  from?: string;
  to?: string;
  source?: string;
  deviceId?: string;
  enabled?: boolean;
}

/** Fetch 24-hour weekday/weekend token sums from GET /api/usage/hourly-profile. */
export function useHourlyProfile(options: UseHourlyProfileOptions = {}) {
  const { from, to, source, deviceId, enabled = true } = options;
  const tzOffset = useTzOffset();

  const url = useMemo(() => {
    if (!enabled) return null;
    const params = new URLSearchParams({
      tzOffset: String(tzOffset),
    });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (source) params.set("source", source);
    if (deviceId) params.set("deviceId", deviceId);
    return `/api/usage/hourly-profile?${params.toString()}`;
  }, [from, to, source, deviceId, tzOffset, enabled]);

  return useFetchData<HourlyProfileData>(url, {
    enabled,
    initialLoading: enabled,
  });
}
