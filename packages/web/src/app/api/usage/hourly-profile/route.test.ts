import { beforeEach, describe, expect, it, vi } from "bun:test";
import * as dbModule from "@/lib/db";
import { GET } from "./route";
import { createMockDbRead, loadMockedAuthHelpers, makeGetRequest } from "@/__tests__/test-utils";

vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof dbModule>();
  return {
    ...original,
    getDbRead: vi.fn(),
    getDbWrite: vi.fn(),
    resetDb: vi.fn(),
  };
});

vi.mock("@/lib/auth-helpers", () => ({
  resolveUser: vi.fn(),
}));

const { resolveUser } = await loadMockedAuthHelpers();

describe("GET /api/usage/hourly-profile", () => {
  let mockDbRead: ReturnType<typeof createMockDbRead>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDbRead = createMockDbRead();
    vi.mocked(dbModule.getDbRead).mockResolvedValue(mockDbRead as never);
    vi.mocked(resolveUser).mockResolvedValue({
      userId: "u1",
      email: "test@example.com",
    });
  });

  it("rejects unauthenticated requests", async () => {
    vi.mocked(resolveUser).mockResolvedValueOnce(null);
    const res = await GET(makeGetRequest("/api/usage/hourly-profile"));
    expect(res.status).toBe(401);
  });

  it("validates source, date formats, and tzOffset bounds", async () => {
    expect((await GET(makeGetRequest("/api/usage/hourly-profile", { source: "bad" }))).status).toBe(
      400,
    );
    expect(
      (await GET(makeGetRequest("/api/usage/hourly-profile", { tzOffset: "abc" }))).status,
    ).toBe(400);
    expect(
      (await GET(makeGetRequest("/api/usage/hourly-profile", { tzOffset: "900" }))).status,
    ).toBe(400);
    expect((await GET(makeGetRequest("/api/usage/hourly-profile", { from: "bad" }))).status).toBe(
      400,
    );
    expect((await GET(makeGetRequest("/api/usage/hourly-profile", { to: "bad" }))).status).toBe(
      400,
    );
    expect(mockDbRead.getHourlyProfile).not.toHaveBeenCalled();
  });

  it("returns buckets for valid range and filters", async () => {
    const buckets = [{ hour: 10, is_weekend: 0, total_tokens: 500 }];
    mockDbRead.getHourlyProfile.mockResolvedValueOnce(buckets);

    const res = await GET(
      makeGetRequest("/api/usage/hourly-profile", {
        from: "2026-09-01",
        to: "2026-09-02",
        source: "codex",
        deviceId: "dev-1",
        tzOffset: "-480",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ buckets });
    expect(mockDbRead.getHourlyProfile).toHaveBeenCalledWith(
      "u1",
      "2026-09-01T00:00:00.000Z",
      "2026-09-03T00:00:00.000Z",
      {
        source: "codex",
        deviceId: "dev-1",
        tzOffset: -480,
      },
    );
  });

  it("supports default date range and full ISO to param", async () => {
    mockDbRead.getHourlyProfile.mockResolvedValueOnce([]);
    const res1 = await GET(makeGetRequest("/api/usage/hourly-profile"));
    expect(res1.status).toBe(200);

    mockDbRead.getHourlyProfile.mockResolvedValueOnce([]);
    const res2 = await GET(
      makeGetRequest("/api/usage/hourly-profile", {
        from: "2026-09-01T00:00:00.000Z",
        to: "2026-09-02T12:00:00.000Z",
      }),
    );
    expect(res2.status).toBe(200);
    expect(mockDbRead.getHourlyProfile).toHaveBeenLastCalledWith(
      "u1",
      "2026-09-01T00:00:00.000Z",
      "2026-09-02T12:00:00.000Z",
      { tzOffset: 0 },
    );
  });

  it("returns 500 when RPC fails", async () => {
    mockDbRead.getHourlyProfile.mockRejectedValueOnce(new Error("D1 down"));
    const res = await GET(makeGetRequest("/api/usage/hourly-profile"));
    expect(res.status).toBe(500);
  });

  it("returns 401 when worker reports UserNotFoundError", async () => {
    vi.mocked(resolveUser).mockResolvedValueOnce({
      userId: "u1",
      email: "test@example.com",
      deferredVerification: true,
    });
    mockDbRead.getHourlyProfile.mockRejectedValueOnce(new dbModule.UserNotFoundError());
    const res = await GET(makeGetRequest("/api/usage/hourly-profile"));
    expect(res.status).toBe(401);
    expect(mockDbRead.getHourlyProfile).toHaveBeenCalledWith(
      "u1",
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ verifyUserId: "u1" }),
    );
  });
});
