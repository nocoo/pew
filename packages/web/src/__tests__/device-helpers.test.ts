import { describe, it, expect } from "bun:test";
import type { AccountingRecord, ByDeviceResponse, DeviceCostDetail } from "@pew/core";
import { accountingFixture } from "../../../core/src/__test-helpers__/accounting";
import {
  shortDeviceId,
  deviceLabel,
  buildDeviceLabelMap,
  toDeviceTrendPoints,
  toDeviceSharePoints,
  toDeviceAgentBreakdown,
  toDeviceModelBreakdown,
  toDeviceDisplayData,
  parseRecentActivityTimestamp,
  sortRecentActivityRecords,
  formatRecentActivityRelativeTime,
} from "@/lib/device-helpers";

describe("recent device activity", () => {
  it("uses epoch milliseconds for ISO timestamps with offsets and sorts newest first", () => {
    const records = [
      { model: "older", hour_start: "2026-09-15T12:30:00+08:00", total_tokens: 100 },
      { model: "newer", hour_start: "2026-09-15T13:30:00.000Z", total_tokens: 200 },
      { model: "middle", hour_start: "2026-09-15T05:00:00Z", total_tokens: 150 },
    ];

    expect(sortRecentActivityRecords(records).map((record) => record.model)).toEqual([
      "newer",
      "middle",
      "older",
    ]);
  });

  it("formats relative time from an exact ISO timestamp instead of a UTC midnight bucket", () => {
    const now = Date.parse("2026-09-15T12:30:00Z");

    expect(formatRecentActivityRelativeTime("2026-09-15T20:15:00+08:00", now)).toBe("15m ago");
    expect(formatRecentActivityRelativeTime("2026-09-15T11:30:00Z", now)).toBe("1h ago");
  });

  it("does not interpret a bare day value as an exact UTC timestamp", () => {
    const bareDay = parseRecentActivityTimestamp("2026-09-15");

    expect(bareDay).toBe(new Date(2026, 8, 15, 12).getTime());
  });
});

describe("device accounting display", () => {
  it.each([null, 70])(
    "counts Hermes reasoning once and preserves the cache partition (read=%s)",
    (read) => {
      const record = accountingFixture() as AccountingRecord;
      const basis = {
        input_tokens: 10,
        cached_input_tokens: 90,
        output_tokens: 30,
        reasoning_output_tokens: 5,
        total_tokens: 135,
      };
      const group = {
        ...record.groups[0]!,
        basis,
        counts: {
          input_total_tokens: 100,
          cache_read_input_tokens: read,
          cache_write_input_tokens: read === null ? null : 20,
          cache_write_5m_input_tokens: null,
          cache_write_1h_input_tokens: null,
          output_total_tokens: 30,
          reasoning_output_tokens: 5,
        },
      };
      const detail: DeviceCostDetail = {
        ...basis,
        device_id: "test-device",
        source: "hermes",
        model: record.model,
        accounting: [{ status: "matched", basis, groups: [group] }],
      };
      const data: ByDeviceResponse = {
        devices: [
          {
            ...detail,
            alias: null,
            first_seen: record.hour_start,
            last_seen: record.hour_start,
            estimated_cost: 1,
            sources: ["hermes"],
            models: [record.model],
          },
        ],
        timeline: [{ ...detail, date: "2026-09-01" }],
        deviceDetails: [detail],
      };
      const display = toDeviceDisplayData(data);
      const expected = {
        input_tokens: read === null ? 10 : 30,
        cached_input_tokens: read ?? 90,
        output_tokens: 25,
        reasoning_output_tokens: 5,
        total_tokens: 130,
      };
      expect(display.devices[0]).toMatchObject(expected);
      expect(display.timeline[0]).toMatchObject(expected);
      expect(display.devices[0]).not.toHaveProperty("accounting");
      expect(toDeviceDisplayData(display)).toEqual(display);
      expect(toDeviceTrendPoints(display.timeline)[0]?.["test-device"]).toBe(130);
      const doubled = Object.fromEntries(
        Object.entries(expected).map(([key, value]) => [key, value * 2]),
      );
      expect(toDeviceAgentBreakdown([detail, detail])[0]).toMatchObject(doubled);
      expect(toDeviceModelBreakdown([detail, detail])[0]).toMatchObject(doubled);
      // Billing and reconciliation still receive the unmodified legacy basis.
      expect(display.deviceDetails[0]).toBe(detail);
      expect(data.devices[0]?.total_tokens).toBe(135);
      expect(data.timeline[0]?.total_tokens).toBe(135);
    },
  );

  it("projects precomputed display counters and strips display from devices and timeline", () => {
    const projected = {
      input_tokens: 30,
      cached_input_tokens: 70,
      output_tokens: 25,
      reasoning_output_tokens: 5,
      total_tokens: 130,
    };
    const data: ByDeviceResponse = {
      devices: [
        {
          device_id: "d1",
          alias: null,
          first_seen: "2026-09-01T00:00:00Z",
          last_seen: "2026-09-01T01:00:00Z",
          input_tokens: 10,
          cached_input_tokens: 90,
          output_tokens: 30,
          reasoning_output_tokens: 5,
          total_tokens: 135,
          display: projected,
          estimated_cost: 1,
          sources: ["hermes"],
          models: ["m"],
        },
      ],
      timeline: [
        {
          date: "2026-09-01",
          device_id: "d1",
          input_tokens: 10,
          cached_input_tokens: 90,
          output_tokens: 30,
          reasoning_output_tokens: 5,
          total_tokens: 135,
          display: projected,
        },
      ],
      deviceDetails: [],
    };
    const out = toDeviceDisplayData(data);
    expect(out.devices[0]).toMatchObject(projected);
    expect(out.devices[0]).not.toHaveProperty("display");
    expect(out.timeline[0]).toMatchObject(projected);
    expect(out.timeline[0]).not.toHaveProperty("display");
  });
});

// ---------------------------------------------------------------------------
// shortDeviceId
// ---------------------------------------------------------------------------

describe("shortDeviceId", () => {
  it("should return first 8 chars of a UUID", () => {
    expect(shortDeviceId("a3f8c2d1-1234-5678-9abc-def012345678")).toBe("a3f8c2d1");
  });

  it("should return 'default' unchanged", () => {
    expect(shortDeviceId("default")).toBe("default");
  });

  it("should return empty string for empty input", () => {
    expect(shortDeviceId("")).toBe("");
  });

  it("should return short strings unchanged", () => {
    expect(shortDeviceId("abc")).toBe("abc");
  });
});

// ---------------------------------------------------------------------------
// deviceLabel
// ---------------------------------------------------------------------------

describe("deviceLabel", () => {
  it("should return alias when set", () => {
    expect(deviceLabel({ alias: "MacBook", device_id: "a3f8c2d1-1234-5678-9abc" })).toBe("MacBook");
  });

  it("should return short UUID when alias is null", () => {
    expect(
      deviceLabel({
        alias: null,
        device_id: "a3f8c2d1-1234-5678-9abc-def012345678",
      }),
    ).toBe("a3f8c2d1");
  });

  it("should return 'Legacy Device' for default device without alias", () => {
    expect(deviceLabel({ alias: null, device_id: "default" })).toBe("Legacy Device");
  });

  it("should return alias even for default device when alias is set", () => {
    expect(deviceLabel({ alias: "Old Machine", device_id: "default" })).toBe("Old Machine");
  });
});

// ---------------------------------------------------------------------------
// buildDeviceLabelMap
// ---------------------------------------------------------------------------

describe("buildDeviceLabelMap", () => {
  it("should build a map from device array", () => {
    const devices = [
      { device_id: "aaaa1111-2222-3333-4444-555566667777", alias: "MacBook" },
      { device_id: "bbbb2222-3333-4444-5555-666677778888", alias: null },
      { device_id: "default", alias: null },
    ];

    const map = buildDeviceLabelMap(devices);

    expect(map.get("aaaa1111-2222-3333-4444-555566667777")).toBe("MacBook");
    expect(map.get("bbbb2222-3333-4444-5555-666677778888")).toBe("bbbb2222");
    expect(map.get("default")).toBe("Legacy Device");
  });

  it("should return empty map for empty array", () => {
    const map = buildDeviceLabelMap([]);
    expect(map.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// toDeviceTrendPoints
// ---------------------------------------------------------------------------

describe("toDeviceTrendPoints", () => {
  it("should pivot timeline into date-keyed objects with device_id keys", () => {
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 1000,
        input_tokens: 600,
        output_tokens: 300,
        cached_input_tokens: 100,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-01",
        device_id: "dev-b",
        total_tokens: 500,
        input_tokens: 300,
        output_tokens: 150,
        cached_input_tokens: 50,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-02",
        device_id: "dev-a",
        total_tokens: 2000,
        input_tokens: 1200,
        output_tokens: 600,
        cached_input_tokens: 200,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceTrendPoints(timeline);

    expect(result).toHaveLength(2);
    expect(result[0]!.date).toBe("2026-03-01");
    expect(result[0]!["dev-a"]).toBe(1000);
    expect(result[0]!["dev-b"]).toBe(500);
    expect(result[1]!.date).toBe("2026-03-02");
    expect(result[1]!["dev-a"]).toBe(2000);
    // dev-b missing on 2026-03-02 should be zero-filled, not undefined
    expect(result[1]!["dev-b"]).toBe(0);
  });

  it("should zero-fill all devices on every date", () => {
    // dev-a active on day 1 only, dev-b active on day 2 only
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 1000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-02",
        device_id: "dev-b",
        total_tokens: 2000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceTrendPoints(timeline);

    expect(result).toHaveLength(2);
    // Day 1: dev-a=1000, dev-b=0
    expect(result[0]!["dev-a"]).toBe(1000);
    expect(result[0]!["dev-b"]).toBe(0);
    // Day 2: dev-a=0, dev-b=2000
    expect(result[1]!["dev-a"]).toBe(0);
    expect(result[1]!["dev-b"]).toBe(2000);
  });

  it("should return empty array for empty timeline", () => {
    expect(toDeviceTrendPoints([])).toEqual([]);
  });

  it("should use device_id as key, not display label", () => {
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "default",
        total_tokens: 100,
        input_tokens: 60,
        output_tokens: 30,
        cached_input_tokens: 10,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceTrendPoints(timeline);

    expect(result[0]!.default).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// toDeviceSharePoints
// ---------------------------------------------------------------------------

describe("toDeviceSharePoints", () => {
  it("should convert to percentage-based points summing to 100", () => {
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 750,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-01",
        device_id: "dev-b",
        total_tokens: 250,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);

    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-01");
    expect(result[0]!["dev-a"]).toBe(75);
    expect(result[0]!["dev-b"]).toBe(25);
  });

  it("should handle single device as 100%", () => {
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 500,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);

    expect(result[0]!["dev-a"]).toBe(100);
  });

  it("should return empty array for empty timeline", () => {
    expect(toDeviceSharePoints([])).toEqual([]);
  });

  it("should handle zero total tokens gracefully", () => {
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);

    expect(result).toHaveLength(1);
    // When total is 0, percentage should be 0 (not NaN/Infinity)
    expect(result[0]!["dev-a"]).toBe(0);
  });

  it("should zero-fill missing devices to 0% on each date", () => {
    // dev-a active on day 1 only, dev-b active on day 2 only
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 1000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-02",
        device_id: "dev-b",
        total_tokens: 2000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);

    expect(result).toHaveLength(2);
    // Day 1: dev-a=100%, dev-b=0%
    expect(result[0]!["dev-a"]).toBe(100);
    expect(result[0]!["dev-b"]).toBe(0);
    // Day 2: dev-a=0%, dev-b=100%
    expect(result[1]!["dev-a"]).toBe(0);
    expect(result[1]!["dev-b"]).toBe(100);
  });

  it("should guarantee percentages sum to exactly 100 (thirds case)", () => {
    // 3 devices with equal tokens — naive Math.round gives 33+33+33=99
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 1000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-01",
        device_id: "dev-b",
        total_tokens: 1000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-01",
        device_id: "dev-c",
        total_tokens: 1000,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);
    const values = Object.entries(result[0]!)
      .filter(([k]) => k !== "date")
      .map(([, v]) => v as number);

    // Sum must be exactly 100
    expect(values.reduce((a, b) => a + b, 0)).toBe(100);
    // Each should be 33 or 34 (largest-remainder assigns the extra 1)
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(33);
      expect(v).toBeLessThanOrEqual(34);
    }
  });

  it("should guarantee percentages sum to exactly 100 (many devices)", () => {
    // 7 devices with equal tokens — 100/7 ≈ 14.28 each
    const timeline = Array.from({ length: 7 }, (_, i) => ({
      date: "2026-03-01",
      device_id: `dev-${i}`,
      total_tokens: 100,
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      reasoning_output_tokens: 0,
    }));

    const result = toDeviceSharePoints(timeline);
    const values = Object.entries(result[0]!)
      .filter(([k]) => k !== "date")
      .map(([, v]) => v as number);

    expect(values.reduce((a, b) => a + b, 0)).toBe(100);
    // Each should be 14 or 15
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(14);
      expect(v).toBeLessThanOrEqual(15);
    }
  });

  it("should guarantee percentages sum to exactly 100 (uneven split)", () => {
    // Tokens: 1, 1, 1, 1, 1, 1, 1 = 7 total → each ~14.28%
    // But also test a more realistic uneven case
    const timeline = [
      {
        date: "2026-03-01",
        device_id: "dev-a",
        total_tokens: 501,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
      {
        date: "2026-03-01",
        device_id: "dev-b",
        total_tokens: 499,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
      },
    ];

    const result = toDeviceSharePoints(timeline);
    const values = Object.entries(result[0]!)
      .filter(([k]) => k !== "date")
      .map(([, v]) => v as number);

    expect(values.reduce((a, b) => a + b, 0)).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// toDeviceAgentBreakdown
// ---------------------------------------------------------------------------

const makeDetail = (
  overrides: Partial<{
    source: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    reasoning_output_tokens: number;
    total_tokens: number;
    device_id: string;
    date: string;
  }> = {},
) => ({
  source: "claude",
  model: "sonnet",
  input_tokens: 100,
  output_tokens: 50,
  cached_input_tokens: 10,
  reasoning_output_tokens: 0,
  total_tokens: 160,
  device_id: "dev-1",
  date: "2026-04-01",
  ...overrides,
});

describe("toDeviceAgentBreakdown", () => {
  it("should return empty array for empty input", () => {
    expect(toDeviceAgentBreakdown([])).toEqual([]);
  });

  it("should return single result for single item", () => {
    const result = toDeviceAgentBreakdown([makeDetail()]);
    expect(result).toHaveLength(1);
    expect(result[0]!.source).toBe("claude");
    expect(result[0]!.total_tokens).toBe(160);
  });

  it("should aggregate items with same source", () => {
    const result = toDeviceAgentBreakdown([
      makeDetail({
        source: "claude",
        input_tokens: 100,
        output_tokens: 50,
        cached_input_tokens: 10,
        total_tokens: 160,
      }),
      makeDetail({
        source: "claude",
        input_tokens: 200,
        output_tokens: 100,
        cached_input_tokens: 20,
        total_tokens: 320,
      }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.input_tokens).toBe(300);
    expect(result[0]!.output_tokens).toBe(150);
    expect(result[0]!.cached_input_tokens).toBe(30);
    expect(result[0]!.total_tokens).toBe(480);
  });

  it("should sort descending by total_tokens", () => {
    const result = toDeviceAgentBreakdown([
      makeDetail({ source: "small-agent", total_tokens: 100 }),
      makeDetail({ source: "big-agent", total_tokens: 9000 }),
      makeDetail({ source: "mid-agent", total_tokens: 500 }),
    ]);
    expect(result.map((r) => r.source)).toEqual(["big-agent", "mid-agent", "small-agent"]);
  });

  it("accumulates reasoning_output_tokens", () => {
    const result = toDeviceAgentBreakdown([
      makeDetail({ source: "grok", reasoning_output_tokens: 50, total_tokens: 210 }),
      makeDetail({ source: "grok", reasoning_output_tokens: 25, total_tokens: 185 }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.reasoning_output_tokens).toBe(75);
    expect(result[0]!.total_tokens).toBe(395);
  });
});

// ---------------------------------------------------------------------------
// toDeviceModelBreakdown
// ---------------------------------------------------------------------------

describe("toDeviceModelBreakdown", () => {
  it("should return empty array for empty input", () => {
    expect(toDeviceModelBreakdown([])).toEqual([]);
  });

  it("should return single result for single item", () => {
    const result = toDeviceModelBreakdown([makeDetail()]);
    expect(result).toHaveLength(1);
    expect(result[0]!.model).toBe("sonnet");
    expect(result[0]!.total_tokens).toBe(160);
  });

  it("should aggregate items with same model", () => {
    const result = toDeviceModelBreakdown([
      makeDetail({
        model: "sonnet",
        input_tokens: 100,
        output_tokens: 50,
        cached_input_tokens: 10,
        total_tokens: 160,
      }),
      makeDetail({
        model: "sonnet",
        input_tokens: 200,
        output_tokens: 100,
        cached_input_tokens: 20,
        total_tokens: 320,
      }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.input_tokens).toBe(300);
    expect(result[0]!.total_tokens).toBe(480);
  });

  it("should sort descending by total_tokens", () => {
    const result = toDeviceModelBreakdown([
      makeDetail({ model: "haiku", total_tokens: 100 }),
      makeDetail({ model: "opus", total_tokens: 9000 }),
      makeDetail({ model: "sonnet", total_tokens: 500 }),
    ]);
    expect(result.map((r) => r.model)).toEqual(["opus", "sonnet", "haiku"]);
  });

  it("should limit to top 10 models", () => {
    const details = Array.from({ length: 15 }, (_, i) =>
      makeDetail({ model: `model-${String(i).padStart(2, "0")}`, total_tokens: (15 - i) * 100 }),
    );
    const result = toDeviceModelBreakdown(details);
    expect(result).toHaveLength(10);
    expect(result[0]!.model).toBe("model-00");
    expect(result[9]!.model).toBe("model-09");
  });
});
