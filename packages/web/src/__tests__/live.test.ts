import { describe, it, expect, vi, beforeEach } from "bun:test";
import { createMockDbRead } from "./test-utils";
import { withDeadline } from "@/lib/live-health";

vi.mock("@/lib/db", () => ({
  getDbRead: vi.fn(),
  getDbWrite: vi.fn(),
  resetDb: vi.fn(),
}));

vi.mock("@/lib/version", () => ({
  APP_VERSION: "1.2.3",
}));

const { getDbRead: initialGetDbRead } = (await import("@/lib/db")) as unknown as {
  getDbRead: ReturnType<typeof vi.fn>;
};
let getDbRead: ReturnType<typeof vi.fn> = initialGetDbRead;

describe("GET /api/live", () => {
  let GET: () => Promise<Response>;

  beforeEach(async () => {
    vi.resetModules();

    vi.doMock("@/lib/db", () => ({
      getDbRead: vi.fn(),
      getDbWrite: vi.fn(),
      resetDb: vi.fn(),
    }));
    vi.doMock("@/lib/version", () => ({
      APP_VERSION: "1.2.3",
    }));

    const mod = await import("@/app/api/live/route");
    GET = mod.GET;

    const freshDb = (await import("@/lib/db")) as unknown as {
      getDbRead: ReturnType<typeof vi.fn>;
    };
    getDbRead = freshDb.getDbRead;
  });

  it("returns 200 with B2 contract fields and required headers without success logging", async () => {
    const mockDbRead = createMockDbRead();
    mockDbRead.ping.mockResolvedValue(undefined);
    getDbRead.mockResolvedValue(mockDbRead);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    try {
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");

      const body = (await res.json()) as Record<string, unknown>;
      expect(body.status).toBe("ok");
      expect(body.version).toBe("1.2.3");
      expect(body.checks).toEqual({ db: "ok" });
      expect(body.component).toBe("dashboard");
      expect(typeof body.uptime).toBe("number");
      expect(new Date(body.timestamp as string).toISOString()).toBe(body.timestamp as string);
      expect(body.database).toEqual({ connected: true });
      expect(Object.keys(body).sort()).toEqual([
        "checks",
        "component",
        "database",
        "status",
        "timestamp",
        "uptime",
        "version",
      ]);
      expect(logSpy).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  it("never caches DB health across consecutive probes", async () => {
    const mockDbRead = createMockDbRead();
    mockDbRead.ping.mockResolvedValue(undefined);
    getDbRead.mockResolvedValue(mockDbRead);

    const first = await GET();
    const second = await GET();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(mockDbRead.ping).toHaveBeenCalledTimes(2);
  });

  it("returns 503 down without leaking raw DB error messages", async () => {
    const mockDbRead = createMockDbRead();
    mockDbRead.ping.mockRejectedValue(new Error("secret token is not ok for this account"));
    getDbRead.mockResolvedValue(mockDbRead);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const res = await GET();
      expect(res.status).toBe(503);
      expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");

      const text = await res.text();
      expect(text).not.toContain("secret token");
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body.status).toBe("down");
      expect(body.checks).toEqual({ db: "error" });
      expect(body.database).toEqual({ connected: false });
      expect(Object.keys(body).sort()).toEqual([
        "checks",
        "component",
        "database",
        "status",
        "timestamp",
        "uptime",
        "version",
      ]);
      expect(errSpy).toHaveBeenCalledWith(
        "live_check_db_failed",
        "secret token is not ok for this account",
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  it("handles non-Error throw from D1", async () => {
    const mockDbRead = createMockDbRead();
    mockDbRead.ping.mockRejectedValue("string error");
    getDbRead.mockResolvedValue(mockDbRead);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const res = await GET();
      expect(res.status).toBe(503);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.status).toBe("down");
      expect(body.checks).toEqual({ db: "error" });
      expect(body.database).toEqual({ connected: false });
      expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "string error");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("returns 503 down when ping exceeds 2s deadline", async () => {
    vi.useFakeTimers();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const mockDbRead = createMockDbRead();
      mockDbRead.ping.mockReturnValue(new Promise(() => {}));
      getDbRead.mockResolvedValue(mockDbRead);

      const resPromise = GET();
      await vi.advanceTimersByTimeAsync(2_000);
      const res = await resPromise;

      expect(res.status).toBe(503);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.status).toBe("down");
      expect(body.checks).toEqual({ db: "error" });
      expect(body.database).toEqual({ connected: false });
      expect(errSpy).toHaveBeenCalledWith("live_check_db_failed", "live_timeout");
    } finally {
      errSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("withDeadline rejects immediately when deadline already elapsed", async () => {
    await expect(withDeadline(Promise.resolve("late"), Date.now() - 1)).rejects.toThrow(
      "live_timeout",
    );
  });
});

describe("GET /api/healthz", () => {
  it("returns 200 ok with no-store without touching the database", async () => {
    vi.resetModules();
    vi.doMock("@/lib/version", () => ({ APP_VERSION: "1.2.3" }));
    const { GET } = await import("@/app/api/healthz/route");
    const res = GET();

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.component).toBe("dashboard");
    expect(body.version).toBe("1.2.3");
    expect(typeof body.uptime).toBe("number");
    expect(typeof body.timestamp).toBe("string");
  });
});
