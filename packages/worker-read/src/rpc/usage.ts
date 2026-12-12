/**
 * Usage domain RPC handlers for worker-read.
 *
 * Scans usage_records and usage_evidence directly with keyset pagination
 * so individual D1 responses stay well below the 50 MB cap and device bundles
 * never scan the same history three times.
 */

import type { D1Database } from "@cloudflare/workers-types";
import {
  sumCounts,
  type AccountingAnnotation,
  type AccountingGroup,
  type LegacyTokenCounts,
} from "@pew/core";
import { compactAccountingAnnotations, projectDisplayCounters } from "./usage-aggregation";

export const USAGE_SCAN_PAGE_SIZE = 2000;

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

interface RawUsageRow {
  cursor_id: number;
  device_id: string;
  source: string;
  model: string;
  hour_start: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  evidence_tokens: number;
  approximate_tokens: number;
  acc_status: "matched" | "pending" | null;
  acc_groups: string | null;
  acc_input: number | null;
  acc_cached: number | null;
  acc_output: number | null;
  acc_reasoning: number | null;
  acc_total: number | null;
}

interface UsageRow {
  source: string;
  model: string;
  hour_start: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  evidence_tokens: number;
  approximate_tokens: number;
  accounting?: AccountingAnnotation[];
  display?: LegacyTokenCounts;
}

interface DeviceSummaryRow {
  device_id: string;
  alias: string | null;
  first_seen: string;
  last_seen: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  sources: string;
  models: string;
  display?: LegacyTokenCounts;
}

interface CostDetailRow {
  device_id: string;
  source: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  accounting?: AccountingAnnotation[];
}

interface TimelineRow {
  date: string;
  device_id: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  accounting?: AccountingAnnotation[];
  display?: LegacyTokenCounts;
}

interface HourlyProfileRow {
  hour: number;
  is_weekend: number;
  total_tokens: number;
}

interface SessionUsageSummaryRow {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

interface SessionUsageSlotRow {
  day_of_week: number;
  hour: number;
  is_half: number;
  hour_start: string;
  total_tokens: number;
}

interface DeviceAliasRow {
  device_id: string;
  alias: string;
}

interface PageCursor {
  hourStart: string;
  rowId: number;
}

// ---------------------------------------------------------------------------
// Request Types
// ---------------------------------------------------------------------------

export interface GetUsageRequest {
  includeReportedCosts?: boolean;
  includeAccounting?: boolean;
  method: "usage.get";
  userId: string;
  fromDate: string;
  toDate: string;
  source?: string;
  deviceId?: string;
  granularity?: "half-hour" | "day";
  tzOffset?: number;
}

export interface GetDeviceUsageBundleRequest {
  method: "usage.getDeviceUsageBundle";
  userId: string;
  fromDate: string;
  toDate: string;
  granularity?: "half-hour" | "day";
  tzOffset?: number;
}

export interface GetHourlyProfileRequest {
  method: "usage.getHourlyProfile";
  userId: string;
  fromDate: string;
  toDate: string;
  source?: string;
  deviceId?: string;
  tzOffset?: number;
}

export interface GetSessionUsageProfileRequest {
  method: "usage.getSessionUsageProfile";
  userId: string;
  fromDate: string;
  toDate: string;
  tzOffset?: number;
}

export type UsageRpcRequest =
  | GetUsageRequest
  | GetDeviceUsageBundleRequest
  | GetHourlyProfileRequest
  | GetSessionUsageProfileRequest;

// ---------------------------------------------------------------------------
// Paginated Accounted Scan
// ---------------------------------------------------------------------------

function normalizeTzOffset(rawTz: number | undefined): number {
  const raw = rawTz ?? 0;
  return Number.isFinite(raw) && Math.abs(raw) <= 840 ? raw : 0;
}

function toLocalDay(hourStart: string, tzOffset: number): string {
  if (tzOffset === 0) return hourStart.slice(0, 10);
  const iso = hourStart.includes("T") ? hourStart : hourStart.replace(" ", "T");
  const normalized = /[Zz]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`;
  return new Date(Date.parse(normalized) - tzOffset * 60_000).toISOString().slice(0, 10);
}

function rowAccounting(
  row: RawUsageRow,
  includeReportedCosts: boolean,
): AccountingAnnotation | undefined {
  if (!row.acc_status) return undefined;
  if (row.acc_status === "pending") {
    return {
      status: "pending",
      basis: {
        input_tokens: Number(row.acc_input),
        cached_input_tokens: Number(row.acc_cached),
        output_tokens: Number(row.acc_output),
        reasoning_output_tokens: Number(row.acc_reasoning),
        total_tokens: Number(row.acc_total),
      },
      groups: [],
    };
  }
  if (row.acc_status === "matched" && typeof row.acc_groups === "string") {
    const parsed: unknown = JSON.parse(row.acc_groups);
    if (Array.isArray(parsed)) {
      return {
        status: "matched",
        basis: {
          input_tokens: row.input_tokens,
          cached_input_tokens: row.cached_input_tokens,
          output_tokens: row.output_tokens,
          reasoning_output_tokens: row.reasoning_output_tokens,
          total_tokens: row.total_tokens,
        },
        groups: (parsed as AccountingGroup[]).map((g) => ({
          ...g,
          reported_costs: includeReportedCosts ? g.reported_costs : [],
        })),
      };
    }
  }
  throw new Error("Invalid accounting annotation");
}

function buildTablePageQuery(
  kind: "records" | "evidence",
  opts: {
    userId: string;
    fromDate: string;
    toDate: string;
    source?: string;
    deviceId?: string;
  },
  cursor: PageCursor | null,
): { sql: string; params: unknown[] } {
  const isEvidence = kind === "evidence";
  const alias = isEvidence ? "e" : "r";
  const table = isEvidence ? "usage_evidence" : "usage_records";
  const eventJoin = isEvidence ? "d.event_id = e.event_id" : "d.event_id = ''";
  const snapshotMatch = isEvidence
    ? "e.snapshot_seq IS d.evidence_snapshot_seq"
    : "d.evidence_snapshot_seq IS NULL";
  const matchedExpr = `${alias}.input_tokens = d.input_tokens AND ${alias}.cached_input_tokens = d.cached_input_tokens
    AND ${alias}.output_tokens = d.output_tokens AND ${alias}.reasoning_output_tokens = d.reasoning_output_tokens
    AND ${alias}.total_tokens = d.total_tokens AND ${snapshotMatch}`;

  const conditions = [`${alias}.user_id = ?`];
  const params: unknown[] = [opts.userId];
  if (cursor) {
    // Omitting hour_start >= fromDate lets SQLite seek directly to (user_id, hour_start, rowid).
    conditions.push(`(${alias}.hour_start, ${alias}.rowid) > (?, ?)`, `${alias}.hour_start < ?`);
    params.push(cursor.hourStart, cursor.rowId, opts.toDate);
  } else {
    conditions.push(`${alias}.hour_start >= ?`, `${alias}.hour_start < ?`);
    params.push(opts.fromDate, opts.toDate);
  }
  if (isEvidence) {
    conditions.push("e.total_tokens > 0");
  }
  if (opts.source) {
    conditions.push(`${alias}.source = ?`);
    params.push(opts.source);
  }
  if (opts.deviceId) {
    conditions.push(`${alias}.device_id = ?`);
    params.push(opts.deviceId);
  }
  params.push(USAGE_SCAN_PAGE_SIZE);

  const evidenceExpr = isEvidence ? "e.total_tokens" : "0";
  const approxExpr = isEvidence
    ? "CASE WHEN e.time_precision = 'exact' THEN 0 ELSE e.total_tokens END"
    : "0";

  const sql = `
    SELECT
      ${alias}.rowid AS cursor_id,
      ${alias}.device_id,
      ${alias}.source,
      ${alias}.model,
      ${alias}.hour_start,
      ${alias}.input_tokens,
      ${alias}.cached_input_tokens,
      ${alias}.output_tokens,
      ${alias}.reasoning_output_tokens,
      ${alias}.total_tokens,
      ${evidenceExpr} AS evidence_tokens,
      ${approxExpr} AS approximate_tokens,
      CASE WHEN d.user_id IS NULL THEN NULL WHEN ${matchedExpr} THEN 'matched' ELSE 'pending' END AS acc_status,
      CASE WHEN d.user_id IS NOT NULL AND ${matchedExpr} THEN d.groups_json ELSE NULL END AS acc_groups,
      CASE WHEN d.user_id IS NOT NULL AND NOT (${matchedExpr}) THEN d.input_tokens ELSE NULL END AS acc_input,
      CASE WHEN d.user_id IS NOT NULL AND NOT (${matchedExpr}) THEN d.cached_input_tokens ELSE NULL END AS acc_cached,
      CASE WHEN d.user_id IS NOT NULL AND NOT (${matchedExpr}) THEN d.output_tokens ELSE NULL END AS acc_output,
      CASE WHEN d.user_id IS NOT NULL AND NOT (${matchedExpr}) THEN d.reasoning_output_tokens ELSE NULL END AS acc_reasoning,
      CASE WHEN d.user_id IS NOT NULL AND NOT (${matchedExpr}) THEN d.total_tokens ELSE NULL END AS acc_total
    FROM ${table} ${alias}
    LEFT JOIN usage_details d
      ON d.user_id = ${alias}.user_id
      AND d.device_id = ${alias}.device_id
      AND d.source = ${alias}.source
      AND d.model = ${alias}.model
      AND d.hour_start = ${alias}.hour_start
      AND ${eventJoin}
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${alias}.hour_start ASC, ${alias}.rowid ASC
    LIMIT ?
  `;
  return { sql, params };
}

async function fetchTablePage(
  db: D1Database,
  kind: "records" | "evidence",
  opts: {
    userId: string;
    fromDate: string;
    toDate: string;
    source?: string;
    deviceId?: string;
  },
  cursor: PageCursor | null,
): Promise<RawUsageRow[]> {
  const { sql, params } = buildTablePageQuery(kind, opts, cursor);
  const { results } = await db
    .prepare(sql)
    .bind(...params)
    .all<RawUsageRow>();
  return results;
}

function nextCursor(rows: RawUsageRow[]): PageCursor | null {
  if (rows.length < USAGE_SCAN_PAGE_SIZE) return null;
  const last = rows[rows.length - 1];
  return { hourStart: last.hour_start, rowId: last.cursor_id };
}

async function scanAccountedUsage(
  db: D1Database,
  opts: {
    userId: string;
    fromDate: string;
    toDate: string;
    source?: string;
    deviceId?: string;
  },
  onPage: (rows: RawUsageRow[]) => void,
  initialPages?: [RawUsageRow[], RawUsageRow[]],
): Promise<void> {
  let [recordsPage, evidencePage] =
    initialPages ??
    (await Promise.all([
      fetchTablePage(db, "records", opts, null),
      fetchTablePage(db, "evidence", opts, null),
    ]));

  for (;;) {
    if (recordsPage.length > 0) onPage(recordsPage);
    if (evidencePage.length > 0) onPage(evidencePage);

    const recordsCursor = nextCursor(recordsPage);
    const evidenceCursor = nextCursor(evidencePage);
    if (!recordsCursor && !evidenceCursor) break;

    [recordsPage, evidencePage] = await Promise.all([
      recordsCursor ? fetchTablePage(db, "records", opts, recordsCursor) : Promise.resolve([]),
      evidenceCursor ? fetchTablePage(db, "evidence", opts, evidenceCursor) : Promise.resolve([]),
    ]);
  }
}

function compactBucketMap<T extends { accounting?: AccountingAnnotation[] }>(
  map: Map<string, T>,
): void {
  for (const entry of map.values()) {
    if (entry.accounting && entry.accounting.length > 1) {
      entry.accounting = compactAccountingAnnotations(entry.accounting);
    }
  }
}

function toDisplayOnly<T extends Record<string, unknown> & { accounting?: AccountingAnnotation[] }>(
  entry: T,
): Omit<T, "accounting"> & { display?: LegacyTokenCounts } {
  const { accounting, ...rest } = entry;
  const display = accounting ? projectDisplayCounters(rest, accounting) : undefined;
  return display ? { ...rest, display } : rest;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleGetUsage(req: GetUsageRequest, db: D1Database): Promise<Response> {
  if (!req.userId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "userId, fromDate, and toDate are required" }, { status: 400 });
  }

  const granularity = req.granularity ?? "half-hour";
  const tzOffset = normalizeTzOffset(req.tzOffset);
  const includeReportedCosts = req.includeReportedCosts === true;
  const displayOnly = req.includeAccounting === false;
  const buckets = new Map<string, UsageRow>();

  await scanAccountedUsage(
    db,
    {
      userId: req.userId,
      fromDate: req.fromDate,
      toDate: req.toDate,
      source: req.source,
      deviceId: req.deviceId,
    },
    (page) => {
      for (const row of page) {
        const bucketTime =
          granularity === "day" ? toLocalDay(row.hour_start, tzOffset) : row.hour_start;
        const key = `${bucketTime}\0${row.source}\0${row.model}`;
        const annotation = rowAccounting(row, includeReportedCosts);
        const existing = buckets.get(key);
        if (!existing) {
          buckets.set(key, {
            source: row.source,
            model: row.model,
            hour_start: bucketTime,
            input_tokens: row.input_tokens,
            cached_input_tokens: row.cached_input_tokens,
            output_tokens: row.output_tokens,
            reasoning_output_tokens: row.reasoning_output_tokens,
            total_tokens: row.total_tokens,
            evidence_tokens: row.evidence_tokens ?? 0,
            approximate_tokens: row.approximate_tokens ?? 0,
            ...(annotation ? { accounting: [annotation] } : {}),
          });
        } else {
          existing.input_tokens = sumCounts(existing.input_tokens, row.input_tokens);
          existing.cached_input_tokens = sumCounts(
            existing.cached_input_tokens,
            row.cached_input_tokens,
          );
          existing.output_tokens = sumCounts(existing.output_tokens, row.output_tokens);
          existing.reasoning_output_tokens = sumCounts(
            existing.reasoning_output_tokens,
            row.reasoning_output_tokens,
          );
          existing.total_tokens = sumCounts(existing.total_tokens, row.total_tokens);
          existing.evidence_tokens = sumCounts(existing.evidence_tokens, row.evidence_tokens ?? 0);
          existing.approximate_tokens = sumCounts(
            existing.approximate_tokens,
            row.approximate_tokens ?? 0,
          );
          if (annotation) {
            existing.accounting ??= [];
            existing.accounting.push(annotation);
          }
        }
      }
      compactBucketMap(buckets);
    },
  );

  const rows: UsageRow[] = [...buckets.values()].map((row) => {
    if (displayOnly) {
      return toDisplayOnly(
        row as unknown as Record<string, unknown> & { accounting?: AccountingAnnotation[] },
      ) as unknown as UsageRow;
    }
    if (row.accounting) {
      row.accounting = compactAccountingAnnotations(row.accounting);
    }
    return row;
  });
  rows.sort(
    (a, b) =>
      a.hour_start.localeCompare(b.hour_start) ||
      a.source.localeCompare(b.source) ||
      a.model.localeCompare(b.model),
  );
  return Response.json({ result: rows });
}

interface DeviceSummaryAccumulator {
  device_id: string;
  alias: string | null;
  first_seen: string;
  first_seen_ms: number;
  last_seen: string;
  last_seen_ms: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  sources: Set<string>;
  models: Set<string>;
  accounting?: AccountingAnnotation[];
}

async function handleGetDeviceUsageBundle(
  req: GetDeviceUsageBundleRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.userId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "userId, fromDate, and toDate are required" }, { status: 400 });
  }

  const granularity = req.granularity ?? "day";
  const tzOffset = normalizeTzOffset(req.tzOffset);
  const scanOpts = { userId: req.userId, fromDate: req.fromDate, toDate: req.toDate };

  const [aliasesRes, recordsPage1, evidencePage1] = await Promise.all([
    db
      .prepare("SELECT device_id, alias FROM device_aliases WHERE user_id = ?")
      .bind(req.userId)
      .all<DeviceAliasRow>(),
    fetchTablePage(db, "records", scanOpts, null),
    fetchTablePage(db, "evidence", scanOpts, null),
  ]);

  const aliasMap = new Map(aliasesRes.results.map((a) => [a.device_id, a.alias]));
  const summaryMap = new Map<string, DeviceSummaryAccumulator>();
  const costMap = new Map<string, CostDetailRow>();
  const timelineMap = new Map<string, TimelineRow>();

  await scanAccountedUsage(
    db,
    scanOpts,
    (page) => {
      for (const row of page) {
        const annotation = rowAccounting(row, false);
        const rowMs = Date.parse(row.hour_start);

        const summary = summaryMap.get(row.device_id);
        if (!summary) {
          summaryMap.set(row.device_id, {
            device_id: row.device_id,
            alias: aliasMap.get(row.device_id) ?? null,
            first_seen: row.hour_start,
            first_seen_ms: rowMs,
            last_seen: row.hour_start,
            last_seen_ms: rowMs,
            total_tokens: row.total_tokens,
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            cached_input_tokens: row.cached_input_tokens,
            reasoning_output_tokens: row.reasoning_output_tokens,
            sources: new Set([row.source]),
            models: new Set([row.model]),
            ...(annotation ? { accounting: [annotation] } : {}),
          });
        } else {
          if (rowMs < summary.first_seen_ms) {
            summary.first_seen = row.hour_start;
            summary.first_seen_ms = rowMs;
          }
          if (rowMs > summary.last_seen_ms) {
            summary.last_seen = row.hour_start;
            summary.last_seen_ms = rowMs;
          }
          summary.total_tokens = sumCounts(summary.total_tokens, row.total_tokens);
          summary.input_tokens = sumCounts(summary.input_tokens, row.input_tokens);
          summary.output_tokens = sumCounts(summary.output_tokens, row.output_tokens);
          summary.cached_input_tokens = sumCounts(
            summary.cached_input_tokens,
            row.cached_input_tokens,
          );
          summary.reasoning_output_tokens = sumCounts(
            summary.reasoning_output_tokens,
            row.reasoning_output_tokens,
          );
          summary.sources.add(row.source);
          summary.models.add(row.model);
          if (annotation) {
            summary.accounting ??= [];
            summary.accounting.push(annotation);
          }
        }

        const costKey = `${row.device_id}\0${row.source}\0${row.model}`;
        const cost = costMap.get(costKey);
        if (!cost) {
          costMap.set(costKey, {
            device_id: row.device_id,
            source: row.source,
            model: row.model,
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            cached_input_tokens: row.cached_input_tokens,
            reasoning_output_tokens: row.reasoning_output_tokens,
            ...(annotation ? { accounting: [annotation] } : {}),
          });
        } else {
          cost.input_tokens = sumCounts(cost.input_tokens, row.input_tokens);
          cost.output_tokens = sumCounts(cost.output_tokens, row.output_tokens);
          cost.cached_input_tokens = sumCounts(cost.cached_input_tokens, row.cached_input_tokens);
          cost.reasoning_output_tokens = sumCounts(
            cost.reasoning_output_tokens,
            row.reasoning_output_tokens,
          );
          if (annotation) {
            cost.accounting ??= [];
            cost.accounting.push(annotation);
          }
        }

        const date = granularity === "day" ? toLocalDay(row.hour_start, tzOffset) : row.hour_start;
        const timelineKey = `${date}\0${row.device_id}`;
        const tl = timelineMap.get(timelineKey);
        if (!tl) {
          timelineMap.set(timelineKey, {
            date,
            device_id: row.device_id,
            total_tokens: row.total_tokens,
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            cached_input_tokens: row.cached_input_tokens,
            reasoning_output_tokens: row.reasoning_output_tokens,
            ...(annotation ? { accounting: [annotation] } : {}),
          });
        } else {
          tl.total_tokens = sumCounts(tl.total_tokens, row.total_tokens);
          tl.input_tokens = sumCounts(tl.input_tokens, row.input_tokens);
          tl.output_tokens = sumCounts(tl.output_tokens, row.output_tokens);
          tl.cached_input_tokens = sumCounts(tl.cached_input_tokens, row.cached_input_tokens);
          tl.reasoning_output_tokens = sumCounts(
            tl.reasoning_output_tokens,
            row.reasoning_output_tokens,
          );
          if (annotation) {
            tl.accounting ??= [];
            tl.accounting.push(annotation);
          }
        }
      }
      compactBucketMap(summaryMap);
      compactBucketMap(costMap);
      compactBucketMap(timelineMap);
    },
    [recordsPage1, evidencePage1],
  );

  const summary: DeviceSummaryRow[] = [...summaryMap.values()]
    .map((entry) => {
      const base: DeviceSummaryRow = {
        device_id: entry.device_id,
        alias: entry.alias,
        first_seen: entry.first_seen,
        last_seen: entry.last_seen,
        total_tokens: entry.total_tokens,
        input_tokens: entry.input_tokens,
        output_tokens: entry.output_tokens,
        cached_input_tokens: entry.cached_input_tokens,
        reasoning_output_tokens: entry.reasoning_output_tokens,
        sources: [...entry.sources].join(","),
        models: [...entry.models].join(","),
      };
      const display = entry.accounting
        ? projectDisplayCounters(base as unknown as Record<string, unknown>, entry.accounting)
        : undefined;
      return display ? { ...base, display } : base;
    })
    .sort((a, b) => b.total_tokens - a.total_tokens);

  const costDetails = [...costMap.values()].map((entry) =>
    entry.accounting
      ? { ...entry, accounting: compactAccountingAnnotations(entry.accounting) }
      : entry,
  );

  const timeline = [...timelineMap.values()]
    .map(
      (entry) =>
        toDisplayOnly(
          entry as unknown as Record<string, unknown> & { accounting?: AccountingAnnotation[] },
        ) as unknown as TimelineRow,
    )
    .sort(
      (a, b) => Date.parse(a.date) - Date.parse(b.date) || a.device_id.localeCompare(b.device_id),
    );

  return Response.json({ result: { summary, costDetails, timeline } });
}

async function handleGetHourlyProfile(
  req: GetHourlyProfileRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.userId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "userId, fromDate, and toDate are required" }, { status: 400 });
  }

  const rawTz = req.tzOffset ?? 0;
  const tzOffset = Number.isFinite(rawTz) && Math.abs(rawTz) <= 840 ? Math.trunc(rawTz) : 0;
  const shifted = tzOffset !== 0 ? `datetime(hour_start, '${-tzOffset} minutes')` : "hour_start";

  const conditions = [
    "user_id = ?",
    "hour_start >= ?",
    "hour_start < ?",
    "(event_id = '' OR total_tokens > 0)",
  ];
  const params: unknown[] = [req.userId, req.fromDate, req.toDate];

  if (req.source) {
    conditions.push("source = ?");
    params.push(req.source);
  }

  if (req.deviceId) {
    conditions.push("device_id = ?");
    params.push(req.deviceId);
  }

  const sql = `
    SELECT
      CAST(strftime('%H', ${shifted}) AS INTEGER) AS hour,
      CASE WHEN strftime('%w', ${shifted}) IN ('0', '6') THEN 1 ELSE 0 END AS is_weekend,
      SUM(total_tokens) AS total_tokens
    FROM usage_bases
    WHERE ${conditions.join(" AND ")}
    GROUP BY hour, is_weekend
    ORDER BY hour ASC, is_weekend ASC
  `;

  const results = await db
    .prepare(sql)
    .bind(...params)
    .all<HourlyProfileRow>();

  return Response.json({ result: results.results });
}

async function handleGetSessionUsageProfile(
  req: GetSessionUsageProfileRequest,
  db: D1Database,
): Promise<Response> {
  if (!req.userId || !req.fromDate || !req.toDate) {
    return Response.json({ error: "userId, fromDate, and toDate are required" }, { status: 400 });
  }

  const rawTz = req.tzOffset ?? 0;
  const tzOffset = Number.isFinite(rawTz) && Math.abs(rawTz) <= 840 ? Math.trunc(rawTz) : 0;
  const shifted = tzOffset !== 0 ? `datetime(hour_start, '${-tzOffset} minutes')` : "hour_start";

  const summaryStmt = db
    .prepare(
      `SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(reasoning_output_tokens), 0) AS reasoning_output_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens
      FROM usage_bases
      WHERE user_id = ? AND hour_start >= ? AND hour_start < ?
        AND (event_id = '' OR total_tokens > 0)`,
    )
    .bind(req.userId, req.fromDate, req.toDate);

  const slotsStmt = db
    .prepare(
      `SELECT
        CAST(strftime('%w', ${shifted}) AS INTEGER) AS day_of_week,
        CAST(strftime('%H', ${shifted}) AS INTEGER) AS hour,
        CASE WHEN CAST(strftime('%M', ${shifted}) AS INTEGER) >= 30 THEN 1 ELSE 0 END AS is_half,
        MIN(hour_start) AS hour_start,
        SUM(total_tokens) AS total_tokens
      FROM usage_bases
      WHERE user_id = ? AND hour_start >= ? AND hour_start < ?
        AND (event_id = '' OR total_tokens > 0)
      GROUP BY day_of_week, hour, is_half
      ORDER BY day_of_week ASC, hour ASC, is_half ASC`,
    )
    .bind(req.userId, req.fromDate, req.toDate);

  const [summaryRes, slotsRes] = (await db.batch([summaryStmt, slotsStmt])) as [
    D1Result<SessionUsageSummaryRow>,
    D1Result<SessionUsageSlotRow>,
  ];

  const summary = summaryRes.results[0] ?? {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };

  return Response.json({ result: { summary, slots: slotsRes.results } });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleUsageRpc(request: UsageRpcRequest, db: D1Database): Promise<Response> {
  switch (request.method) {
    case "usage.get":
      return handleGetUsage(request, db);
    case "usage.getDeviceUsageBundle":
      return handleGetDeviceUsageBundle(request, db);
    case "usage.getHourlyProfile":
      return handleGetHourlyProfile(request, db);
    case "usage.getSessionUsageProfile":
      return handleGetSessionUsageProfile(request, db);
    default:
      return Response.json(
        { error: `Unknown usage method: ${(request as { method: string }).method}` },
        { status: 400 },
      );
  }
}
