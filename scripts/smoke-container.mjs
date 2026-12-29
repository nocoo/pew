import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export function smokeContainer(image, run = execFileSync) {
  const name = `pew-smoke-${randomUUID()}`;
  try {
    run(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "none",
        "--pull",
        "never",
        "--platform",
        "linux/amd64",
        "--env",
        "AUTH_SECRET=pew-container-smoke-not-a-production-secret",
        "--env",
        "NEXTAUTH_URL=https://pew.md",
        "--env",
        "CF_ACCOUNT_ID=smoke",
        "--env",
        "CF_D1_DATABASE_ID=smoke",
        "--env",
        "CF_D1_API_TOKEN=smoke",
        "--env",
        "WORKER_READ_URL=http://127.0.0.1:9",
        "--env",
        "WORKER_READ_SECRET=smoke",
        image,
        "--smoke",
        "--arch",
        "x64",
      ],
      { timeout: 120_000, stdio: "pipe" },
    );
  } catch {
    throw new Error("Container smoke failed");
  } finally {
    try {
      run("docker", ["rm", "--force", name], { timeout: 10_000, stdio: "pipe" });
    } catch {
      // --rm already removes the container after a normal exit.
    }
  }
}

export async function verifyStartup({ expectedVersion, fetchImpl = fetch, sleep = delay }) {
  const request = (path, options = {}) =>
    fetchImpl(new URL(path, "http://127.0.0.1:7020"), {
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
      headers: { Host: "pew.md", "X-Forwarded-Proto": "https" },
      ...options,
    });
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await request("/api/live");
      const live = await response.json();
      if (
        response.status === 503 &&
        response.headers.get("content-type") === "application/json; charset=utf-8" &&
        response.headers.get("cache-control") === "no-store" &&
        response.headers.get("x-robots-tag") === "noindex" &&
        response.headers.get("x-content-type-options") === "nosniff" &&
        live.status === "down" &&
        live.checks?.db === "error" &&
        live.component === "dashboard" &&
        live.version === expectedVersion &&
        live.database?.connected === false
      ) {
        ready = true;
        break;
      }
    } catch {
      // The process may not have bound its listener yet.
    }
    if (attempt < 29) await sleep(1_000);
  }
  if (!ready) throw new Error("Startup health check failed");
  const logo = await request("/logo-80.png");
  assert(
    logo.status === 200 && logo.headers.get("content-type")?.includes("image/png"),
    "Static asset check failed",
  );
  assert((await logo.arrayBuffer()).byteLength > 0, "Static asset is empty");
  assert(
    (await request("/api/ingest", { method: "POST", body: "" })).status === 401,
    "Unauthenticated ingest was not denied",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    assert(process.argv[2], "An existing local image is required");
    smokeContainer(process.argv[2]);
    console.log("Pew Linux AOT/startup smoke passed (isolated, no production credentials)");
  } catch {
    console.error("Pew container smoke failed");
    process.exitCode = 1;
  }
}
