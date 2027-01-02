"use client";

import { useState, useEffect, useCallback, useMemo, Suspense } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/fetcher";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, X, Users } from "@nocoo/basalt/icons";
import { cn, formatTokens, formatTokensFull } from "@/lib/utils";
import { useAdmin } from "@/hooks/use-admin";
import { ErrorBanner } from "@/components/error-banner";
import { Button } from "@nocoo/basalt/components/button";
import { LayerCard } from "@nocoo/basalt/components/layer-card";
import { Checkbox } from "@nocoo/basalt/components/checkbox";
import { Input } from "@nocoo/basalt/components/input";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import { Skeleton } from "@nocoo/basalt/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSortableHeader,
} from "@nocoo/basalt/components/table";
import { Avatar, AvatarFallback, AvatarImage } from "@nocoo/basalt/components/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@nocoo/basalt/components/tooltip";
import type { StorageUserRow, StorageSummary } from "@/app/api/admin/storage/route";
import { CHART_COLORS } from "@/lib/palette";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SortKey = "total_tokens" | "tokens_7d" | "tokens_30d" | "session_count" | "total_messages";

type SortDir = "asc" | "desc";

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

const EMPTY_USERS: StorageUserRow[] = [];

function SelectionSkeleton() {
  return (
    <div className="space-y-3">
      {/* Table skeleton */}
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton loader; array order and length are stable within a single render pass so index is a legitimate key.
          key={`slot-${i}`}
          className="rounded-basalt-card bg-basalt-secondary ring-1 ring-basalt-border/80 shadow-basalt-card p-4"
        >
          <div className="flex items-center gap-4">
            <Skeleton style={{ width: undefined }} className="h-5 w-5 rounded" />
            <Skeleton style={{ width: undefined }} className="h-8 w-8 rounded-full" />
            <Skeleton style={{ width: undefined }} className="h-4 w-32" />
            <div className="flex-1" />
            <Skeleton style={{ width: undefined }} className="h-4 w-20" />
            <Skeleton style={{ width: undefined }} className="h-4 w-16 hidden md:block" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sort header button
// ---------------------------------------------------------------------------

function SortHeader({
  label,
  sortKey,
  currentSort,
  currentDir,
  onSort,
  className,
}: {
  label: string;
  sortKey: SortKey;
  currentSort: SortKey;
  currentDir: SortDir;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const isActive = currentSort === sortKey;
  const ariaSort = isActive ? (currentDir === "asc" ? "ascending" : "descending") : "none";

  return (
    <TableHead aria-sort={ariaSort} textAlign="end" {...(className ? { className } : {})}>
      <TableSortableHeader
        textAlign="end"
        {...(isActive ? { sorted: currentDir } : {})}
        onClick={() => onSort(sortKey)}
      >
        {label}
      </TableSortableHeader>
    </TableHead>
  );
}

// ---------------------------------------------------------------------------
// Page Content
// ---------------------------------------------------------------------------

function ComparePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAdmin, loading: adminLoading } = useAdmin();

  const {
    data,
    error: swrError,
    isLoading,
  } = useSWR<{
    users: StorageUserRow[];
    summary: StorageSummary;
  }>(isAdmin ? "/api/admin/storage" : null, fetcher);
  const users = data?.users ?? EMPTY_USERS;
  const loading = isAdmin ? isLoading : false;
  const error = swrError
    ? swrError instanceof Error
      ? swrError.message
      : "Failed to load."
    : null;

  // Selected users (restore from URL if present)
  const initialUserIds = useMemo(() => {
    const param = searchParams.get("userIds");
    return param ? param.split(",").filter(Boolean) : [];
  }, [searchParams]);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>(initialUserIds);

  // Filter & sort
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("total_tokens");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  // ---------------------------------------------------------------------------
  // Redirect non-admins
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!adminLoading && !isAdmin) {
      router.replace("/");
    }
  }, [adminLoading, isAdmin, router]);

  // ---------------------------------------------------------------------------
  // Sort handler
  // ---------------------------------------------------------------------------

  const handleSort = useCallback(
    (key: SortKey) => {
      if (key === sortKey) {
        setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(key);
        setSortDir("desc");
      }
    },
    [sortKey],
  );

  // ---------------------------------------------------------------------------
  // Selection handlers
  // ---------------------------------------------------------------------------

  const toggleUser = useCallback((userId: string) => {
    setSelectedUserIds((prev) => {
      if (prev.includes(userId)) {
        return prev.filter((id) => id !== userId);
      }
      if (prev.length >= 10) return prev; // Max 10
      return [...prev, userId];
    });
  }, []);

  const removeUser = useCallback((userId: string) => {
    setSelectedUserIds((prev) => prev.filter((id) => id !== userId));
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedUserIds([]);
  }, []);

  // ---------------------------------------------------------------------------
  // Navigate to compare
  // ---------------------------------------------------------------------------

  const handleCompare = useCallback(() => {
    if (selectedUserIds.length < 2) return;
    router.push(`/admin/compare/result?userIds=${selectedUserIds.join(",")}`);
  }, [selectedUserIds, router]);

  // ---------------------------------------------------------------------------
  // Filtered & sorted data
  // ---------------------------------------------------------------------------

  const filteredUsers = useMemo(() => {
    let list = users;

    // Text search
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (u) =>
          (u.email ?? "").toLowerCase().includes(q) || (u.name ?? "").toLowerCase().includes(q),
      );
    }

    // Sort
    const dir = sortDir === "asc" ? 1 : -1;
    list = [...list].sort((a, b) => {
      const av = a[sortKey] ?? 0;
      const bv = b[sortKey] ?? 0;
      return (Number(av) - Number(bv)) * dir;
    });

    return list;
  }, [users, search, sortKey, sortDir]);

  // Selected user objects (for chips)
  const selectedUsers = useMemo(() => {
    const userMap = new Map(users.map((u) => [u.user_id, u]));
    return selectedUserIds
      .map((id) => userMap.get(id))
      .filter((u): u is StorageUserRow => u !== undefined);
  }, [users, selectedUserIds]);

  // ---------------------------------------------------------------------------
  // Guard
  // ---------------------------------------------------------------------------

  if (adminLoading) {
    return (
      <div className="space-y-4 md:space-y-6">
        <div>
          <Skeleton style={{ width: undefined }} className="h-8 w-48" />
          <Skeleton style={{ width: undefined }} className="h-4 w-80 max-w-full mt-2" />
        </div>
        <SelectionSkeleton />
      </div>
    );
  }

  if (!isAdmin) return null;

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <TooltipProvider delayDuration={300}>
      <div className="space-y-4 md:space-y-6">
        <PageHeader
          title="Compare Users"
          description="Select 2-10 users to compare their token usage trends."
        />

        {/* Selected user chips */}
        {selectedUsers.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 p-3 rounded-basalt-card bg-basalt-secondary/50 border border-basalt-border">
            <span className="text-xs text-basalt-muted-foreground mr-1">Selected:</span>
            {selectedUsers.map((user, i) => (
              <div
                key={user.user_id}
                className="flex items-center gap-2 rounded-full border border-basalt-border bg-basalt-background pl-1 pr-2 py-1"
              >
                <Avatar className="h-5 w-5 shrink-0">
                  {user.image && <AvatarImage src={user.image} alt={user.name ?? ""} />}
                  <AvatarFallback className="text-basalt-xs bg-basalt-primary text-basalt-primary-foreground">
                    {(user.name ?? user.email ?? "?")[0]?.toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{
                    backgroundColor: CHART_COLORS[i % CHART_COLORS.length] as string,
                  }}
                />
                <span className="text-xs font-medium truncate max-w-30">
                  {user.name ?? user.email}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-4 w-4"
                  onClick={() => removeUser(user.user_id)}
                  aria-label={`Remove ${user.name ?? user.email ?? "user"}`}
                >
                  <X className="h-2.5 w-2.5" strokeWidth={2} />
                </Button>
              </div>
            ))}
            <span className="text-xs text-basalt-muted-foreground tabular-nums ml-auto">
              {selectedUsers.length}/10
            </span>
            {selectedUsers.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>
                Clear
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              className="ml-2"
              onClick={handleCompare}
              disabled={selectedUsers.length < 2}
            >
              <Users className="h-3.5 w-3.5" strokeWidth={1.5} />
              Compare
            </Button>
          </div>
        )}

        {/* Error */}
        <ErrorBanner messagePrefix="Failed to load users" error={error} />

        {/* Search bar */}
        {!loading && users.length > 0 && (
          <div className="flex items-center gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-basalt-muted-foreground"
                strokeWidth={1.5}
              />
              <Input
                type="text"
                placeholder="Filter by name or email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 pr-8"
                aria-label="Filter by name or email"
              />
              {search && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setSearch("")}
                  className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2"
                  aria-label="Clear search"
                >
                  <X className="h-3 w-3" strokeWidth={1.5} />
                </Button>
              )}
            </div>
            <span className="text-xs text-basalt-muted-foreground tabular-nums">
              {filteredUsers.length} of {users.length} users
            </span>
          </div>
        )}

        {/* Loading */}
        {loading && <SelectionSkeleton />}

        {/* Table */}
        {!loading &&
          (filteredUsers.length === 0 ? (
            <LayerCard>
              <LayerCard.Empty title={search ? "No users match your filter." : "No users found."} />
            </LayerCard>
          ) : (
            <LayerCard
              padding="none"
              data-basalt-table-container
              data-edge="attached"
              className="overflow-x-auto"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <span className="sr-only">Select</span>
                    </TableHead>
                    <TableHead>User</TableHead>
                    <SortHeader
                      label="Total"
                      sortKey="total_tokens"
                      currentSort={sortKey}
                      currentDir={sortDir}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="7d"
                      sortKey="tokens_7d"
                      currentSort={sortKey}
                      currentDir={sortDir}
                      onSort={handleSort}
                      className="hidden md:table-cell"
                    />
                    <SortHeader
                      label="30d"
                      sortKey="tokens_30d"
                      currentSort={sortKey}
                      currentDir={sortDir}
                      onSort={handleSort}
                      className="hidden md:table-cell"
                    />
                    <SortHeader
                      label="Sessions"
                      sortKey="session_count"
                      currentSort={sortKey}
                      currentDir={sortDir}
                      onSort={handleSort}
                      className="hidden sm:table-cell"
                    />
                    <SortHeader
                      label="Messages"
                      sortKey="total_messages"
                      currentSort={sortKey}
                      currentDir={sortDir}
                      onSort={handleSort}
                      className="hidden lg:table-cell"
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.map((user) => {
                    const isSelected = selectedUserIds.includes(user.user_id);
                    const isDisabled = !isSelected && selectedUserIds.length >= 10;

                    return (
                      <TableRow
                        key={user.user_id}
                        variant={isSelected ? "selected" : "default"}
                        className={cn(isDisabled && "opacity-50")}
                      >
                        {/* Checkbox */}
                        <TableCell>
                          <Checkbox
                            checked={isSelected}
                            disabled={isDisabled}
                            onCheckedChange={() => toggleUser(user.user_id)}
                            aria-label={`Select ${user.name ?? user.email ?? "user"}`}
                          />
                        </TableCell>
                        {/* User */}
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => toggleUser(user.user_id)}
                            disabled={isDisabled}
                            className="h-auto min-w-0 shrink justify-start gap-3 whitespace-normal px-0 py-0 hover:bg-transparent hover:opacity-80"
                          >
                            <Avatar className="h-7 w-7 shrink-0">
                              {user.image && <AvatarImage src={user.image} alt={user.name ?? ""} />}
                              <AvatarFallback className="text-basalt-xs bg-basalt-primary text-basalt-primary-foreground">
                                {(user.name ?? user.email ?? "?")[0]?.toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              {user.name && (
                                <p className="text-sm font-medium text-basalt-foreground truncate">
                                  {user.name}
                                </p>
                              )}
                              <p className="text-xs text-basalt-muted-foreground truncate">
                                {user.email ?? user.user_id}
                              </p>
                            </div>
                          </Button>
                        </TableCell>
                        {/* Total tokens */}
                        <TableCell textAlign="end">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="text-sm font-medium cursor-default">
                                {formatTokens(user.total_tokens)}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>{formatTokensFull(user.total_tokens)}</TooltipContent>
                          </Tooltip>
                        </TableCell>
                        {/* 7d tokens */}
                        <TableCell textAlign="end" className="hidden md:table-cell">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="text-sm text-basalt-muted-foreground cursor-default">
                                {formatTokens(user.tokens_7d)}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>{formatTokensFull(user.tokens_7d)}</TooltipContent>
                          </Tooltip>
                        </TableCell>
                        {/* 30d tokens */}
                        <TableCell textAlign="end" className="hidden md:table-cell">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="text-sm text-basalt-muted-foreground cursor-default">
                                {formatTokens(user.tokens_30d)}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>{formatTokensFull(user.tokens_30d)}</TooltipContent>
                          </Tooltip>
                        </TableCell>
                        {/* Sessions */}
                        <TableCell textAlign="end" className="hidden sm:table-cell">
                          <span className="text-sm text-basalt-muted-foreground">
                            {user.session_count.toLocaleString()}
                          </span>
                        </TableCell>
                        {/* Messages */}
                        <TableCell textAlign="end" className="hidden lg:table-cell">
                          <span className="text-sm text-basalt-muted-foreground">
                            {user.total_messages.toLocaleString()}
                          </span>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </LayerCard>
          ))}

        {/* Empty state - show compare button if users selected */}
        {!loading && selectedUsers.length >= 2 && (
          <div className="flex justify-center pt-2">
            <Button type="button" onClick={handleCompare}>
              <Users className="h-4 w-4" strokeWidth={1.5} />
              Compare {selectedUsers.length} Users
            </Button>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

// ---------------------------------------------------------------------------
// Export with Suspense
// ---------------------------------------------------------------------------

export default function AdminComparePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 md:space-y-6">
          <div>
            <Skeleton style={{ width: undefined }} className="h-8 w-48" />
            <Skeleton style={{ width: undefined }} className="h-4 w-80 max-w-full mt-2" />
          </div>
          <SelectionSkeleton />
        </div>
      }
    >
      <ComparePageContent />
    </Suspense>
  );
}
