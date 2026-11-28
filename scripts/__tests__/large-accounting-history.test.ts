import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { D1Database } from "../../packages/worker/node_modules/@cloudflare/workers-types";
import { seedAccountingHistory, HISTORY_ROWS } from "../accounting-history-fixture";
import { handleUsageRpc } from "../../packages/worker-read/src/rpc/usage";
import { ACCOUNTED_USAGE_SQL } from "../../packages/worker-read/src/rpc/accounting";
import { displayCounters, estimateUsageCost } from "../../packages/web/src/lib/accounting";
import { buildPricingMap } from "../../packages/web/src/lib/pricing";

describe("accounting history beyond a D1 result row", () => {
  it("preserves full device data and cost without a >2 MiB SQL value", async () => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      for (const migration of [
        "001-init",
        "009-device-aliases",
        "022-usage-evidence",
        "026-usage-accounting",
      ]) {
        sqlite.exec(readFileSync(`scripts/migrations/${migration}.sql`, "utf8"));
      }
      sqlite.exec("INSERT INTO users(id,email) VALUES ('history','history@test.invalid')");
      const queries: string[] = [];
      const prepare = (sql: string, params: SQLInputValue[] = []) => ({
        sql,
        bind: (...values: SQLInputValue[]) => prepare(sql, values),
        run: async () => sqlite.prepare(sql).run(...params),
        all: async () => {
          queries.push(sql);
          const results = sqlite.prepare(sql).all(...params);
          for (const row of results)
            for (const value of Object.values(row)) {
              if (typeof value === "string" && Buffer.byteLength(value) > 2 * 1024 * 1024)
                throw new Error("SQLITE_TOOBIG");
            }
          return { results, success: true };
        },
      });
      const db = {
        prepare,
        batch: async (statements: ReturnType<typeof prepare>[]) =>
          Promise.all(
            statements.map((s) =>
              s.sql.trimStart().toUpperCase().startsWith("SELECT") ? s.all() : s.run(),
            ),
          ),
      } as unknown as D1Database;
      await seedAccountingHistory(db, "history");
      const size = sqlite
        .prepare("SELECT SUM(length(groups_json)) AS bytes FROM usage_details")
        .get() as { bytes: number };
      expect(size.bytes).toBeGreaterThan(2 * 1024 * 1024);
      const daily = sqlite
        .prepare(`SELECT length(json_group_array(json(accounting_json))) AS bytes
        FROM (${ACCOUNTED_USAGE_SQL}) GROUP BY date(hour_start), source, model ORDER BY bytes DESC LIMIT 1`)
        .get("history", "2020-01-01", "2026-10-01") as { bytes: number };
      expect(daily.bytes).toBeGreaterThan(2 * 1024 * 1024);
      const pricing = buildPricingMap({
        dynamic: [
          {
            model: "openai/gpt-6-astra",
            provider: "OpenAI",
            displayName: null,
            route: "direct",
            contextWindow: null,
            origin: "models.dev",
            updatedAt: "2026-10-01",
            inputPerMillion: 10,
            outputPerMillion: 50,
            cachedPerMillion: 1,
            cacheWritePerMillion: 12.5,
          },
        ],
      });
      const usageResponse = await handleUsageRpc(
        {
          method: "usage.get",
          userId: "history",
          fromDate: "2020-01-01",
          toDate: "2026-10-01",
          tzOffset: -480,
          granularity: "day",
        },
        db,
      );
      expect(usageResponse.status).toBe(200);
      const { result: usageRows } = await usageResponse.json();
      const historyUsage = usageRows.filter((r: { source?: string }) => r.source === "codex");
      expect(
        historyUsage.reduce(
          (n: number, r: Parameters<typeof displayCounters>[0]) =>
            n + displayCounters(r).total_tokens,
          0,
        ),
      ).toBe(HISTORY_ROWS * 940);
      expect(usageRows.some((r: { source?: string }) => r.source === "pi")).toBe(true);

      const bundleResponse = await handleUsageRpc(
        {
          method: "usage.getDeviceUsageBundle",
          userId: "history",
          fromDate: "2020-01-01",
          toDate: "2026-10-01",
          tzOffset: -480,
          granularity: "day",
        },
        db,
      );
      expect(bundleResponse.status).toBe(200);
      const { result: bundle } = await bundleResponse.json();
      for (const rows of [bundle.summary, bundle.costDetails, bundle.timeline]) {
        const history = rows.filter(
          (r: { device_id?: string }) => r.device_id === "history-device",
        );
        expect(
          history.reduce(
            (n: number, r: Parameters<typeof displayCounters>[0]) =>
              n + displayCounters(r).total_tokens,
            0,
          ),
        ).toBe(HISTORY_ROWS * 940);
        expect(rows.some((r: { device_id?: string }) => r.device_id === "empty-details")).toBe(
          true,
        );
      }
      const costRow = bundle.costDetails.find(
        (r: { device_id?: string }) => r.device_id === "history-device",
      );
      expect(estimateUsageCost(costRow, pricing).totalCost).toBeCloseTo(HISTORY_ROWS * 0.004025);
      expect(costRow.accounting).toHaveLength(1);
      expect(costRow.accounting?.[0]?.groups).toHaveLength(1);
      expect(queries.every((sql) => !sql.includes("json_group_array"))).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});
