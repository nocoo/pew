/**
 * GET /api/usage/by-device — per-device usage analytics.
 *
 * Query params:
 *   from — ISO date string (default: 30 days ago)
 *   to   — ISO date string (default: now)
 *   granularity — "half-hour" | "day" (default: "day") for timeline
 *
 * Returns { devices, timeline } where:
 *   - devices: aggregated stats per device with estimated_cost
 *   - timeline: token counts per device for charting (day or half-hour granularity)
 */

import { estimateUsageCost } from "@/lib/accounting";
import { NextResponse } from "next/server";
import { sumCounts } from "@pew/core";
import { resolveUser } from "@/lib/auth-helpers";
import { compressedJsonResponse, unauthorizedResponse } from "@/lib/api-responses";
import { parseBoundedInt } from "@/lib/query-params";
import { getDbRead, UserNotFoundError } from "@/lib/db";
import { loadPricingMap } from "@/lib/load-pricing-map";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

function parseDateRange(fromParam: string | null, toParam: string | null) {
  let fromDate: string;
  let toDate: string;

  if (fromParam) {
    if (!DATE_RE.test(fromParam)) return null;
    fromDate = new Date(fromParam).toISOString();
  } else {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 30);
    fromDate = d.toISOString();
  }

  if (toParam) {
    if (!DATE_RE.test(toParam)) return null;
    // Bare date "YYYY-MM-DD" → inclusive: bump +1 UTC day for `< toDate`
    const toD = new Date(toParam);
    if (toParam.length === 10) {
      toD.setUTCDate(toD.getUTCDate() + 1);
    }
    toDate = toD.toISOString();
  } else {
    toDate = new Date().toISOString();
  }

  return { fromDate, toDate };
}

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
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const granularityParam = url.searchParams.get("granularity");
  const tzOffsetParam = url.searchParams.get("tzOffset");
  const tzOffset = parseBoundedInt(tzOffsetParam, {
    min: -840,
    max: 840,
    defaultValue: 0,
  });

  // Validate granularity
  const granularity: "half-hour" | "day" = granularityParam === "half-hour" ? "half-hour" : "day";

  const dateRange = parseDateRange(fromParam, toParam);
  if (!dateRange) {
    return NextResponse.json({ error: "Invalid date format" }, { status: 400 });
  }

  if (tzOffset === "invalid") {
    return NextResponse.json({ error: "Invalid tzOffset value" }, { status: 400 });
  }
  const { fromDate, toDate } = dateRange;

  // 3. Execute queries via RPC
  const db = await getDbRead();

  try {
    // Execute bundled D1 device queries (summary + costDetails + timeline) and pricing load in parallel
    const [{ summary: summaryRows, costDetails: costRows, timeline: timelineRows }, pricingMap] =
      await Promise.all([
        db.getDeviceUsageBundle(userId, fromDate, toDate, {
          granularity,
          tzOffset,
          ...(authResult.deferredVerification && { verifyUserId: userId }),
        }),
        loadPricingMap(db),
      ]);

    // 5. Compute estimated_cost per device from cost detail rows
    const costByDevice = new Map<string, { total: number; complete: boolean }>();

    for (const row of costRows) {
      const cost = estimateUsageCost(row, pricingMap);
      const previous = costByDevice.get(row.device_id);
      costByDevice.set(row.device_id, {
        total: (previous?.total ?? 0) + cost.totalCost,
        complete: (previous?.complete ?? true) && cost.complete,
      });
    }

    // 6. Assemble response
    const devices = summaryRows.map((row) => ({
      device_id: row.device_id,
      alias: row.alias,
      first_seen: row.first_seen,
      last_seen: row.last_seen,
      total_tokens: row.total_tokens,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cached_input_tokens: row.cached_input_tokens,
      reasoning_output_tokens: row.reasoning_output_tokens,
      estimated_cost: costByDevice.get(row.device_id)?.total ?? 0,
      estimated_cost_complete: costByDevice.get(row.device_id)?.complete ?? row.total_tokens === 0,
      ...(row.display ? { display: row.display } : {}),
      sources: row.sources ? row.sources.split(",") : [],
      models: row.models ? row.models.split(",") : [],
    }));

    const timeline = timelineRows.map((row) => ({
      date: row.date,
      device_id: row.device_id,
      total_tokens: row.total_tokens,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cached_input_tokens: row.cached_input_tokens,
      reasoning_output_tokens: row.reasoning_output_tokens ?? 0,
      ...(row.display ? { display: row.display } : {}),
    }));

    // 7. Map cost detail rows for client-side drill-down charts
    const deviceDetails = costRows.map((row) => {
      const reasoning = row.reasoning_output_tokens ?? 0;
      return {
        device_id: row.device_id,
        source: row.source,
        model: row.model,
        total_tokens: sumCounts(
          row.input_tokens,
          row.output_tokens,
          row.cached_input_tokens,
          reasoning,
        ),
        input_tokens: row.input_tokens,
        output_tokens: row.output_tokens,
        cached_input_tokens: row.cached_input_tokens,
        reasoning_output_tokens: reasoning,
        ...(row.accounting ? { accounting: row.accounting } : {}),
      };
    });

    return compressedJsonResponse(request, { devices, timeline, deviceDetails });
  } catch (err) {
    if (err instanceof UserNotFoundError) {
      return unauthorizedResponse();
    }
    console.error("Failed to query by-device usage:", err);
    return NextResponse.json({ error: "Failed to query by-device usage data" }, { status: 500 });
  }
}
