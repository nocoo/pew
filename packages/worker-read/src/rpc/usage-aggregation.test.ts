import { describe, expect, it } from "bun:test";
import { accountingFixture } from "../../../core/src/__test-helpers__/accounting";
import { mergeUsageRows } from "./usage-aggregation";

describe("bounded device aggregation", () => {
  it("combines partial dimensions and scales repeated annotations, not request context", () => {
    const fixture = accountingFixture();
    const group = {
      ...fixture.groups[0],
      reported_costs: [
        {
          source: "private",
          units: "10",
          scale: 0,
          kind: "actual",
          status: "complete",
          currency: "USD",
        },
      ],
      diagnostics: [{ code: "total_mismatch", raw_total_tokens: 950 }],
    };
    const annotation = { status: "matched", basis: fixture.basis, groups: [group] };
    const rows = [
      {
        device_id: "d",
        total_tokens: 1880,
        input_tokens: 200,
        first_seen: "2026-01-03",
        last_seen: "2026-01-04",
        sources: "codex",
        models: "gpt",
        accounting_count: 2,
        accounting_json: JSON.stringify(annotation),
      },
      {
        device_id: "d",
        total_tokens: 940,
        input_tokens: 100,
        first_seen: "2026-01-01",
        last_seen: "2026-01-05",
        sources: "pi,codex",
        models: "gpt,m",
        accounting_json: JSON.stringify({ ...annotation, status: "pending" }),
      },
    ];
    const original = structuredClone(rows);
    const [result] = mergeUsageRows(rows, ["device_id"]);
    expect(result).toMatchObject({
      total_tokens: 2820,
      input_tokens: 300,
      first_seen: "2026-01-01",
      last_seen: "2026-01-05",
      sources: "codex,pi",
      models: "gpt,m",
    });
    expect(result.accounting).toMatchObject([
      {
        status: "matched",
        basis: { total_tokens: 1880 },
        groups: [
          {
            basis: { total_tokens: 1880 },
            counts: {
              input_total_tokens: 1800,
              cache_read_input_tokens: 1600,
              cache_write_5m_input_tokens: null,
            },
            request_count: 2,
            context_tokens_min: 900,
            context_tokens_max: 900,
            reported_costs: [],
            diagnostics: [{ raw_total_tokens: 1900 }],
          },
        ],
      },
      { status: "pending", basis: fixture.basis, groups: [] },
    ]);
    expect(result).not.toHaveProperty("accounting_count");
    expect(result).not.toHaveProperty("accounting_json");
    expect(rows).toEqual(original);
  });

  it("keeps device/model/day partitions, empty annotations and unknown metadata distinct", () => {
    const fixture = accountingFixture();
    const annotation = {
      status: "matched",
      basis: fixture.basis,
      groups: [
        {
          ...fixture.groups[0],
          counts: null,
          request_count: null,
          diagnostics: [{ code: "invalid_counts", raw_total_tokens: null }],
        },
      ],
    };
    const a = {
      device_id: "a",
      source: "codex",
      model: "m",
      date: "2026-01-01",
      total_tokens: 940,
      accounting_json: JSON.stringify(annotation),
    };
    const rows = [
      a,
      { ...a, accounting_json: "null" },
      { ...a, device_id: "b" },
      { ...a, model: "other" },
      { ...a, date: "2026-01-02" },
    ];
    const result = mergeUsageRows(rows, ["device_id", "model", "date"]);
    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({
      total_tokens: 1880,
      accounting: [
        {
          groups: [
            { counts: null, request_count: null, diagnostics: [{ raw_total_tokens: null }] },
          ],
        },
      ],
    });
    expect(mergeUsageRows([], ["device_id"])).toEqual([]);
  });

  it("rejects unsafe scaling and summed counters", () => {
    const fixture = accountingFixture();
    expect(() =>
      mergeUsageRows(
        [
          {
            accounting_json: JSON.stringify({
              status: "pending",
              basis: fixture.basis,
              groups: [],
            }),
            accounting_count: Number.MAX_SAFE_INTEGER,
          },
        ],
        [],
      ),
    ).toThrow("Count exceeds");
    for (const count of [0, -1, 0.5])
      expect(() =>
        mergeUsageRows(
          [
            {
              accounting_json: JSON.stringify({
                status: "pending",
                basis: fixture.basis,
                groups: [],
              }),
              accounting_count: count,
            },
          ],
          [],
        ),
      ).toThrow();
    expect(() =>
      mergeUsageRows(
        [
          {
            accounting_json: JSON.stringify({
              status: "pending",
              basis: { ...fixture.basis, input_tokens: 0.5 },
              groups: [],
            }),
            accounting_count: 2,
          },
        ],
        [],
      ),
    ).toThrow();
    expect(() =>
      mergeUsageRows([{ total_tokens: Number.MAX_SAFE_INTEGER }, { total_tokens: 1 }], []),
    ).toThrow();
  });

  it("retains evidence counters and exact reported amounts on authenticated usage only", () => {
    const fixture = accountingFixture();
    const cost = {
      source: "server",
      kind: "actual",
      status: "complete",
      currency: "USD",
      units: "99999999999999999999",
      scale: 10,
    };
    const annotation = {
      status: "matched",
      basis: fixture.basis,
      groups: [{ ...fixture.groups[0], reported_costs: [cost] }],
    };
    const rows = [
      {
        evidence_tokens: 10,
        approximate_tokens: 3,
        accounting_count: 2,
        accounting_json: JSON.stringify(annotation),
      },
      { evidence_tokens: 12, approximate_tokens: 4, accounting_json: "null" },
    ];
    const [result] = mergeUsageRows(rows, [], true);
    expect(result).toMatchObject({
      evidence_tokens: 22,
      approximate_tokens: 7,
      accounting: [{ groups: [{ reported_costs: [{ ...cost, units: "199999999999999999998" }] }] }],
    });
    expect(mergeUsageRows(rows, [])[0].accounting?.[0].groups[0].reported_costs).toEqual([]);
  });

  it("merges sparse legacy rows before annotated rows and ignores unchanged time extrema", () => {
    const fixture = accountingFixture();
    const annotation = { status: "pending", basis: fixture.basis, groups: [] };
    const rows = [
      { first_seen: "2026-01-01", last_seen: "2026-01-04" },
      {
        first_seen: "2026-01-02",
        last_seen: "2026-01-03",
        sources: "codex",
        models: "m",
        input_tokens: 10,
        accounting_json: JSON.stringify(annotation),
      },
    ];
    expect(mergeUsageRows(rows, [])).toMatchObject([
      {
        first_seen: "2026-01-01",
        last_seen: "2026-01-04",
        input_tokens: 10,
        sources: "codex",
        models: "m",
        accounting: [{ status: "pending" }],
      },
    ]);
  });

  it("compacts matched annotations into one entry per pricing equivalence class", () => {
    const fixture = accountingFixture();
    const baseGroup = {
      ...fixture.groups[0],
      reported_costs: [
        {
          source: "private",
          units: "15",
          scale: 0,
          kind: "actual",
          status: "complete",
          currency: "USD",
        },
      ],
      diagnostics: [{ code: "total_mismatch", raw_total_tokens: 950 }],
    };
    const makeRow = (contextTokens: number | null, pending = false) => ({
      device_id: "d",
      total_tokens: 940,
      accounting_json: JSON.stringify({
        status: pending ? "pending" : "matched",
        basis: fixture.basis,
        groups: pending
          ? []
          : [
              {
                ...baseGroup,
                context_tokens_min: contextTokens,
                context_tokens_max: contextTokens,
              },
            ],
      }),
    });

    const rows = [
      makeRow(1_000),
      makeRow(2_000), // same band (<200k) -> merges with 1_000
      makeRow(200_000), // band 1 (=200k) -> separate
      makeRow(250_000), // band 2 (>200k & <272k) -> separate
      makeRow(272_000), // band 3 (=272k) -> separate
      makeRow(300_000), // band 4 (>272k) -> separate
      makeRow(null), // band null -> separate
      makeRow(1_000, true), // pending 1
      makeRow(1_000, true), // pending 2 -> merges into 1 pending
      {
        device_id: "d",
        total_tokens: 940,
        accounting_json: JSON.stringify({
          status: "matched",
          basis: fixture.basis,
          groups: [
            {
              ...baseGroup,
              context_tokens_min: 1_500,
              context_tokens_max: 1_500,
              counts: null,
              request_count: null,
              diagnostics: [{ code: "invalid_counts", raw_total_tokens: null }],
            },
          ],
        }),
      },
      {
        device_id: "d",
        total_tokens: 940,
        accounting_json: JSON.stringify({
          status: "matched",
          basis: fixture.basis,
          groups: [
            {
              ...baseGroup,
              context_tokens_min: 1_800,
              context_tokens_max: 1_800,
              counts: null,
              request_count: null,
              diagnostics: [{ code: "invalid_counts", raw_total_tokens: null }],
            },
          ],
        }),
      },
    ];

    const [result] = mergeUsageRows(rows, ["device_id"], true);
    expect(result.accounting).toHaveLength(2);
    const matched = result.accounting?.find((a) => a.status === "matched");
    const pending = result.accounting?.find((a) => a.status === "pending");
    expect(matched?.basis.total_tokens).toBe(9 * 940);
    // 6 distinct equivalence classes: <200k (merged), =200k, (200k,272k), =272k, >272k, null, + null-counts (<200k, 2 merged) = 7 groups
    expect(matched?.groups).toHaveLength(7);
    const mergedUnder200k = matched?.groups.find((g) => g.context_tokens_min === 1_000);
    expect(mergedUnder200k).toMatchObject({
      context_tokens_min: 1_000,
      context_tokens_max: 2_000,
      request_count: 2,
      basis: { total_tokens: 1880 },
      reported_costs: [{ units: "30" }],
      diagnostics: [{ raw_total_tokens: 1900 }],
    });
    expect(pending?.basis.total_tokens).toBe(2 * 940);
    expect(pending?.groups).toEqual([]);
  });

  it("omits accounting in display-only mode and attaches display only when counters differ", () => {
    const fixture = accountingFixture();
    // 1) Identical display vs raw -> neither accounting nor display emitted
    const identical = mergeUsageRows(
      [
        {
          device_id: "same",
          ...fixture.basis,
          accounting_json: JSON.stringify({
            status: "matched",
            basis: fixture.basis,
            groups: fixture.groups,
          }),
        },
      ],
      ["device_id"],
      false,
      "display-only",
    );
    expect(identical[0]).not.toHaveProperty("accounting");
    expect(identical[0]).not.toHaveProperty("display");

    // 2) Different display vs raw (e.g. inclusive output/cache adjustment) -> compact display emitted
    const adjusted = mergeUsageRows(
      [
        {
          device_id: "diff",
          input_tokens: 10,
          cached_input_tokens: 90,
          output_tokens: 30,
          reasoning_output_tokens: 5,
          total_tokens: 135,
          accounting_json: JSON.stringify({
            status: "matched",
            basis: {
              input_tokens: 10,
              cached_input_tokens: 90,
              output_tokens: 30,
              reasoning_output_tokens: 5,
              total_tokens: 135,
            },
            groups: [
              {
                ...fixture.groups[0],
                basis: {
                  input_tokens: 10,
                  cached_input_tokens: 90,
                  output_tokens: 30,
                  reasoning_output_tokens: 5,
                  total_tokens: 135,
                },
                counts: {
                  input_total_tokens: 100,
                  cache_read_input_tokens: 70,
                  cache_write_input_tokens: 20,
                  cache_write_5m_input_tokens: null,
                  cache_write_1h_input_tokens: null,
                  output_total_tokens: 30,
                  reasoning_output_tokens: 5,
                },
              },
            ],
          }),
        },
      ],
      ["device_id"],
      false,
      "display-only",
    );
    expect(adjusted[0]).not.toHaveProperty("accounting");
    expect(adjusted[0]?.total_tokens).toBe(135);
    expect(adjusted[0]?.display).toEqual({
      input_tokens: 30,
      cached_input_tokens: 70,
      output_tokens: 25,
      reasoning_output_tokens: 5,
      total_tokens: 130,
    });

    // 3) Null counts, pending, invalid basis, negative remaining, or unannotated -> safe fallback (no display)
    const fallbackRows = [
      {
        device_id: "plain",
        input_tokens: 10,
        cached_input_tokens: 0,
        output_tokens: 5,
        reasoning_output_tokens: 0,
      },
      {
        device_id: "pending",
        ...fixture.basis,
        accounting_json: JSON.stringify({ status: "pending", basis: fixture.basis, groups: [] }),
      },
      {
        device_id: "null-counts",
        ...fixture.basis,
        accounting_json: JSON.stringify({
          status: "matched",
          basis: fixture.basis,
          groups: [{ ...fixture.groups[0], counts: null }],
        }),
      },
      {
        device_id: "bad-basis",
        ...fixture.basis,
        accounting_json: JSON.stringify({
          status: "matched",
          basis: { ...fixture.basis, total_tokens: 999999 },
          groups: fixture.groups,
        }),
      },
      {
        device_id: "neg-remaining",
        input_tokens: 1,
        cached_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 1,
        accounting_json: JSON.stringify({
          status: "matched",
          basis: fixture.basis,
          groups: fixture.groups,
        }),
      },
    ];
    const fallbacks = mergeUsageRows(fallbackRows, ["device_id"], false, "display-only");
    for (const row of fallbacks) {
      expect(row).not.toHaveProperty("accounting");
      expect(row).not.toHaveProperty("display");
    }
  });
});
