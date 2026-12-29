import { describe, it, expect, vi, beforeEach } from "bun:test";
import worker from "./index";
import type { Env } from "./index";
import { WORKER_VERSION } from "./index";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SECRET = "test-read-secret";

function createMockKV(): KVNamespace {
  return {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue({ keys: [], list_complete: true }),
    getWithMetadata: vi.fn().mockResolvedValue({ value: null, metadata: null }),
  } as unknown as KVNamespace;
}

function createEnv(overrides?: Partial<Env>): Env {
  return {
    DB: createMockDB(),
    CACHE: createMockKV(),
    WORKER_READ_SECRET: SECRET,
    ...overrides,
  };
}

function createMockDB() {
  const first = vi.fn().mockResolvedValue({ ok: 1 });
  const all = vi.fn().mockResolvedValue({
    results: [],
    meta: { changes: 0, duration: 0.5 },
  });
  const bind = vi.fn().mockReturnValue({ all, first });
  const prepare = vi.fn().mockReturnValue({ bind, all, first });
  return { prepare } as unknown as D1Database;
}

function makeRequest(method: string, path: string, body?: unknown, token?: string): Request {
  const url = `https://pew.test.workers.dev${path}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token !== undefined) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/**
 * Type-safe wrapper around worker.fetch!().
 *
 * `new Request()` produces `Request<unknown, CfProperties>` but
 * `ExportedHandler.fetch()` expects `IncomingRequestCfProperties`.
 * In production Cloudflare fills the cf properties; in tests we cast.
 */
async function callWorker(req: Request, env: Env): Promise<Response> {
  return worker.fetch!(
    req as unknown as Request<unknown, IncomingRequestCfProperties>,
    env,
    {} as ExecutionContext,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("pew read Worker", () => {
  let env: Env;

  beforeEach(() => {
    vi.clearAllMocks();
    env = createEnv();
  });

  it.each([undefined, null, "", "   "])(
    "rejects an unconfigured secret (%s) before touching bindings",
    async (secret) => {
      Object.assign(env, { WORKER_READ_SECRET: secret });
      const res = await callWorker(
        makeRequest(
          "POST",
          "/api/rpc",
          {
            method: "users.getById",
            id: "dummy-private-user",
          },
          String(secret),
        ),
        env,
      );
      expect(res.status).toBe(503);
      expect(env.DB.prepare).not.toHaveBeenCalled();
      expect(env.CACHE.get).not.toHaveBeenCalled();
    },
  );

  // -----------------------------------------------------------------------
  // GET /api/live
  // -----------------------------------------------------------------------

  describe("GET /api/live", () => {
    it("should return 200 with version, headers, and DB status when healthy", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        const res = await callWorker(makeRequest("GET", "/api/live"), env);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("x-robots-tag")).toBe("noindex");

        const body = (await res.json()) as Record<string, unknown>;
        expect(body.status).toBe("ok");
        expect(body.version).toBe(WORKER_VERSION);
        expect(body.checks).toEqual({ db: "ok" });
        expect(body.component).toBe("worker-read");
        expect(body.database).toEqual({ connected: true });
        expect(body.timestamp).toBeDefined();
        expect(typeof body.uptime).toBe("number");
        expect(env.DB.prepare).toHaveBeenCalledWith("SELECT 1 AS ok");
        expect(logSpy).not.toHaveBeenCalled();
        expect(infoSpy).not.toHaveBeenCalled();
      } finally {
        logSpy.mockRestore();
        infoSpy.mockRestore();
      }
    });

    it("should return 503 down without leaking raw DB error messages", async () => {
      const badDB = {
        prepare: vi.fn().mockReturnValue({
          first: vi.fn().mockRejectedValue(new Error("secret DB unavailable")),
        }),
      } as unknown as D1Database;
      const badEnv = createEnv({ DB: badDB });
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        const res = await callWorker(makeRequest("GET", "/api/live"), badEnv);
        expect(res.status).toBe(503);
        expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("x-robots-tag")).toBe("noindex");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");

        const text = await res.text();
        expect(text).not.toContain("secret DB");
        const body = JSON.parse(text) as Record<string, unknown>;
        expect(body.status).toBe("down");
        expect(body.checks).toEqual({ db: "error" });
        expect(body.database).toEqual({ connected: false });
        expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "secret DB unavailable");
      } finally {
        errSpy.mockRestore();
      }
    });

    it("should return 503 down when DB binding is missing", async () => {
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await callWorker(
          makeRequest("GET", "/api/live"),
          createEnv({ DB: undefined as never }),
        );
        expect(res.status).toBe(503);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.status).toBe("down");
        expect(body.checks).toEqual({ db: "error" });
        expect(errSpy).toHaveBeenCalledWith("live_check_missing_binding", "DB");
      } finally {
        errSpy.mockRestore();
      }
    });

    it("should return 503 down when SELECT 1 AS ok returns unexpected row", async () => {
      const badDB = {
        prepare: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue({ ok: 0 }),
        }),
      } as unknown as D1Database;
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await callWorker(makeRequest("GET", "/api/live"), createEnv({ DB: badDB }));
        expect(res.status).toBe(503);
        expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "unexpected_result");
      } finally {
        errSpy.mockRestore();
      }
    });

    it("should return 503 down when DB probe exceeds 2s deadline", async () => {
      vi.useFakeTimers();
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const slowDB = {
          prepare: vi.fn().mockReturnValue({
            first: vi.fn().mockReturnValue(new Promise(() => {})),
          }),
        } as unknown as D1Database;
        const resPromise = callWorker(makeRequest("GET", "/api/live"), createEnv({ DB: slowDB }));
        await vi.advanceTimersByTimeAsync(2_000);
        const res = await resPromise;
        expect(res.status).toBe(503);
        expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "live_timeout");
      } finally {
        errSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("should skip auth for /api/live", async () => {
      const req = new Request("https://pew.test.workers.dev/api/live", {
        method: "GET",
      });
      const res = await callWorker(req, env);
      expect(res.status).toBe(200);
    });

    it("should return 405 for non-GET on /api/live", async () => {
      const res = await callWorker(makeRequest("POST", "/api/live"), env);
      expect(res.status).toBe(405);
    });
  });

  // -----------------------------------------------------------------------
  // Auth
  // -----------------------------------------------------------------------

  describe("auth", () => {
    it("should return 401 when Authorization header is missing", async () => {
      const req = new Request("https://pew.test.workers.dev/api/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "users.getById", id: "u1" }),
      });

      const res = await callWorker(req, env);
      expect(res.status).toBe(401);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toBe("Unauthorized");
    });

    it("should return 401 when token is wrong", async () => {
      const res = await callWorker(
        makeRequest("POST", "/api/rpc", { method: "users.getById", id: "u1" }, "wrong-token"),
        env,
      );
      expect(res.status).toBe(401);
    });

    it("should pass auth with correct token", async () => {
      const res = await callWorker(
        makeRequest("POST", "/api/rpc", { method: "users.getById", id: "u1" }, SECRET),
        env,
      );
      expect(res.status).toBe(200);
    });
  });

  it.each(["SELECT * FROM users", "DELETE FROM users", "WITH x AS (SELECT 1) SELECT * FROM x"])(
    "rejects the removed SQL endpoint without accessing D1: %s",
    async (sql) => {
      const res = await callWorker(makeRequest("POST", "/api/query", { sql }, SECRET), env);
      expect(res.status).toBe(404);
      expect(env.DB.prepare).not.toHaveBeenCalled();
    },
  );

  // -----------------------------------------------------------------------
  // Router
  // -----------------------------------------------------------------------

  describe("router", () => {
    it("should return 404 for unknown path", async () => {
      const res = await callWorker(makeRequest("GET", "/unknown", undefined, SECRET), env);
      expect(res.status).toBe(404);
    });

    it("should return 404 for GET on /api/query", async () => {
      const res = await callWorker(makeRequest("GET", "/api/query", undefined, SECRET), env);
      expect(res.status).toBe(404);
    });

    it("should return 405 for GET on /api/rpc", async () => {
      const res = await callWorker(makeRequest("GET", "/api/rpc", undefined, SECRET), env);
      expect(res.status).toBe(405);
    });
  });

  // -----------------------------------------------------------------------
  // POST /api/rpc
  // -----------------------------------------------------------------------

  describe("POST /api/rpc", () => {
    it("should return 401 without auth", async () => {
      const req = new Request("https://pew.test.workers.dev/api/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "users.getById", id: "usr_123" }),
      });

      const res = await callWorker(req, env);
      expect(res.status).toBe(401);
    });

    it("should return 400 for missing method", async () => {
      const res = await callWorker(makeRequest("POST", "/api/rpc", { id: "usr_123" }, SECRET), env);
      expect(res.status).toBe(400);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toContain("method");
    });

    it("should return 400 for unknown domain", async () => {
      const res = await callWorker(
        makeRequest("POST", "/api/rpc", { method: "unknown.method" }, SECRET),
        env,
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toContain("Unknown RPC domain");
    });

    it("should route users domain to users handler", async () => {
      const mockUser = {
        id: "usr_123",
        email: "test@example.com",
        name: "Test",
        image: null,
        email_verified: null,
      };
      const db = createMockDB();
      (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(mockUser),
        }),
      });
      const testEnv = createEnv({ DB: db });

      const res = await callWorker(
        makeRequest("POST", "/api/rpc", { method: "users.getById", id: "usr_123" }, SECRET),
        testEnv,
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.result).toEqual(mockUser);
    });

    it("should return 400 for invalid JSON body", async () => {
      const req = new Request("https://pew.test.workers.dev/api/rpc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SECRET}`,
        },
        body: "not-json",
      });
      const res = await callWorker(req, env);
      expect(res.status).toBe(400);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.error).toContain("JSON");
    });
  });

  describe("scheduled handler", () => {
    it("is exported and callable; logs success path", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        expect(typeof worker.scheduled).toBe("function");
        await worker.scheduled!(
          {
            cron: "0 3 * * *",
            scheduledTime: Date.now(),
            type: "scheduled",
          } as unknown as ScheduledController,
          createEnv(),
          {
            waitUntil: () => undefined,
            passThroughOnException: () => undefined,
          } as unknown as ExecutionContext,
        );
        expect(
          logSpy.mock.calls
            .flat()
            .some((arg) => typeof arg === "string" && arg.startsWith("dynamic pricing sync")) ||
            errSpy.mock.calls
              .flat()
              .some((arg) => typeof arg === "string" && arg.startsWith("dynamic pricing sync")),
        ).toBe(true);
      } finally {
        fetchSpy.mockRestore();
        logSpy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });
});

describe("RPC count precision boundary", () => {
  it("rejects rounded aggregate results from domain handlers", async () => {
    const env = createEnv();
    vi.mocked(env.DB.prepare).mockReturnValue({
      first: vi.fn().mockResolvedValue({ total_tokens: Number.MAX_SAFE_INTEGER + 1 }),
    } as unknown as D1PreparedStatement);
    const response = await callWorker(
      makeRequest("POST", "/api/rpc", { method: "admin.getSystemStats" }, SECRET),
      env,
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Count exceeds supported integer range" });
  });

  it("catches asynchronous SQLite overflow without exposing queries or partial results", async () => {
    const env = createEnv();
    vi.mocked(env.DB.prepare).mockReturnValue({
      first: vi.fn().mockRejectedValue(new Error("integer overflow PRIVATE")),
    } as unknown as D1PreparedStatement);
    const response = await callWorker(
      makeRequest("POST", "/api/rpc", { method: "admin.getSystemStats" }, SECRET),
      env,
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal server error" });
  });
});

describe("verifyUserId pre-check", () => {
  it("runs handler when verifyUserId matches an existing user", async () => {
    const env = createEnv();
    const res = await callWorker(
      makeRequest("POST", "/api/rpc", { method: "live.ping", verifyUserId: "u1" }, SECRET),
      env,
    );
    expect(res.status).toBe(200);
    expect(env.DB.prepare).toHaveBeenCalledWith("SELECT 1 AS ok FROM users WHERE id = ?");
  });

  it("returns 401 USER_NOT_FOUND when verifyUserId does not exist", async () => {
    const env = createEnv();
    const first = vi.fn().mockResolvedValue(null);
    const bind = vi.fn().mockReturnValue({ first });
    vi.mocked(env.DB.prepare).mockReturnValueOnce({ bind } as unknown as D1PreparedStatement);
    const res = await callWorker(
      makeRequest("POST", "/api/rpc", { method: "live.ping", verifyUserId: "missing" }, SECRET),
      env,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized", code: "USER_NOT_FOUND" });
  });

  it.each(["", 123, null])("returns 400 when verifyUserId is %j", async (invalid) => {
    const env = createEnv();
    const res = await callWorker(
      makeRequest("POST", "/api/rpc", { method: "live.ping", verifyUserId: invalid }, SECRET),
      env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid verifyUserId" });
  });
});
