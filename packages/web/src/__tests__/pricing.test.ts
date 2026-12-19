import { describe, it, expect } from "bun:test";
import {
  getModelPricing,
  estimateCost,
  formatCost,
  getDefaultPricingMap,
  buildPricingMap,
  lookupPricing,
  DEFAULT_PREFIX_PRICES,
  DEFAULT_SOURCE_DEFAULTS,
  DEFAULT_FALLBACK,
  type DynamicPricingEntry,
} from "@/lib/pricing";

function dynEntry(overrides: Partial<DynamicPricingEntry> = {}): DynamicPricingEntry {
  return {
    model: "test-model",
    provider: null,
    displayName: null,
    inputPerMillion: 3,
    outputPerMillion: 15,
    cachedPerMillion: null,
    contextWindow: null,
    origin: "baseline",
    updatedAt: "2026-04-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("pricing", () => {
  describe("getModelPricing", () => {
    it("should return exact match for known model", () => {
      const p = getModelPricing("claude-sonnet-4-20250514");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
      expect(p.cached).toBe(0.3);
    });

    it("should match by prefix for versioned models", () => {
      const p = getModelPricing("claude-sonnet-4-20260101");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
    });

    it("should strip models/ prefix for gemini", () => {
      const p = getModelPricing("models/gemini-2.5-pro-preview-0325");
      expect(p.input).toBe(1.25);
      expect(p.output).toBe(10);
    });

    it("should fall back to source default for unknown model", () => {
      const p = getModelPricing("unknown-model-xyz", "claude-code");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
    });

    it("should fall back to codex source default for unknown model", () => {
      const p = getModelPricing("unknown-model-xyz", "codex");
      expect(p.input).toBe(2);
      expect(p.output).toBe(8);
      expect(p.cached).toBe(0.5);
    });

    it("should use global fallback for completely unknown model+source", () => {
      const p = getModelPricing("totally-unknown", "unknown-source");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
    });

    it("should use global fallback when no source provided", () => {
      const p = getModelPricing("totally-unknown");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
    });

    it("should return correct pricing for openai models", () => {
      expect(getModelPricing("o3").input).toBe(10);
      expect(getModelPricing("o4-mini").input).toBe(1.1);
      expect(getModelPricing("gpt-4.1").input).toBe(2);
      expect(getModelPricing("gpt-4.1-mini").input).toBe(0.4);
      expect(getModelPricing("gpt-4o").input).toBe(2.5);
      expect(getModelPricing("gpt-4o-mini").input).toBe(0.15);
    });

    it("should return correct pricing for all gemini models", () => {
      expect(getModelPricing("gemini-2.5-flash").input).toBe(0.15);
      expect(getModelPricing("gemini-2.0-flash").input).toBe(0.1);
    });
  });

  describe("estimateCost", () => {
    it("should compute correct cost with no caching", () => {
      const pricing = { input: 3, output: 15 };
      const result = estimateCost(1_000_000, 500_000, 0, 0, pricing);

      expect(result.inputCost).toBeCloseTo(3.0);
      expect(result.outputCost).toBeCloseTo(7.5);
      expect(result.cachedCost).toBe(0);
      expect(result.reasoningCost).toBe(0);
      expect(result.totalCost).toBeCloseTo(10.5);
    });

    it("should compute correct cost with caching (input charged in full, disjoint from cached)", () => {
      const pricing = { input: 3, output: 15, cached: 0.3 };
      // 1M non-cached input, 400K cached, 500K output
      const result = estimateCost(1_000_000, 500_000, 400_000, 0, pricing);

      // input charged in full (already disjoint from cached) → 1M/1M * 3 = 3.0
      expect(result.inputCost).toBeCloseTo(3.0);
      // Output = 500K/1M * 15 = 7.5
      expect(result.outputCost).toBeCloseTo(7.5);
      // Cached = 400K/1M * 0.3 = 0.12
      expect(result.cachedCost).toBeCloseTo(0.12);
      expect(result.totalCost).toBeCloseTo(10.62);
    });

    it("should use input * 0.1 for cached when not specified", () => {
      const pricing = { input: 10, output: 40 };
      const result = estimateCost(1_000_000, 0, 500_000, 0, pricing);

      // Cached price = 10 * 0.1 = 1
      // input charged in full → 1M/1M * 10 = 10
      expect(result.inputCost).toBeCloseTo(10.0);
      // Cached = 500K/1M * 1 = 0.5
      expect(result.cachedCost).toBeCloseTo(0.5);
    });

    it("should handle zero tokens", () => {
      const pricing = { input: 3, output: 15 };
      const result = estimateCost(0, 0, 0, 0, pricing);

      expect(result.inputCost).toBe(0);
      expect(result.outputCost).toBe(0);
      expect(result.cachedCost).toBe(0);
      expect(result.reasoningCost).toBe(0);
      expect(result.totalCost).toBe(0);
    });

    it("should NOT subtract cached from input when cached > input", () => {
      const pricing = { input: 3, output: 15, cached: 0.3 };
      // Input is already non-cached (disjoint convention). Charge full input.
      const result = estimateCost(100_000, 0, 200_000, 0, pricing);

      expect(result.inputCost).toBeCloseTo(0.3); // 100K/1M * 3
      expect(result.cachedCost).toBeCloseTo(0.06); // 200K/1M * 0.3
    });

    it("should include reasoning tokens at pricing.reasoning (fallback = output)", () => {
      const pricing = { input: 3, output: 15, cached: 0.3, reasoning: 15 };
      const result = estimateCost(100, 200, 500, 50, pricing);

      // 50/1M * 15
      expect(result.reasoningCost).toBeCloseTo((50 / 1_000_000) * 15);
      expect(result.totalCost).toBeCloseTo(
        (100 / 1_000_000) * 3 +
          (200 / 1_000_000) * 15 +
          (500 / 1_000_000) * 0.3 +
          (50 / 1_000_000) * 15,
      );
    });

    it("should fall back reasoning price to output when reasoning not set", () => {
      const pricing = { input: 3, output: 20 };
      const result = estimateCost(0, 0, 0, 1_000_000, pricing);
      expect(result.reasoningCost).toBeCloseTo(20);
      expect(result.totalCost).toBeCloseTo(20);
    });
  });

  describe("formatCost", () => {
    it("should format zero cost", () => {
      expect(formatCost(0)).toBe("$0.00");
    });

    it("should format very small costs with 4 decimal places", () => {
      expect(formatCost(0.0012)).toBe("$0.0012");
      expect(formatCost(0.005)).toBe("$0.0050");
    });

    it("should format sub-dollar costs with 2 decimal places", () => {
      expect(formatCost(0.42)).toBe("$0.42");
      expect(formatCost(0.99)).toBe("$0.99");
    });

    it("should format normal costs with 2 decimal places", () => {
      expect(formatCost(1.23)).toBe("$1.23");
      expect(formatCost(50.0)).toBe("$50.00");
      expect(formatCost(99.99)).toBe("$99.99");
    });

    it("should format large costs with thousand separators and no decimals", () => {
      expect(formatCost(100)).toBe("$100");
      expect(formatCost(1234.56)).toBe("$1,235");
      expect(formatCost(12345.67)).toBe("$12,346");
      expect(formatCost(1234567.89)).toBe("$1,234,568");
    });
  });

  describe("getDefaultPricingMap", () => {
    it("should return a PricingMap with safety-net only (empty exact-match table)", () => {
      const map = getDefaultPricingMap();
      expect(map.models).toEqual({});
      expect(map.prefixes).toEqual(DEFAULT_PREFIX_PRICES);
      expect(map.sourceDefaults).toEqual(DEFAULT_SOURCE_DEFAULTS);
      expect(map.fallback).toEqual(DEFAULT_FALLBACK);
    });

    it("should return a fresh copy each time (mutations don't leak)", () => {
      const map1 = getDefaultPricingMap();
      const map2 = getDefaultPricingMap();
      map1.models["test-model"] = { input: 999, output: 999 };
      expect(map2.models["test-model"]).toBeUndefined();
    });
  });

  describe("buildPricingMap", () => {
    it("writes dynamic entries into models[]", () => {
      const map = buildPricingMap({
        dynamic: [
          {
            model: "claude-sonnet-4-20250514",
            provider: "Anthropic",
            displayName: "Claude Sonnet 4",
            inputPerMillion: 3,
            outputPerMillion: 15,
            cachedPerMillion: 0.3,
            contextWindow: 200000,
            origin: "baseline",
            updatedAt: "2026-04-30T00:00:00.000Z",
          },
        ],
      });
      expect(map.models["claude-sonnet-4-20250514"]).toEqual({
        input: 3,
        output: 15,
        cached: 0.3,
      });
    });

    it("omits cached field when entry's cachedPerMillion is null", () => {
      const map = buildPricingMap({
        dynamic: [
          {
            model: "no-cache-model",
            provider: null,
            displayName: null,
            inputPerMillion: 3,
            outputPerMillion: 15,
            cachedPerMillion: null,
            contextWindow: null,
            origin: "baseline",
            updatedAt: "2026-04-30T00:00:00.000Z",
          },
        ],
      });
      expect(map.models["no-cache-model"]).toEqual({ input: 3, output: 15 });
      expect(map.models["no-cache-model"]!.cached).toBeUndefined();
    });

    it("aliases share the canonical entry's pricing", () => {
      const map = buildPricingMap({
        dynamic: [
          {
            model: "anthropic/claude-sonnet-4",
            provider: "Anthropic",
            displayName: "Claude Sonnet 4",
            inputPerMillion: 3,
            outputPerMillion: 15,
            cachedPerMillion: 0.3,
            contextWindow: 200000,
            origin: "openrouter",
            updatedAt: "2026-04-30T00:00:00.000Z",
            aliases: ["claude-sonnet-4-alias"],
          },
        ],
      });
      expect(map.models["claude-sonnet-4-alias"]).toEqual(map.models["anthropic/claude-sonnet-4"]);
    });

    it("empty dynamic input returns the safety-net only", () => {
      const map = buildPricingMap({ dynamic: [] });
      const defaults = getDefaultPricingMap();
      expect(map).toEqual(defaults);
    });

    it("pre-indexes bare name: openai/gpt-5.5 → key gpt-5.5", () => {
      const map = buildPricingMap({
        dynamic: [dynEntry({ model: "openai/gpt-5.5", inputPerMillion: 2, outputPerMillion: 8 })],
      });
      expect(map.models["gpt-5.5"]).toEqual({ input: 2, output: 8 });
    });

    it("pre-indexes normalized: anthropic/claude-opus-4.7 → key claude-opus-4-7", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({
            model: "anthropic/claude-opus-4.7",
            inputPerMillion: 15,
            outputPerMillion: 75,
          }),
        ],
      });
      expect(map.models["claude-opus-4-7"]).toEqual({ input: 15, output: 75 });
    });

    it("upgrade tie-breaks by input when output ties (registerOrUpgrade equal-output branch)", () => {
      // Exercises the `pricing.output === existing.output && pricing.input > existing.input`
      // tie-breaker branch in registerOrUpgrade.
      const map = buildPricingMap({
        dynamic: [
          // Same output (10), but second entry has higher input.
          dynEntry({ model: "openai/gpt-equal", inputPerMillion: 2, outputPerMillion: 10 }),
          dynEntry({ model: "azure/gpt-equal", inputPerMillion: 5, outputPerMillion: 10 }),
        ],
      });
      expect(map.models["gpt-equal"]).toEqual({ input: 5, output: 10 });
    });

    it("keeps existing entry when output ties but input is not higher (skip branch)", () => {
      // Exercises the false branch of `pricing.input > existing.input` when output is equal.
      const map = buildPricingMap({
        dynamic: [
          dynEntry({ model: "openai/gpt-equal2", inputPerMillion: 5, outputPerMillion: 10 }),
          dynEntry({ model: "azure/gpt-equal2", inputPerMillion: 2, outputPerMillion: 10 }),
        ],
      });
      expect(map.models["gpt-equal2"]).toEqual({ input: 5, output: 10 });
    });

    it("most expensive wins when two entries share the same bare name", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({ model: "openai/gpt-4o", inputPerMillion: 2.5, outputPerMillion: 10 }),
          dynEntry({ model: "azure/gpt-4o", inputPerMillion: 1, outputPerMillion: 5 }),
        ],
      });
      expect(map.models["gpt-4o"]).toEqual({ input: 2.5, output: 10 });
    });
  });

  describe("lookupPricing", () => {
    const defaultMap = getDefaultPricingMap();

    it("should resolve via prefix when models table is empty", () => {
      const p = lookupPricing(defaultMap, "o3");
      expect(p).toEqual({ input: 10, output: 40, cached: 2.5 });
    });

    it("should resolve prefix match for versioned models", () => {
      const p = lookupPricing(defaultMap, "claude-sonnet-4-20261231");
      expect(p.input).toBe(3);
      expect(p.output).toBe(15);
    });

    it("should strip models/ prefix for Gemini", () => {
      const p = lookupPricing(defaultMap, "models/gemini-2.5-pro-preview-0325");
      expect(p.input).toBe(1.25);
      expect(p.output).toBe(10);
    });

    it("should fall back to source default for unknown model", () => {
      const p = lookupPricing(defaultMap, "unknown-xyz", "codex");
      expect(p.input).toBe(2);
      expect(p.output).toBe(8);
    });

    it("should fall back to global fallback for unknown model and source", () => {
      const p = lookupPricing(defaultMap, "unknown-xyz", "unknown-source");
      expect(p).toEqual(DEFAULT_FALLBACK);
    });

    it("should fall back to global fallback when no source provided", () => {
      const p = lookupPricing(defaultMap, "unknown-xyz");
      expect(p).toEqual(DEFAULT_FALLBACK);
    });

    it("dynamic exact match wins over prefix-resolved default", () => {
      const map = buildPricingMap({
        dynamic: [
          {
            model: "o3",
            provider: "OpenAI",
            displayName: "o3",
            inputPerMillion: 99,
            outputPerMillion: 199,
            cachedPerMillion: 9.9,
            contextWindow: 128000,
            origin: "baseline",
            updatedAt: "2026-04-30T00:00:00.000Z",
          },
        ],
      });
      const p = lookupPricing(map, "o3");
      expect(p).toEqual({ input: 99, output: 199, cached: 9.9 });
    });

    it("bare-name lookup: gpt-5.5 finds openai/gpt-5.5 KV entry", () => {
      const map = buildPricingMap({
        dynamic: [dynEntry({ model: "openai/gpt-5.5", inputPerMillion: 2, outputPerMillion: 8 })],
      });
      const p = lookupPricing(map, "gpt-5.5");
      expect(p).toEqual({ input: 2, output: 8 });
    });

    it("tilde: claude-sonnet-latest finds ~anthropic/claude-sonnet-latest", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({
            model: "~anthropic/claude-sonnet-latest",
            inputPerMillion: 3,
            outputPerMillion: 15,
          }),
        ],
      });
      const p = lookupPricing(map, "claude-sonnet-latest");
      expect(p).toEqual({ input: 3, output: 15 });
    });

    it("normalized-key match: query with dots resolves through normalizeForMatch fallback", () => {
      // Exercise the `models[norm] return` branch in lookupPricing by constructing
      // a PricingMap that ONLY has the normalized key (claude-opus-4-7), then
      // querying with the dot form (claude-opus-4.7). The bare form has a dot
      // (so models[bare] misses), but normalizeForMatch strips the dot and hits.
      const map: import("@/lib/pricing").PricingMap = {
        models: { "claude-opus-4-7": { input: 15, output: 75 } },
        prefixes: [],
        sourceDefaults: {},
        fallback: DEFAULT_FALLBACK,
      };
      const p = lookupPricing(map, "claude-opus-4.7");
      expect(p).toEqual({ input: 15, output: 75 });
    });

    it("dot-hyphen: claude-opus-4-7 finds anthropic/claude-opus-4.7", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({
            model: "anthropic/claude-opus-4.7",
            inputPerMillion: 15,
            outputPerMillion: 75,
          }),
        ],
      });
      const p = lookupPricing(map, "claude-opus-4-7");
      expect(p).toEqual({ input: 15, output: 75 });
    });

    it("date suffix: claude-sonnet-4-20250514 finds anthropic/claude-sonnet-4", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({
            model: "anthropic/claude-sonnet-4",
            inputPerMillion: 3,
            outputPerMillion: 15,
          }),
        ],
      });
      const p = lookupPricing(map, "claude-sonnet-4-20250514");
      expect(p).toEqual({ input: 3, output: 15 });
    });

    it("context suffix: claude-opus-4.6-1m finds anthropic/claude-opus-4.6", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({
            model: "anthropic/claude-opus-4.6",
            inputPerMillion: 15,
            outputPerMillion: 75,
          }),
        ],
      });
      const p = lookupPricing(map, "claude-opus-4.6-1m");
      expect(p).toEqual({ input: 15, output: 75 });
    });

    it(":free suffix: gpt-4o:free finds openai/gpt-4o", () => {
      const map = buildPricingMap({
        dynamic: [dynEntry({ model: "openai/gpt-4o", inputPerMillion: 2.5, outputPerMillion: 10 })],
      });
      const p = lookupPricing(map, "gpt-4o:free");
      expect(p).toEqual({ input: 2.5, output: 10 });
    });

    it("most expensive wins: two KV entries same bare name → returns costlier", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({ model: "cheap/model-x", inputPerMillion: 1, outputPerMillion: 5 }),
          dynEntry({ model: "expensive/model-x", inputPerMillion: 10, outputPerMillion: 50 }),
        ],
      });
      const p = lookupPricing(map, "model-x");
      expect(p).toEqual({ input: 10, output: 50 });
    });

    it("exact key wins over bare key when both exist", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({ model: "openai/gpt-4o", inputPerMillion: 99, outputPerMillion: 199 }),
          dynEntry({ model: "gpt-4o", inputPerMillion: 2.5, outputPerMillion: 10 }),
        ],
      });
      const p = lookupPricing(map, "gpt-4o");
      expect(p).toEqual({ input: 2.5, output: 10 });
    });

    it("Gemini: models/gemini-2.5-pro finds google/gemini-2.5-pro", () => {
      const map = buildPricingMap({
        dynamic: [
          dynEntry({ model: "google/gemini-2.5-pro", inputPerMillion: 1.25, outputPerMillion: 10 }),
        ],
      });
      const p = lookupPricing(map, "models/gemini-2.5-pro");
      expect(p.input).toBe(1.25);
      expect(p.output).toBe(10);
    });

    it("Antigravity source default prices uncatalogued models via DEFAULT_SOURCE_DEFAULTS", () => {
      expect(DEFAULT_SOURCE_DEFAULTS.antigravity).toEqual({
        input: 1.25,
        output: 10,
        cached: 0.31,
      });
      const p = lookupPricing(getDefaultPricingMap(), "gemini-4-neon", "antigravity");
      expect(p).toEqual(DEFAULT_SOURCE_DEFAULTS.antigravity!);
    });
  });
});
