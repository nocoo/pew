import { describe, expect, it } from "bun:test";
import { forbiddenResponse, unauthorizedResponse } from "./api-responses";

describe("api-responses", () => {
  it("builds standard 401 and 403 JSON responses", async () => {
    const r401 = unauthorizedResponse();
    expect(r401.status).toBe(401);
    expect(await r401.json()).toEqual({ error: "Unauthorized" });

    const r403 = forbiddenResponse();
    expect(r403.status).toBe(403);
    expect(await r403.json()).toEqual({ error: "Forbidden" });
  });
});
