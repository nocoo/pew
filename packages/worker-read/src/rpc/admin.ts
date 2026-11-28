/**
 * Admin domain RPC handlers for worker-read.
 *
 * Handles admin-related read queries (audit logs, system stats, user management).
 */

import type { D1Database } from "@cloudflare/workers-types";

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

// AuditLogRow interface removed 2026-07-08 (G1 cleanup): no consumers.
// Restore with { id, user_id?, action, resource_type, resource_id?, details?,
// ip_address?, user_agent?, created_at } fields when the audit-log RPC ships.

interface SystemStatsRow {
  total_users: number;
  total_sessions: number;
  total_tokens: number;
  active_users_24h: number;
}

interface AdminUserRow {
  id: string;
  name: string | null;
  email: string;
  created_at: string;
}

/** Per-user storage stats row */
interface StorageUserRow {
  user_id: string;
  slug: string | null;
  email: string | null;
  name: string | null;
  image: string | null;
  team_count: number;
  device_count: number;
  total_tokens: number;
  tokens_7d: number;
  tokens_30d: number;
  usage_row_count: number;
  session_count: number;
  total_messages: number;
  total_duration_seconds: number;
  first_seen: string | null;
  last_seen: string | null;
}

// ---------------------------------------------------------------------------
// RPC Request Types
// ---------------------------------------------------------------------------

export interface ListAuditLogsRequest {
  method: "admin.listAuditLogs";
  userId?: string;
  action?: string;
  resourceType?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
  offset?: number;
}

export interface GetAuditLogRequest {
  method: "admin.getAuditLog";
  logId: string;
}

export interface GetSystemStatsRequest {
  method: "admin.getSystemStats";
}

export interface ListAdminUsersRequest {
  method: "admin.listUsers";
  query?: string;
  limit?: number;
  offset?: number;
}

export interface GetAdminUserRequest {
  method: "admin.getUser";
  userId: string;
}

export interface CountUsersRequest {
  method: "admin.countUsers";
}

export interface GetStorageStatsRequest {
  method: "admin.getStorageStats";
}

export interface GetUsersByIdsRequest {
  method: "admin.getUsersByIds";
  userIds: string[];
}

export interface GetUsageComparisonRequest {
  method: "admin.getUsageComparison";
  userIds: string[];
  fromDate: string;
  toDate: string;
  tzOffset?: number;
  source?: string;
  model?: string;
}

export type AdminRpcRequest =
  | GetUsersByIdsRequest
  | GetUsageComparisonRequest
  | ListAuditLogsRequest
  | GetAuditLogRequest
  | GetSystemStatsRequest
  | ListAdminUsersRequest
  | GetAdminUserRequest
  | CountUsersRequest
  | GetStorageStatsRequest;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleListAuditLogs(_req: ListAuditLogsRequest, _db: D1Database): Promise<Response> {
  // audit_logs table does not exist in the current schema
  // Return empty results until the table is created via migration
  return Response.json({ result: [] });
}

async function handleGetAuditLog(req: GetAuditLogRequest, _db: D1Database): Promise<Response> {
  if (!req.logId) {
    return Response.json({ error: "logId is required" }, { status: 400 });
  }

  // audit_logs table does not exist in the current schema
  return Response.json({ result: null });
}

async function handleGetSystemStats(db: D1Database): Promise<Response> {
  const sql = `
    SELECT
      (SELECT COUNT(*) FROM users) AS total_users,
      (SELECT COUNT(*) FROM session_records) AS total_sessions,
      (SELECT COALESCE(SUM(input_tokens + output_tokens), 0) FROM usage_bases WHERE event_id = '' OR total_tokens > 0) AS total_tokens,
      (SELECT COUNT(DISTINCT user_id) FROM session_records WHERE started_at >= datetime('now', '-1 day')) AS active_users_24h
  `;

  const result = await db.prepare(sql).first<SystemStatsRow>();

  return Response.json({ result: result });
}

async function handleListAdminUsers(req: ListAdminUsersRequest, db: D1Database): Promise<Response> {
  const limit = Math.min(req.limit ?? 50, 250);
  const offset = req.offset ?? 0;

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (req.query) {
    conditions.push("(name LIKE ? OR email LIKE ?)");
    const pattern = `%${req.query}%`;
    params.push(pattern, pattern);
  }

  let sql = `SELECT id, name, email, created_at
             FROM users`;

  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(" AND ")}`;
  }

  sql += ` ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  params.push(limit, offset);

  const results = await db
    .prepare(sql)
    .bind(...params)
    .all<AdminUserRow>();

  return Response.json({ result: results.results });
}

async function handleGetAdminUser(req: GetAdminUserRequest, db: D1Database): Promise<Response> {
  if (!req.userId) {
    return Response.json({ error: "userId is required" }, { status: 400 });
  }

  const result = await db
    .prepare(
      `SELECT id, name, email, created_at
       FROM users
       WHERE id = ?`,
    )
    .bind(req.userId)
    .first<AdminUserRow>();

  return Response.json({ result: result });
}

async function handleCountUsers(_req: CountUsersRequest, db: D1Database): Promise<Response> {
  const sql = `SELECT COUNT(*) AS count FROM users`;
  const result = await db.prepare(sql).first<{ count: number }>();

  return Response.json({ result: result?.count ?? 0 });
}

async function handleGetStorageStats(db: D1Database): Promise<Response> {
  const nowMs = Date.now();
  const cutoff7d = new Date(nowMs - 7 * 86_400_000).toISOString();
  const cutoff30d = new Date(nowMs - 30 * 86_400_000).toISOString();

  const sql = `
    SELECT
      u.id              AS user_id,
      u.slug            AS slug,
      u.email,
      u.name,
      u.image,
      COALESCE(tm_cnt.team_count, 0)            AS team_count,
      COALESCE(tok.device_count, 0)             AS device_count,
      COALESCE(tok.total_tokens, 0)             AS total_tokens,
      COALESCE(tok.tokens_7d, 0)                AS tokens_7d,
      COALESCE(tok.tokens_30d, 0)               AS tokens_30d,
      COALESCE(tok.usage_row_count, 0)          AS usage_row_count,
      COALESCE(sess.session_count, 0)           AS session_count,
      COALESCE(sess.total_messages, 0)          AS total_messages,
      COALESCE(sess.total_duration_seconds, 0)  AS total_duration_seconds,
      COALESCE(tok.first_seen, sess.first_seen) AS first_seen,
      COALESCE(tok.last_seen, sess.last_seen)   AS last_seen
    FROM users u
    LEFT JOIN (
      SELECT user_id, COUNT(*) AS team_count
      FROM team_members
      GROUP BY user_id
    ) tm_cnt ON tm_cnt.user_id = u.id
    LEFT JOIN (
      SELECT
        user_id,
        COUNT(DISTINCT device_id)                                   AS device_count,
        SUM(total_tokens)                                           AS total_tokens,
        SUM(CASE WHEN hour_start >= ? THEN total_tokens ELSE 0 END) AS tokens_7d,
        SUM(CASE WHEN hour_start >= ? THEN total_tokens ELSE 0 END) AS tokens_30d,
        COUNT(*)                                                    AS usage_row_count,
        MIN(hour_start)                                             AS first_seen,
        MAX(hour_start)                                             AS last_seen
      FROM usage_bases
      WHERE event_id = '' OR total_tokens > 0
      GROUP BY user_id
    ) tok ON tok.user_id = u.id
    LEFT JOIN (
      SELECT
        user_id,
        COUNT(*)                        AS session_count,
        SUM(total_messages)            AS total_messages,
        SUM(duration_seconds)          AS total_duration_seconds,
        MIN(started_at)               AS first_seen,
        MAX(last_message_at)          AS last_seen
      FROM session_records
      GROUP BY user_id
    ) sess ON sess.user_id = u.id
    WHERE tok.user_id IS NOT NULL OR sess.user_id IS NOT NULL
    ORDER BY total_tokens DESC
  `;

  const results = await db.prepare(sql).bind(cutoff7d, cutoff30d).all<StorageUserRow>();

  return Response.json({ result: results.results });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleAdminRpc(request: AdminRpcRequest, db: D1Database): Promise<Response> {
  switch (request.method) {
    case "admin.getUsersByIds":
    case "admin.getUsageComparison": {
      if (
        !Array.isArray(request.userIds) ||
        request.userIds.length === 0 ||
        request.userIds.length > 10 ||
        request.userIds.some((id) => typeof id !== "string" || !id)
      ) {
        return Response.json({ error: "1-10 userIds are required" }, { status: 400 });
      }
      const placeholders = request.userIds.map(() => "?").join(", ");
      if (request.method === "admin.getUsersByIds") {
        const rows = await db
          .prepare(`SELECT id, name, email, image, slug FROM users WHERE id IN (${placeholders})`)
          .bind(...request.userIds)
          .all<{
            id: string;
            name: string | null;
            email: string;
            image: string | null;
            slug: string | null;
          }>();
        return Response.json({ result: rows.results });
      }
      const tzOffset = request.tzOffset ?? 0;
      if (
        typeof request.fromDate !== "string" ||
        !Number.isFinite(Date.parse(request.fromDate)) ||
        typeof request.toDate !== "string" ||
        !Number.isFinite(Date.parse(request.toDate)) ||
        !Number.isInteger(tzOffset) ||
        Math.abs(tzOffset) > 840 ||
        (request.source !== undefined && typeof request.source !== "string") ||
        (request.model !== undefined && typeof request.model !== "string")
      ) {
        return Response.json({ error: "Invalid comparison parameters" }, { status: 400 });
      }
      let sql = `SELECT date(datetime(hour_start, ? || ' minutes')) AS date,
                        user_id, SUM(total_tokens) AS total_tokens, source, model
                 FROM usage_bases
                 WHERE user_id IN (${placeholders}) AND hour_start >= ? AND hour_start < ?
                   AND (event_id = '' OR total_tokens > 0)`;
      const params: unknown[] = [
        String(-tzOffset),
        ...request.userIds,
        request.fromDate,
        request.toDate,
      ];
      if (request.source) {
        sql += " AND source = ?";
        params.push(request.source);
      }
      if (request.model) {
        sql += " AND model = ?";
        params.push(request.model);
      }
      sql += " GROUP BY date, user_id, source, model";
      const rows = await db
        .prepare(sql)
        .bind(...params)
        .all<{
          date: string;
          user_id: string;
          total_tokens: number;
          source: string;
          model: string;
        }>();
      return Response.json({ result: rows.results });
    }
    case "admin.listAuditLogs":
      return handleListAuditLogs(request, db);
    case "admin.getAuditLog":
      return handleGetAuditLog(request, db);
    case "admin.getSystemStats":
      return handleGetSystemStats(db);
    case "admin.listUsers":
      return handleListAdminUsers(request, db);
    case "admin.getUser":
      return handleGetAdminUser(request, db);
    case "admin.countUsers":
      return handleCountUsers(request, db);
    case "admin.getStorageStats":
      return handleGetStorageStats(db);
    default:
      return Response.json(
        { error: `Unknown admin method: ${(request as { method: string }).method}` },
        { status: 400 },
      );
  }
}
