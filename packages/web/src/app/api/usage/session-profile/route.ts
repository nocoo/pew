import { NextResponse } from "next/server";
import { resolveUser } from "@/lib/auth-helpers";
import { compressedJsonResponse, unauthorizedResponse } from "@/lib/api-responses";
import { parseBoundedInt } from "@/lib/query-params";
import { getDbRead, UserNotFoundError } from "@/lib/db";

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/**
 * GET /api/usage/session-profile — aggregated usage summary and local half-hour
 * peak slots for /sessions without transferring full half-hour usage rows.
 */
export async function GET(request: Request) {
  const authResult = await resolveUser(request, { deferDbCheck: true });
  if (!authResult) {
    return unauthorizedResponse();
  }
  const userId = authResult.userId;

  const url = new URL(request.url);
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const tzOffsetParam = url.searchParams.get("tzOffset");
  const tzOffset = parseBoundedInt(tzOffsetParam, {
    min: -840,
    max: 840,
    defaultValue: 0,
  });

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
    d.setUTCDate(d.getUTCDate() - 30);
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
    const profile = await db.getSessionUsageProfile(userId, fromDate, toDate, {
      tzOffset,
      ...(authResult.deferredVerification && { verifyUserId: userId }),
    });
    return compressedJsonResponse(request, profile);
  } catch (err) {
    if (err instanceof UserNotFoundError) {
      return unauthorizedResponse();
    }
    console.error("Failed to query session usage profile:", err);
    return NextResponse.json({ error: "Failed to query session usage profile" }, { status: 500 });
  }
}
