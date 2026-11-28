/**
 * Shared auth helper for API routes.
 *
 * In E2E mode (E2E_SKIP_AUTH=true + NODE_ENV=development), returns the
 * test user configured via E2E_TEST_USER_ID / E2E_TEST_USER_EMAIL env vars
 * so that API tests can run without OAuth. Defaults to a fixed ID for
 * local dev; the E2E runner overrides these with a per-run unique ID to
 * prevent concurrent CI jobs from colliding on the shared test database.
 */

import { auth } from "@/auth";
import { getDbRead } from "@/lib/db";

/** The user ID used when E2E auth is bypassed (overridable via env) */
export const E2E_TEST_USER_ID = process.env.E2E_TEST_USER_ID || "e2e-test-user-id";
export const E2E_TEST_USER_EMAIL = process.env.E2E_TEST_USER_EMAIL || "e2e@test.local";

export interface AuthResult {
  userId: string;
  email?: string | undefined;
  deferredVerification?: boolean;
  cliUpgradeNoticeSeenAt?: string | null;
}

/**
 * Resolve the authenticated user for an API request.
 *
 * Priority:
 * 1. E2E bypass (E2E_SKIP_AUTH=true in development)
 * 2. Auth.js session
 * 3. Bearer api_key
 *
 * When `deferDbCheck: true` is passed for session auth, skips the eager
 * `users.getById` RPC so the caller can fold `verifyUserId` into its main read RPC.
 */
export async function resolveUser(
  request: Request,
  options?: { deferDbCheck?: boolean },
): Promise<AuthResult | null> {
  // E2E bypass: deterministic test user
  if (isE2EMode()) {
    return { userId: E2E_TEST_USER_ID, email: E2E_TEST_USER_EMAIL };
  }

  // Session auth
  const session = await auth();
  if (session?.user?.id) {
    if (options?.deferDbCheck) {
      return {
        userId: session.user.id,
        email: session.user.email ?? undefined,
        deferredVerification: true,
      };
    }
    const db = await getDbRead();
    const user = await db.getUserById(session.user.id);
    return user
      ? {
          userId: user.id,
          email: user.email,
          ...(user.cli_upgrade_notice_seen_at !== undefined && {
            cliUpgradeNoticeSeenAt: user.cli_upgrade_notice_seen_at,
          }),
        }
      : null;
  }

  // Bearer api_key auth
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const apiKey = authHeader.slice(7);
    const db = await getDbRead();
    const row = await db.getUserByApiKey(apiKey);
    if (row) {
      return { userId: row.id, email: row.email };
    }
  }

  return null;
}

/** Check if we're running in E2E skip-auth mode */
function isE2EMode(): boolean {
  return (
    process.env.E2E_SKIP_AUTH === "true" &&
    process.env.NODE_ENV === "development" &&
    !process.env.RAILWAY_ENVIRONMENT
  );
}
