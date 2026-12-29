export const LIVE_TIMEOUT_MS = 2_000;

export type DbHealthResult = { connected: boolean };

// Limits handler wait time against a shared deadline; does not cancel in-flight probes.
export async function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("live_timeout");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("live_timeout")), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function checkDbHealth(
  probe: () => Promise<void>,
  options?: { timeoutMs?: number },
): Promise<DbHealthResult> {
  const timeoutMs = options?.timeoutMs ?? LIVE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  try {
    await withDeadline(probe(), deadline);
    return { connected: true };
  } catch (err) {
    console.error("live_check_db_failed", err instanceof Error ? err.message : String(err));
    return { connected: false };
  }
}
