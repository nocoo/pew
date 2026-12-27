/**
 * GET /api/live -- surety standard health check endpoint.
 *
 * No authentication required. No caching.
 * Verifies core dependency connectivity (D1 database).
 * Error messages are sanitized to prevent monitor false-positives.
 */

import { getDbRead } from "@/lib/db";
import { checkDbHealth } from "@/lib/live-health";
import { APP_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

const DB_PING_TIMEOUT_MS = 3_000;

export async function GET(request?: Request) {
  const timestamp = new Date().toISOString();
  const uptime = Math.floor(process.uptime());
  const fresh = request ? new URL(request.url).searchParams.get("fresh") === "1" : false;

  const database = await checkDbHealth(
    async () => {
      const db = await getDbRead();
      await db.ping();
    },
    { fresh, timeoutMs: DB_PING_TIMEOUT_MS },
  );

  const healthy = database.connected;

  return Response.json(
    {
      status: healthy ? "ok" : "error",
      version: APP_VERSION,
      component: "dashboard",
      timestamp,
      uptime,
      database,
    },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
