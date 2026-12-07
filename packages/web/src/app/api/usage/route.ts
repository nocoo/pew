/**
 * GET /api/usage — query usage data for the authenticated user.
 *
 * Query params:
 *   from  — ISO date string (default: 30 days ago)
 *   to    — ISO date string (default: now)
 *   source — filter by source (optional)
 *   deviceId — filter by device (optional)
 *   granularity — "half-hour" | "day" (default: "half-hour")
 *
 * Returns { records, summary }.
 */

import { NextResponse } from "next/server";
import { sumCounts, VALID_SOURCES } from "@pew/core";
import { resolveUser } from "@/lib/auth-helpers";
import { compressedJsonResponse, unauthorizedResponse } from "@/lib/api-responses";
import { parseBoundedInt } from "@/lib/query-params";
import { getDbRead, UserNotFoundError } from "@/lib/db";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const VALID_GRANULARITIES = new Set(["half-hour", "day"]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function GET(request: Request) {
  // 1. Authenticate
  const authResult = await resolveUser(request, { deferDbCheck: true });
  if (!authResult) {
    return unauthorizedResponse();
  }
  const userId = authResult.userId;

  // 2. Parse query params
  const url = new URL(request.url);
  const sourceFilter = url.searchParams.get("source");
  const deviceIdFilter = url.searchParams.get("deviceId");
  const granularity = url.searchParams.get("granularity") ?? "half-hour";
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const tzOffsetParam = url.searchParams.get("tzOffset");
  const includeAccounting = url.searchParams.get("accounting") !== "0";
  const tzOffset = parseBoundedInt(tzOffsetParam, {
    min: -840,
    max: 840,
    defaultValue: 0,
  });

  // Validate source filter
  if (sourceFilter && !VALID_SOURCES.has(sourceFilter)) {
    return NextResponse.json({ error: "Invalid source parameter" }, { status: 400 });
  }

  // Validate granularity
  if (!VALID_GRANULARITIES.has(granularity)) {
    return NextResponse.json({ error: "Invalid granularity parameter" }, { status: 400 });
  }

  // Validate tzOffset
  if (tzOffset === "invalid") {
    return NextResponse.json({ error: "Invalid tzOffset value" }, { status: 400 });
  }

  // Validate and compute date range
  let fromDate: string;
  let toDate: string;

  if (fromParam) {
    if (!DATE_RE.test(fromParam)) {
      return NextResponse.json({ error: "Invalid from date format" }, { status: 400 });
    }
    fromDate = new Date(fromParam).toISOString();
  } else {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    fromDate = d.toISOString();
  }

  if (toParam) {
    if (!DATE_RE.test(toParam)) {
      return NextResponse.json({ error: "Invalid to date format" }, { status: 400 });
    }
    // When `to` is a bare date like "2026-03-13", treat it as inclusive:
    // bump to next day so that `hour_start < toDate` covers the entire day.
    const toD = new Date(toParam);
    if (toParam.length === 10) {
      toD.setUTCDate(toD.getUTCDate() + 1);
    }
    toDate = toD.toISOString();
  } else {
    toDate = new Date().toISOString();
  }

  // 3. Execute query via RPC
  const db = await getDbRead();

  try {
    const records = await db.getUsageRecords(userId, fromDate, toDate, {
      includeReportedCosts: true,
      ...(!includeAccounting && { includeAccounting: false }),
      ...(sourceFilter && { source: sourceFilter }),
      ...(deviceIdFilter && { deviceId: deviceIdFilter }),
      granularity: granularity as "half-hour" | "day",
      tzOffset,
      ...(authResult.deferredVerification && { verifyUserId: userId }),
    });

    // Compute summary
    const summary = records.reduce(
      (acc, r) => ({
        input_tokens: sumCounts(acc.input_tokens, r.input_tokens),
        cached_input_tokens: sumCounts(acc.cached_input_tokens, r.cached_input_tokens),
        output_tokens: sumCounts(acc.output_tokens, r.output_tokens),
        reasoning_output_tokens: sumCounts(acc.reasoning_output_tokens, r.reasoning_output_tokens),
        total_tokens: sumCounts(acc.total_tokens, r.total_tokens),
      }),
      {
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
      },
    );

    const evidenceTokens = records.reduce((n, r) => sumCounts(n, r.evidence_tokens ?? 0), 0);
    const approximateTokens = records.reduce((n, r) => sumCounts(n, r.approximate_tokens ?? 0), 0);
    return compressedJsonResponse(request, {
      records,
      summary:
        evidenceTokens > 0
          ? { ...summary, evidence_tokens: evidenceTokens, approximate_tokens: approximateTokens }
          : summary,
    });
  } catch (err) {
    if (err instanceof UserNotFoundError) {
      return unauthorizedResponse();
    }
    console.error("Failed to query usage:", err);
    return NextResponse.json({ error: "Failed to query usage data" }, { status: 500 });
  }
}
