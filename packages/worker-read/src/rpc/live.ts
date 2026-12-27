import type { D1Database } from "@cloudflare/workers-types";

export interface PingRequest {
  method: "live.ping";
}

export type LiveRpcRequest = PingRequest;

async function handlePing(db: D1Database): Promise<Response> {
  await db.prepare("SELECT 1").first();
  return Response.json({ result: { ok: true } });
}

export async function handleLiveRpc(request: LiveRpcRequest, db: D1Database): Promise<Response> {
  switch (request.method) {
    case "live.ping":
      return handlePing(db);
    default:
      return Response.json(
        { error: `Unknown live method: ${(request as { method: string }).method}` },
        { status: 400 },
      );
  }
}
