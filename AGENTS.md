# pew

Bun-workspaces monorepo tracking AI coding tool usage across a CLI (`@nocoo/pew`), Next.js dashboard (`@pew/web`), and two Cloudflare Workers.
Docs: [README](README.md) · [Operations](docs/49-agent-operations.md) · [E2E Isolation](docs/32-local-e2e-isolation.md) · [jp2 Migration](docs/52-jp2-migration.md) · [Web Rules](packages/web/AGENTS.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- `bun run build` builds `@pew/core` + `@pew/web` only; run `bun run --cwd packages/cli build` before npm publish.
- Workers (`packages/worker` = `pew-ingest`, `packages/worker-read` = `pew`) use `cf@1.0.0` + `cloudflare.config.ts` + `vite.config.ts` (Build Output v1 at `.cloudflare/output/v1/workers/default/`): run `cf workers types`, `cf dev`, `cf build`, `cf deploy --prebuilt --dry-run` inside each worker dir; D1 migrations use UUID (`cf d1 migrations apply 5c00ebbf-a0ed-49d9-a64f-5712c272e96f --dir scripts/migrations`).
- Build `@pew/core` (`bun run --cwd packages/core build`) before typecheck, unit, or E2E on a fresh tree; web env names live in `packages/web/.env.example`.
- E2E lanes (`test:e2e` on `:17020`, `test:e2e:ui` on `:27020`) require an env-free clone (no `.env*`) and fail on port conflict; CLI E2E is `test:e2e:cli`.
- Fresh worktrees inherit `.githooks/` once `git config core.hooksPath .githooks` is set; `pre-commit` runs `bun fmt --staged`, `bun lint --staged`, index-snapshot `bun check` + `bun test --coverage`, and `gitleaks`; `pre-push` rejects `.env*` files and runs L3/L4/G2 on branch and tag pushes.
- Never use `bun run release` for scoped releases — it bumps every package and Worker and pushes without prompting.

## Invariants

- **Sources**: 9 active `SOURCES` (Antigravity, Claude Code, Codex, Copilot CLI, Grok, Hermes, OpenCode, OpenClaw, Pi); `VALID_SOURCES` keeps retired history.
- **Retired ingest**: exact retired identities are acked and ignored (no writes) so mixed-source batches never block active uploads.
- **Read-only raw data**: never modify, delete, or move original AI-tool logs/SQLite; pew writes only under `~/.config/pew/`.
- **Idempotency & recovery**: isolate parsers; `pew reset && pew sync` uses `ON CONFLICT` upserts (never summed); preserve rewind, cursor recovery, tombstones.
- **Privacy & fixtures**: never upload raw conversation bodies or commit raw logs or real CLI state in fixtures.
- **Auth & RPC**: preserve Google login, invite/device flows, bearer auth, server secrets, thin routes, MVVM; web reads use `worker-read` `DbRead` RPC only.
- **DateTime (UTC-in, local-out)**: store/compute strictly UTC in D1/Workers/CLI (`deriveSeasonStatus()`); convert locally in UI (`tzOffset`), compare epoch ms.
- **Build & standalone**: `@pew/core` is zero-dep `import type` only; preserve standalone `public/`, `.next/static`, `scripts/fix-standalone-swc-helpers.ts`.
- **Scoped versions**: root and `packages/web` share Web version; CLI, core, and Workers version independently.
- **Prod deploy**: `main` push triggers `pipeline.yml` Docker CD to jp2 `/opt/pew` (never `railway up`); Worker/schema changes need `cf build && cf deploy --prebuilt` + check.
- **Liveness**: For `/api/live` and monitoring setup, use `system1-live` (`D` class Docker web + `B2` Workers, 2,000 ms deadline, no in-memory health cache).
- **jp2 & Railway**: retain stopped Railway rollback assets; shared Caddy uses `SIGUSR1` hot reload only (never restart).

## Quality Exceptions

Follows `system1-quality` ([quality-slots.yml](.github/workflows/quality-slots.yml)); `pipeline.yml` chains `quality` -> Docker CD on `main` (plus `admission-primitive.yml`).

- `L2 Runtime`: `N/A` (API/Worker HTTP runs in `L3 Integration`; CLI pipeline runs in `test:e2e:cli`).
- `P1 Package`: `enforced` for Web container smoke in CI; `@nocoo/pew` npm publish check is `manual`.
- `L1 Unit`: >=90% aggregate lines/functions via `bun test --coverage` + `base-ci` `bun-test` (`lcov_gate.ts`); Bun LCOV omits `BRF/BRH` branch counts and `bunfig.toml` excludes `scripts/**`, `.tsx` views, client hooks, thin auth/proxy/R2/RPC adapters, and CLI orchestrators.
- `S2 Lint` gaps: `bun lint` lacks Biome's `css/*` / `html/*` rules, `performance/noDelete`, and `security/noSecrets` (secrets are covered by G1 `gitleaks`).
- `S1 Types`: `bun check --no-script` checks all packages and `tsconfig.e2e.json`; `typescript` remains installed because `next build` and `@pew/core`/`@pew/cli` emit require it (`@pew/worker` and `@pew/worker-read` exclude `*.test.ts` so `@cloudflare/workers-types` stays pure).

## Skills

- `ponytail-audit` ([SKILL.md](.agents/skills/ponytail-audit/SKILL.md)): read-only accounting/complexity audit via `sh scripts/ponytail-audit.sh` (JSON stdout).

## Resources & Isolation

| Lane        | Endpoint / State                                              | Boundary                                                   |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| Dev         | `127.0.0.1:7020`, `packages/web/.env.local`, `~/.config/pew/` | Daily state; CLI mutates config; preserve server           |
| API E2E     | `127.0.0.1:17020`, temp D1/KV + source Workers                | Env-free clone; build `@pew/core` first; fails on conflict |
| Browser E2E | `127.0.0.1:27020`, seeded D1/KV + source Workers              | Isolated Playwright lane; loopback only, no cloud secrets  |
| Prod        | `https://pew.md` (jp2 `/opt/pew`), Workers/D1                 | Read-only checks unless deploy/publish is authorized       |
