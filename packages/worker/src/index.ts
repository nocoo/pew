/**
 * pew Ingest Worker — Cloudflare Worker with native D1 bindings.
 *
 * Receives pre-validated records from Next.js and performs
 * atomic batch upserts via env.DB.batch().
 *
 * Routes:
 * - GET  /api/live          — health check (no auth, no cache)
 * - POST /ingest/tokens    — token usage records (also legacy /ingest)
 * - POST /ingest/sessions  — session snapshot records
 *
 * Auth: shared secret (WORKER_SECRET) between Next.js and this Worker.
 *       /api/live is excluded from auth (public health endpoint).
 * Limit: max 50 records per request (D1 Free plan: 50 queries/invocation).
 *
 * Validation: defense-in-depth using shared validators from @pew/core.
 * The Next.js API routes validate first; the Worker re-validates as a
 * second line of defense.
 */

import {
  MAX_INGEST_BATCH_SIZE,
  MAX_INGEST_BODY_BYTES,
  MAX_ACCOUNTING_BODY_BYTES,
  MAX_ACCOUNTING_BATCH_SIZE,
  BodyTooLargeError,
  readBoundedJson,
  validateIngestRecord,
  validateSessionIngestRecord,
  validateEvidenceRecord,
  validateAccountingRecord,
  isRetiredSourceRecord,
  retiredAccountingAcknowledgment,
} from "@pew/core";
import type {
  IngestRecord,
  IngestRequest,
  SessionIngestRecord,
  SessionIngestRequest,
  ValidationResult,
  EvidenceRecord,
  AccountingAck,
} from "@pew/core";
import { EVIDENCE_UPSERT_SQL } from "./evidence-sql";
import { ingestAccounting } from "./accounting-sql";

// Re-export types for test imports
export type { IngestRecord, IngestRequest, SessionIngestRecord, SessionIngestRequest };

// ---------------------------------------------------------------------------
// Version (kept in sync with package.json during version bumps)
// ---------------------------------------------------------------------------

export const WORKER_VERSION = "3.3.6";

// ---------------------------------------------------------------------------
// Boot timestamp (for uptime calculation)
// ---------------------------------------------------------------------------

const bootTime = Date.now();

// ---------------------------------------------------------------------------
// Worker-specific types
// ---------------------------------------------------------------------------

export interface Env {
  DB: D1Database;
  WORKER_SECRET: string;
}

const WORKER_INGEST_BURST_LIMIT = { maxRequests: 120, windowSeconds: 60 } as const;
const WORKER_INGEST_HOURLY_LIMIT = { maxRequests: 600, windowSeconds: 3600 } as const;
const WORKER_INGEST_LIMITS = [WORKER_INGEST_BURST_LIMIT, WORKER_INGEST_HOURLY_LIMIT] as const;
const WORKER_LIMITER_SWEEP_MS = 60_000;

const workerIngestWindows = new Map<string, number[]>();
let workerLastSweepAt = 0;

export function resetWorkerRateLimiter(): void {
  workerIngestWindows.clear();
  workerLastSweepAt = 0;
}

function checkWorkerIngestBudget(userId: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const evaluated = WORKER_INGEST_LIMITS.map((limit) => {
    const key = `${userId}:${limit.windowSeconds}s`;
    const windowMs = limit.windowSeconds * 1000;
    const cutoff = now - windowMs;
    const timestamps = (workerIngestWindows.get(key) ?? []).filter((t) => t > cutoff);
    return { key, limit, windowMs, timestamps };
  });

  const violated = evaluated.filter((item) => item.timestamps.length >= item.limit.maxRequests);
  if (violated.length > 0) {
    for (const item of evaluated) {
      if (item.timestamps.length === 0) workerIngestWindows.delete(item.key);
      else workerIngestWindows.set(item.key, item.timestamps);
    }
    let retryAfter = 1;
    for (const item of violated) {
      const waitSec = Math.max(
        1,
        Math.ceil(((item.timestamps[0] ?? now) + item.windowMs - now) / 1000),
      );
      if (waitSec > retryAfter) retryAfter = waitSec;
    }
    sweepWorkerRateLimiter(now);
    return { allowed: false, retryAfter };
  }

  for (const item of evaluated) {
    item.timestamps.push(now);
    workerIngestWindows.set(item.key, item.timestamps);
  }
  sweepWorkerRateLimiter(now);
  return { allowed: true, retryAfter: 0 };
}

function sweepWorkerRateLimiter(now: number): void {
  if (now - workerLastSweepAt < WORKER_LIMITER_SWEEP_MS) return;
  workerLastSweepAt = now;
  const maxCutoff = now - WORKER_INGEST_HOURLY_LIMIT.windowSeconds * 1000;
  for (const [key, timestamps] of workerIngestWindows) {
    const live = timestamps.filter((t) => t > maxCutoff);
    if (live.length === 0) workerIngestWindows.delete(key);
    else if (live.length !== timestamps.length) workerIngestWindows.set(key, live);
  }
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

const TOKEN_UPSERT_SQL = `INSERT INTO usage_records
  (user_id, device_id, source, model, hour_start,
   input_tokens, cached_input_tokens, output_tokens,
   reasoning_output_tokens, total_tokens)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (user_id, device_id, source, model, hour_start) DO UPDATE SET
   input_tokens = excluded.input_tokens,
   cached_input_tokens = excluded.cached_input_tokens,
   output_tokens = excluded.output_tokens,
   reasoning_output_tokens = excluded.reasoning_output_tokens,
   total_tokens = excluded.total_tokens
WHERE excluded.input_tokens != usage_records.input_tokens
   OR excluded.cached_input_tokens != usage_records.cached_input_tokens
   OR excluded.output_tokens != usage_records.output_tokens
   OR excluded.reasoning_output_tokens != usage_records.reasoning_output_tokens
   OR excluded.total_tokens != usage_records.total_tokens`;

const DEVICE_TOKEN_UPSERT_SQL = `INSERT INTO usage_records
  (user_id, device_id, source, model, hour_start,
   input_tokens, cached_input_tokens, output_tokens,
   reasoning_output_tokens, total_tokens)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
WHERE NOT EXISTS (
  SELECT 1 FROM device_revocations WHERE user_id = ? AND device_id = ?
)
ON CONFLICT (user_id, device_id, source, model, hour_start) DO UPDATE SET
   input_tokens = excluded.input_tokens,
   cached_input_tokens = excluded.cached_input_tokens,
   output_tokens = excluded.output_tokens,
   reasoning_output_tokens = excluded.reasoning_output_tokens,
   total_tokens = excluded.total_tokens
WHERE excluded.input_tokens != usage_records.input_tokens
   OR excluded.cached_input_tokens != usage_records.cached_input_tokens
   OR excluded.output_tokens != usage_records.output_tokens
   OR excluded.reasoning_output_tokens != usage_records.reasoning_output_tokens
   OR excluded.total_tokens != usage_records.total_tokens`;

const SESSION_UPSERT_SQL = `INSERT INTO session_records
  (user_id, session_key, source, kind, started_at, last_message_at,
   duration_seconds, user_messages, assistant_messages, total_messages,
   project_ref, model, snapshot_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, datetime('now'))
ON CONFLICT (user_id, session_key) DO UPDATE SET
  source = excluded.source,
  kind = excluded.kind,
  started_at = excluded.started_at,
  last_message_at = excluded.last_message_at,
  duration_seconds = excluded.duration_seconds,
  user_messages = excluded.user_messages,
  assistant_messages = excluded.assistant_messages,
  total_messages = excluded.total_messages,
  model = excluded.model,
  snapshot_at = excluded.snapshot_at,
  updated_at = datetime('now')
WHERE excluded.snapshot_at >= session_records.snapshot_at
  AND excluded.source = session_records.source
  AND (
    excluded.kind != session_records.kind
    OR excluded.started_at != session_records.started_at
    OR excluded.last_message_at != session_records.last_message_at
    OR excluded.duration_seconds != session_records.duration_seconds
    OR excluded.user_messages != session_records.user_messages
    OR excluded.assistant_messages != session_records.assistant_messages
    OR excluded.total_messages != session_records.total_messages
    OR excluded.model IS NOT session_records.model
  )`;

// ---------------------------------------------------------------------------
// Request envelope validation (userId + records array)
// ---------------------------------------------------------------------------

type EnvelopeResult<T> =
  | {
      ok: true;
      userId: string;
      records: T[];
      ignored: number;
      acknowledgmentOrder: Array<number | AccountingAck | null>;
    }
  | { ok: false; error: string };

/**
 * Validate the request envelope and each record using a shared validator.
 * Returns typed userId + validated records, or an error string.
 */
function validateRequest<T>(
  body: unknown,
  validateRecord: (r: unknown, index: number) => ValidationResult<T>,
  maxBatchSize = MAX_INGEST_BATCH_SIZE,
  acknowledgeRetired?: (record: unknown) => AccountingAck | null,
): EnvelopeResult<T> {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Invalid request body" };
  }

  const obj = body as Record<string, unknown>;

  if (typeof obj.userId !== "string" || obj.userId.length === 0) {
    return { ok: false, error: "Missing or empty userId" };
  }

  if (!Array.isArray(obj.records) || obj.records.length === 0) {
    return { ok: false, error: "Missing or empty records array" };
  }

  if (obj.records.length > maxBatchSize) {
    return { ok: false, error: `Batch too large: max ${maxBatchSize} records` };
  }

  const validated: T[] = [];
  const acknowledgmentOrder: Array<number | AccountingAck | null> = [];
  let ignored = 0;
  for (let i = 0; i < obj.records.length; i++) {
    if (isRetiredSourceRecord(obj.records[i])) {
      ignored++;
      acknowledgmentOrder.push(acknowledgeRetired?.(obj.records[i]) ?? null);
      continue;
    }
    const result = validateRecord(obj.records[i], i);
    if (!result.valid) {
      return { ok: false, error: result.error };
    }
    acknowledgmentOrder.push(validated.length);
    validated.push(result.record);
  }

  return {
    ok: true,
    userId: obj.userId as string,
    records: validated,
    ignored,
    acknowledgmentOrder,
  };
}

// ---------------------------------------------------------------------------
// Constant-time string comparison
// ---------------------------------------------------------------------------

/**
 * Compare two strings in constant time to prevent timing attacks.
 * Uses crypto.subtle.timingSafeEqual (available in Cloudflare Workers runtime).
 * Length mismatch returns false without timing leak from byte comparison.
 */
async function secureCompare(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  // Cloudflare Workers expose crypto.subtle.timingSafeEqual; Node/Vitest does not.
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(bufA, bufB);
  }
  // Fallback constant-time comparison (XOR every byte, accumulate diff bits).
  let diff = 0;
  for (let i = 0; i < bufA.byteLength; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const LIVE_TIMEOUT_MS = 2_000;
const LIVE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
} as const;

// Limits handler wait time against a shared deadline; does not cancel in-flight D1 queries.
async function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("live_timeout");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("live_timeout")), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handleLive(env: Env, timeoutMs = LIVE_TIMEOUT_MS): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  const timestamp = new Date().toISOString();
  const uptime = Math.round((Date.now() - bootTime) / 1000);
  let healthy = false;

  if (!env.DB) {
    console.error("live_check_missing_binding", "DB");
  } else {
    try {
      const row = await withDeadline(
        env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>(),
        deadline,
      );
      if (row?.ok !== 1) throw new Error("unexpected_result");
      healthy = true;
    } catch (err) {
      console.error("live_check_db_failed", err instanceof Error ? err.message : String(err));
    }
  }

  return Response.json(
    {
      status: healthy ? "ok" : "down",
      version: WORKER_VERSION,
      checks: { db: healthy ? "ok" : "error" },
      component: "pew-ingest",
      timestamp,
      uptime,
      database: { connected: healthy },
    },
    { status: healthy ? 200 : 503, headers: LIVE_HEADERS },
  );
}

async function handleTokenIngest(body: unknown, env: Env): Promise<Response> {
  const validation = validateRequest<IngestRecord>(body, validateIngestRecord);
  if (!validation.ok) {
    return Response.json({ error: validation.error }, { status: 400 });
  }

  const { userId, records, ignored } = validation;
  const counts = { ingested: records.length, ...(ignored ? { ignored } : {}) };
  if (records.length === 0) return Response.json(counts);

  const budget = checkWorkerIngestBudget(userId);
  if (!budget.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(budget.retryAfter) } },
    );
  }

  try {
    const stmts = records.map((r) => {
      const values = [
        userId,
        r.device_id ?? "default",
        r.source,
        r.model,
        r.hour_start,
        r.input_tokens,
        r.cached_input_tokens,
        r.output_tokens,
        r.reasoning_output_tokens,
        r.total_tokens,
      ];
      return r.device_id === undefined
        ? env.DB.prepare(TOKEN_UPSERT_SQL).bind(...values)
        : env.DB.prepare(DEVICE_TOKEN_UPSERT_SQL).bind(...values, userId, r.device_id);
    });

    await env.DB.batch(stmts);
    return Response.json(counts);
  } catch (err) {
    console.error(err);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

async function handleSessionIngest(body: unknown, env: Env): Promise<Response> {
  const validation = validateRequest<SessionIngestRecord>(body, validateSessionIngestRecord);
  if (!validation.ok) {
    return Response.json({ error: validation.error }, { status: 400 });
  }

  const { userId, records, ignored } = validation;
  const counts = { ingested: records.length, ...(ignored ? { ignored } : {}) };
  if (records.length === 0) return Response.json(counts);

  const budget = checkWorkerIngestBudget(userId);
  if (!budget.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(budget.retryAfter) } },
    );
  }

  try {
    const stmts = records.map((r) =>
      env.DB.prepare(SESSION_UPSERT_SQL).bind(
        userId,
        r.session_key,
        r.source,
        r.kind,
        r.started_at,
        r.last_message_at,
        r.duration_seconds,
        r.user_messages,
        r.assistant_messages,
        r.total_messages,
        r.model,
        r.snapshot_at,
      ),
    );

    await env.DB.batch(stmts);

    return Response.json(counts);
  } catch (err) {
    console.error(err);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

async function handleEvidenceIngest(body: unknown, env: Env): Promise<Response> {
  const validation = validateRequest<EvidenceRecord>(body, validateEvidenceRecord);
  if (!validation.ok) return Response.json({ error: validation.error }, { status: 400 });
  const { userId, records, ignored } = validation;
  const counts = { ingested: records.length, ...(ignored ? { ignored } : {}) };
  if (records.length === 0) return Response.json(counts);
  const budget = checkWorkerIngestBudget(userId);
  if (!budget.allowed) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(budget.retryAfter) } },
    );
  }
  try {
    await env.DB.batch(
      records.map((r) => {
        const e = r.evidence;
        return env.DB.prepare(EVIDENCE_UPSERT_SQL).bind(
          userId,
          r.device_id,
          e.eventId,
          e.groupId,
          r.source,
          r.model,
          r.hour_start,
          r.timestamp,
          e.callType,
          e.origin,
          e.provider,
          e.granularity,
          e.timePrecision,
          e.intervalStart,
          e.intervalEnd,
          e.callCount,
          e.snapshotSeq,
          r.input_tokens,
          r.cached_input_tokens,
          r.output_tokens,
          r.reasoning_output_tokens,
          r.total_tokens,
        );
      }),
    );
    return Response.json(counts);
  } catch {
    // Do not log bound values, source identifiers or request bodies.
    console.error("Usage evidence ingest failed");
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Health check — no auth, GET only
    if (path === "/api/live") {
      if (request.method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      return handleLive(env);
    }

    // 2. Method check (all other routes are POST-only)
    if (request.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }

    // 3. Shared secret auth (constant-time comparison)
    if (typeof env.WORKER_SECRET !== "string" || !env.WORKER_SECRET.trim()) {
      return Response.json({ error: "Service unavailable" }, { status: 503 });
    }
    const auth = request.headers.get("Authorization");
    if (!auth || !(await secureCompare(auth, `Bearer ${env.WORKER_SECRET}`))) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // 4. Parse JSON body
    let body: unknown;
    try {
      body = await readBoundedJson(
        request,
        path === "/ingest/details" ? MAX_ACCOUNTING_BODY_BYTES : MAX_INGEST_BODY_BYTES,
      );
    } catch (error) {
      if (error instanceof BodyTooLargeError)
        return Response.json({ error: error.message }, { status: 413 });
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    // 5. Route by URL path
    if (path === "/ingest/sessions") {
      return handleSessionIngest(body, env);
    }

    if (path === "/ingest/evidence") return handleEvidenceIngest(body, env);

    if (path === "/ingest/details") {
      const validation = validateRequest(
        body,
        validateAccountingRecord,
        MAX_ACCOUNTING_BATCH_SIZE,
        retiredAccountingAcknowledgment,
      );
      if (!validation.ok) return Response.json({ error: validation.error }, { status: 400 });
      if (validation.records.length > 0) {
        const budget = checkWorkerIngestBudget(validation.userId);
        if (!budget.allowed) {
          return Response.json(
            { error: "Too many requests" },
            { status: 429, headers: { "Retry-After": String(budget.retryAfter) } },
          );
        }
      }
      try {
        const activeAcknowledgments =
          validation.records.length > 0
            ? await ingestAccounting(env.DB, validation.userId, validation.records)
            : [];
        const acknowledgments = validation.acknowledgmentOrder.flatMap((slot) =>
          slot === null ? [] : typeof slot === "number" ? [activeAcknowledgments[slot]] : [slot],
        );
        return Response.json({
          details_version: 1,
          acknowledgments,
          ...(validation.ignored
            ? { ingested: validation.records.length, ignored: validation.ignored }
            : {}),
        });
      } catch {
        console.error("Accounting detail ingest failed");
        return Response.json({ error: "Internal server error" }, { status: 500 });
      }
    }

    if (path === "/ingest/tokens" || path === "/ingest") {
      return handleTokenIngest(body, env);
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
