import webPkg from "./packages/web/package.json";

const version = String(webPkg.version);
const port = process.env.PORT || "7020";
const args = process.argv.slice(2);

function requestLocal(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(path, `http://127.0.0.1:${port}`), {
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
    headers: { Host: "pew.md", "X-Forwarded-Proto": "https" },
    ...init,
  });
}

async function runHealthcheck(): Promise<never> {
  try {
    const res = await requestLocal("/api/healthz");
    process.exit(res.ok ? 0 : 1);
  } catch {
    process.exit(1);
  }
}

async function runSmoke(expectedArch?: string): Promise<never> {
  if (process.platform !== "linux") {
    process.exit(1);
  }
  if (expectedArch && process.arch !== expectedArch) {
    process.exit(1);
  }
  if ((process.getuid?.() ?? 0) === 0) {
    process.exit(1);
  }
  if (process.env.NODE_OPTIONS) {
    process.exit(1);
  }

  const server = Bun.spawn([process.execPath], {
    cwd: "/app",
    stdout: "ignore",
    stderr: "ignore",
    env: process.env,
  });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const res = await requestLocal("/api/live", { signal: AbortSignal.timeout(2_000) });
        const live = (await res.json()) as {
          status?: string;
          checks?: { db?: string };
          component?: string;
          version?: string;
          database?: { connected?: boolean };
        };
        if (
          res.status === 503 &&
          res.headers.get("content-type") === "application/json; charset=utf-8" &&
          res.headers.get("cache-control") === "no-store" &&
          res.headers.get("x-robots-tag") === "noindex" &&
          res.headers.get("x-content-type-options") === "nosniff" &&
          live.status === "down" &&
          live.checks?.db === "error" &&
          live.component === "dashboard" &&
          live.version === version &&
          live.database?.connected === false
        ) {
          ready = true;
          break;
        }
      } catch {
        // Server may still be starting.
      }
      if (attempt < 29) {
        await Bun.sleep(500);
      }
    }
    if (!ready) {
      throw new Error("Startup health check failed");
    }

    const healthz = await requestLocal("/api/healthz");
    if (healthz.status !== 200 || healthz.headers.get("cache-control") !== "no-store") {
      throw new Error("Process healthz check failed");
    }

    const logo = await requestLocal("/logo-80.png");
    if (
      logo.status !== 200 ||
      !logo.headers.get("content-type")?.includes("image/png") ||
      (await logo.arrayBuffer()).byteLength === 0
    ) {
      throw new Error("Static asset check failed");
    }

    const ingest = await requestLocal("/api/ingest", { method: "POST", body: "" });
    if (ingest.status !== 401) {
      throw new Error("Unauthenticated ingest was not denied");
    }

    console.log("ok");
    process.exit(0);
  } catch {
    process.exit(1);
  } finally {
    server.kill();
    await server.exited;
  }
}

if (args.includes("--version")) {
  console.log(version);
  process.exit(0);
}

if (args.includes("--uid")) {
  console.log(String(process.getuid?.() ?? ""));
  process.exit(0);
}

if (args.includes("--healthcheck")) {
  await runHealthcheck();
}

if (args.includes("--smoke")) {
  const archIndex = args.indexOf("--arch");
  const expectedArch = archIndex !== -1 ? args[archIndex + 1] : undefined;
  await runSmoke(expectedArch);
}

await import("./packages/web/server.js");
