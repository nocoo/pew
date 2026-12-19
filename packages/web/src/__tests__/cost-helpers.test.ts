import { describe, it, expect } from "bun:test";
import {
  computeTotalCost,
  toDailyCostPoints,
  computeCacheSavings,
  forecastMonthlyCost,
  computeCostPerToken,
  toDailyCacheRates,
  computeReasoningRatio,
} from "@/lib/cost-helpers";
import type { DailyCostPoint } from "@/lib/cost-helpers";
import type { ModelAggregate, UsageRow, UsageSummary } from "@/hooks/use-usage-data";
import { getDefaultPricingMap } from "@/lib/pricing";
import type { PricingMap } from "@/lib/pricing";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePricingMap(overrides?: Partial<PricingMap>): PricingMap {
  return { ...getDefaultPricingMap(), ...overrides };
}

function makeAggregate(partial: Partial<ModelAggregate> = {}): ModelAggregate {
  return {
    model: "claude-sonnet-4-20250514",
    source: "claude-code",
    input: 1_000_000,
    output: 500_000,
    cached: 200_000,
    reasoning: 0,
    total: 1_500_000,
    ...partial,
  };
}

function makeRow(partial: Partial<UsageRow> = {}): UsageRow {
  return {
    source: "claude-code",
    model: "claude-sonnet-4-20250514",
    hour_start: "2026-03-10",
    input_tokens: 100_000,
    cached_input_tokens: 20_000,
    output_tokens: 50_000,
    reasoning_output_tokens: 0,
    total_tokens: 150_000,
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("computeTotalCost", () => {
  it("returns 0 for empty model list", () => {
    expect(computeTotalCost([], makePricingMap())).toBe(0);
  });

  it("computes cost for a single model using exact pricing match", () => {
    // claude-sonnet-4-20250514: input=$3/M, output=$15/M, cached=$0.3/M
    // input and cached are disjoint — charge both in full
    // inputCost  = 1_000_000 / 1M * 3   = 3.0
    // outputCost = 500_000 / 1M * 15     = 7.5
    // cachedCost = 200_000 / 1M * 0.3    = 0.06
    // total = 10.56
    const models = [makeAggregate()];
    const cost = computeTotalCost(models, makePricingMap());
    expect(cost).toBeCloseTo(10.56, 2);
  });

  it("sums costs across multiple models", () => {
    const models = [
      makeAggregate({ model: "claude-sonnet-4-20250514", input: 1_000_000, output: 0, cached: 0 }),
      makeAggregate({ model: "claude-sonnet-4-20250514", input: 0, output: 1_000_000, cached: 0 }),
    ];
    // First:  input 1M * $3/M = $3
    // Second: output 1M * $15/M = $15
    const cost = computeTotalCost(models, makePricingMap());
    expect(cost).toBeCloseTo(18, 2);
  });

  it("uses fallback pricing for unknown models", () => {
    // Fallback: input=$3, output=$15, cached=$0.3
    const models = [
      makeAggregate({
        model: "totally-unknown-model",
        source: "unknown-source",
        input: 1_000_000,
        output: 0,
        cached: 0,
      }),
    ];
    const cost = computeTotalCost(models, makePricingMap());
    expect(cost).toBeCloseTo(3, 2); // 1M input * $3/M
  });

  it("handles zero tokens gracefully", () => {
    const models = [makeAggregate({ input: 0, output: 0, cached: 0 })];
    expect(computeTotalCost(models, makePricingMap())).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// toDailyCostPoints
// ---------------------------------------------------------------------------

describe("toDailyCostPoints", () => {
  const pm = makePricingMap();

  it("returns empty array for empty rows", () => {
    expect(toDailyCostPoints([], pm)).toEqual([]);
  });

  it("computes cost for a single day with one row", () => {
    // claude-sonnet-4-20250514: input=$3/M, output=$15/M, cached=$0.3/M
    // input and cached are disjoint — charge both in full
    // inputCost  = 100_000 / 1M * 3   = 0.30
    // outputCost = 50_000 / 1M * 15    = 0.75
    // cachedCost = 20_000 / 1M * 0.3   = 0.006
    // totalCost = 1.056
    const rows = [makeRow()];
    const result = toDailyCostPoints(rows, pm);
    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-10");
    expect(result[0]!.totalCost).toBeCloseTo(1.056, 3);
    expect(result[0]!.inputCost).toBeCloseTo(0.3, 3);
    expect(result[0]!.outputCost).toBeCloseTo(0.75, 3);
    expect(result[0]!.cachedCost).toBeCloseTo(0.006, 3);
  });

  it("aggregates multiple rows on the same day", () => {
    const rows = [
      makeRow({
        hour_start: "2026-03-10",
        input_tokens: 100_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
      makeRow({
        hour_start: "2026-03-10",
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 100_000,
      }),
    ];
    const result = toDailyCostPoints(rows, pm);
    expect(result).toHaveLength(1);
    // First:  input 100k * $3/M = $0.30
    // Second: output 100k * $15/M = $1.50
    expect(result[0]!.inputCost).toBeCloseTo(0.3, 3);
    expect(result[0]!.outputCost).toBeCloseTo(1.5, 3);
    expect(result[0]!.totalCost).toBeCloseTo(1.8, 3);
  });

  it("handles multiple days sorted by date", () => {
    const rows = [
      makeRow({
        hour_start: "2026-03-12",
        input_tokens: 100_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
      makeRow({
        hour_start: "2026-03-10",
        input_tokens: 200_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
      makeRow({
        hour_start: "2026-03-11",
        input_tokens: 300_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
    ];
    const result = toDailyCostPoints(rows, pm);
    expect(result).toHaveLength(3);
    // Sorted ascending by date
    expect(result[0]!.date).toBe("2026-03-10");
    expect(result[1]!.date).toBe("2026-03-11");
    expect(result[2]!.date).toBe("2026-03-12");
    // 200k input * $3/M = $0.60
    expect(result[0]!.totalCost).toBeCloseTo(0.6, 3);
  });

  it("handles multiple models on the same day with different pricing", () => {
    const rows = [
      makeRow({
        hour_start: "2026-03-10",
        model: "claude-sonnet-4-20250514",
        input_tokens: 1_000_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
      makeRow({
        hour_start: "2026-03-10",
        model: "gemini-2.5-pro",
        source: "gemini-cli",
        input_tokens: 1_000_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
    ];
    const result = toDailyCostPoints(rows, pm);
    expect(result).toHaveLength(1);
    // Sonnet: 1M * $3/M = $3.00
    // Gemini: 1M * $1.25/M = $1.25
    expect(result[0]!.inputCost).toBeCloseTo(4.25, 2);
    expect(result[0]!.totalCost).toBeCloseTo(4.25, 2);
  });

  it("handles zero token rows without errors", () => {
    const rows = [
      makeRow({ input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, total_tokens: 0 }),
    ];
    const result = toDailyCostPoints(rows, pm);
    expect(result).toHaveLength(1);
    expect(result[0]!.totalCost).toBe(0);
  });

  it("shifts records across midnight with positive tzOffset (UTC-8)", () => {
    // 2026-03-11T03:00Z → 2026-03-10T19:00 PST → local date 2026-03-10
    const rows = [
      makeRow({
        hour_start: "2026-03-10T20:00:00Z",
        input_tokens: 100_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
      makeRow({
        hour_start: "2026-03-11T03:00:00Z",
        input_tokens: 200_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
    ];
    const result = toDailyCostPoints(rows, pm, 480); // UTC-8

    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-10");
    // 300k input * $3/M = $0.90
    expect(result[0]!.inputCost).toBeCloseTo(0.9, 3);
  });

  it("shifts records across midnight with negative tzOffset (UTC+9)", () => {
    // 2026-03-10T20:00Z → 2026-03-11T05:00 JST → local date 2026-03-11
    const rows = [
      makeRow({
        hour_start: "2026-03-10T20:00:00Z",
        input_tokens: 100_000,
        cached_input_tokens: 0,
        output_tokens: 0,
      }),
    ];
    const result = toDailyCostPoints(rows, pm, -540); // UTC+9

    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-11");
  });
});

// ---------------------------------------------------------------------------
// computeCacheSavings
// ---------------------------------------------------------------------------

describe("computeCacheSavings", () => {
  const pm = makePricingMap();

  it("keeps net savings unknown when legacy zero counters do not establish writes", () => {
    const models = [makeAggregate({ cached: 0 })];
    const result = computeCacheSavings(models, pm);
    expect(result.savedDollars).toBe(0);
    expect(result.actualCachedCost).toBe(0);
    expect(result.netSavings).toBeNull();
    expect(result.savingsPercent).toBeNull();
  });

  it("computes savings for partial cache hits", () => {
    // claude-sonnet-4-20250514: input=$3/M, cached=$0.3/M
    // cached=200_000 → hypothetical full cost = 200k / 1M * $3 = $0.60
    // actual cached cost = 200k / 1M * $0.3 = $0.06
    // net savings = $0.60 - $0.06 = $0.54
    // savingsPercent = 0.54 / 0.60 * 100 = 90%
    const models = [makeAggregate({ cached: 200_000 })];
    const result = computeCacheSavings(models, pm);
    expect(result.savedDollars).toBeCloseTo(0.6, 3);
    expect(result.actualCachedCost).toBeCloseTo(0.06, 3);
    expect(result.netSavings).toBeNull();
    expect(result.savingsPercent).toBeNull();
  });

  it("computes savings with full cache (all input cached)", () => {
    // 1M cached tokens at sonnet-4: full=$3.00, cached=$0.30, net=$2.70
    const models = [makeAggregate({ input: 1_000_000, cached: 1_000_000 })];
    const result = computeCacheSavings(models, pm);
    expect(result.savedDollars).toBeCloseTo(3.0, 2);
    expect(result.actualCachedCost).toBeCloseTo(0.3, 2);
    expect(result.netSavings).toBeNull();
    expect(result.savingsPercent).toBeNull();
  });

  it("sums savings across multiple models", () => {
    // sonnet-4: 200k cached → full=$0.60, cached=$0.06, net=$0.54
    // gemini-2.5-pro: 400k cached → full=400k/1M*$1.25=$0.50, cached=400k/1M*$0.31=$0.124, net=$0.376
    const models = [
      makeAggregate({ model: "claude-sonnet-4-20250514", cached: 200_000 }),
      makeAggregate({ model: "gemini-2.5-pro", source: "gemini-cli", cached: 400_000 }),
    ];
    const result = computeCacheSavings(models, pm);
    expect(result.savedDollars).toBeCloseTo(1.1, 2);
    expect(result.actualCachedCost).toBeCloseTo(0.184, 3);
    expect(result.netSavings).toBeNull();
  });

  it("falls back to input * 0.1 when pricing.cached is null/undefined", () => {
    // Use an unknown model + custom source defaults so we can control pricing.
    // The defaults from getDefaultPricingMap include a cached price; here we
    // override the fallback to remove cached, exercising the `?? input * 0.1` branch.
    const custom: PricingMap = {
      ...getDefaultPricingMap(),
      fallback: { input: 5, output: 10 },
    };
    // Force fallback by using a totally unknown model + source.
    const models = [
      makeAggregate({
        model: "totally-unknown-model-xyz",
        source: "unknown-source",
        input: 0,
        output: 0,
        cached: 1_000_000,
      }),
    ];
    const result = computeCacheSavings(models, custom);
    // savedDollars = 1M / 1M * $5 = $5; actualCachedCost = 1M / 1M * ($5 * 0.1) = $0.50
    expect(result.savedDollars).toBeCloseTo(5, 2);
    expect(result.actualCachedCost).toBeCloseTo(0.5, 2);
  });
});

// ---------------------------------------------------------------------------
// forecastMonthlyCost
// ---------------------------------------------------------------------------

function makeCostPoint(date: string, totalCost: number): DailyCostPoint {
  return {
    date,
    inputCost: totalCost * 0.6,
    outputCost: totalCost * 0.3,
    cachedCost: totalCost * 0.1,
    totalCost,
  };
}

describe("forecastMonthlyCost", () => {
  it("defaults now to the current Date when not provided", () => {
    // Empty data path triggers no math; we just want to exercise the
    // `now ?? new Date()` default-parameter branch.
    const result = forecastMonthlyCost([]);
    expect(result).toBeNull();
  });

  it("returns null for empty data", () => {
    const result = forecastMonthlyCost([], new Date("2026-03-15"));
    expect(result).toBeNull();
  });

  it("returns null when fewer than 3 days elapsed", () => {
    const points = [makeCostPoint("2026-03-01", 5), makeCostPoint("2026-03-02", 10)];
    const result = forecastMonthlyCost(points, new Date("2026-03-02"));
    expect(result).toBeNull();
  });

  it("projects mid-month cost correctly", () => {
    // 10 days in, $10/day average = $310 projected (31 days in March)
    const points = Array.from({ length: 10 }, (_, i) =>
      makeCostPoint(`2026-03-${String(i + 1).padStart(2, "0")}`, 10),
    );
    const result = forecastMonthlyCost(points, new Date("2026-03-10"));
    expect(result).not.toBeNull();
    expect(result!.currentMonthCost).toBeCloseTo(100, 1);
    expect(result!.daysElapsed).toBe(10);
    expect(result!.daysInMonth).toBe(31);
    expect(result!.dailyAverage).toBeCloseTo(10, 1);
    expect(result!.projectedMonthCost).toBeCloseTo(310, 1);
  });

  it("projects end-of-month correctly", () => {
    // All 31 days of March with $5/day = $155 total, projected $155
    const points = Array.from({ length: 31 }, (_, i) =>
      makeCostPoint(`2026-03-${String(i + 1).padStart(2, "0")}`, 5),
    );
    const result = forecastMonthlyCost(points, new Date("2026-03-31"));
    expect(result).not.toBeNull();
    expect(result!.currentMonthCost).toBeCloseTo(155, 1);
    expect(result!.projectedMonthCost).toBeCloseTo(155, 1);
  });

  it("handles February (28 days in non-leap year 2026)", () => {
    const points = Array.from({ length: 7 }, (_, i) =>
      makeCostPoint(`2026-02-${String(i + 1).padStart(2, "0")}`, 4),
    );
    const result = forecastMonthlyCost(points, new Date("2026-02-07"));
    expect(result).not.toBeNull();
    expect(result!.daysInMonth).toBe(28);
    expect(result!.projectedMonthCost).toBeCloseTo(112, 1); // 4 * 28
  });

  it("filters out data from other months", () => {
    // Points from Feb and March, "now" is March 5
    const points = [
      makeCostPoint("2026-02-28", 100), // should be ignored
      makeCostPoint("2026-03-01", 10),
      makeCostPoint("2026-03-02", 10),
      makeCostPoint("2026-03-03", 10),
      makeCostPoint("2026-03-04", 10),
      makeCostPoint("2026-03-05", 10),
    ];
    const result = forecastMonthlyCost(points, new Date("2026-03-05"));
    expect(result).not.toBeNull();
    expect(result!.currentMonthCost).toBeCloseTo(50, 1);
    expect(result!.daysElapsed).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// computeCostPerToken
// ---------------------------------------------------------------------------

describe("computeCostPerToken", () => {
  const pm = makePricingMap();

  it("returns empty array for empty model list", () => {
    expect(computeCostPerToken([], pm)).toEqual([]);
  });

  it("computes cost-per-1K for a single model", () => {
    // claude-sonnet-4-20250514: input=$3/M, output=$15/M, cached=$0.3/M
    // input 1M → $3; output 500k → $7.50; cached 200k → $0.06
    // totalCost = $10.56, totalTokens = 1_500_000, costPer1K = 10.56 / 1_500_000 * 1000 = 0.00704
    const models = [makeAggregate()];
    const result = computeCostPerToken(models, pm);
    expect(result).toHaveLength(1);
    expect(result[0]!.model).toBe("claude-sonnet-4-20250514");
    expect(result[0]!.source).toBe("claude-code");
    expect(result[0]!.totalCost).toBeCloseTo(10.56, 2);
    expect(result[0]!.totalTokens).toBe(1_500_000);
    expect(result[0]!.costPer1K).toBeCloseTo(0.00704, 4);
  });

  it("sorts by costPer1K descending (most expensive first)", () => {
    // sonnet-4 is more expensive per token than gemini-2.5-pro
    const models = [
      makeAggregate({
        model: "gemini-2.5-pro",
        source: "gemini-cli",
        input: 1_000_000,
        output: 0,
        cached: 0,
        total: 1_000_000,
      }),
      makeAggregate({
        model: "claude-sonnet-4-20250514",
        source: "claude-code",
        input: 1_000_000,
        output: 0,
        cached: 0,
        total: 1_000_000,
      }),
    ];
    const result = computeCostPerToken(models, pm);
    expect(result).toHaveLength(2);
    // sonnet-4: $3/M input → costPer1K = 3/1_000_000*1000 = 0.003
    // gemini: $1.25/M input → costPer1K = 1.25/1_000_000*1000 = 0.00125
    expect(result[0]!.model).toBe("claude-sonnet-4-20250514");
    expect(result[1]!.model).toBe("gemini-2.5-pro");
    expect(result[0]!.costPer1K).toBeGreaterThan(result[1]!.costPer1K);
  });

  it("filters out models with zero total tokens", () => {
    const models = [
      makeAggregate({ total: 0, input: 0, output: 0, cached: 0 }),
      makeAggregate({
        model: "gemini-2.5-pro",
        source: "gemini-cli",
        total: 1_000_000,
        input: 1_000_000,
        output: 0,
        cached: 0,
      }),
    ];
    const result = computeCostPerToken(models, pm);
    expect(result).toHaveLength(1);
    expect(result[0]!.model).toBe("gemini-2.5-pro");
  });
});

// ---------------------------------------------------------------------------
// toDailyCacheRates
// ---------------------------------------------------------------------------

describe("toDailyCacheRates", () => {
  it("returns empty array for empty rows", () => {
    expect(toDailyCacheRates([])).toEqual([]);
  });

  it("computes ~100% cache rate when nearly all input is cached", () => {
    // input_tokens stores uncached-only; cached_input_tokens is mutually exclusive.
    // hit rate = cached / (cached + input)
    const rows = [
      makeRow({ hour_start: "2026-03-10", input_tokens: 0, cached_input_tokens: 100_000 }),
    ];
    const result = toDailyCacheRates(rows);
    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-10");
    expect(result[0]!.cacheRate).toBeCloseTo(100, 1);
    expect(result[0]!.cachedTokens).toBe(100_000);
    expect(result[0]!.inputTokens).toBe(0);
  });

  it("keeps cache rate unknown for legacy zero counters", () => {
    const rows = [
      makeRow({ hour_start: "2026-03-10", input_tokens: 200_000, cached_input_tokens: 0 }),
    ];
    const result = toDailyCacheRates(rows);
    expect(result).toHaveLength(1);
    expect(result[0]!.cacheRate).toBeNull();
    expect(result[0]!.cachedTokens).toBe(0);
    expect(result[0]!.inputTokens).toBe(200_000);
  });

  it("aggregates mixed days and sorts ascending", () => {
    const rows = [
      makeRow({ hour_start: "2026-03-12", input_tokens: 20_000, cached_input_tokens: 80_000 }),
      makeRow({ hour_start: "2026-03-10", input_tokens: 100_000, cached_input_tokens: 100_000 }),
      makeRow({ hour_start: "2026-03-10", input_tokens: 50_000, cached_input_tokens: 50_000 }),
      makeRow({ hour_start: "2026-03-11", input_tokens: 400_000, cached_input_tokens: 0 }),
    ];
    const result = toDailyCacheRates(rows);
    expect(result).toHaveLength(3);
    // Mar 10: 150k uncached + 150k cached → 50%
    expect(result[0]!.date).toBe("2026-03-10");
    expect(result[0]!.cacheRate).toBeCloseTo(50, 1);
    expect(result[0]!.inputTokens).toBe(150_000);
    expect(result[0]!.cachedTokens).toBe(150_000);
    // Mar 11: legacy zero cannot distinguish unreported reads from no reads.
    expect(result[1]!.date).toBe("2026-03-11");
    expect(result[1]!.cacheRate).toBeNull();
    // Mar 12: 20k uncached + 80k cached → 80%
    expect(result[2]!.date).toBe("2026-03-12");
    expect(result[2]!.cacheRate).toBeCloseTo(80, 1);
  });

  it("returns no cache rate for days with zero total input tokens", () => {
    const rows = [makeRow({ hour_start: "2026-03-10", input_tokens: 0, cached_input_tokens: 0 })];
    const result = toDailyCacheRates(rows);
    expect(result).toHaveLength(1);
    expect(result[0]!.cacheRate).toBeNull();
    expect(result[0]!.inputTokens).toBe(0);
    expect(result[0]!.cachedTokens).toBe(0);
  });

  it("shifts records across midnight with positive tzOffset (UTC-8)", () => {
    // 2026-03-11T03:00Z → 2026-03-10T19:00 PST → local date 2026-03-10
    const rows = [
      makeRow({
        hour_start: "2026-03-10T20:00:00Z",
        input_tokens: 40_000,
        cached_input_tokens: 60_000,
      }),
      makeRow({
        hour_start: "2026-03-11T03:00:00Z",
        input_tokens: 60_000,
        cached_input_tokens: 40_000,
      }),
    ];
    const result = toDailyCacheRates(rows, 480); // UTC-8

    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-10");
    expect(result[0]!.inputTokens).toBe(100_000);
    expect(result[0]!.cachedTokens).toBe(100_000);
    expect(result[0]!.cacheRate).toBeCloseTo(50, 1);
  });

  it("shifts records across midnight with negative tzOffset (UTC+9)", () => {
    // 2026-03-10T20:00Z → 2026-03-11T05:00 JST → local date 2026-03-11
    const rows = [
      makeRow({
        hour_start: "2026-03-10T20:00:00Z",
        input_tokens: 20_000,
        cached_input_tokens: 80_000,
      }),
    ];
    const result = toDailyCacheRates(rows, -540); // UTC+9

    expect(result).toHaveLength(1);
    expect(result[0]!.date).toBe("2026-03-11");
    expect(result[0]!.cacheRate).toBeCloseTo(80, 1);
  });
});

// ---------------------------------------------------------------------------
// computeReasoningRatio
// ---------------------------------------------------------------------------

function makeSummary(overrides: Partial<UsageSummary> = {}): UsageSummary {
  return {
    input_tokens: 1_000_000,
    cached_input_tokens: 200_000,
    output_tokens: 500_000,
    reasoning_output_tokens: 0,
    total_tokens: 1_500_000,
    ...overrides,
  };
}

describe("computeReasoningRatio", () => {
  it("returns zero reasoning ratio when no reasoning tokens", () => {
    const result = computeReasoningRatio(
      makeSummary({ output_tokens: 500_000, reasoning_output_tokens: 0 }),
    );
    expect(result.reasoningTokens).toBe(0);
    expect(result.outputTokens).toBe(500_000);
    expect(result.reasoningPercent).toBe(0);
  });

  it("computes partial reasoning ratio", () => {
    // Legacy visible output is exclusive: 200k / (500k + 200k).
    const result = computeReasoningRatio(
      makeSummary({ output_tokens: 500_000, reasoning_output_tokens: 200_000 }),
    );
    expect(result.reasoningTokens).toBe(200_000);
    expect(result.outputTokens).toBe(700_000);
    expect(result.reasoningPercent).toBeCloseTo(200 / 7, 1);
  });

  it("computes 100% reasoning ratio", () => {
    const result = computeReasoningRatio(
      makeSummary({ output_tokens: 0, reasoning_output_tokens: 300_000 }),
    );
    expect(result.reasoningTokens).toBe(300_000);
    expect(result.outputTokens).toBe(300_000);
    expect(result.reasoningPercent).toBeCloseTo(100, 1);
  });

  it("handles zero output tokens gracefully", () => {
    const result = computeReasoningRatio(
      makeSummary({ output_tokens: 0, reasoning_output_tokens: 0 }),
    );
    expect(result.reasoningPercent).toBe(0);
  });
});
