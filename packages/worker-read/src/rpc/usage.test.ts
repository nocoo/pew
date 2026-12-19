import { describe, it, expect, vi, beforeEach } from "bun:test";
import {
  handleUsageRpc,
  USAGE_SCAN_PAGE_SIZE,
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
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const allImpl = vi.fn().mockResolvedValue({ results: [] });
  const batchImpl = vi.fn().mockResolvedValue([]);

  const db = {
    calls,
    all: allImpl,
    batch: batchImpl,
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn((...params: unknown[]) => {
        calls.push({ sql, params });
        return {
          all: () => allImpl(sql, params),
        };
      }),
    })),
  };

  return db as unknown as D1Database & {
    calls: Array<{ sql: string; params: unknown[] }>;
    all: ReturnType<typeof vi.fn>;
    batch: ReturnType<typeof vi.fn>;
    prepare: ReturnType<typeof vi.fn>;
  };
}

function rawRow(overrides: Record<string, unknown> = {}) {
  return {
    cursor_id: 1,
    device_id: "d1",
    source: "claude-code",
    model: "claude-sonnet-4",
    hour_start: "2026-04-01T10:00:00.000Z",
    input_tokens: 1000,
    cached_input_tokens: 100,
    output_tokens: 500,
    reasoning_output_tokens: 0,
    total_tokens: 1600,
    evidence_tokens: 0,
    approximate_tokens: 0,
    acc_status: null,
    acc_groups: null,
    acc_input: null,
    acc_cached: null,
    acc_output: null,
    acc_reasoning: null,
    acc_total: null,
    ...overrides,
  };
}

const SAMPLE_GROUP = {
  origin: "codex-session",
  model: "claude-sonnet-4",
  provider: "anthropic",
  route: "direct",
  service_tier: null,
  quality: "exact",
  context_tokens_min: 1000,
  context_tokens_max: 1000,
  request_count: 1,
  basis: {
    input_tokens: 1000,
    cached_input_tokens: 100,
    output_tokens: 500,
    reasoning_output_tokens: 0,
    total_tokens: 1600,
  },
  counts: null,
  diagnostics: [],
  reported_costs: [
    {
      source: "provider",
      status: "exact",
      currency: "USD",
      scale: 6,
      kind: "total",
      units: "4200",
    },
  ],
};

describe("usage RPC handlers", () => {
  let db: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    db = createMockDb();
  });

  // -------------------------------------------------------------------------
  // usage.get
  // -------------------------------------------------------------------------

  describe("usage.get", () => {
    it("should return aggregated usage records across usage_records and usage_evidence", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          return { results: [rawRow()] };
        }
        return {
          results: [
            rawRow({
              cursor_id: 2,
              input_tokens: 200,
              cached_input_tokens: 0,
              output_tokens: 50,
              total_tokens: 250,
              evidence_tokens: 250,
              approximate_tokens: 250,
            }),
          ],
        };
      });

      const request: GetUsageRequest = {
        method: "usage.get",
        userId: "u1",
        fromDate: "2026-04-01T00:00:00.000Z",
        toDate: "2026-04-02T00:00:00.000Z",
      };
      const response = await handleUsageRpc(request, db);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({
        result: [
          {
            source: "claude-code",
            model: "claude-sonnet-4",
            hour_start: "2026-04-01T10:00:00.000Z",
            input_tokens: 1200,
            cached_input_tokens: 100,
            output_tokens: 550,
            reasoning_output_tokens: 0,
            total_tokens: 1850,
            evidence_tokens: 250,
            approximate_tokens: 250,
          },
        ],
      });
    });

    it("supports day granularity with UTC and non-zero tzOffset (including space-separated timestamps)", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          return {
            results: [
              rawRow({ hour_start: "2026-04-01T16:30:00.000Z", model: "m-b" }),
              rawRow({ cursor_id: 2, hour_start: "2026-04-01 15:00:00", model: "m-a" }),
            ],
          };
        }
        return { results: [] };
      });

      const utcRes = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          granularity: "day",
        },
        db,
      );
      expect(utcRes.status).toBe(200);
      expect(
        ((await utcRes.json()) as { result: Array<{ hour_start: string }> }).result.map(
          (r) => r.hour_start,
        ),
      ).toEqual(["2026-04-01", "2026-04-01"]);

      const tzRes = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          granularity: "day",
          tzOffset: -480, // UTC+8: 16:30Z -> 2026-04-02, 15:00Z -> 2026-04-01
        },
        db,
      );
      expect(tzRes.status).toBe(200);
      expect(
        (
          (await tzRes.json()) as { result: Array<{ hour_start: string; model: string }> }
        ).result.map((r) => `${r.hour_start}:${r.model}`),
      ).toEqual(["2026-04-01:m-a", "2026-04-02:m-b"]);
    });

    it("pushes source and deviceId filters directly into table WHERE clauses", async () => {
      db.all.mockResolvedValue({ results: [] });
      await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          source: "claude-code",
          deviceId: "dev-1",
        },
        db,
      );
      expect(db.calls).toHaveLength(2);
      for (const call of db.calls) {
        expect(call.sql).toContain(".source = ?");
        expect(call.sql).toContain(".device_id = ?");
        expect(call.params).toContain("claude-code");
        expect(call.params).toContain("dev-1");
      }
    });

    it("handles matched and pending accounting annotations, includeReportedCosts, and rejects corrupt annotations", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          return {
            results: [
              rawRow({
                cursor_id: 1,
                acc_status: "matched",
                acc_groups: JSON.stringify([SAMPLE_GROUP]),
              }),
              rawRow({
                cursor_id: 2,
                acc_status: "pending",
                acc_input: 500,
                acc_cached: 0,
                acc_output: 100,
                acc_reasoning: 0,
                acc_total: 600,
              }),
            ],
          };
        }
        return { results: [] };
      });

      const privateRes = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          includeReportedCosts: true,
        },
        db,
      );
      const privateBody = (await privateRes.json()) as {
        result: Array<{
          accounting?: Array<{ status: string; groups: Array<{ reported_costs: unknown[] }> }>;
        }>;
      };
      expect(privateBody.result[0]?.accounting).toHaveLength(2);
      expect(privateBody.result[0]?.accounting?.[0]?.groups[0]?.reported_costs).toHaveLength(1);

      const publicRes = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
        },
        db,
      );
      const publicBody = (await publicRes.json()) as {
        result: Array<{ accounting?: Array<{ groups: Array<{ reported_costs: unknown[] }> }> }>;
      };
      expect(publicBody.result[0]?.accounting?.[0]?.groups[0]?.reported_costs).toEqual([]);

      db.all.mockResolvedValue({
        results: [rawRow({ acc_status: "matched", acc_groups: "{}" })],
      });
      await expect(
        handleUsageRpc(
          {
            method: "usage.get",
            userId: "u1",
            fromDate: "2026-04-01T00:00:00.000Z",
            toDate: "2026-04-02T00:00:00.000Z",
          },
          db,
        ),
      ).rejects.toThrow("Invalid accounting annotation");
    });

    it("keyset-paginates when a table page reaches USAGE_SCAN_PAGE_SIZE", async () => {
      let recordPage = 0;
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          recordPage++;
          if (recordPage === 1) {
            return {
              results: Array.from({ length: USAGE_SCAN_PAGE_SIZE }, (_, i) =>
                rawRow({
                  cursor_id: i + 1,
                  input_tokens: 1,
                  cached_input_tokens: 0,
                  output_tokens: 0,
                  total_tokens: 1,
                }),
              ),
            };
          }
          return {
            results: [
              rawRow({
                cursor_id: USAGE_SCAN_PAGE_SIZE + 1,
                input_tokens: 5,
                cached_input_tokens: 0,
                output_tokens: 0,
                total_tokens: 5,
              }),
            ],
          };
        }
        return { results: [] };
      });

      const res = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
        },
        db,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: Array<{ total_tokens: number }> };
      expect(body.result[0]?.total_tokens).toBe(USAGE_SCAN_PAGE_SIZE + 5);
      // 2 pages for usage_records + 1 page for usage_evidence
      expect(db.calls).toHaveLength(3);
      expect(db.calls[2]?.sql).toContain("(r.hour_start, r.rowid) > (?, ?)");
      expect(db.calls[2]?.params.slice(1, 3)).toEqual([
        "2026-04-01T10:00:00.000Z",
        USAGE_SCAN_PAGE_SIZE,
      ]);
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
    it("scans usage tables once to build summary, costDetails, and timeline", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM device_aliases")) {
          return { results: [{ device_id: "d1", alias: "MacBook Pro" }] };
        }
        if (sql.includes("FROM usage_records")) {
          return {
            results: [
              rawRow({
                cursor_id: 1,
                device_id: "d2",
                source: "codex",
                model: "gpt-4o",
                hour_start: "2026-04-01T12:00:00.000Z",
                input_tokens: 1200,
                cached_input_tokens: 0,
                output_tokens: 800,
                reasoning_output_tokens: 0,
                total_tokens: 2000,
              }),
              rawRow({
                cursor_id: 2,
                device_id: "d1",
                source: "claude-code",
                model: "claude-sonnet-4",
                hour_start: "2026-04-01T18:00:00.000Z",
                input_tokens: 3000,
                cached_input_tokens: 500,
                output_tokens: 2000,
                reasoning_output_tokens: 25,
                total_tokens: 5525,
                acc_status: "matched",
                acc_groups: JSON.stringify([SAMPLE_GROUP]),
              }),
              rawRow({
                cursor_id: 3,
                device_id: "d1",
                source: "claude-code",
                model: "claude-sonnet-4",
                hour_start: "2026-04-01T10:00:00.000Z",
                input_tokens: 3000,
                cached_input_tokens: 500,
                output_tokens: 2000,
                reasoning_output_tokens: 25,
                total_tokens: 5525,
                acc_status: "matched",
                acc_groups: JSON.stringify([SAMPLE_GROUP]),
              }),
              rawRow({
                cursor_id: 4,
                device_id: "d1",
                source: "codex",
                model: "gpt-4o",
                hour_start: "2026-04-02T01:00:00.000Z",
                input_tokens: 2000,
                cached_input_tokens: 200,
                output_tokens: 1000,
                reasoning_output_tokens: 0,
                total_tokens: 3200,
              }),
            ],
          };
        }
        return { results: [] };
      });

      const response = await handleUsageRpc(
        {
          method: "usage.getDeviceUsageBundle",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-03T00:00:00.000Z",
        },
        db,
      );
      const body = (await response.json()) as {
        result: {
          summary: Array<{
            device_id: string;
            alias: string | null;
            first_seen: string;
            last_seen: string;
            sources: string;
            models: string;
          }>;
          costDetails: Array<{
            device_id: string;
            source: string;
            reasoning_output_tokens: number;
            accounting?: Array<{ groups: Array<{ reported_costs: unknown[] }> }>;
          }>;
          timeline: Array<{ date: string; device_id: string; total_tokens: number }>;
        };
      };

      expect(response.status).toBe(200);
      // Exactly 1 aliases query + 1 usage_records scan + 1 usage_evidence scan (not 3x scans)
      expect(db.calls).toHaveLength(3);
      expect(body.result.summary.map((r) => r.device_id)).toEqual(["d1", "d2"]);
      expect(body.result.summary[0]).toMatchObject({
        device_id: "d1",
        alias: "MacBook Pro",
        first_seen: "2026-04-01T10:00:00.000Z",
        last_seen: "2026-04-02T01:00:00.000Z",
        sources: "claude-code,codex",
        models: "claude-sonnet-4,gpt-4o",
      });
      const d1ClaudeCost = body.result.costDetails.find(
        (c) => c.device_id === "d1" && c.source === "claude-code",
      );
      expect(d1ClaudeCost?.reasoning_output_tokens).toBe(50);
      // Private reported_costs stripped on device bundle
      expect(d1ClaudeCost?.accounting?.[0]?.groups[0]?.reported_costs).toEqual([]);
      expect(body.result.timeline.map((r) => `${r.date}:${r.device_id}`)).toEqual([
        "2026-04-01:d1",
        "2026-04-01:d2",
        "2026-04-02:d1",
      ]);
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

    it("applies non-zero tzOffset, clamps invalid tzOffset, and supports half-hour granularity", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          return {
            results: [rawRow({ hour_start: "2026-04-01T18:00:00.000Z" })],
          };
        }
        return { results: [] };
      });

      const tzRes = await handleUsageRpc(
        {
          method: "usage.getDeviceUsageBundle",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          tzOffset: -480,
        },
        db,
      );
      expect(
        ((await tzRes.json()) as { result: { timeline: Array<{ date: string }> } }).result
          .timeline[0]?.date,
      ).toBe("2026-04-02");

      for (const tzOffset of [Number.NaN, 9999]) {
        const clamped = await handleUsageRpc(
          {
            method: "usage.getDeviceUsageBundle",
            userId: "u1",
            fromDate: "2026-04-01T00:00:00.000Z",
            toDate: "2026-04-02T00:00:00.000Z",
            tzOffset,
          },
          db,
        );
        expect(
          ((await clamped.json()) as { result: { timeline: Array<{ date: string }> } }).result
            .timeline[0]?.date,
        ).toBe("2026-04-01");
      }

      const halfHour = await handleUsageRpc(
        {
          method: "usage.getDeviceUsageBundle",
          userId: "u1",
          fromDate: "2026-04-01T00:00:00.000Z",
          toDate: "2026-04-02T00:00:00.000Z",
          granularity: "half-hour",
        },
        db,
      );
      expect(
        ((await halfHour.json()) as { result: { timeline: Array<{ date: string }> } }).result
          .timeline[0]?.date,
      ).toBe("2026-04-01T18:00:00.000Z");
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
      const lastCall = db.calls.at(-1);
      expect(lastCall?.sql).toContain("480 minutes");
      expect(lastCall?.sql).toContain("source = ?");
      expect(lastCall?.sql).toContain("device_id = ?");
      expect(lastCall?.params).toEqual([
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
        expect(db.calls.at(-1)?.sql).not.toContain("minutes");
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
    it("omits per-row accounting and projects display counters when includeAccounting is false", async () => {
      db.all.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM usage_records")) {
          return {
            results: [
              rawRow({
                hour_start: "2026-04-01T00:00:00.000Z",
                input_tokens: 100,
                cached_input_tokens: 0,
                output_tokens: 50,
                reasoning_output_tokens: 0,
                total_tokens: 150,
                acc_status: "pending",
                acc_input: 100,
                acc_cached: 0,
                acc_output: 50,
                acc_reasoning: 0,
                acc_total: 150,
              }),
            ],
          };
        }
        return { results: [] };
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
