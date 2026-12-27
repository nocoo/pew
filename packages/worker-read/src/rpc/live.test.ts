import { describe, it, expect, vi, beforeEach } from "bun:test";
import { handleLiveRpc, type LiveRpcRequest } from "./live";
import type { D1Database } from "@cloudflare/workers-types";

function createMockDb() {
  return {
    prepare: vi.fn().mockReturnThis(),
    bind: vi.fn().mockReturnThis(),
    first: vi.fn(),
    all: vi.fn(),
  } as unknown as D1Database & {
    prepare: ReturnType<typeof vi.fn>;
    bind: ReturnType<typeof vi.fn>;
    first: ReturnType<typeof vi.fn>;
    all: ReturnType<typeof vi.fn>;
  };
}

describe("live RPC handlers", () => {
  let db: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    db = createMockDb();
  });

  describe("live.ping", () => {
    it("returns { ok: true } and executes a SELECT 1 health probe", async () => {
      db.first.mockResolvedValue({});
      const request: LiveRpcRequest = { method: "live.ping" };
      const response = await handleLiveRpc(request, db);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { result: { ok: boolean } };
      expect(body.result.ok).toBe(true);
      const sql = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(sql).toMatch(/SELECT\s+1/);
    });
  });

  describe("unknown method", () => {
    it("should return 400 for removed or unknown methods", async () => {
      for (const method of [
        "live.unknown",
        "live.getActiveSessions",
        "live.getRecentActivity",
        "live.getStats",
        "live.getUserStats",
      ]) {
        const request = { method } as unknown as LiveRpcRequest;
        const response = await handleLiveRpc(request, db);

        expect(response.status).toBe(400);
        const body = (await response.json()) as { error: string };
        expect(body.error).toContain("Unknown live method");
      }
    });
  });
});
