import { describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { ensurePortFree, runLocalE2e, startLocalBindings } from "../e2e-utils";

describe("E2E process isolation", () => {
  it.each(["api", "ui"] as const)(
    "tolerates missing %s output without hiding other cleanup errors",
    async (tier) => {
      const root = mkdtempSync(join(tmpdir(), "pew-output-cleanup-"));
      const removePath = fs.rmSync;
      const missing = join(root, "already-removed");
      const denied = Object.assign(new Error("synthetic cleanup permission denied"), {
        code: "EACCES",
      });
      const listeners = new Map(
        ["SIGINT", "SIGTERM"].map((event) => [event, new Set(process.listeners(event))]),
      );
      let failRemoval = false;
      const remove = vi.spyOn(fs, "rmSync").mockImplementation((_path, options) => {
        if (failRemoval) throw denied;
        removePath(missing, options);
      });
      const list = vi.spyOn(fs, "readdirSync").mockReturnValue([]);
      const env = {
        NODE_ENV: "development",
        RESOURCE_ENV: "test",
        E2E_SKIP_AUTH: "true",
        CF_ACCOUNT_ID: "pew-local-test",
        CF_D1_DATABASE_ID: "pew-local-test",
        CF_D1_API_TOKEN: "synthetic",
        PEW_LOCAL_D1_URL: "http://127.0.0.1:12345",
        WORKER_INGEST_URL: "http://127.0.0.1:12345/ingest",
        WORKER_READ_URL: "http://127.0.0.1:12345",
        PEW_TEST_RUN_ID: "owned-run",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({
            success: true,
            result: [
              {
                results: [
                  { key: "env", value: "test" },
                  { key: "run", value: "owned-run" },
                ],
              },
            ],
          }),
        ),
      );
      const spawnSpy = vi.spyOn(Bun, "spawn").mockImplementation(((
        command: string[],
        options: { ipc?: (message: unknown) => void },
      ) => {
        const exit = Promise.withResolvers<number>();
        const child = {
          pid: 123456,
          exitCode: null as number | null,
          exited: exit.promise,
          kill() {
            this.exitCode = 0;
            exit.resolve(0);
          },
          send() {
            this.kill();
          },
        };
        if (options.ipc) queueMicrotask(() => options.ipc?.({ env, state: root }));
        else if (!command.includes("dev")) child.kill();
        return child;
      }) as unknown as typeof Bun.spawn);
      const sleepSpy = vi.spyOn(Bun, "sleep").mockImplementation(async () => {});
      try {
        await expect(runLocalE2e(tier)).resolves.toBe(0);
        expect(remove).toHaveBeenCalledExactlyOnceWith(
          join("packages/web", tier === "api" ? ".next-e2e" : ".next-e2e-ui"),
          { recursive: true, force: true },
        );
        expect(existsSync(root)).toBe(true);
        failRemoval = true;
        await expect(runLocalE2e(tier)).rejects.toBe(denied);
      } finally {
        for (const [event, original] of listeners) {
          for (const listener of process.listeners(event))
            if (!original.has(listener)) process.removeListener(event, listener);
        }
        spawnSpy.mockRestore();
        sleepSpy.mockRestore();
        remove.mockRestore();
        list.mockRestore();
        vi.unstubAllGlobals();
        removePath(root, { recursive: true });
      }
    },
  );

  it.each([false, true])("bounds no-IPC startup and disposal (abort=%s)", async (interrupt) => {
    let exit: (code: number) => void;
    const exited = new Promise<number>((done) => {
      exit = done;
    });
    const child = { pid: 123456, exitCode: null, exited, send: vi.fn() };
    const spawnChild = vi.fn(() => child);
    const spawnSpy = vi
      .spyOn(Bun, "spawn")
      .mockImplementation(spawnChild as unknown as typeof Bun.spawn);
    vi.stubEnv("CI", "true");
    vi.stubEnv("PEW_SYNTHETIC_PARENT_SECRET", "must-not-forward");
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      exit(137);
      return true;
    });
    try {
      const abort = new AbortController();
      const pending = startLocalBindings(abort.signal, 20);
      if (interrupt) abort.abort(new Error("synthetic interruption"));
      await expect(pending).rejects.toThrow("disposal timed out");
      expect(child.send).toHaveBeenCalledWith("dispose");
      expect(kill).toHaveBeenCalledExactlyOnceWith(-123456, "SIGKILL");
      expect(spawnChild).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ env: expect.objectContaining({ CI: "true" }) }),
      );
      expect(spawnChild).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          env: expect.not.objectContaining({ PEW_SYNTHETIC_PARENT_SECRET: "must-not-forward" }),
        }),
      );
    } finally {
      spawnSpy.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      kill.mockRestore();
    }
  });

  it("refuses an occupied port without killing its owner", async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing bound test port");
      await expect(ensurePortFree(String(address.port))).rejects.toThrow();
      expect(server.listening).toBe(true);
      await expect(ensurePortFree("17020; unsafe")).rejects.toThrow("Invalid");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("rejects daily environment files before creating a database", async () => {
    const root = mkdtempSync(join(tmpdir(), "pew-env-test-"));
    try {
      writeFileSync(join(root, ".env.local"), "AUTH_SECRET=synthetic-test-only\n");
      const child = spawn(
        "bun",
        [
          "--no-env-file",
          "-e",
          `import {assertNoLocalEnv} from ${JSON.stringify(join(import.meta.dirname, "../e2e-utils.ts"))}; assertNoLocalEnv();`,
        ],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      const code = await new Promise((done) => child.once("close", done));
      expect(code).not.toBe(0);
      expect(stderr).toContain("refuses local environment files");
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

describe.concurrent("E2E subprocess cleanup", () => {
  it("cleans migrated state when interrupted before binding startup", async () => {
    const root = mkdtempSync(join(tmpdir(), "pew-signal-test-"));
    const child = spawn("bun", ["--no-env-file", "scripts/run-e2e.ts"], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        TMPDIR: root,
        E2E_PORT: "37020",
        PEW_E2E_DIST_DIR: ".next-e2e-signal-test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise<number | null>((done) => child.once("close", done));
    try {
      let output = "";
      child.stdout.on("data", (data) => {
        output += data;
      });
      child.stderr.on("data", (data) => {
        output += data;
      });
      const started = Date.now();
      while (!readdirSync(root).some((name) => name.startsWith("pew-e2e-"))) {
        if (child.exitCode !== null || Date.now() - started > 10_000)
          throw new Error(`No owned state created: ${output}`);
        await new Promise((done) => setTimeout(done, 50));
      }
      child.kill("SIGTERM");
      expect(await exited, output).not.toBe(0);
      expect(
        readdirSync(root).filter((name) => name.startsWith("pew-e2e-")),
        output,
      ).toEqual([]);
      expect(existsSync(root)).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
      rmSync(root, { recursive: true, maxRetries: 3, retryDelay: 100 });
    }
  }, 30_000);

  it("cleans D1 and the listener after a started server is interrupted", async () => {
    const root = mkdtempSync(join(tmpdir(), "pew-started-test-"));
    const child = spawn("bun", ["--no-env-file", "scripts/run-e2e.ts"], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        TMPDIR: root,
        E2E_PORT: "37021",
        PEW_E2E_DIST_DIR: ".next-e2e-started-test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise<number | null>((done) => child.once("close", done));
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    try {
      const started = Date.now();
      while (!output.includes("Local:")) {
        if (child.exitCode !== null || Date.now() - started > 70_000)
          throw new Error(`Server did not start: ${output}`);
        await new Promise((done) => setTimeout(done, 50));
      }
      child.kill("SIGTERM");
      expect(await exited, output).not.toBe(0);
      expect(
        readdirSync(root).filter((name) => name.startsWith("pew-e2e-")),
        output,
      ).toEqual([]);
      await expect(ensurePortFree("37021")).resolves.toBeUndefined();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
      rmSync(root, { recursive: true, maxRetries: 3, retryDelay: 100 });
    }
  }, 90_000);

  it("cleans D1 when the Next process fails to start", async () => {
    const root = mkdtempSync(join(tmpdir(), "pew-start-failure-"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const realNode = Bun.which("node");
    if (!realNode) throw new Error("node is required");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\ncase "$1" in */next/dist/bin/next) exit 23;; esac\nexec ${JSON.stringify(realNode)} "$@"\n`,
      { mode: 0o755 },
    );
    const child = spawn("bun", ["--no-env-file", "scripts/run-e2e.ts"], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        TMPDIR: root,
        E2E_PORT: "37022",
        PEW_E2E_DIST_DIR: ".next-e2e-fail-test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise<number | null>((done) => child.once("close", done));
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    try {
      expect(await exited, output).not.toBe(0);
      expect(output).toContain("E2E server exited 23");
      expect(
        readdirSync(root).filter((name) => name.startsWith("pew-e2e-")),
        output,
      ).toEqual([]);
      await expect(ensurePortFree("37022")).resolves.toBeUndefined();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
      rmSync(root, { recursive: true, maxRetries: 3, retryDelay: 100 });
    }
  }, 90_000);
});
