"use client";

import { memo, useCallback } from "react";
import { Button } from "@nocoo/basalt/components/button";
import { cn, formatTokensFull } from "@/lib/utils";
import { formatDuration } from "@/lib/date-helpers";
import { Avatar, AvatarFallback, AvatarImage } from "@nocoo/basalt/components/avatar";
import { CheckRuling } from "@/components/leaderboard/check-ruling";
import { RankBadge } from "@/components/leaderboard/rank-badge";
import { TokenTierBadge } from "@/components/leaderboard/token-tier-badge";
import { TeamLogoBadge } from "@/components/leaderboard/logo-icons";
import {
  ROW_CLASSES,
  COL_RANK,
  COL_SESSIONS,
  COL_DURATION,
  COL_TOKENS,
} from "@/components/leaderboard/leaderboard-layout";
import type { LeaderboardEntry } from "@/hooks/use-leaderboard";

// ---------------------------------------------------------------------------
// LeaderboardRow — check-style design (memoized)
// ---------------------------------------------------------------------------

export const LeaderboardRow = memo(function LeaderboardRow({
  entry,
  index,
  animationStartIndex,
  onSelect,
}: {
  entry: LeaderboardEntry;
  index: number;
  /** Index of first newly loaded entry — entries before this don't animate */
  animationStartIndex: number;
  /** Callback when user clicks the row */
  onSelect: (entry: LeaderboardEntry) => void;
}) {
  const { rank, user, teams, total_tokens, session_count, total_duration_seconds } = entry;
  const displayName = user.name ?? "Anonymous";
  const initial = displayName[0]?.toUpperCase() ?? "?";

  // Only animate newly loaded entries (index >= animationStartIndex)
  const shouldAnimate = index >= animationStartIndex;
  const animationIndex = index - animationStartIndex;

  // Stabilize click handler so the button reference stays the same
  // across re-renders when props haven't changed.
  const handleClick = useCallback(() => {
    onSelect(entry);
  }, [onSelect, entry]);

  const content = (
    <div
      className={cn(
        `relative flex items-center gap-3 overflow-hidden ${ROW_CLASSES} transition-colors hover:bg-basalt-accent cursor-pointer`,
        shouldAnimate && "animate-fade-up",
        rank <= 3 && "ring-1 ring-basalt-border/50",
      )}
      style={
        shouldAnimate ? { animationDelay: `${Math.min(animationIndex * 40, 600)}ms` } : undefined
      }
    >
      <CheckRuling />

      {/* Rank — fixed w-8, tabular-nums for alignment */}
      <div className={cn(COL_RANK, "flex items-center justify-center tabular-nums")}>
        <RankBadge rank={rank} />
      </div>

      {/* Avatar + Name + Teams */}
      <div className="flex flex-1 items-center gap-3 min-w-0">
        <Avatar className="h-8 w-8 shrink-0">
          {user.image && <AvatarImage src={user.image} alt={displayName} />}
          <AvatarFallback className="text-xs bg-basalt-primary text-basalt-primary-foreground">
            {initial}
          </AvatarFallback>
        </Avatar>
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-basalt-foreground truncate">
              {displayName}
            </span>
            <TokenTierBadge totalTokens={total_tokens} />
          </div>
          {teams.length > 0 && (
            <div className="hidden sm:flex gap-1 flex-wrap">
              {teams.map((team) => (
                <span
                  key={team.id}
                  className="inline-flex items-center gap-1 text-xs leading-tight text-basalt-muted-foreground bg-basalt-muted px-2 py-1 rounded"
                >
                  <TeamLogoBadge logoUrl={team.logoUrl} name={team.name} />
                  {team.name}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Session count (hidden on mobile) */}
      <div className={cn(COL_SESSIONS, "text-right")}>
        <span className="text-xs tabular-nums text-chart-2" title="Sessions">
          {session_count != null ? session_count.toLocaleString("en-US") : "\u2014"}
        </span>
      </div>

      {/* Duration (hidden on mobile) */}
      <div className={cn(COL_DURATION, "text-right")}>
        <span className="text-xs tabular-nums text-chart-7" title="Total duration">
          {total_duration_seconds != null ? formatDuration(total_duration_seconds) : "\u2014"}
        </span>
      </div>

      {/* Total — check-style handwriting font, full number */}
      <div className={cn(COL_TOKENS, "relative z-10 text-right flex items-center justify-end")}>
        <span className="font-handwriting text-3xl sm:text-4xl leading-none tracking-tight text-basalt-foreground whitespace-nowrap">
          {formatTokensFull(total_tokens)}
        </span>
      </div>
    </div>
  );

  return (
    <Button
      type="button"
      variant="ghost"
      className="block h-auto w-full shrink justify-start whitespace-normal p-0 text-left hover:bg-transparent"
      onClick={handleClick}
    >
      {content}
    </Button>
  );
});
