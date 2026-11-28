/**
 * Seasons domain RPC handlers for worker-read.
 *
 * Handles all season-related read queries with typed interfaces.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { withCache, TTL_10M } from "../cache";

// ---------------------------------------------------------------------------
// Cache Keys
// ---------------------------------------------------------------------------

const CACHE_KEY_SEASONS_LIST = "seasons:list";

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

interface SeasonRow {
  id: string;
  name: string;
  slug: string;
  start_date: string;
  end_date: string;
  created_at: string;
  team_count: number;
  has_snapshot: number;
  allow_late_registration: number;
  allow_roster_changes: number;
  allow_late_withdrawal: number;
}

interface SeasonDetailRow {
  id: string;
  name: string;
  slug: string;
  start_date: string;
  end_date: string;
  snapshot_ready: number;
  allow_late_registration: number;
  allow_roster_changes: number;
  allow_late_withdrawal: number;
  created_at: string;
  updated_at: string;
}

interface SeasonTeamRegistrationRow {
  id: string;
  season_id: string;
  team_id: string;
  registered_by: string;
  registered_at: string;
}

interface SeasonSnapshotRow {
  team_id: string;
  team_name: string;
  team_slug: string;
  team_logo_url: string | null;
  rank: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

interface SeasonMemberSnapshotRow {
  team_id: string;
  user_id: string;
  slug: string | null;
  name: string | null;
  nickname: string | null;
  image: string | null;
  is_public: number | null;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

interface TeamTokenRow {
  team_id: string;
  team_name: string;
  team_slug: string;
  team_logo_url: string | null;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

interface MemberTokenRow {
  team_id: string;
  user_id: string;
  slug: string | null;
  name: string | null;
  nickname: string | null;
  image: string | null;
  is_public: number | null;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

interface TeamSessionStatsRow {
  team_id: string;
  session_count: number;
  total_duration_seconds: number;
}

interface MemberSessionStatsRow {
  team_id: string;
  user_id: string;
  session_count: number;
  total_duration_seconds: number;
}

// ---------------------------------------------------------------------------
// RPC Request Types
// ---------------------------------------------------------------------------

export interface ListSeasonsRequest {
  method: "seasons.list";
}

export interface GetSeasonByIdRequest {
  method: "seasons.getById";
  seasonId: string;
}

export interface GetSeasonBySlugRequest {
  method: "seasons.getBySlug";
  slug: string;
}

export interface GetSeasonRegistrationRequest {
  method: "seasons.getRegistration";
  seasonId: string;
  teamId: string;
}

export interface CheckSeasonMemberConflictRequest {
  method: "seasons.checkMemberConflict";
  seasonId: string;
  userIds: string[];
}

export interface GetSeasonSnapshotsRequest {
  method: "seasons.getSnapshots";
  seasonId: string;
}

export interface GetSeasonMemberSnapshotsRequest {
  method: "seasons.getMemberSnapshots";
  seasonId: string;
  publicOnly?: boolean;
}

export interface GetSeasonTeamTokensRequest {
  method: "seasons.getTeamTokens";
  seasonId: string;
  fromDate: string;
  toDate: string;
}

export interface GetSeasonMemberTokensRequest {
  method: "seasons.getMemberTokens";
  seasonId: string;
  teamIds: string[];
  fromDate: string;
  toDate: string;
  publicOnly?: boolean;
}

export interface GetSeasonTeamSessionStatsRequest {
  method: "seasons.getTeamSessionStats";
  seasonId: string;
  teamIds: string[];
  fromDate: string;
  toDate: string;
}

export interface GetSeasonMemberSessionStatsRequest {
  method: "seasons.getMemberSessionStats";
  seasonId: string;
  teamIds: string[];
  fromDate: string;
  toDate: string;
}

export interface GetSeasonTeamMembersRequest {
  method: "seasons.getTeamMembers";
  teamId: string;
}

export interface AggregateTeamTokensRequest {
  method: "seasons.aggregateTeamTokens";
  seasonId: string;
  fromDate: string;
  toDate: string;
}

export interface AggregateMemberTokensRequest {
  method: "seasons.aggregateMemberTokens";
  seasonId: string;
  fromDate: string;
  toDate: string;
  teamIds: string[];
}

interface TeamAggRow {
  team_id: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

interface MemberAggRow {
  team_id: string;
  user_id: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
}

export interface ListAutoRegisterTeamsRequest {
  method: "seasons.listAutoRegisterTeams";
  seasonId: string;
}

export interface ListRosterSyncSeasonsRequest {
  method: "seasons.listRosterSyncSeasons";
  teamId: string;
}

export interface GetRegisteredTeamIdsRequest {
  method: "seasons.getRegisteredTeamIds";
  seasonId: string;
}

export interface GetRosterUserIdsRequest {
  method: "seasons.getRosterUserIds";
  seasonId: string;
  teamId: string;
}

export type SeasonsRpcRequest =
  | ListAutoRegisterTeamsRequest
  | ListRosterSyncSeasonsRequest
  | GetRegisteredTeamIdsRequest
  | GetRosterUserIdsRequest
  | ListSeasonsRequest
  | GetSeasonByIdRequest
  | GetSeasonBySlugRequest
  | GetSeasonRegistrationRequest
  | CheckSeasonMemberConflictRequest
  | GetSeasonSnapshotsRequest
  | GetSeasonMemberSnapshotsRequest
  | GetSeasonTeamTokensRequest
  | GetSeasonMemberTokensRequest
  | GetSeasonTeamSessionStatsRequest
  | GetSeasonMemberSessionStatsRequest
  | GetSeasonTeamMembersRequest
  | AggregateTeamTokensRequest
  | AggregateMemberTokensRequest;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleListSeasons(db: D1Database, kv: KVNamespace): Promise<Response> {
  const { data, cached } = await withCache(
    kv,
    CACHE_KEY_SEASONS_LIST,
    async () => {
      const results = await db
        .prepare(
          `SELECT
             s.id, s.name, s.slug, s.start_date, s.end_date, s.created_at,
             s.allow_late_registration, s.allow_roster_changes, s.allow_late_withdrawal,
             COUNT(st.id) AS team_count,
             s.snapshot_ready AS has_snapshot
           FROM seasons s
           LEFT JOIN season_teams st ON st.season_id = s.id
           GROUP BY s.id
           ORDER BY s.start_date DESC`,
        )
        .all<SeasonRow>();
      return results.results;
    },
    { ttlSeconds: TTL_10M },
  );

  return Response.json({ result: data, _cached: cached });
}

async function handleGetSeasonById(req: GetSeasonByIdRequest, db: D1Database): Promise<Response> {
  if (!req.seasonId) {
    return Response.json({ error: "seasonId is required" }, { status: 400 });
  }

  const result = await db
    .prepare(
      `SELECT id, name, slug, start_date, end_date, snapshot_ready,
              allow_late_registration, allow_roster_changes, allow_late_withdrawal,
              created_at, updated_at
       FROM seasons WHERE id = ?`,
    )
    .bind(req.seasonId)
    .first<SeasonDetailRow>();

  return Response.json({ result: result });
}

async function handleGetSeasonBySlug(
  req: GetSeasonBySlugRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.slug) {
    return Response.json({ error: "slug is required" }, { status: 400 });
  }

  const result = await db
    .prepare(
      `SELECT id, name, slug, start_date, end_date, snapshot_ready,
              allow_late_registration, allow_roster_changes, allow_late_withdrawal,
              created_at, updated_at
       FROM seasons WHERE slug = ?`,
    )
    .bind(req.slug)
    .first<SeasonDetailRow>();

  return Response.json({ result: result });
}

async function handleGetSeasonRegistration(
  req: GetSeasonRegistrationRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.teamId) {
    return Response.json({ error: "seasonId and teamId are required" }, { status: 400 });
  }

  const result = await db
    .prepare(
      `SELECT id, season_id, team_id, registered_by, registered_at
       FROM season_teams
       WHERE season_id = ? AND team_id = ?`,
    )
    .bind(req.seasonId, req.teamId)
    .first<SeasonTeamRegistrationRow>();

  return Response.json({ result: result });
}

async function handleCheckSeasonMemberConflict(
  req: CheckSeasonMemberConflictRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.userIds || req.userIds.length === 0) {
    return Response.json({ error: "seasonId and userIds are required" }, { status: 400 });
  }

  const result = await db
    .prepare(
      `SELECT user_id FROM season_team_members
       WHERE season_id = ? AND user_id IN (SELECT value FROM json_each(?))
       LIMIT 1`,
    )
    .bind(req.seasonId, JSON.stringify(req.userIds))
    .first<{ user_id: string }>();

  return Response.json({ result: result });
}

async function handleGetSeasonSnapshots(
  req: GetSeasonSnapshotsRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId) {
    return Response.json({ error: "seasonId is required" }, { status: 400 });
  }

  const results = await db
    .prepare(
      `SELECT
          ss.team_id,
          t.name AS team_name,
          t.slug AS team_slug,
          t.logo_url AS team_logo_url,
          ss.rank,
          ss.total_tokens,
          ss.input_tokens,
          ss.output_tokens,
          ss.cached_input_tokens
        FROM season_snapshots ss
        JOIN teams t ON t.id = ss.team_id
        WHERE ss.season_id = ?
        ORDER BY ss.rank ASC`,
    )
    .bind(req.seasonId)
    .all<SeasonSnapshotRow>();
  return Response.json({ result: results.results, _cached: false });
}

async function handleGetSeasonMemberSnapshots(
  req: GetSeasonMemberSnapshotsRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId) {
    return Response.json({ error: "seasonId is required" }, { status: 400 });
  }

  let sql = `SELECT
      sms.team_id,
      sms.user_id,
      u.slug,
      u.name,
      u.nickname,
      u.image,
      u.is_public,
      sms.total_tokens,
      sms.input_tokens,
      sms.output_tokens,
      sms.cached_input_tokens
    FROM season_member_snapshots sms
    JOIN users u ON u.id = sms.user_id
    WHERE sms.season_id = ?`;

  if (req.publicOnly) {
    sql += ` AND u.is_public = 1`;
  }

  sql += ` ORDER BY sms.total_tokens DESC`;

  const results = await db.prepare(sql).bind(req.seasonId).all<SeasonMemberSnapshotRow>();

  return Response.json({ result: results.results });
}

async function handleGetSeasonTeamTokens(
  req: GetSeasonTeamTokensRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "seasonId, fromDate, and toDate are required" }, { status: 400 });
  }

  const results = await db
    .prepare(
      `SELECT
        st.team_id,
        t.name AS team_name,
        t.slug AS team_slug,
        t.logo_url AS team_logo_url,
        COALESCE(SUM(ur.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(ur.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(ur.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(ur.cached_input_tokens), 0) AS cached_input_tokens
      FROM season_teams st
      JOIN teams t ON t.id = st.team_id
      LEFT JOIN season_team_members tm ON tm.team_id = st.team_id AND tm.season_id = st.season_id
      LEFT JOIN usage_bases ur ON ur.user_id = tm.user_id
        AND ur.hour_start >= ?
        AND ur.hour_start < ?
        AND (ur.event_id = '' OR ur.total_tokens > 0)
      WHERE st.season_id = ?
      GROUP BY st.team_id
      ORDER BY total_tokens DESC`,
    )
    .bind(req.fromDate, req.toDate, req.seasonId)
    .all<TeamTokenRow>();

  return Response.json({ result: results.results });
}

async function handleGetSeasonMemberTokens(
  req: GetSeasonMemberTokensRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.teamIds || req.teamIds.length === 0 || !req.fromDate || !req.toDate) {
    return Response.json(
      { error: "seasonId, teamIds, fromDate, and toDate are required" },
      { status: 400 },
    );
  }

  let sql = `SELECT
      tm.team_id,
      tm.user_id,
      u.slug,
      u.name,
      u.nickname,
      u.image,
      u.is_public,
      COALESCE(SUM(ur.total_tokens), 0) AS total_tokens,
      COALESCE(SUM(ur.input_tokens), 0) AS input_tokens,
      COALESCE(SUM(ur.output_tokens), 0) AS output_tokens,
      COALESCE(SUM(ur.cached_input_tokens), 0) AS cached_input_tokens
    FROM season_team_members tm
    JOIN users u ON u.id = tm.user_id
    LEFT JOIN usage_bases ur ON ur.user_id = tm.user_id
      AND ur.hour_start >= ?
      AND ur.hour_start < ?
      AND (ur.event_id = '' OR ur.total_tokens > 0)
    WHERE tm.season_id = ?
      AND tm.team_id IN (SELECT value FROM json_each(?))`;

  if (req.publicOnly) {
    sql += ` AND u.is_public = 1`;
  }

  sql += ` GROUP BY tm.team_id, tm.user_id ORDER BY total_tokens DESC`;

  const results = await db
    .prepare(sql)
    .bind(req.fromDate, req.toDate, req.seasonId, JSON.stringify(req.teamIds))
    .all<MemberTokenRow>();

  return Response.json({ result: results.results });
}

async function handleGetSeasonTeamSessionStats(
  req: GetSeasonTeamSessionStatsRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.teamIds || req.teamIds.length === 0 || !req.fromDate || !req.toDate) {
    return Response.json(
      { error: "seasonId, teamIds, fromDate, and toDate are required" },
      { status: 400 },
    );
  }

  const results = await db
    .prepare(
      `SELECT stm.team_id,
              COUNT(*) AS session_count,
              COALESCE(SUM(sr.duration_seconds), 0) AS total_duration_seconds
       FROM season_team_members stm
       JOIN session_records sr ON sr.user_id = stm.user_id
         AND sr.started_at >= ?
         AND sr.started_at < ?
       WHERE stm.season_id = ?
         AND stm.team_id IN (SELECT value FROM json_each(?))
       GROUP BY stm.team_id`,
    )
    .bind(req.fromDate, req.toDate, req.seasonId, JSON.stringify(req.teamIds))
    .all<TeamSessionStatsRow>();

  return Response.json({ result: results.results });
}

async function handleGetSeasonMemberSessionStats(
  req: GetSeasonMemberSessionStatsRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.teamIds || req.teamIds.length === 0 || !req.fromDate || !req.toDate) {
    return Response.json(
      { error: "seasonId, teamIds, fromDate, and toDate are required" },
      { status: 400 },
    );
  }

  const results = await db
    .prepare(
      `SELECT stm.team_id,
              stm.user_id,
              COUNT(*) AS session_count,
              COALESCE(SUM(sr.duration_seconds), 0) AS total_duration_seconds
       FROM season_team_members stm
       JOIN session_records sr ON sr.user_id = stm.user_id
         AND sr.started_at >= ?
         AND sr.started_at < ?
       WHERE stm.season_id = ?
         AND stm.team_id IN (SELECT value FROM json_each(?))
       GROUP BY stm.team_id, stm.user_id`,
    )
    .bind(req.fromDate, req.toDate, req.seasonId, JSON.stringify(req.teamIds))
    .all<MemberSessionStatsRow>();

  return Response.json({ result: results.results });
}

async function handleGetSeasonTeamMembers(
  req: GetSeasonTeamMembersRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.teamId) {
    return Response.json({ error: "teamId is required" }, { status: 400 });
  }

  const results = await db
    .prepare(`SELECT user_id FROM team_members WHERE team_id = ?`)
    .bind(req.teamId)
    .all<{ user_id: string }>();

  return Response.json({ result: results.results.map((r) => r.user_id) });
}

async function handleAggregateTeamTokens(
  req: AggregateTeamTokensRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "seasonId, fromDate, and toDate are required" }, { status: 400 });
  }

  const results = await db
    .prepare(
      `SELECT
        st.team_id,
        COALESCE(SUM(ur.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(ur.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(ur.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(ur.cached_input_tokens), 0) AS cached_input_tokens
      FROM season_teams st
      LEFT JOIN season_team_members tm ON tm.team_id = st.team_id AND tm.season_id = st.season_id
      LEFT JOIN usage_bases ur ON ur.user_id = tm.user_id
        AND ur.hour_start >= ?
        AND ur.hour_start < ?
        AND (ur.event_id = '' OR ur.total_tokens > 0)
      WHERE st.season_id = ?
      GROUP BY st.team_id
      ORDER BY total_tokens DESC`,
    )
    .bind(req.fromDate, req.toDate, req.seasonId)
    .all<TeamAggRow>();

  return Response.json({ result: results.results });
}

async function handleAggregateMemberTokens(
  req: AggregateMemberTokensRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.seasonId || !req.fromDate || !req.toDate || !req.teamIds?.length) {
    return Response.json(
      { error: "seasonId, fromDate, toDate, and teamIds are required" },
      { status: 400 },
    );
  }

  const results = await db
    .prepare(
      `SELECT
        tm.team_id,
        tm.user_id,
        COALESCE(SUM(ur.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(ur.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(ur.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(ur.cached_input_tokens), 0) AS cached_input_tokens
      FROM season_team_members tm
      LEFT JOIN usage_bases ur ON ur.user_id = tm.user_id
        AND ur.hour_start >= ?
        AND ur.hour_start < ?
        AND (ur.event_id = '' OR ur.total_tokens > 0)
      WHERE tm.season_id = ?
        AND tm.team_id IN (SELECT value FROM json_each(?))
      GROUP BY tm.team_id, tm.user_id
      ORDER BY total_tokens DESC`,
    )
    .bind(req.fromDate, req.toDate, req.seasonId, JSON.stringify(req.teamIds))
    .all<MemberAggRow>();

  return Response.json({ result: results.results });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleSeasonsRpc(
  request: SeasonsRpcRequest,
  db: D1Database,
  kv: KVNamespace,
): Promise<Response> {
  switch (request.method) {
    case "seasons.listAutoRegisterTeams": {
      if (typeof request.seasonId !== "string" || !request.seasonId) {
        return Response.json({ error: "seasonId is required" }, { status: 400 });
      }
      const rows = await db
        .prepare(
          `SELECT t.id, t.created_by FROM teams t
         WHERE t.auto_register_season = 1
           AND t.id NOT IN (SELECT team_id FROM season_teams WHERE season_id = ?)`,
        )
        .bind(request.seasonId)
        .all<{ id: string; created_by: string }>();
      return Response.json({ result: rows.results });
    }
    case "seasons.listRosterSyncSeasons": {
      if (typeof request.teamId !== "string" || !request.teamId) {
        return Response.json({ error: "teamId is required" }, { status: 400 });
      }
      const rows = await db
        .prepare(
          `SELECT st.season_id FROM season_teams st
         JOIN seasons s ON s.id = st.season_id
         WHERE st.team_id = ? AND s.allow_roster_changes = 1
           AND datetime(s.start_date) <= datetime('now')
           AND datetime(s.end_date, '+1 minute') > datetime('now')`,
        )
        .bind(request.teamId)
        .all<{ season_id: string }>();
      return Response.json({ result: rows.results.map((row) => row.season_id) });
    }
    case "seasons.getRegisteredTeamIds": {
      if (typeof request.seasonId !== "string" || !request.seasonId) {
        return Response.json({ error: "seasonId is required" }, { status: 400 });
      }
      const rows = await db
        .prepare("SELECT team_id FROM season_teams WHERE season_id = ?")
        .bind(request.seasonId)
        .all<{ team_id: string }>();
      return Response.json({ result: rows.results.map((row) => row.team_id) });
    }
    case "seasons.getRosterUserIds": {
      if (
        typeof request.seasonId !== "string" ||
        !request.seasonId ||
        typeof request.teamId !== "string" ||
        !request.teamId
      ) {
        return Response.json({ error: "seasonId and teamId are required" }, { status: 400 });
      }
      const rows = await db
        .prepare("SELECT user_id FROM season_team_members WHERE season_id = ? AND team_id = ?")
        .bind(request.seasonId, request.teamId)
        .all<{ user_id: string }>();
      return Response.json({ result: rows.results.map((row) => row.user_id) });
    }
    case "seasons.list":
      return handleListSeasons(db, kv);
    case "seasons.getById":
      return handleGetSeasonById(request, db);
    case "seasons.getBySlug":
      return handleGetSeasonBySlug(request, db);
    case "seasons.getRegistration":
      return handleGetSeasonRegistration(request, db);
    case "seasons.checkMemberConflict":
      return handleCheckSeasonMemberConflict(request, db);
    case "seasons.getSnapshots":
      return handleGetSeasonSnapshots(request, db);
    case "seasons.getMemberSnapshots":
      return handleGetSeasonMemberSnapshots(request, db);
    case "seasons.getTeamTokens":
      return handleGetSeasonTeamTokens(request, db);
    case "seasons.getMemberTokens":
      return handleGetSeasonMemberTokens(request, db);
    case "seasons.getTeamSessionStats":
      return handleGetSeasonTeamSessionStats(request, db);
    case "seasons.getMemberSessionStats":
      return handleGetSeasonMemberSessionStats(request, db);
    case "seasons.getTeamMembers":
      return handleGetSeasonTeamMembers(request, db);
    case "seasons.aggregateTeamTokens":
      return handleAggregateTeamTokens(request, db);
    case "seasons.aggregateMemberTokens":
      return handleAggregateMemberTokens(request, db);
    default:
      return Response.json(
        { error: `Unknown seasons method: ${(request as { method: string }).method}` },
        { status: 400 },
      );
  }
}
