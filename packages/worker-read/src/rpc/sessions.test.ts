import { describe, it, expect, vi, beforeEach } from "bun:test";
import { handleSessionsRpc, type GetSessionRecordsRequest } from "./sessions";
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

describe("sessions RPC handlers", () => {
  let db: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    db = createMockDb();
  });

  describe("sessions.getRecords", () => {
    it("should return session records without retired project_ref", async () => {
      const mockRecords = [
        {
          session_key: "sk1",
          source: "claude-code",
          kind: "human",
          started_at: "2026-01-01T00:00:00Z",
          last_message_at: "2026-01-01T01:00:00Z",
          duration_seconds: 3600,
          user_messages: 10,
          assistant_messages: 8,
          total_messages: 20,
          model: "claude-sonnet-4-20250514",
        },
      ];
      db.all.mockResolvedValue({ results: mockRecords });

      const request: GetSessionRecordsRequest = {
        method: "sessions.getRecords",
        userId: "u1",
        fromDate: "2026-01-01T00:00:00Z",
        toDate: "2026-02-01T00:00:00Z",
      };
      const response = await handleSessionsRpc(request, db);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ result: mockRecords });
      expect(db.prepare.mock.calls[0]?.[0]).not.toContain("project_ref");
    });

    it("should filter by source and kind", async () => {
      db.all.mockResolvedValue({ results: [] });

      const request: GetSessionRecordsRequest = {
        method: "sessions.getRecords",
        userId: "u1",
        fromDate: "2026-01-01T00:00:00Z",
        toDate: "2026-02-01T00:00:00Z",
        source: "claude-code",
        kind: "human",
      };
      await handleSessionsRpc(request, db);

      expect(db.prepare).toHaveBeenCalled();
    });

    it("should return 400 when required params missing", async () => {
      const request = {
        method: "sessions.getRecords",
        userId: "u1",
      } as GetSessionRecordsRequest;
      const response = await handleSessionsRpc(request, db);

      expect(response.status).toBe(400);
    });
  });

  describe("unknown method", () => {
    it("should return 400 for removed or unknown methods", async () => {
      for (const method of [
        "sessions.unknown",
        "sessions.list",
        "sessions.getStats",
        "sessions.count",
      ]) {
        const request = { method } as unknown as GetSessionRecordsRequest;
        const response = await handleSessionsRpc(request, db);

        expect(response.status).toBe(400);
        const body = (await response.json()) as { error: string };
        expect(body.error).toContain("Unknown sessions method");
      }
    });
  });
});
