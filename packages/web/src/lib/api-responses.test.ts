import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { compressedJsonResponse, forbiddenResponse, unauthorizedResponse } from "./api-responses";

describe("api-responses", () => {
  it("builds standard 401 and 403 JSON responses", async () => {
    const r401 = unauthorizedResponse();
    expect(r401.status).toBe(401);
    expect(await r401.json()).toEqual({ error: "Unauthorized" });

    const r403 = forbiddenResponse();
    expect(r403.status).toBe(403);
    expect(await r403.json()).toEqual({ error: "Forbidden" });
  });

  it("returns uncompressed JSON for small payloads or clients without gzip", async () => {
    const small = { ok: true };
    const reqWithGzip = new Request("http://localhost/api/usage", {
      headers: { "Accept-Encoding": "gzip, deflate, br" },
    });
    const resSmall = compressedJsonResponse(reqWithGzip, small);
    expect(resSmall.headers.get("content-encoding")).toBeNull();
    expect(resSmall.headers.get("vary")).toContain("Accept-Encoding");
    expect(await resSmall.json()).toEqual(small);

    const large = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, text: "abcdefghij" })) };
    const reqNoGzip = new Request("http://localhost/api/usage", {
      headers: { "Accept-Encoding": "br, gzip;q=0" },
    });
    const resNoGzip = compressedJsonResponse(reqNoGzip, large);
    expect(resNoGzip.headers.get("content-encoding")).toBeNull();
    expect(await resNoGzip.json()).toEqual(large);

    const reqNoHeader = new Request("http://localhost/api/usage");
    const resNoHeader = compressedJsonResponse(reqNoHeader, large);
    expect(resNoHeader.headers.get("content-encoding")).toBeNull();
  });

  it("gzip-compresses large JSON payloads when Accept-Encoding allows gzip", async () => {
    const large = {
      items: Array.from({ length: 250 }, (_, i) => ({ id: i, label: "payload-row" })),
    };
    const req = new Request("http://localhost/api/usage", {
      headers: { "Accept-Encoding": "br, gzip;q=0.8" },
    });
    const res = compressedJsonResponse(req, large, {
      headers: { Vary: "Accept-Encoding, Origin" },
    });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("vary")).toBe("Accept-Encoding, Origin");
    const raw = Buffer.from(await res.arrayBuffer());
    expect(raw.byteLength).toBeLessThan(JSON.stringify(large).length);
    expect(JSON.parse(gunzipSync(raw).toString("utf8"))).toEqual(large);
  });
});
