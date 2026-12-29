import { getDbRead } from "@/lib/db";
import { checkDbHealth, LIVE_TIMEOUT_MS } from "@/lib/live-health";
import { APP_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

const LIVE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
} as const;

export async function GET() {
  const timestamp = new Date().toISOString();
  const uptime = Math.floor(process.uptime());

  const database = await checkDbHealth(
    async () => {
      const db = await getDbRead();
      await db.ping();
    },
    { timeoutMs: LIVE_TIMEOUT_MS },
  );

  const healthy = database.connected;

  return Response.json(
    {
      status: healthy ? "ok" : "down",
      version: APP_VERSION,
      checks: { db: healthy ? "ok" : "error" },
      component: "dashboard",
      timestamp,
      uptime,
      database,
    },
    { status: healthy ? 200 : 503, headers: LIVE_HEADERS },
  );
}
