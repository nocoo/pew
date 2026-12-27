/**
 * Worker adapter for DbRead.
 *
 * Sends typed RPC method parameters to the pew read Worker (Cloudflare) via HTTP,
 * replacing the D1 REST API with native D1 binding for lower latency.
 */

import type { LeaderboardFilters, LeaderboardSnapshot } from "@pew/core";
import type { DbRead } from "./db";
import { recordDbHealthy } from "./live-health";
import {
  UserNotFoundError,
  type OrgMemberAdminRow,
  type AutoRegisterTeamRow,
  type AdminCompareUserRow,
  type AdminUsageComparisonRow,
  type UserProfile,
  type UserAuth,
  type UserApiKeyAuth,
  type UserSettings,
  type UserSearchResult,
  type UserSlugOnly,
  type UserNicknameSlug,
  type OrgRow,
  type OrgWithCountRow,
  type OrgMemberRow,
  type SeasonRow,
  type SeasonDetailRow,
  type SeasonTeamRegistrationRow,
  type TeamAggRow,
  type MemberAggRow,
  type SeasonSnapshotRow,
  type SeasonMemberSnapshotRow,
  type SeasonTeamTokenRow,
  type SeasonMemberTokenRow,
  type SeasonTeamSessionStatsRow,
  type SeasonMemberSessionStatsRow,
  type SessionRecordRow,
  type DynamicPricingMetaDto,
  type SyncOutcomeDto,
  type AdminStorageUserRow,
  type UsageRecordRow,
  type DeviceUsageBundle,
  type HourlyProfileRow,
  type SessionUsageProfile,
  type TeamRow,
  type TeamDetailRow,
  type TeamMemberRow,
  type TeamByInviteCode,
  type DeviceRow,
  type AuthCodeRow,
  type InviteCodeRow,
  type InviteCodeSimple,
  type InviteCodeById,
  type AppSettingRow,
  type UserSettingRow,
} from "./rpc-types";
import type { DynamicPricingEntry } from "./pricing";

export function createWorkerDbRead(): DbRead {
  const url = process.env.WORKER_READ_URL;
  const secret = process.env.WORKER_READ_SECRET;

  if (!url || !secret) {
    throw new Error("WORKER_READ_URL and WORKER_READ_SECRET are required");
  }

  /**
   * Call the RPC endpoint with a typed request.
   */
  async function rpc<T>(request: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const res = await fetch(`${url}/api/rpc`, {
      method: "POST",
      cache: "no-store",
      ...(signal && { signal }),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (res.status === 401 && body.code === "USER_NOT_FOUND") {
        throw new UserNotFoundError(body.error);
      }
      throw new Error(body.error ?? `Worker returned ${res.status}`);
    }

    const body = (await res.json()) as { result: T };
    recordDbHealthy();
    return body.result;
  }

  const reader: DbRead = {
    async listOrgMembersAdmin(orgId: string): Promise<OrgMemberAdminRow[]> {
      return rpc<OrgMemberAdminRow[]>({ method: "organizations.listMembersAdmin", orgId });
    },
    async countOrgMembers(orgId: string): Promise<number> {
      return rpc<number>({ method: "organizations.countMembers", orgId });
    },
    async getTeamMemberUserIds(teamId: string): Promise<string[]> {
      return rpc<string[]>({ method: "teams.getMemberUserIds", teamId });
    },
    async getTeamOwner(teamId: string): Promise<string | null> {
      return rpc<string | null>({ method: "teams.getOwner", teamId });
    },
    async listAutoRegisterTeams(seasonId: string): Promise<AutoRegisterTeamRow[]> {
      return rpc<AutoRegisterTeamRow[]>({ method: "seasons.listAutoRegisterTeams", seasonId });
    },
    async listRosterSyncSeasons(teamId: string): Promise<string[]> {
      return rpc<string[]>({ method: "seasons.listRosterSyncSeasons", teamId });
    },
    async getRegisteredTeamIds(seasonId: string): Promise<string[]> {
      return rpc<string[]>({ method: "seasons.getRegisteredTeamIds", seasonId });
    },
    async getRosterUserIds(seasonId: string, teamId: string): Promise<string[]> {
      return rpc<string[]>({ method: "seasons.getRosterUserIds", seasonId, teamId });
    },
    async getAdminUsersByIds(userIds: string[]): Promise<AdminCompareUserRow[]> {
      return rpc<AdminCompareUserRow[]>({ method: "admin.getUsersByIds", userIds });
    },
    async getAdminUsageComparison(
      userIds: string[],
      fromDate: string,
      toDate: string,
      options?: { tzOffset?: number; source?: string; model?: string },
    ): Promise<AdminUsageComparisonRow[]> {
      return rpc<AdminUsageComparisonRow[]>({
        method: "admin.getUsageComparison",
        userIds,
        fromDate,
        toDate,
        ...options,
      });
    },

    // -------------------------------------------------------------------------
    // Users domain RPC methods
    // -------------------------------------------------------------------------

    async getUserById(id: string): Promise<UserAuth | null> {
      return rpc<UserAuth | null>({ method: "users.getById", id });
    },

    async getUserBySlug(slug: string): Promise<UserProfile | null> {
      return rpc<UserProfile | null>({ method: "users.getBySlug", slug });
    },

    async getUserByEmail(email: string): Promise<UserAuth | null> {
      return rpc<UserAuth | null>({ method: "users.getByEmail", email });
    },

    async getUserByApiKey(apiKey: string): Promise<UserApiKeyAuth | null> {
      return rpc<UserApiKeyAuth | null>({ method: "users.getByApiKey", apiKey });
    },

    async getUserByOAuthAccount(
      provider: string,
      providerAccountId: string,
    ): Promise<UserAuth | null> {
      return rpc<UserAuth | null>({
        method: "users.getByOAuthAccount",
        provider,
        providerAccountId,
      });
    },

    async checkSlugExists(slug: string, excludeUserId?: string): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "users.checkSlugExists",
        slug,
        excludeUserId,
      });
      return result.exists;
    },

    async getUserSettings(userId: string): Promise<UserSettings | null> {
      return rpc<UserSettings | null>({ method: "users.getSettings", userId });
    },

    async getUserApiKey(userId: string): Promise<string | null> {
      const result = await rpc<{ api_key: string | null } | null>({
        method: "users.getApiKey",
        userId,
      });
      return result?.api_key ?? null;
    },

    async getUserEmail(userId: string): Promise<string | null> {
      const result = await rpc<{ email: string } | null>({
        method: "users.getEmail",
        userId,
      });
      return result?.email ?? null;
    },

    async searchUsers(query: string, limit?: number): Promise<UserSearchResult[]> {
      return rpc<UserSearchResult[]>({
        method: "users.search",
        query,
        limit,
      });
    },

    async getUserSlugOnly(userId: string): Promise<UserSlugOnly | null> {
      return rpc<UserSlugOnly | null>({ method: "users.getSlugOnly", userId });
    },

    async getUserNicknameSlug(userId: string): Promise<UserNicknameSlug | null> {
      return rpc<UserNicknameSlug | null>({ method: "users.getNicknameSlug", userId });
    },

    async checkSharedTeam(userId1: string, userId2: string): Promise<boolean> {
      const result = await rpc<{ shared: boolean }>({
        method: "users.checkSharedTeam",
        userId1,
        userId2,
      });
      return result.shared;
    },

    async checkSharedSeason(userId1: string, userId2: string): Promise<boolean> {
      const result = await rpc<{ shared: boolean }>({
        method: "users.checkSharedSeason",
        userId1,
        userId2,
      });
      return result.shared;
    },

    async getUserFirstSeen(userId: string): Promise<string | null> {
      return rpc<string | null>({ method: "users.getFirstSeen", userId });
    },

    async getPublicUserBySlugOrId(slugOrId: string): Promise<UserProfile | null> {
      return rpc<UserProfile | null>({ method: "users.getPublicBySlugOrId", slugOrId });
    },

    // -------------------------------------------------------------------------
    // Organizations domain RPC methods
    // -------------------------------------------------------------------------

    async listOrganizations(): Promise<OrgRow[]> {
      return rpc<OrgRow[]>({ method: "organizations.list" });
    },

    async listOrganizationsWithCount(): Promise<OrgWithCountRow[]> {
      return rpc<OrgWithCountRow[]>({ method: "organizations.listWithCount" });
    },

    async listUserOrganizations(userId: string): Promise<OrgRow[]> {
      return rpc<OrgRow[]>({ method: "organizations.listForUser", userId });
    },

    async getOrganizationById(orgId: string): Promise<OrgRow | null> {
      return rpc<OrgRow | null>({ method: "organizations.getById", orgId });
    },

    async getOrganizationBySlug(slug: string): Promise<OrgRow | null> {
      return rpc<OrgRow | null>({ method: "organizations.getBySlug", slug });
    },

    async checkOrgMembership(orgId: string, userId: string): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "organizations.checkMembership",
        orgId,
        userId,
      });
      return result.exists;
    },

    async listOrgMembers(orgId: string): Promise<OrgMemberRow[]> {
      return rpc<OrgMemberRow[]>({
        method: "organizations.listMembers",
        orgId,
      });
    },

    // -------------------------------------------------------------------------
    // Seasons domain RPC methods
    // -------------------------------------------------------------------------

    async listSeasons(): Promise<SeasonRow[]> {
      return rpc<SeasonRow[]>({ method: "seasons.list" });
    },

    async getSeasonById(seasonId: string): Promise<SeasonDetailRow | null> {
      return rpc<SeasonDetailRow | null>({ method: "seasons.getById", seasonId });
    },

    async getSeasonBySlug(slug: string): Promise<SeasonDetailRow | null> {
      return rpc<SeasonDetailRow | null>({ method: "seasons.getBySlug", slug });
    },

    async getSeasonRegistration(
      seasonId: string,
      teamId: string,
    ): Promise<SeasonTeamRegistrationRow | null> {
      return rpc<SeasonTeamRegistrationRow | null>({
        method: "seasons.getRegistration",
        seasonId,
        teamId,
      });
    },

    async checkSeasonMemberConflict(
      seasonId: string,
      userIds: string[],
    ): Promise<{ user_id: string } | null> {
      return rpc<{ user_id: string } | null>({
        method: "seasons.checkMemberConflict",
        seasonId,
        userIds,
      });
    },

    async aggregateSeasonTeamTokens(
      seasonId: string,
      fromDate: string,
      toDate: string,
    ): Promise<TeamAggRow[]> {
      return rpc<TeamAggRow[]>({
        method: "seasons.aggregateTeamTokens",
        seasonId,
        fromDate,
        toDate,
      });
    },

    async aggregateSeasonMemberTokens(
      seasonId: string,
      fromDate: string,
      toDate: string,
      teamIds: string[],
    ): Promise<MemberAggRow[]> {
      return rpc<MemberAggRow[]>({
        method: "seasons.aggregateMemberTokens",
        seasonId,
        fromDate,
        toDate,
        teamIds,
      });
    },

    async getSeasonSnapshots(seasonId: string): Promise<SeasonSnapshotRow[]> {
      return rpc<SeasonSnapshotRow[]>({
        method: "seasons.getSnapshots",
        seasonId,
      });
    },

    async getSeasonMemberSnapshots(
      seasonId: string,
      publicOnly?: boolean,
    ): Promise<SeasonMemberSnapshotRow[]> {
      return rpc<SeasonMemberSnapshotRow[]>({
        method: "seasons.getMemberSnapshots",
        seasonId,
        publicOnly,
      });
    },

    async getSeasonTeamTokens(
      seasonId: string,
      fromDate: string,
      toDate: string,
    ): Promise<SeasonTeamTokenRow[]> {
      return rpc<SeasonTeamTokenRow[]>({
        method: "seasons.getTeamTokens",
        seasonId,
        fromDate,
        toDate,
      });
    },

    async getSeasonMemberTokens(
      seasonId: string,
      teamIds: string[],
      fromDate: string,
      toDate: string,
      publicOnly?: boolean,
    ): Promise<SeasonMemberTokenRow[]> {
      return rpc<SeasonMemberTokenRow[]>({
        method: "seasons.getMemberTokens",
        seasonId,
        teamIds,
        fromDate,
        toDate,
        publicOnly,
      });
    },

    async getSeasonTeamSessionStats(
      seasonId: string,
      teamIds: string[],
      fromDate: string,
      toDate: string,
    ): Promise<SeasonTeamSessionStatsRow[]> {
      return rpc<SeasonTeamSessionStatsRow[]>({
        method: "seasons.getTeamSessionStats",
        seasonId,
        teamIds,
        fromDate,
        toDate,
      });
    },

    async getSeasonMemberSessionStats(
      seasonId: string,
      teamIds: string[],
      fromDate: string,
      toDate: string,
    ): Promise<SeasonMemberSessionStatsRow[]> {
      return rpc<SeasonMemberSessionStatsRow[]>({
        method: "seasons.getMemberSessionStats",
        seasonId,
        teamIds,
        fromDate,
        toDate,
      });
    },

    // -------------------------------------------------------------------------
    // Teams domain RPC methods
    // -------------------------------------------------------------------------

    async listTeamsForUser(userId: string): Promise<TeamRow[]> {
      return rpc<TeamRow[]>({ method: "teams.listForUser", userId });
    },

    async listAllTeams(): Promise<TeamRow[]> {
      return rpc<TeamRow[]>({ method: "teams.listAll" });
    },

    async checkTeamSlugExists(slug: string): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "teams.checkSlugExists",
        slug,
      });
      return result.exists;
    },

    async findTeamByInviteCode(inviteCode: string): Promise<TeamByInviteCode | null> {
      return rpc<TeamByInviteCode | null>({
        method: "teams.findByInviteCode",
        inviteCode,
      });
    },

    async checkTeamMembershipExists(teamId: string, userId: string): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "teams.membershipExists",
        teamId,
        userId,
      });
      return result.exists;
    },

    async getTeamById(teamId: string): Promise<TeamDetailRow | null> {
      return rpc<TeamDetailRow | null>({ method: "teams.getById", teamId });
    },

    async getTeamMembers(teamId: string): Promise<TeamMemberRow[]> {
      return rpc<TeamMemberRow[]>({ method: "teams.getMembers", teamId });
    },

    async getTeamSeasonRegistrations(teamId: string): Promise<string[]> {
      return rpc<string[]>({ method: "teams.getSeasonRegistrations", teamId });
    },

    async getTeamLogoUrl(teamId: string): Promise<string | null> {
      const result = await rpc<{ logo_url: string | null } | null>({
        method: "teams.getLogoUrl",
        teamId,
      });
      return result?.logo_url ?? null;
    },

    async countTeamMembers(teamId: string): Promise<number> {
      const result = await rpc<{ count: number }>({
        method: "teams.countMembers",
        teamId,
      });
      return result.count;
    },

    async getTeamMembership(teamId: string, userId: string): Promise<string | null> {
      const result = await rpc<{ role: string } | null>({
        method: "teams.getMembership",
        teamId,
        userId,
      });
      return result?.role ?? null;
    },

    async getAppSetting(key: string): Promise<string | null> {
      return rpc<string | null>({ method: "teams.getAppSetting", key });
    },

    // -------------------------------------------------------------------------
    // Admin domain RPC methods
    // -------------------------------------------------------------------------

    async getAdminStorageStats(): Promise<AdminStorageUserRow[]> {
      return rpc<AdminStorageUserRow[]>({ method: "admin.getStorageStats" });
    },

    // -------------------------------------------------------------------------
    // Sessions domain RPC methods
    // -------------------------------------------------------------------------

    async getSessionRecords(
      userId: string,
      fromDate: string,
      toDate: string,
      options?: {
        source?: string;
        kind?: string;
        limit?: number;
        verifyUserId?: string;
      },
    ): Promise<SessionRecordRow[]> {
      return rpc<SessionRecordRow[]>({
        method: "sessions.getRecords",
        userId,
        fromDate,
        toDate,
        source: options?.source,
        kind: options?.kind,
        ...(options?.limit !== undefined && { limit: options.limit }),
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    // -------------------------------------------------------------------------
    // Pricing domain RPC methods
    // -------------------------------------------------------------------------

    async getDynamicPricing(): Promise<{
      entries: DynamicPricingEntry[];
      servedFrom: "kv" | "baseline";
    }> {
      return rpc<{ entries: DynamicPricingEntry[]; servedFrom: "kv" | "baseline" }>({
        method: "pricing.getDynamicPricing",
      });
    },

    async getDynamicPricingMeta(): Promise<DynamicPricingMetaDto> {
      return rpc<DynamicPricingMetaDto>({
        method: "pricing.getDynamicPricingMeta",
      });
    },

    async rebuildDynamicPricing(options?: { forceRefetch?: boolean }): Promise<SyncOutcomeDto> {
      return rpc<SyncOutcomeDto>({
        method: "pricing.rebuildDynamicPricing",
        ...(options?.forceRefetch !== undefined && {
          forceRefetch: options.forceRefetch,
        }),
      });
    },

    // -------------------------------------------------------------------------
    // Usage domain RPC methods
    // -------------------------------------------------------------------------

    async getUsageRecords(
      userId: string,
      fromDate: string,
      toDate: string,
      options?: {
        includeReportedCosts?: boolean;
        includeAccounting?: boolean;
        source?: string;
        deviceId?: string;
        granularity?: "half-hour" | "day";
        tzOffset?: number;
        verifyUserId?: string;
      },
    ): Promise<UsageRecordRow[]> {
      return rpc<UsageRecordRow[]>({
        method: "usage.get",
        ...(options?.includeReportedCosts ? { includeReportedCosts: true } : {}),
        ...(options?.includeAccounting === false ? { includeAccounting: false } : {}),
        userId,
        fromDate,
        toDate,
        source: options?.source,
        deviceId: options?.deviceId,
        granularity: options?.granularity,
        tzOffset: options?.tzOffset,
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    async getDeviceUsageBundle(
      userId: string,
      fromDate: string,
      toDate: string,
      options?: { granularity?: "half-hour" | "day"; tzOffset?: number; verifyUserId?: string },
    ): Promise<DeviceUsageBundle> {
      return rpc<DeviceUsageBundle>({
        method: "usage.getDeviceUsageBundle",
        userId,
        fromDate,
        toDate,
        ...(options?.granularity && { granularity: options.granularity }),
        tzOffset: options?.tzOffset,
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    async getHourlyProfile(
      userId: string,
      fromDate: string,
      toDate: string,
      options?: { source?: string; deviceId?: string; tzOffset?: number; verifyUserId?: string },
    ): Promise<HourlyProfileRow[]> {
      return rpc<HourlyProfileRow[]>({
        method: "usage.getHourlyProfile",
        userId,
        fromDate,
        toDate,
        source: options?.source,
        deviceId: options?.deviceId,
        tzOffset: options?.tzOffset,
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    async getSessionUsageProfile(
      userId: string,
      fromDate: string,
      toDate: string,
      options?: { tzOffset?: number; verifyUserId?: string },
    ): Promise<SessionUsageProfile> {
      return rpc<SessionUsageProfile>({
        method: "usage.getSessionUsageProfile",
        userId,
        fromDate,
        toDate,
        tzOffset: options?.tzOffset,
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    // -------------------------------------------------------------------------
    // Devices domain RPC methods
    // -------------------------------------------------------------------------

    async listDevices(userId: string, options?: { verifyUserId?: string }): Promise<DeviceRow[]> {
      return rpc<DeviceRow[]>({
        method: "devices.list",
        userId,
        ...(options?.verifyUserId && { verifyUserId: options.verifyUserId }),
      });
    },

    async checkDeviceExists(userId: string, deviceId: string): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "devices.exists",
        userId,
        deviceId,
      });
      return result.exists;
    },

    async checkDuplicateDeviceAlias(
      userId: string,
      alias: string,
      excludeDeviceId: string,
    ): Promise<boolean> {
      const result = await rpc<{ exists: boolean }>({
        method: "devices.checkDuplicateAlias",
        userId,
        alias,
        excludeDeviceId,
      });
      return result.exists;
    },

    // -------------------------------------------------------------------------
    // Auth domain RPC methods
    // -------------------------------------------------------------------------

    async getAuthCode(code: string): Promise<AuthCodeRow | null> {
      return rpc<AuthCodeRow | null>({ method: "auth.getCode", code });
    },

    async listInviteCodes(limit?: number): Promise<InviteCodeRow[]> {
      return rpc<InviteCodeRow[]>({
        method: "auth.listInviteCodes",
        ...(limit !== undefined && { limit }),
      });
    },

    async checkInviteCodeExists(code: string): Promise<InviteCodeSimple | null> {
      return rpc<InviteCodeSimple | null>({ method: "auth.checkInviteCode", code });
    },

    async getInviteCodeById(id: number): Promise<InviteCodeById | null> {
      return rpc<InviteCodeById | null>({ method: "auth.getInviteCodeById", id });
    },

    async checkUserHasUnusedInvite(userId: string): Promise<boolean> {
      const result = await rpc<{ hasUnused: boolean }>({
        method: "auth.userHasUnusedInvite",
        userId,
      });
      return result.hasUnused;
    },

    // -------------------------------------------------------------------------
    // Settings domain RPC methods
    // -------------------------------------------------------------------------

    async getAllAppSettings(): Promise<AppSettingRow[]> {
      return rpc<AppSettingRow[]>({ method: "settings.getAllApp" });
    },

    async getAllUserSettings(userId: string): Promise<UserSettingRow[]> {
      return rpc<UserSettingRow[]>({ method: "settings.getAllUser", userId });
    },

    // -------------------------------------------------------------------------
    // Leaderboard domain RPC methods
    // -------------------------------------------------------------------------

    async getLeaderboardRevision(): Promise<string> {
      return rpc<string>({ method: "leaderboard.getRevision" }, AbortSignal.timeout(15_000));
    },

    async getLeaderboardSnapshot(options: LeaderboardFilters): Promise<LeaderboardSnapshot> {
      return rpc<LeaderboardSnapshot>(
        { method: "leaderboard.getSnapshot", ...options },
        AbortSignal.timeout(15_000),
      );
    },

    // -------------------------------------------------------------------------
    // Live domain RPC methods
    // -------------------------------------------------------------------------

    async ping(): Promise<void> {
      await rpc<{ ok: boolean }>({ method: "live.ping" });
    },

    // -------------------------------------------------------------------------
    // Cache management (admin only)
    // -------------------------------------------------------------------------

    async getCacheKeys(
      prefix?: string,
    ): Promise<{ keys: string[]; truncated: boolean; count: number }> {
      return rpc<{ keys: string[]; truncated: boolean; count: number }>({
        method: "cache.list",
        ...(prefix !== undefined && { prefix }),
      });
    },

    async clearCache(prefix?: string): Promise<{ deleted: number; truncated: boolean }> {
      return rpc<{ deleted: number; truncated: boolean }>({
        method: "cache.clear",
        ...(prefix !== undefined && { prefix }),
      });
    },

    async invalidateCacheKey(key: string): Promise<void> {
      await rpc<{ invalidated: string }>({
        method: "cache.invalidate",
        key,
      });
    },
  };

  return reader;
}
