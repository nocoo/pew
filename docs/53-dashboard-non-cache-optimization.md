# 53 — Dashboard Non-Cache Optimization Report

Date: 2026-11-29
Scope: Non-cache end-to-end performance improvements across `@pew/web` and `@pew/worker-read` covering initial dashboard mount fan-out, Worker RPC serialization, SQLite view scans, accounting wire payloads, and client-side transformations.

> [!IMPORTANT]
> **Mandatory Deployment Order**: `@pew/worker-read` (`wrangler deploy` in `packages/worker-read`) **MUST** be deployed to Cloudflare **before** the updated `@pew/web` build rolls out. Web now calls new/changed RPC contracts (`usage.getHourlyProfile`, `usage.getDeviceUsageBundle`, `verifyUserId` pre-check in `handleRpc`, and `cli_upgrade_notice_seen_at` on `users.getById`), and legacy individual device RPCs (`usage.getDeviceSummary`, `usage.getDeviceCostDetails`, `usage.getDeviceTimeline`) were removed without compatibility shims.

---

## Commit Inventory (3 Phases, 8 Implementation Commits)

| Phase   | Commit     | Summary                                                                                              |
| ------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| Phase 1 | `335c2f4b` | `perf(web): fix O(N^2) accounting spread, lazy-derive usage hook, and dedupe useAdmin`               |
| Phase 1 | `9bdfe6f2` | `perf(worker-read,web): add lightweight usage.getHourlyProfile RPC and API route`                    |
| Phase 1 | `98264370` | `perf(web): eliminate redundant dashboard, devices, hourly, and sessions API requests`               |
| Phase 2 | `180ba3df` | `perf(worker-read): compact accounting annotations by pricing equivalence class`                     |
| Phase 2 | `6f62ff33` | `perf(worker-read,web): bundle by-device RPC via D1 batch and parallelize serial routes`             |
| Phase 2 | `34d52a9c` | `perf(worker-read,web): fold session user-existence verification into hot read RPCs`                 |
| Phase 3 | `336a38cc` | `perf(worker-read): eliminate usage_totals view scans in admin storage and seasons RPCs`             |
| Phase 3 | `8ec93c9a` | `perf(web,worker-read): skip D1 REST write on seen cli-upgrade-notice and bound root metadata fetch` |

---

## Measured Benchmark (Before vs After)

Synthetic local `bun:sqlite` fixture (identical before and after): 20 users; `u1` holds 3,840 `usage_records` and 3,840 distinct `usage_details` across 120 days × 2 devices × 2 sources × 2 models × 4 buckets/day; `u2..u20` hold 50 usage rows each; 1 team registered in 1 active season.

### 1. Worker RPC Execution Time & Payload Size

| Workload                            | Before                                                                                                             | After                                                                                                       | Delta                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `usage.get` (day, 480 rows)         | `28.28 ms` / `1,547,760 B`                                                                                         | `63.94 ms` / `468,492 B`                                                                                    | `-69.7%` bytes (`+35.66 ms` worker JS compaction CPU)           |
| Dashboard Insights hourly chart     | `22.69 ms` / `1,922,124 B` (`usage.get` half-hour, 1,920 rows)                                                     | `3.25 ms` / `396 B` (`usage.getHourlyProfile`, 8 buckets)                                                   | `-85.7%` DB time, **`-99.98%` bytes**                           |
| Device analytics (`by-device`, day) | `109.87 ms` / `8,535,572 B` across **3 RPCs** (`summary=2,831,120`, `costDetails=2,831,924`, `timeline=2,872,528`) | `96.24 ms` / `228,297 B` in **1 `db.batch` RPC** (`summary=2,157`, `costDetails=7,449`, `timeline=218,641`) | `-12.4%` local time, **`-97.33%` bytes**, `-2` Worker HTTP RTTs |
| `admin.getStorageStats` (20 users)  | `34.46 ms` / `6,659 B` (4× `usage_totals` scans + `LEFT JOIN usage_details`)                                       | `2.03 ms` / `6,629 B` (1× `usage_bases` scan, no `usage_details`)                                           | **`-94.1%` (`16.9×` faster)**                                   |
| `seasons.getTeamTokens`             | `18.97 ms` / `186 B` (`usage_totals` + `LEFT JOIN usage_details`)                                                  | `4.01 ms` / `183 B` (`usage_bases` only, no `usage_details`)                                                | **`-78.9%` (`4.7×` faster)**                                    |

### 2. Query Plan Verification (`EXPLAIN QUERY PLAN`)

- `admin.getStorageStats`:
  - **Before**: 4 separate materialized subqueries (`dev_cnt`, `tok`, `tok7`, `tok30`) against `usage_totals`, each forcing a `SCAN usage_records` / `SCAN usage_evidence` + `LEFT JOIN usage_details`.
  - **After**: 1 materialized subquery `tok` against `usage_bases` with single `SCAN usage_records` + `SCAN usage_evidence` and conditional `SUM(CASE WHEN hour_start >= ? ...)`, eliminating 3 redundant table passes and all `usage_details` lookups.
- `seasons.getTeamTokens`:
  - **Before**: `MATERIALIZE usage_totals` with `LEFT JOIN usage_details`.
  - **After**: `MATERIALIZE usage_bases` reading only `usage_records` and `usage_evidence` (`SEARCH ur USING AUTOMATIC PARTIAL COVERING INDEX (user_id=?)`).

### 3. Client CPU & Initial-Load Request Budget

| Metric                                                                                  | Before                                                                                                                         | After                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toModelAggregates(1920 rows)`                                                          | `10.42 ms` (plus `O(N^2)` spread allocations on multi-annotation merges)                                                       | `7.76 ms` (**`-25.5%`**, `Array.push` in `usage-transforms.ts`, single `displayCounters` call in `usage-helpers.ts`)                                                                                                                                                              |
| `/dashboard` (`All Time`, initial load)                                                 | 6 usage/device API calls (`usage`×5 + `by-device`) + `admin/check` re-fetched on focus + D1 REST write on `cli-upgrade-notice` | 2 primary calls (`/api/usage`, `/api/usage/hourly-profile`); `yearData` reused from `All Time`; `WoW`/`MoM`/`Forecast` derived from `daily` records; `Weekday/Weekend` derived from `daily`; `Device` tab lazy-loaded; `cli-upgrade-notice` skips D1 REST write when already seen |
| `/devices` (initial load)                                                               | 2 calls (`by-device` + redundant unscoped `usage?granularity=day` before `effectiveDevice` resolves)                           | 1 initial `/api/usage/by-device`; `useUsageData` gated by `enabled: Boolean(effectiveDevice)` and `derive: false`                                                                                                                                                                 |
| `/hourly-usage` (initial load)                                                          | 4 calls (`usage` 72h half-hour + `usage` 30d half-hour + `by-device`×2)                                                        | 3 calls (single 30d `useUsageData` slices 72h `recentRecords`, `derive: false`)                                                                                                                                                                                                   |
| `/sessions` (initial load)                                                              | 4 calls (`sessions` + `usage` day + `usage` half-hour + eager `by-device`)                                                     | 2 initial calls (`sessions` + `usage` half-hour `derive: false`); `useDeviceData` lazy-loaded on `"By Device"` tab                                                                                                                                                                |
| Hot Read Auth RTTs (`usage`, `hourly-profile`, `by-device`, `sessions`, `GET /devices`) | 2 serial Worker RPCs (`users.getById` then data RPC)                                                                           | **1 Worker RPC** (`resolveUser(req, { deferDbCheck: true })` passes `verifyUserId` into the data RPC)                                                                                                                                                                             |
| Root HTML SSR metadata (`hexlyShare`)                                                   | Unbounded uncached `fetch("https://hexly.ai/api/share/pew.json")` on every SSR render                                          | Cached 24h (`next: { revalidate: 86400 }`) with 2s abort timeout (`AbortSignal.timeout(2000)`)                                                                                                                                                                                    |

---

## Tradeoffs & Risks (损益分析)

1. **Worker JS Compaction CPU vs Wire Bandwidth (`180ba3df`)**:
   - _Gain_: Compacting `AccountingAnnotation[]` by pricing equivalence class (`origin`, `model`, `provider`, `route`, `service_tier`, `quality`, `contextBand` at `200k`/`272k`, null-count mask, `request_count` nullness) slashes `usage.get(day)` JSON by `69.7%` and `by-device` total JSON by `97.3%`.
   - _Cost_: `mergeUsageRows` + JS sorting added ~35 ms local JS CPU when compacting 3,840 unique annotations (`28.28 ms` -> `63.94 ms` in-memory). On WAN Cloudflare Worker -> VPS -> Browser paths, saving 1–8 MB of JSON parsing & transfer overwhelmingly dominates +35 ms of V8 isolate CPU, and keeps `by-device` responses far under memory/wire limits.
   - _Constraint_: Compaction preserves exact `200k`/`272k` pricing tier boundaries (`contextBand`) plus min/max context tokens inside each band. Future pricing sources introducing arbitrary custom context-window thresholds inside a single band would require adding those thresholds to `contextBand()`.
2. **Lazy Breakdown Tabs (`98264370`)**:
   - _Gain_: `/dashboard` (`Device` breakdown tab) and `/sessions` (`By Device` tab) no longer execute heavy `by-device` queries on initial mount.
   - _Cost_: First click on the `Device` / `By Device` tab incurs 1 network round-trip (~loading spinner until `useDeviceData` resolves, cached in SWR thereafter).
3. **Hard-Cut Batch RPC & Deferred Auth (`6f62ff33`, `34d52a9c`)**:
   - _Gain_: Cuts `by-device` Worker calls from 3+1 auth (4 serial/semi-serial RPCs) down to **1** `Promise.all([getDeviceUsageBundle, loadPricingMap])` pair; removes 1 serial `users.getById` WAN RTT from every hot dashboard read route.
   - _Cost_: Zero backward-compatibility layer for removed RPCs (`usage.getDeviceSummary`, `usage.getDeviceCostDetails`, `usage.getDeviceTimeline`); `worker-read` deployment **must** precede Web deployment. Additionally, routes using `deferDbCheck: true` still check `SELECT 1 FROM users WHERE id = ?` inside `worker-read`, returning HTTP 401 (`UserNotFoundError`) if a deleted user holds a live cookie.
4. **Seen Upgrade Notice Fast-Path (`8ec93c9a`)**:
   - _Gain_: Eliminates the D1 REST write (`UPDATE users ...`) triggered on `/api/cli-upgrade-notice` on every dashboard page load once a user has dismissed/claimed the notice.
   - _Cost_: Notice check depends on `cli_upgrade_notice_seen_at` returned by `users.getById` on `/api/cli-upgrade-notice`; `/api/cli-upgrade-notice` itself keeps `resolveUser(request)` (non-deferred) deliberately so `cliUpgradeNoticeSeenAt` is populated.
5. **Overview Growth Windows & `Today` Timezone Edge (`98264370`)**:
   - _Gain_: Eliminates `wowData` and avoids `momData` on `All Time`, `6m`, and `3m` periods; daily buckets suffice for `computeWoWGrowth`, `computeMoMGrowth`, and `forecastMonthlyCost`.
   - _Cost_: On `1m`, `momData` still runs (`days: 62, granularity: "day", derive: false`) so `MoM` comparison and monthly forecast retain a full 2-month window.
