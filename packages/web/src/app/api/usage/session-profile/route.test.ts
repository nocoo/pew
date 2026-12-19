import { beforeEach, describe, expect, it, vi } from "bun:test";
import { GET } from "@/app/api/usage/session-profile/route";
import * as dbModule from "@/lib/db";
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

describe("GET /api/usage/session-profile", () => {
  let mockDbRead: ReturnType<typeof createMockDbRead>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDbRead = createMockDbRead();
    vi.mocked(dbModule.getDbRead).mockResolvedValue(mockDbRead as never);
  });

  it("rejects unauthenticated requests", async () => {
    vi.mocked(resolveUser).mockResolvedValueOnce(null);
    const res = await GET(makeGetRequest("/api/usage/session-profile"));
    expect(res.status).toBe(401);
    expect(mockDbRead.getSessionUsageProfile).not.toHaveBeenCalled();
  });

  it("returns profile with deferred user verification and inclusive bare-date to", async () => {
    vi.mocked(resolveUser).mockResolvedValueOnce({
      userId: "u1",
      email: "test@example.com",
      deferredVerification: true,
    });
    const profile = {
      summary: {
        input_tokens: 100,
        cached_input_tokens: 20,
        output_tokens: 50,
        reasoning_output_tokens: 10,
        total_tokens: 180,
      },
      slots: [
        {
          day_of_week: 2,
          hour: 10,
          is_half: 0,
          hour_start: "2026-04-07T02:00:00.000Z",
          total_tokens: 180,
        },
      ],
    };
    mockDbRead.getSessionUsageProfile.mockResolvedValueOnce(profile);

    const res = await GET(
      makeGetRequest("/api/usage/session-profile", {
        from: "2026-04-01",
        to: "2026-04-07",
        tzOffset: "-480",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(profile);
    expect(mockDbRead.getSessionUsageProfile).toHaveBeenCalledWith(
      "u1",
      "2026-04-01T00:00:00.000Z",
      "2026-04-08T00:00:00.000Z",
      { tzOffset: -480, verifyUserId: "u1" },
    );
  });

  it("supports default 30d window and full ISO timestamps", async () => {
    vi.mocked(resolveUser).mockResolvedValue({ userId: "u1", email: "test@example.com" });
    mockDbRead.getSessionUsageProfile.mockResolvedValue({
      summary: {
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: 0,
      },
      slots: [],
    });

    const resDefault = await GET(makeGetRequest("/api/usage/session-profile"));
    expect(resDefault.status).toBe(200);

    const resIso = await GET(
      makeGetRequest("/api/usage/session-profile", {
        from: "2026-04-01T00:00:00.000Z",
        to: "2026-04-07T12:30:00.000Z",
      }),
    );
    expect(resIso.status).toBe(200);
    expect(mockDbRead.getSessionUsageProfile).toHaveBeenLastCalledWith(
      "u1",
      "2026-04-01T00:00:00.000Z",
      "2026-04-07T12:30:00.000Z",
      { tzOffset: 0 },
    );
  });

  it("rejects invalid tzOffset, from, and to params", async () => {
    vi.mocked(resolveUser).mockResolvedValue({ userId: "u1", email: "test@example.com" });

    expect(
      (await GET(makeGetRequest("/api/usage/session-profile", { tzOffset: "bad" }))).status,
    ).toBe(400);
    expect((await GET(makeGetRequest("/api/usage/session-profile", { from: "bad" }))).status).toBe(
      400,
    );
    expect((await GET(makeGetRequest("/api/usage/session-profile", { to: "bad" }))).status).toBe(
      400,
    );
  });

  it("returns 401 on UserNotFoundError and 500 on unexpected error", async () => {
    vi.mocked(resolveUser).mockResolvedValue({
      userId: "u1",
      email: "test@example.com",
      deferredVerification: true,
    });
    mockDbRead.getSessionUsageProfile.mockRejectedValueOnce(new dbModule.UserNotFoundError());
    expect((await GET(makeGetRequest("/api/usage/session-profile"))).status).toBe(401);

    mockDbRead.getSessionUsageProfile.mockRejectedValueOnce(new Error("D1 down"));
    expect((await GET(makeGetRequest("/api/usage/session-profile"))).status).toBe(500);
  });
});
