import { gzipSync } from "node:zlib";
import { NextResponse } from "next/server";

const GZIP_MIN_BYTES = 4096;

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get("accept-encoding");
  if (!header) return false;
  for (const part of header.split(",")) {
    const [encoding, ...params] = part.trim().toLowerCase().split(";");
    if (encoding?.trim() !== "gzip") continue;
    const qParam = params.find((p) => p.trim().startsWith("q="));
    if (qParam) {
      const q = Number(qParam.trim().slice(2));
      if (Number.isFinite(q) && q <= 0) return false;
    }
    return true;
  }
  return false;
}

/**
 * JSON response helper that gzip-compresses large payloads when the client
 * advertises `Accept-Encoding: gzip`. Next.js standalone does not compress
 * App Router route-handler JSON, so self-hosted deployments benefit directly.
 */
export function compressedJsonResponse(
  request: Request,
  data: unknown,
  init?: ResponseInit,
): NextResponse {
  const body = JSON.stringify(data);
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  const existingVary = headers.get("vary");
  if (!existingVary?.toLowerCase().includes("accept-encoding")) {
    headers.append("Vary", "Accept-Encoding");
  }

  if (Buffer.byteLength(body) >= GZIP_MIN_BYTES && acceptsGzip(request)) {
    const compressed = gzipSync(body);
    headers.set("Content-Encoding", "gzip");
    return new NextResponse(compressed, { ...init, headers });
  }

  return new NextResponse(body, { ...init, headers });
}

/**
 * Standard 401 Unauthorized response for API routes.
 *
 * Use after `resolveUser()` returns null. The body shape is locked to
 * `{ error: "Unauthorized" }` to keep API contract stable — many client
 * hooks and tests assert that exact payload.
 *
 * Pure-display: this helper does not perform auth checks itself; the
 * route handler still owns the `if (!authResult) return ...` control flow.
 */
export function unauthorizedResponse(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/**
 * Standard 403 Forbidden response for admin-only API routes.
 *
 * Use after `isAdminUser()` returns false. The body shape is locked to
 * `{ error: "Forbidden" }` to keep API contract stable.
 *
 * Pure-display: this helper does not perform admin checks itself; the
 * route handler still owns the `if (!admin) return ...` control flow.
 * Do not use this for owner-only, owner-or-admin, or business-rule 403s
 * whose body text differs from "Forbidden".
 */
export function forbiddenResponse(): NextResponse {
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}
