"use client";

import useSWR from "swr";
import { fetcher } from "@/lib/fetcher";

interface UseAdminResult {
  isAdmin: boolean;
  loading: boolean;
}

/**
 * Check if the current user is an admin.
 * Uses SWR to deduplicate across Sidebar and SnapshotAlert.
 */
export function useAdmin(): UseAdminResult {
  const { data, isLoading } = useSWR<{ isAdmin: boolean }>("/api/admin/check", fetcher, {
    revalidateOnFocus: false,
  });

  return {
    isAdmin: data?.isAdmin ?? false,
    loading: isLoading,
  };
}
