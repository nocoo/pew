import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  handleUsageRpc,
  type GetUsageRequest,
  type GetDeviceUsageBundleRequest,
  type GetHourlyProfileRequest,
  type GetSessionUsageProfileRequest,
} from "./usage";
import type { D1Database } from "@cloudflare/workers-types";

// ---------------------------------------------------------------------------
// Mock D1Database
// ---------------------------------------------------------------------------

function createMockDb() {
  return {
    prepare: vi.fn().mockReturnThis(),
    bind: vi.fn().mockReturnThis(),
    first: vi.fn(),
    all: vi.fn(),
    batch: vi.fn(),
  } as unknown as D1Database & {
    prepare: ReturnType<typeof vi.fn>;
    bind: ReturnType<typeof vi.fn>;
    first: ReturnType<typeof vi.fn>;
    all: ReturnType<typeof vi.fn>;
    batch: ReturnType<typeof vi.fn>;
  };
}

describe("usage RPC handlers", () => {
  let db: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    db = createMockDb();
  });

  // -------------------------------------------------------------------------
  // usage.get
  // -------------------------------------------------------------------------

  describe("usage.get", () => {
    it("should return usage records", async () => {
      const mockRecords = [
        {
          source: "claude-code",
          model: "claude-sonnet-4",
          hour_start: "2026-04-01T10:00:00.000Z",
          input_tokens: 1000,
          cached_input_tokens: 100,
          output_tokens: 500,
          reasoning_output_tokens: 0,
          total_tokens: 1500,
        },
      ];
      db.all.mockResolvedValue({ results: mockRecords });

      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
      };
      const response = await handleUsageRpc(request, db);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ result: mockRecords });
    });

    it("should support day granularity", async () => {
      db.all.mockResolvedValue({ results: [] });

      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        granularity: "day",
      };
      const response = await handleUsageRpc(request, db);

      expect(response.status).toBe(200);
    });

    it("day granularity + non-zero tzOffset inlines offset literal into GROUP BY", async () => {
      db.all.mockResolvedValue({ results: [] });
      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        granularity: "day",
        tzOffset: -480,
      };
      await handleUsageRpc(request, db);
      const sqlCall = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(sqlCall).toContain("480 minutes");
      const bindArgs = db.bind.mock.calls.at(-1) as unknown[];
      expect(bindArgs[0]).toBe("480");
    });

    it("filters by source when provided", async () => {
      db.all.mockResolvedValue({ results: [] });
      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        source: "claude-code",
      };
      await handleUsageRpc(request, db);
      const sqlCall = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(sqlCall).toContain("source = ?");
      const bindArgs = db.bind.mock.calls.at(-1) as unknown[];
      expect(bindArgs).toContain("claude-code");
    });

    it("filters by deviceId when provided", async () => {
      db.all.mockResolvedValue({ results: [] });
      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        deviceId: "dev-1",
      };
      await handleUsageRpc(request, db);
      const sqlCall = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(sqlCall).toContain("device_id = ?");
      const bindArgs = db.bind.mock.calls.at(-1) as unknown[];
      expect(bindArgs).toContain("dev-1");
    });

    it("should return 400 when params missing", async () => {
      const request = {
        method: "usage.get",
        userId: "",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
      } as GetUsageRequest;
      const response = await handleUsageRpc(request, db);

      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // usage.getDeviceUsageBundle
  // -------------------------------------------------------------------------

  describe("usage.getDeviceUsageBundle", () => {
    it("should return bundled device summary, costDetails, and timeline in one batch", async () => {
      const mockSummary = [
        {
          device_id: "d2",
          alias: null,
          first_seen: "2026-04-01T10:00:00.000Z",
          last_seen: "2026-04-01T12:00:00.000Z",
          total_tokens: 2000,
          input_tokens: 1200,
          output_tokens: 800,
          cached_input_tokens: 0,
          reasoning_output_tokens: 0,
          sources: "codex",
          models: "gpt-4o",
        },
        {
          device_id: "d1",
          alias: "MacBook Pro",
          first_seen: "2026-04-01T10:00:00.000Z",
          last_seen: "2026-04-01T18:00:00.000Z",
          total_tokens: 10000,
          input_tokens: 6000,
          output_tokens: 4000,
          cached_input_tokens: 1000,
          reasoning_output_tokens: 0,
          sources: "claude-code,codex",
          models: "claude-sonnet-4,gpt-4o",
        },
      ];
      const mockDetails = [
        {
          device_id: "d1",
          source: "claude-code",
          model: "claude-sonnet-4",
          input_tokens: 6000,
          output_tokens: 4000,
          cached_input_tokens: 1000,
          reasoning_output_tokens: 50,
        },
      ];
      const mockTimeline = [
        {
          date: "2026-04-02",
          device_id: "d1",
          total_tokens: 3000,
          input_tokens: 2000,
          output_tokens: 1000,
          cached_input_tokens: 200,
        },
        {
          date: "2026-04-01",
          device_id: "d2",
          total_tokens: 1000,
          input_tokens: 600,
          output_tokens: 400,
          cached_input_tokens: 0,
        },
        {
          date: "2026-04-01",
          device_id: "d1",
          total_tokens: 5000,
          input_tokens: 3000,
          output_tokens: 2000,
          cached_input_tokens: 500,
        },
      ];
      db.batch.mockResolvedValue([
        { results: mockSummary },
        { results: mockDetails },
        { results: mockTimeline },
      ]);

      const request: GetDeviceUsageBundleRequest = {
        method: "usage.getDeviceUsageBundle",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-03T00:00:00.000Z",
      };
      const response = await handleUsageRpc(request, db);
      const body = (await response.json()) as {
        result: {
          summary: Array<{ device_id: string }>;
          costDetails: Array<{ reasoning_output_tokens: number }>;
          timeline: Array<{ date: string; device_id: string }>;
        };
      };

      expect(response.status).toBe(200);
      expect(db.batch).toHaveBeenCalledTimes(1);
      expect(db.batch.mock.calls[0]?.[0]).toHaveLength(3);
      // Summary sorted by total_tokens desc, timeline sorted by date asc then device_id asc
      expect(body.result.summary.map((r) => r.device_id)).toEqual(["d1", "d2"]);
      expect(body.result.costDetails[0]?.reasoning_output_tokens).toBe(50);
      expect(body.result.timeline.map((r) => `${r.date}:${r.device_id}`)).toEqual([
        "2026-04-01:d1",
        "2026-04-01:d2",
        "2026-04-02:d1",
      ]);
      // Cost detail SQL must SUM reasoning so pin-test fails if the column is dropped
      const costSql = String(db.prepare.mock.calls[1]?.[0] ?? "");
      expect(costSql).toContain("reasoning_output_tokens");
    });

    it("should return 400 when params missing", async () => {
      const request = {
        method: "usage.getDeviceUsageBundle",
        userId: "",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
      } as GetDeviceUsageBundleRequest;
      const response = await handleUsageRpc(request, db);

      expect(response.status).toBe(400);
    });

    it("applies a non-zero tzOffset to daily timeline aggregation (inlines offset into GROUP BY)", async () => {
      db.batch.mockResolvedValue([{ results: [] }, { results: [] }, { results: [] }]);
      const request: GetDeviceUsageBundleRequest = {
        method: "usage.getDeviceUsageBundle",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        tzOffset: -480, // UTC-8
      };
      const response = await handleUsageRpc(request, db);
      expect(response.status).toBe(200);
      const timelineSql = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(timelineSql).toContain("480 minutes");
      const bindArgs = db.bind.mock.calls.at(-1) as unknown[];
      expect(bindArgs[0]).toBe("480");
      expect(bindArgs[1]).toBe("u1");
    });

    it("clamps invalid tzOffset (NaN) and out-of-range tzOffset (|tz| > 840) to 0", async () => {
      for (const tzOffset of [Number.NaN, 9999]) {
        db.prepare.mockClear();
        db.batch.mockResolvedValue([{ results: [] }, { results: [] }, { results: [] }]);
        const response = await handleUsageRpc(
          {
            method: "usage.getDeviceUsageBundle",
            userId: "u1",
            fromDate: "2026-04-01T00:00:00.000Z",
            toDate: "2026-04-02T00:00:00.000Z",
            tzOffset,
          },
          db,
        );
        expect(response.status).toBe(200);
        const timelineSql = db.prepare.mock.calls.at(-1)?.[0] as string;
        expect(timelineSql).not.toContain("minutes");
      }
    });

    it("supports half-hour granularity (no date() wrapping)", async () => {
      db.batch.mockResolvedValue([{ results: [] }, { results: [] }, { results: [] }]);
      const request: GetDeviceUsageBundleRequest = {
        method: "usage.getDeviceUsageBundle",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        granularity: "half-hour",
      };
      const response = await handleUsageRpc(request, db);
      expect(response.status).toBe(200);
      const timelineSql = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(timelineSql).toMatch(/ur\.hour_start\s+AS date/);
      expect(timelineSql).not.toContain("date(ur.hour_start)");
    });
  });

  // -------------------------------------------------------------------------
  // usage.getHourlyProfile
  // -------------------------------------------------------------------------

  describe("usage.getHourlyProfile", () => {
    it("should return hourly weekday/weekend buckets", async () => {
      const mockBuckets = [{ hour: 9, is_weekend: 0, total_tokens: 1500 }];
      db.all.mockResolvedValue({ results: mockBuckets });

      const request: GetHourlyProfileRequest = {
        method: "usage.getHourlyProfile",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
      };
      const response = await handleUsageRpc(request, db);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ result: mockBuckets });
    });

    it("applies validated tzOffset and optional source/deviceId filters", async () => {
      db.all.mockResolvedValue({ results: [] });

      const request: GetHourlyProfileRequest = {
        method: "usage.getHourlyProfile",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
        tzOffset: -480,
        source: "codex",
        deviceId: "dev-1",
      };
      const response = await handleUsageRpc(request, db);
      expect(response.status).toBe(200);
      const sqlCall = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(sqlCall).toContain("480 minutes");
      expect(sqlCall).toContain("source = ?");
      expect(sqlCall).toContain("device_id = ?");
      const bindArgs = db.bind.mock.calls.at(-1) as unknown[];
      expect(bindArgs).toEqual([
        "u1",
        "2026-04-01T00:00:00.000Z",
        "2026-04-02T00:00:00.000Z",
        "codex",
        "dev-1",
      ]);
    });

    it("clamps invalid/out-of-range tzOffset to 0", async () => {
      db.all.mockResolvedValue({ results: [] });
      for (const tzOffset of [Number.NaN, 9999]) {
        const response = await handleUsageRpc(
          {
            method: "usage.getHourlyProfile",
            userId: "u1",
            fromDate: "2026-04-01T00:00:00.000Z",
            toDate: "2026-04-02T00:00:00.000Z",
            tzOffset,
          },
          db,
        );
        expect(response.status).toBe(200);
        const sqlCall = db.prepare.mock.calls.at(-1)?.[0] as string;
        expect(sqlCall).not.toContain("minutes");
      }
    });

    it("should return 400 when required params are missing", async () => {
      const response = await handleUsageRpc(
        {
          method: "usage.getHourlyProfile",
          userId: "",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
        },
        db,
      );
      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // usage.get (includeAccounting: false)
  // -------------------------------------------------------------------------

  describe("usage.get includeAccounting: false", () => {
    it("omits per-row accounting when includeAccounting is false", async () => {
      db.all.mockResolvedValue({
        results: [
          {
            source: "claude-code",
            model: "claude-sonnet-4",
            hour_start: "2026-04-01",
            input_tokens: 100,
            cached_input_tokens: 0,
            output_tokens: 50,
            reasoning_output_tokens: 0,
            total_tokens: 150,
            accounting_json: JSON.stringify({
              status: "pending",
              basis: {
                input_tokens: 100,
                cached_input_tokens: 0,
                output_tokens: 50,
                reasoning_output_tokens: 0,
                total_tokens: 150,
              },
              groups: [],
            }),
            accounting_count: 1,
          },
        ],
      });
      const response = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          granularity: "day",
          includeAccounting: false,
        },
        db,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { result: Array<Record<string, unknown>> };
      expect(body.result[0]).not.toHaveProperty("accounting");
    });
  });

  // -------------------------------------------------------------------------
  // usage.getSessionUsageProfile
  // -------------------------------------------------------------------------

  describe("usage.getSessionUsageProfile", () => {
    it("returns batched summary and local half-hour slots", async () => {
      const summaryRow = {
        input_tokens: 1000,
        cached_input_tokens: 200,
        output_tokens: 500,
        reasoning_output_tokens: 100,
        total_tokens: 1800,
      };
      const slotRows = [
        {
          day_of_week: 1,
          hour: 14,
          is_half: 1,
          hour_start: "2026-04-06T06:30:00.000Z",
          total_tokens: 1800,
        },
      ];
      db.batch.mockResolvedValue([{ results: [summaryRow] }, { results: slotRows }]);

      const request: GetSessionUsageProfileRequest = {
        method: "usage.getSessionUsageProfile",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-08T00:00:00.000Z",
        tzOffset: -480,
      };
      const response = await handleUsageRpc(request, db);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        result: { summary: summaryRow, slots: slotRows },
      });
      const slotsSql = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(slotsSql).toContain("480 minutes");
    });

    it("falls back to zero summary and clamps invalid tzOffset", async () => {
      db.batch.mockResolvedValue([{ results: [] }, { results: [] }]);
      const response = await handleUsageRpc(
        {
          method: "usage.getSessionUsageProfile",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-08T00:00:00.000Z",
          tzOffset: 9999,
        },
        db,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        result: {
          summary: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
          },
          slots: [],
        },
      });
      const slotsSql = db.prepare.mock.calls.at(-1)?.[0] as string;
      expect(slotsSql).not.toContain("minutes");
    });

    it("returns 400 when required params are missing", async () => {
      const response = await handleUsageRpc(
        {
          method: "usage.getSessionUsageProfile",
          userId: "",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-08T00:00:00.000Z",
        },
        db,
      );
      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Unknown method
  // -------------------------------------------------------------------------

  describe("unknown method", () => {
    it("should return 400 for unknown method", async () => {
      const request = { method: "usage.unknown" } as unknown as GetUsageRequest;
      const response = await handleUsageRpc(request, db);

      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: string };
      expect(body.error).toContain("Unknown usage method");
    });
  });
});
