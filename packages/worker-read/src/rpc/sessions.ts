import type { D1Database } from "@cloudflare/workers-types";

interface SessionRecordRow {
  session_key: string;
  source: string;
  kind: string;
  started_at: string;
  last_message_at: string;
  duration_seconds: number;
  user_messages: number;
  assistant_messages: number;
  total_messages: number;
  model: string | null;
}

export interface GetSessionRecordsRequest {
  method: "sessions.getRecords";
  userId: string;
  fromDate: string;
  toDate: string;
  source?: string;
  kind?: string;
}

export type SessionsRpcRequest = GetSessionRecordsRequest;

async function handleGetSessionRecords(
  req: GetSessionRecordsRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.userId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "userId, fromDate, and toDate are required" }, { status: 400 });
  }

  const conditions = ["sr.user_id = ?", "sr.started_at >= ?", "sr.started_at < ?"];
  const params: unknown[] = [req.userId, req.fromDate, req.toDate];

  if (req.source) {
    conditions.push("sr.source = ?");
    params.push(req.source);
  }

  if (req.kind) {
    conditions.push("sr.kind = ?");
    params.push(req.kind);
  }

  const sql = `
    SELECT
      sr.session_key,
      sr.source,
      sr.kind,
      sr.started_at,
      sr.last_message_at,
      sr.duration_seconds,
      sr.user_messages,
      sr.assistant_messages,
      sr.total_messages,
      sr.model
    FROM session_records sr
    WHERE ${conditions.join(" AND ")}
    ORDER BY sr.started_at DESC
  `;

  const results = await db
    .prepare(sql)
    .bind(...params)
    .all<SessionRecordRow>();

  return Response.json({ result: results.results });
}

export async function handleSessionsRpc(
  request: SessionsRpcRequest,
  db: D1Database,
): Promise<Response> {
  switch (request.method) {
    case "sessions.getRecords":
      return handleGetSessionRecords(request, db);
    default:
      return Response.json(
        { error: `Unknown sessions method: ${(request as { method: string }).method}` },
        { status: 400 },
      );
  }
}
