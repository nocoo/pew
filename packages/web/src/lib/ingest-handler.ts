/**
 * Generic factory for ingest route handlers.
 *
 * Eliminates boilerplate duplication between the token and session
 * ingest routes. Each route becomes a thin wrapper that supplies:
 *   - a per-record validator (from @pew/core)
 *   - the Worker URL resolver
 *   - a human-readable entity name for error messages
 *
 * Env vars (WORKER_INGEST_URL, WORKER_SECRET) are read lazily inside
 * the handler for testability — no module-scope process.env reads.
 */

import { NextResponse } from "next/server";
import { resolveUser } from "@/lib/auth-helpers";
import {
  MAX_INGEST_BATCH_SIZE,
  MAX_INGEST_BODY_BYTES,
  MIN_CLIENT_VERSION,
  BodyTooLargeError,
  readBoundedJson,
  isRetiredSourceRecord,
} from "@pew/core";
import type { AccountingAck, ValidationResult } from "@pew/core";
import { INGEST_RATE_LIMITS, getClientIp, inMemoryRateLimiter } from "@/lib/rate-limit";

// ---------------------------------------------------------------------------
// Factory config
// ---------------------------------------------------------------------------

export interface IngestHandlerConfig<T> {
  /**
   * Per-record validator returning a discriminated union.
   * Imported from @pew/core (validateIngestRecord / validateSessionIngestRecord).
   */
  validateRecord: (r: unknown, index: number) => ValidationResult<T>;

  /**
   * Resolve the Worker URL at call time (reads env lazily).
   * Token route: () => process.env.WORKER_INGEST_URL
   * Session route: () => `${process.env.WORKER_INGEST_URL}/sessions`
   */
  getWorkerUrl: () => string;

  /** Human-readable entity name used in error messages, e.g. "records" or "session records" */
  entityName: string;
  maxBodyBytes?: number;
  maxBatchSize?: number;
  /** A versioned route can project an explicit receipt instead of legacy {ingested}. */
  acknowledgment?: (
    body: unknown,
    records: T[],
  ) => { details_version: 1; acknowledgments: AccountingAck[] } | null;
  retiredAcknowledgment?: (record: unknown) => AccountingAck | null;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a POST handler for an ingest route.
 *
 * The returned function has the signature Next.js expects for route handlers:
 *   `(request: Request) => Promise<Response>`
 */
export function createIngestHandler<T>(
  config: IngestHandlerConfig<T>,
): (request: Request) => Promise<Response> {
  const { validateRecord, getWorkerUrl, entityName } = config;

  return async (request: Request): Promise<Response> => {
    const authHeader = request.headers.get("Authorization");
    const clientVersion = request.headers.get("X-Pew-Client-Version");

    // Fast-path version gate for legacy Bearer CLIs before hitting worker-read auth.
    // Unauthenticated probes without Authorization still fall through to return 401.
    if (
      authHeader?.startsWith("Bearer ") &&
      clientVersion &&
      compareSemver(clientVersion, MIN_CLIENT_VERSION) < 0
    ) {
      return NextResponse.json(
        {
          error: `Client version too old (received ${clientVersion}; minimum ${MIN_CLIENT_VERSION}). Upgrade: npm install -g @nocoo/pew@latest OR bun add -g @nocoo/pew@latest. Then run: pew sync.`,
        },
        { status: 400 },
      );
    }

    // 1. Authenticate
    const authResult = await resolveUser(request);
    if (!authResult) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { userId } = authResult;

    // 2. Rate limit: burst + hourly + daily per user
    const rateKey = userId || `ip:${getClientIp(request)}`;
    const rl = inMemoryRateLimiter.checkAll(`ingest:${rateKey}`, INGEST_RATE_LIMITS);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
      );
    }

    // 3. Version gate — require a supported CLI before forwarding any data
    if (!clientVersion || compareSemver(clientVersion, MIN_CLIENT_VERSION) < 0) {
      return NextResponse.json(
        {
          error: `Client version too old (received ${clientVersion || "unknown"}; minimum ${MIN_CLIENT_VERSION}). Upgrade: npm install -g @nocoo/pew@latest OR bun add -g @nocoo/pew@latest. Then run: pew sync.`,
        },
        { status: 400 },
      );
    }

    // 4. Parse body
    let records: unknown[];
    try {
      const body = await readBoundedJson(request, config.maxBodyBytes ?? MAX_INGEST_BODY_BYTES);
      if (!Array.isArray(body)) {
        return NextResponse.json({ error: "Request body must be an array" }, { status: 400 });
      }
      records = body;
    } catch (error) {
      if (error instanceof BodyTooLargeError)
        return NextResponse.json({ error: error.message }, { status: 413 });
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    // 5. Validate batch constraints
    if (records.length === 0) {
      return NextResponse.json({ error: "Request body must not be empty" }, { status: 400 });
    }

    const maxBatchSize = config.maxBatchSize ?? MAX_INGEST_BATCH_SIZE;
    if (records.length > maxBatchSize) {
      return NextResponse.json(
        {
          error: `Batch too large: max ${maxBatchSize} records per request`,
        },
        { status: 400 },
      );
    }

    // 6. Validate individual records
    const validated: T[] = [];
    const acknowledgmentOrder: Array<number | AccountingAck | null> = [];
    let ignored = 0;
    for (let i = 0; i < records.length; i++) {
      if (isRetiredSourceRecord(records[i])) {
        ignored++;
        acknowledgmentOrder.push(config.retiredAcknowledgment?.(records[i]) ?? null);
        continue;
      }
      const result = validateRecord(records[i], i);
      if (!result.valid) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      acknowledgmentOrder.push(validated.length);
      validated.push(result.record);
    }

    const counts = { ingested: validated.length, ...(ignored ? { ignored } : {}) };
    const withRetiredReceipts = (receipt: {
      details_version: 1;
      acknowledgments: AccountingAck[];
    }) => ({
      ...receipt,
      acknowledgments: acknowledgmentOrder.flatMap((slot) =>
        slot === null ? [] : typeof slot === "number" ? [receipt.acknowledgments[slot]] : [slot],
      ),
      ...(ignored ? counts : {}),
    });
    if (validated.length === 0) {
      return NextResponse.json(
        config.acknowledgment
          ? withRetiredReceipts({ details_version: 1, acknowledgments: [] })
          : counts,
      );
    }

    // 7. Forward to Worker for atomic batch upsert
    const workerUrl = getWorkerUrl();
    const workerSecret = process.env.WORKER_SECRET ?? "";

    try {
      const res = await fetch(workerUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${workerSecret}`,
        },
        body: JSON.stringify({ userId, records: validated }),
      });

      if (res.status === 429) {
        const retryAfter = res.headers.get("Retry-After") ?? "60";
        return NextResponse.json(
          { error: "Too many requests. Please try again later." },
          { status: 429, headers: { "Retry-After": retryAfter } },
        );
      }

      if (!res.ok) {
        // Upstream bodies/exceptions can include credentials or submitted
        // values. A fixed category and HTTP status are sufficient here.
        console.error(`Worker ${entityName} ingest failed (${res.status})`);
        return NextResponse.json({ error: `Failed to ingest ${entityName}` }, { status: 500 });
      }
      if (config.acknowledgment) {
        const receipt = config.acknowledgment(await res.json().catch(() => null), validated);
        if (!receipt)
          return NextResponse.json(
            { error: "Worker did not acknowledge this accounting protocol" },
            { status: 502 },
          );
        return NextResponse.json(withRetiredReceipts(receipt));
      }
    } catch {
      console.error(`Failed to ingest ${entityName}`);
      return NextResponse.json({ error: `Failed to ingest ${entityName}` }, { status: 500 });
    }

    return NextResponse.json(counts);
  };
}

// ---------------------------------------------------------------------------
// Semver comparison (minimal — handles "major.minor.patch" only)
// ---------------------------------------------------------------------------

/**
 * Compare two semver strings. Returns:
 *   -1 if a < b
 *    0 if a === b
 *    1 if a > b
 *
 * Non-numeric or missing segments are treated as 0.
 */
function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}
