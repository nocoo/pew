export const LIVE_HEALTH_TTL_MS = 60_000;

export type DbHealthResult = { connected: boolean; error?: string };

let lastDbHealthyAt = 0;
let inFlightProbe: Promise<DbHealthResult> | null = null;

export function recordDbHealthy(now = Date.now()): void {
  lastDbHealthyAt = now;
}

export function clearDbHealthy(): void {
  lastDbHealthyAt = 0;
}

export function resetLiveHealthState(): void {
  lastDbHealthyAt = 0;
  inFlightProbe = null;
}

export function isDbRecentlyHealthy(now = Date.now()): boolean {
  return lastDbHealthyAt > 0 && now - lastDbHealthyAt < LIVE_HEALTH_TTL_MS;
}

export async function checkDbHealth(
  probe: () => Promise<void>,
  options?: { fresh?: boolean; timeoutMs?: number },
): Promise<DbHealthResult> {
  const fresh = options?.fresh ?? false;
  const timeoutMs = options?.timeoutMs ?? 3_000;

  if (!fresh && isDbRecentlyHealthy()) {
    return { connected: true };
  }

  if (!fresh && inFlightProbe) {
    return inFlightProbe;
  }

  const execute = async (): Promise<DbHealthResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        probe(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("DB ping timed out")), timeoutMs);
        }),
      ]);
      recordDbHealthy();
      return { connected: true };
    } catch (err) {
      clearDbHealthy();
      const msg = err instanceof Error ? err.message : String(err);
      return { connected: false, error: msg.replace(/\bok\b/gi, "***") };
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  };

  if (fresh) {
    return execute();
  }

  const runProbe = execute().finally(() => {
    if (inFlightProbe === runProbe) {
      inFlightProbe = null;
    }
  });
  inFlightProbe = runProbe;
  return runProbe;
}
