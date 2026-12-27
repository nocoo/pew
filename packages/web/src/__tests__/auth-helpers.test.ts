import { describe, it, expect, vi, beforeEach, afterEach } from "bun:test";
import type { Session } from "next-auth";

// Mock @/auth — must be before importing auth-helpers
vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

// Mock @/lib/db — must be before importing auth-helpers
vi.mock("@/lib/db", () => ({
  getDbRead: vi.fn(),
  getDbWrite: vi.fn(),
  resetDb: vi.fn(),
}));

const { auth } = (await import("@/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn>;
};
const { getDbRead } = (await import("@/lib/db")) as unknown as {
  getDbRead: ReturnType<typeof vi.fn>;
};
const {
  resolveUser,
  clearApiKeyAuthCache,
  invalidateApiKeyAuthCacheForUser,
  API_KEY_CACHE_TTL_MS,
  E2E_TEST_USER_ID,
  E2E_TEST_USER_EMAIL,
} = await import("@/lib/auth-helpers");

import { createMockClient } from "./test-utils";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(token?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Request("http://localhost:7020/api/ingest", {
    method: "POST",
    headers,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("resolveUser", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    clearApiKeyAuthCache();
    // Default: not in E2E mode
    delete process.env.E2E_SKIP_AUTH;
    // Ensure production-only guard is not set during tests
    delete process.env.RAILWAY_ENVIRONMENT;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // ---------- E2E bypass ----------

  describe("E2E bypass mode", () => {
    it("should return deterministic test user when E2E_SKIP_AUTH=true and NODE_ENV=development", async () => {
      process.env.E2E_SKIP_AUTH = "true";
      vi.stubEnv("NODE_ENV", "development");

      const result = await resolveUser(makeRequest());

      expect(result).toEqual({
        userId: E2E_TEST_USER_ID,
        email: E2E_TEST_USER_EMAIL,
      });
      // Should NOT call auth() or D1
      expect(auth).not.toHaveBeenCalled();
      expect(getDbRead).not.toHaveBeenCalled();
    });

    it("should NOT bypass when E2E_SKIP_AUTH is false", async () => {
      process.env.E2E_SKIP_AUTH = "false";
      vi.stubEnv("NODE_ENV", "development");
      auth.mockResolvedValueOnce(null);

      const result = await resolveUser(makeRequest());

      expect(result).toBeNull();
      expect(auth).toHaveBeenCalled();
    });

    it("should NOT bypass when NODE_ENV is production", async () => {
      process.env.E2E_SKIP_AUTH = "true";
      vi.stubEnv("NODE_ENV", "production");
      auth.mockResolvedValueOnce(null);

      const result = await resolveUser(makeRequest());

      expect(result).toBeNull();
      expect(auth).toHaveBeenCalled();
    });

    it("should NOT bypass when RAILWAY_ENVIRONMENT is set (production guard)", async () => {
      process.env.E2E_SKIP_AUTH = "true";
      vi.stubEnv("NODE_ENV", "development");
      process.env.RAILWAY_ENVIRONMENT = "production";
      auth.mockResolvedValueOnce(null);

      try {
        const result = await resolveUser(makeRequest());

        expect(result).toBeNull();
        expect(auth).toHaveBeenCalled();
      } finally {
        delete process.env.RAILWAY_ENVIRONMENT;
      }
    });
  });

  // ---------- Session auth ----------

  describe("session auth", () => {
    it("uses the current database identity instead of saved session claims", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "u-session-1", email: "old-admin@example.com" },
      } as Session);
      const db = createMockClient();
      db.getUserById.mockResolvedValueOnce({ id: "u-session-1", email: "user@example.com" });
      getDbRead.mockResolvedValueOnce(db);

      const result = await resolveUser(makeRequest());

      expect(result).toEqual({
        userId: "u-session-1",
        email: "user@example.com",
      });
      expect(db.getUserById).toHaveBeenCalledWith("u-session-1");
    });

    it("should handle session user with no email", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "u-no-email" },
      } as Session);
      const db = createMockClient();
      db.getUserById.mockResolvedValueOnce({ id: "u-no-email", email: "current@example.com" });
      getDbRead.mockResolvedValueOnce(db);

      const result = await resolveUser(makeRequest());

      expect(result).toEqual({
        userId: "u-no-email",
        email: "current@example.com",
      });
    });

    it("rejects a saved session after account deletion without using another bearer identity", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "deleted", email: "admin@example.com" },
      } as Session);
      const db = createMockClient();
      db.getUserById.mockResolvedValueOnce(null);
      getDbRead.mockResolvedValueOnce(db);
      expect(await resolveUser(makeRequest("pk_other_user"))).toBeNull();
      expect(db.getUserByApiKey).not.toHaveBeenCalled();
    });

    it("does not authorize stale session claims when the identity lookup fails", async () => {
      auth.mockResolvedValueOnce({ user: { id: "u1", email: "admin@example.com" } } as Session);
      const db = createMockClient();
      db.getUserById.mockRejectedValueOnce(new Error("Database unavailable"));
      getDbRead.mockResolvedValueOnce(db);
      await expect(resolveUser(makeRequest())).rejects.toThrow("Database unavailable");
    });

    it("blocks an admin settings write when the saved session's user no longer exists", async () => {
      vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
      auth.mockResolvedValueOnce({
        user: { id: "deleted", email: "admin@example.com" },
      } as Session);
      const db = createMockClient();
      db.getUserById.mockResolvedValueOnce(null);
      getDbRead.mockResolvedValueOnce(db);
      const { PUT } = await import("@/app/api/admin/settings/route");
      const { getDbWrite } = await import("@/lib/db");
      const response = await PUT(
        new Request("http://localhost/api/admin/settings", {
          method: "PUT",
          body: JSON.stringify({ key: "audit_fixture", value: "changed" }),
        }),
      );
      expect(response.status).toBe(403);
      expect(getDbWrite).not.toHaveBeenCalled();
    });

    it("should fall through to Bearer auth when session has no user id", async () => {
      auth.mockResolvedValueOnce({
        user: { email: "no-id@example.com" },
      } as Session);

      const result = await resolveUser(makeRequest());

      // No Bearer token either → null
      expect(result).toBeNull();
    });

    it("should fall through to Bearer auth when session is null", async () => {
      auth.mockResolvedValueOnce(null);

      const mockClient = createMockClient();
      mockClient.getUserByApiKey.mockResolvedValueOnce({
        id: "u-api-key-1",
        email: "api@example.com",
      });
      getDbRead.mockResolvedValueOnce(mockClient);

      const result = await resolveUser(makeRequest("pk_valid_key"));

      expect(result).toEqual({
        userId: "u-api-key-1",
        email: "api@example.com",
      });
    });
  });

  // ---------- Bearer API key auth ----------

  describe("Bearer API key auth", () => {
    beforeEach(() => {
      auth.mockResolvedValue(null); // No session
    });

    it("should resolve user from valid API key", async () => {
      const mockClient = createMockClient();
      mockClient.getUserByApiKey.mockResolvedValueOnce({
        id: "u-api-1",
        email: "apiuser@example.com",
      });
      getDbRead.mockResolvedValueOnce(mockClient);

      const result = await resolveUser(makeRequest("pk_test_key_123"));

      expect(result).toEqual({
        userId: "u-api-1",
        email: "apiuser@example.com",
      });
      expect(mockClient.getUserByApiKey).toHaveBeenCalledWith("pk_test_key_123");
    });

    it("should return null for invalid API key (no DB match)", async () => {
      const mockClient = createMockClient();
      mockClient.getUserByApiKey.mockResolvedValueOnce(null);
      getDbRead.mockResolvedValueOnce(mockClient);

      const result = await resolveUser(makeRequest("pk_bad_key"));

      expect(result).toBeNull();
    });

    it("should return null when no Authorization header", async () => {
      const result = await resolveUser(makeRequest());

      expect(result).toBeNull();
      expect(getDbRead).not.toHaveBeenCalled();
    });

    it("should return null when Authorization header is not Bearer", async () => {
      const req = new Request("http://localhost:7020/api/test", {
        headers: { Authorization: "Basic dXNlcjpwYXNz" },
      });

      const result = await resolveUser(req);

      expect(result).toBeNull();
      expect(getDbRead).not.toHaveBeenCalled();
    });

    it("caches valid API keys in process memory and supports user invalidation", async () => {
      vi.useFakeTimers();
      try {
        const mockClient = createMockClient();
        mockClient.getUserByApiKey.mockResolvedValue({
          id: "u-cached",
          email: "cached@example.com",
        });
        getDbRead.mockResolvedValue(mockClient);

        const first = await resolveUser(makeRequest("pk_cached_key"));
        const second = await resolveUser(makeRequest("pk_cached_key"));
        expect(first).toEqual({ userId: "u-cached", email: "cached@example.com" });
        expect(second).toEqual({ userId: "u-cached", email: "cached@example.com" });
        expect(mockClient.getUserByApiKey).toHaveBeenCalledTimes(1);

        invalidateApiKeyAuthCacheForUser("u-cached");
        await resolveUser(makeRequest("pk_cached_key"));
        expect(mockClient.getUserByApiKey).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(API_KEY_CACHE_TTL_MS + 1);
        await resolveUser(makeRequest("pk_cached_key"));
        expect(mockClient.getUserByApiKey).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // ---------- Priority order ----------

  describe("auth priority", () => {
    it("should prefer session over Bearer token when both exist", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "u-session", email: "session@example.com" },
      } as Session);
      const db = createMockClient();
      db.getUserById.mockResolvedValueOnce({ id: "u-session", email: "session@example.com" });
      getDbRead.mockResolvedValueOnce(db);

      const result = await resolveUser(makeRequest("pk_ignored_key"));

      expect(result).toEqual({
        userId: "u-session",
        email: "session@example.com",
      });
      // Should NOT even check D1 for the API key
      expect(db.getUserByApiKey).not.toHaveBeenCalled();
    });
  });

  describe("deferDbCheck", () => {
    it("skips getUserById and marks session auth as deferredVerification when deferDbCheck is true", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "u-defer", email: "defer@example.com" },
      } as Session);

      const result = await resolveUser(makeRequest(), { deferDbCheck: true });

      expect(result).toEqual({
        userId: "u-defer",
        email: "defer@example.com",
        deferredVerification: true,
      });
      expect(getDbRead).not.toHaveBeenCalled();
    });

    it("falls back to API key lookup even when deferDbCheck is true and no session exists", async () => {
      auth.mockResolvedValueOnce(null);
      const mockClient = createMockClient();
      mockClient.getUserByApiKey.mockResolvedValueOnce({
        id: "u-api-2",
        email: "api2@example.com",
      });
      getDbRead.mockResolvedValueOnce(mockClient);

      const result = await resolveUser(makeRequest("pk_defer_key"), { deferDbCheck: true });

      expect(result).toEqual({
        userId: "u-api-2",
        email: "api2@example.com",
      });
      expect(mockClient.getUserByApiKey).toHaveBeenCalledWith("pk_defer_key");
    });

    it("propagates cliUpgradeNoticeSeenAt when present on user record", async () => {
      auth.mockResolvedValueOnce({
        user: { id: "u-seen", email: "seen@example.com" },
      } as Session);
      const mockClient = createMockClient();
      mockClient.getUserById.mockResolvedValueOnce({
        id: "u-seen",
        email: "seen@example.com",
        cli_upgrade_notice_seen_at: "2026-09-18 00:00:00",
      });
      getDbRead.mockResolvedValueOnce(mockClient);

      const result = await resolveUser(makeRequest());

      expect(result).toEqual({
        userId: "u-seen",
        email: "seen@example.com",
        cliUpgradeNoticeSeenAt: "2026-09-18 00:00:00",
      });
    });
  });
});
