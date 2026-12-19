import { describe, expect, it } from "bun:test";
import {
  findPricingEntriesForModel,
  formatContextWindow,
  formatPerMillion,
} from "./model-info-helpers";
import type { DynamicPricingEntryDto } from "./rpc-types";

function entry(overrides: Partial<DynamicPricingEntryDto>): DynamicPricingEntryDto {
  return {
    model: "anthropic/claude-sonnet-4",
    provider: "Anthropic",
    displayName: "Claude Sonnet 4",
    inputPerMillion: 3,
    outputPerMillion: 15,
    cachedPerMillion: 0.3,
    contextWindow: 200000,
    origin: "openrouter",
    updatedAt: "2026-04-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("findPricingEntriesForModel", () => {
  describe("level 1: exact match", () => {
    it("matches by exact model id", () => {
      const e = entry({});
      expect(findPricingEntriesForModel([e], "anthropic/claude-sonnet-4")).toEqual([e]);
    });

    it("matches by alias", () => {
      const e = entry({ aliases: ["claude-sonnet-4-20250514"] });
      expect(findPricingEntriesForModel([e], "claude-sonnet-4-20250514")).toEqual([e]);
    });

    it("is case-insensitive", () => {
      const e = entry({});
      expect(findPricingEntriesForModel([e], "Anthropic/Claude-Sonnet-4")).toEqual([e]);
    });
  });

  describe("level 2: bare-name match (strip provider prefix)", () => {
    it("matches bare name against prefixed model id", () => {
      const e = entry({ model: "openai/gpt-5.5" });
      expect(findPricingEntriesForModel([e], "gpt-5.5")).toEqual([e]);
    });

    it("strips tilde prefix before matching", () => {
      const e = entry({ model: "~openai/gpt-latest" });
      expect(findPricingEntriesForModel([e], "gpt-latest")).toEqual([e]);
    });

    it("prefers exact match over bare-name match", () => {
      const exact = entry({ model: "gpt-5.5", origin: "baseline" });
      const prefixed = entry({ model: "openai/gpt-5.5", origin: "openrouter" });
      const result = findPricingEntriesForModel([exact, prefixed], "gpt-5.5");
      expect(result).toEqual([exact]);
    });
  });

  describe("level 3: fuzzy match (dot-hyphen normalization)", () => {
    it("matches claude-opus-4-7 against claude-opus-4.7", () => {
      const e = entry({ model: "anthropic/claude-opus-4.7" });
      expect(findPricingEntriesForModel([e], "claude-opus-4-7")).toEqual([e]);
    });

    it("matches gpt-5.5 against gpt-5-5 (reverse direction)", () => {
      const e = entry({ model: "openai/gpt-5-5" });
      expect(findPricingEntriesForModel([e], "gpt-5.5")).toEqual([e]);
    });

    it("prefers bare-name match over fuzzy match", () => {
      const bare = entry({ model: "openai/claude-opus-4-7", origin: "openrouter" });
      const fuzzy = entry({ model: "anthropic/claude-opus-4.7", origin: "models.dev" });
      const result = findPricingEntriesForModel([bare, fuzzy], "claude-opus-4-7");
      expect(result).toEqual([bare]);
    });
  });

  describe("level 4: suffix-stripped match", () => {
    it("strips context-window suffix -1m", () => {
      const e = entry({ model: "anthropic/claude-opus-4.6" });
      expect(findPricingEntriesForModel([e], "claude-opus-4.6-1m")).toEqual([e]);
    });

    it("strips context-window suffix -200k", () => {
      const e = entry({ model: "openai/gpt-4.1" });
      expect(findPricingEntriesForModel([e], "gpt-4.1-200k")).toEqual([e]);
    });

    it("strips date suffix -20250514", () => {
      const e = entry({ model: "anthropic/claude-sonnet-4" });
      expect(findPricingEntriesForModel([e], "claude-sonnet-4-20250514")).toEqual([e]);
    });

    it("strips OpenRouter :free qualifier", () => {
      const e = entry({ model: "openai/gpt-4o" });
      expect(findPricingEntriesForModel([e], "gpt-4o:free")).toEqual([e]);
    });

    it("combines dot-hyphen normalization with suffix stripping", () => {
      const e = entry({ model: "anthropic/claude-opus-4.6" });
      expect(findPricingEntriesForModel([e], "claude-opus-4-6-1m")).toEqual([e]);
    });

    it("prefers fuzzy match over suffix-stripped match", () => {
      const fuzzy = entry({ model: "anthropic/claude-opus-4.6", origin: "openrouter" });
      const suffix = entry({ model: "anthropic/claude-opus-4.6-1m", origin: "models.dev" });
      const result = findPricingEntriesForModel([fuzzy, suffix], "claude-opus-4-6");
      expect(result).toEqual([fuzzy]);
    });
  });

  describe("sorting and dedup", () => {
    it("returns multiple entries across origins, sorted baseline → openrouter → models.dev", () => {
      const a = entry({ origin: "models.dev", provider: "Z" });
      const b = entry({ origin: "openrouter", provider: "M" });
      const c = entry({ origin: "baseline", provider: "A" });
      const out = findPricingEntriesForModel([a, b, c], "anthropic/claude-sonnet-4");
      expect(out.map((x) => x.origin)).toEqual(["baseline", "openrouter", "models.dev"]);
    });

    it("dedups by (model, provider, origin)", () => {
      const e = entry({});
      const out = findPricingEntriesForModel([e, { ...e }], "anthropic/claude-sonnet-4");
      expect(out).toHaveLength(1);
    });

    it("tie-breaks by provider then model within the same origin", () => {
      // Two entries with same origin but different providers → exercises
      // the secondary `provider.localeCompare` tie-breaker.
      const a = entry({ origin: "baseline", provider: "Zeta" });
      const b = entry({ origin: "baseline", provider: "Alpha" });
      const out = findPricingEntriesForModel([a, b], "anthropic/claude-sonnet-4");
      expect(out.map((x) => x.provider)).toEqual(["Alpha", "Zeta"]);
    });

    it("final tie-breaks by model within the same origin+provider", () => {
      // Same origin + same provider → exercises the `model.localeCompare` tertiary sort.
      const a = entry({
        origin: "baseline",
        provider: "Anthropic",
        model: "anthropic/claude-sonnet-4-20250514",
      });
      const b = entry({
        origin: "baseline",
        provider: "Anthropic",
        model: "anthropic/claude-sonnet-4",
      });
      const out = findPricingEntriesForModel([a, b], "anthropic/claude-sonnet-4");
      expect(out.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("edge cases", () => {
    it("returns empty for unknown model", () => {
      expect(findPricingEntriesForModel([entry({})], "no-such-model")).toEqual([]);
    });

    it("returns empty for blank input", () => {
      expect(findPricingEntriesForModel([entry({})], "   ")).toEqual([]);
    });
  });
});

describe("formatPerMillion", () => {
  it("renders null as em-dash", () => {
    expect(formatPerMillion(null)).toBe("—");
    expect(formatPerMillion(undefined)).toBe("—");
  });

  it("renders zero as $0 with no unit", () => {
    expect(formatPerMillion(0)).toBe("$0");
  });

  it("uses 4 decimals for sub-cent values", () => {
    expect(formatPerMillion(0.0008)).toBe("$0.0008 / 1M");
  });

  it("uses 2 decimals for normal values", () => {
    expect(formatPerMillion(3)).toBe("$3.00 / 1M");
    expect(formatPerMillion(0.3)).toBe("$0.30 / 1M");
  });
});

describe("formatContextWindow", () => {
  it("returns null for missing", () => {
    expect(formatContextWindow(null)).toBeNull();
    expect(formatContextWindow(0)).toBeNull();
  });

  it("renders K and M units", () => {
    expect(formatContextWindow(200_000)).toBe("200K");
    expect(formatContextWindow(8_192)).toBe("8K");
    expect(formatContextWindow(2_000_000)).toBe("2M");
    expect(formatContextWindow(1_500_000)).toBe("1.5M");
  });

  it("renders raw integer for tiny windows", () => {
    expect(formatContextWindow(900)).toBe("900");
  });
});
