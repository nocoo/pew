"use client";

import { useMemo } from "react";
import type { SessionUsageProfile } from "@/lib/rpc-types";
import { useFetchData } from "@/hooks/use-fetch-data";
import { useTzOffset } from "@/hooks/use-tz-offset";

interface UseSessionUsageProfileOptions {
  from?: string;
  to?: string;
  enabled?: boolean;
}

/** Fetch aggregated usage summary + peak-hour slots from GET /api/usage/session-profile. */
export function useSessionUsageProfile(options: UseSessionUsageProfileOptions = {}) {
  const { from, to, enabled = true } = options;
  const tzOffset = useTzOffset();

  const url = useMemo(() => {
    if (!enabled) return null;
    const params = new URLSearchParams({
      tzOffset: String(tzOffset),
    });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return `/api/usage/session-profile?${params.toString()}`;
  }, [from, to, tzOffset, enabled]);

  return useFetchData<SessionUsageProfile>(url, {
    enabled,
    initialLoading: enabled,
  });
}
