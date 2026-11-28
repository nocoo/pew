import { NextResponse } from "next/server";
import { VALID_SOURCES } from "@pew/core";
import { resolveUser } from "@/lib/auth-helpers";
import { unauthorizedResponse } from "@/lib/api-responses";
import { parseBoundedInt } from "@/lib/query-params";
import { getDbRead, UserNotFoundError } from "@/lib/db";

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/**
 * GET /api/usage/hourly-profile — 24-hour weekday/weekend token sums.
 *
 * Query params:
 *   from     — ISO date string (default: 30 days ago)
 *   to       — ISO date string (default: now)
 *   source   — filter by source (optional)
 *   deviceId — filter by device (optional)
 *   tzOffset — timezone offset in minutes (default: 0)
 *
 * Returns { buckets }.
 */
export async function GET(request: Request) {
  const authResult = await resolveUser(request, { deferDbCheck: true });
  if (!authResult) {
    return unauthorizedResponse();
  }
  const userId = authResult.userId;

  const url = new URL(request.url);
  const sourceFilter = url.searchParams.get("source");
  const deviceIdFilter = url.searchParams.get("deviceId");
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const tzOffsetParam = url.searchParams.get("tzOffset");
  const tzOffset = parseBoundedInt(tzOffsetParam, {
    min: -840,
    max: 840,
    defaultValue: 0,
  });

  if (sourceFilter && !VALID_SOURCES.has(sourceFilter)) {
    return NextResponse.json({ error: "Invalid source parameter" }, { status: 400 });
  }

  if (tzOffset === "invalid") {
    return NextResponse.json({ error: "Invalid tzOffset value" }, { status: 400 });
  }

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
    const toD = new Date(toParam);
    if (toParam.length === 10) {
      toD.setUTCDate(toD.getUTCDate() + 1);
    }
    toDate = toD.toISOString();
  } else {
    toDate = new Date().toISOString();
  }

  const db = await getDbRead();

  try {
    const buckets = await db.getHourlyProfile(userId, fromDate, toDate, {
      ...(sourceFilter && { source: sourceFilter }),
      ...(deviceIdFilter && { deviceId: deviceIdFilter }),
      tzOffset,
      ...(authResult.deferredVerification && { verifyUserId: userId }),
    });
    return NextResponse.json({ buckets });
  } catch (err) {
    if (err instanceof UserNotFoundError) {
      return unauthorizedResponse();
    }
    console.error("Failed to query hourly profile:", err);
    return NextResponse.json({ error: "Failed to query hourly profile" }, { status: 500 });
  }
}
