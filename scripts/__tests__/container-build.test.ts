import { readFileSync } from "node:fs";
import { describe, expect, it } from "bun:test";

const source = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const dockerfile = source("Dockerfile");

describe("production container", () => {
  it("builds without application credentials or test switches", () => {
    expect([...dockerfile.matchAll(/^ARG (\w+)/gm)].map((match) => match[1])).toEqual([
      "NODE_VERSION",
    ]);
    expect(dockerfile).not.toMatch(/CF_|AUTH_|WORKER_|E2E_|TOKEN|SECRET|--mount=type=secret/);
    expect(dockerfile).toContain("RUN bun install --frozen-lockfile");
    expect(dockerfile).toContain("COPY --from=oven/bun:1.5.0");
    expect(dockerfile).toContain("node ./node_modules/.bin/next build");
  });

  it("compiles a standalone Bun AOT binary into a nonroot distroless runner", () => {
    expect(dockerfile).toContain("scripts/fix-standalone-swc-helpers.ts --required");
    expect(dockerfile).toContain("bun build --compile --aot --trim");
    expect(dockerfile).toContain("--no-compile-autoload-dotenv");
    expect(dockerfile).toContain("--no-compile-autoload-bunfig");
    expect(dockerfile).toContain("--asset packages/web/.next");
    expect(dockerfile).toContain("--asset packages/web/public");
    expect(dockerfile).toContain("--outfile /app/pew");
    expect(dockerfile).toContain(
      "FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runner",
    );
    expect(dockerfile).toContain("COPY --from=builder --chown=nonroot:nonroot /app/pew /app/pew");
    expect(dockerfile).toContain('ENTRYPOINT ["/app/pew"]');
    expect(dockerfile).toContain("ENV NODE_ENV=production");
    expect(dockerfile).toContain("ENV PORT=7020");
  });

  it("excludes credentials and generated state at every workspace depth", () => {
    const rules = source(".dockerignore").trim().split("\n");
    expect(rules[0]).toBe("**");
    expect(rules).toEqual(
      expect.arrayContaining([
        "!package.json",
        "!bun.lock",
        "!tsconfig.json",
        "!packages/",
        "!packages/**",
        "!scripts/",
        "!scripts/container-main.ts",
        "!scripts/fix-standalone-swc-helpers.ts",
        "**/.env*",
        "**/.dev.vars*",
        "**/*.pem",
        "**/*.key",
        "**/node_modules",
        "**/.next*",
        "**/dist",
        "**/.cloudflare",
      ]),
    );
    expect(rules.slice(rules.indexOf("**/.env*") + 1).some((rule) => rule.startsWith("!"))).toBe(
      false,
    );
  });
});
