/**
 * Session sync orchestrator.
 *
 * Discovers AI tool session files, full-scans changed files (mtime+size
 * dual-check), collects SessionSnapshots, converts to SessionQueueRecords,
 * deduplicates, and writes to session queue.
 *
 * Uses the two-phase driver architecture:
 *   Phase 1: File-based drivers (generic discover → stat → skip → parse → cursor loop)
 *   Phase 2: DB-based drivers (single run() call)
 *
 * Fully independent from the token sync pipeline — separate cursors,
 * separate queue, separate files.
 */

import { ANTIGRAVITY_CACHE_VERSION, readAntigravitySource } from "../parsers/antigravity.js";
import { stat } from "node:fs/promises";
import type {
  SessionSnapshot,
  SessionFileCursor,
  SessionCursorState,
  OpenCodeSqliteSessionCursor,
} from "@pew/core";
import { CursorStore } from "../storage/cursor-store.js";
import { SessionCursorStore } from "../storage/session-cursor-store.js";
import { SessionQueue } from "../storage/session-queue.js";
import { withStateLock } from "../storage/state-lock.js";
import { pruneAliasCursors } from "../storage/prune-alias-cursors.js";
import type { OnCorruptLine } from "../storage/base-queue.js";
import { deduplicateSessionRecords } from "./session-upload.js";
import { createSessionDrivers } from "../drivers/registry.js";
import { toQueueRecord, sourceKey } from "./session-sync-helpers.js";

export { toQueueRecord, sourceKey } from "./session-sync-helpers.js";
import type { FileFingerprint } from "../drivers/types.js";
import type { SessionRow, SessionMessageRow } from "../parsers/opencode-sqlite-session.js";
import { isRetiredCursorPath } from "../utils/retired-sources.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Session sync execution options */
export interface SessionSyncOptions {
  /** Directory for persisting state (cursors, queue) */
  stateDir: string;
  antigravityDirs?: string[];
  /** Override: Claude data directory (~/.claude) */
  claudeDir?: string;
  /** Override: Codex CLI sessions directory (~/.codex/sessions) */
  codexSessionsDir?: string;
  /** Override: Multica Codex extra session directories */
  multicaCodexDirs?: string[];
  /** Override: Copilot CLI logs directory (~/.copilot/logs) */
  copilotCliLogsDir?: string;
  /** Override: OpenCode message directory (~/.local/share/opencode/storage/message) */
  openCodeMessageDir?: string;
  /** Override: OpenCode SQLite database path (~/.local/share/opencode/opencode.db) */
  openCodeDbPath?: string;
  /** Factory for opening the OpenCode SQLite DB for sessions (DI for testability) */
  openSessionDb?: (dbPath: string) => {
    querySessions: (lastTimeUpdated: number) => SessionRow[];
    querySessionMessages: (sessionIds: string[]) => SessionMessageRow[];
    close: () => void;
  } | null;
  /** Override: OpenClaw data directory (~/.openclaw) */
  openclawDir?: string;
  /** Override: Pi session directory (~/.pi/agent/sessions) */
  piSessionsDir?: string;
  /** Override: Grok CLI unified log path (~/.grok/logs/unified.jsonl) */
  grokLogsPath?: string;
  /** Override: Grok CLI sessions directory (~/.grok/sessions) */
  grokSessionsDir?: string;
  /** Progress callback */
  onProgress?: (event: SessionProgressEvent) => void;
  /** Callback invoked when a corrupted JSONL line is found in the queue */
  onCorruptLine?: OnCorruptLine;
}

/** Progress event for UI display */
interface SessionProgressEvent {
  source: string;
  phase: "discover" | "parse" | "dedup" | "done" | "warn";
  current?: number;
  total?: number;
  message?: string;
}

/** Result of a session sync execution */
export interface SessionSyncResult {
  totalSnapshots: number;
  totalRecords: number;
  sources: {
    antigravity: number;
    claude: number;
    codex: number;
    copilotCli: number;

    grok: number;

    opencode: number;
    openclaw: number;
    pi: number;
  };
  /** Total files/directories scanned per source */
  filesScanned: {
    antigravity: number;
    claude: number;
    codex: number;
    copilotCli: number;

    grok: number;

    opencode: number;
    openclaw: number;
    pi: number;
  };
  /** Total SQLite databases scanned per source */
  dbsScanned: {
    antigravity: number;
    opencode: number;
  };
  /** Number of discovered files skipped due to stat/read/parse failures */
  parseFailures: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Content fingerprint excluding snapshotAt so unchanged Antigravity sessions are skipped. */
function sessionSnapshotFingerprint(s: SessionSnapshot): string {
  return JSON.stringify([
    s.source,
    s.kind,
    s.startedAt,
    s.lastMessageAt,
    s.durationSeconds,
    s.userMessages,
    s.assistantMessages,
    s.totalMessages,
    s.projectRef,
    s.model,
  ]);
}

/** Convert camelCase SessionSnapshot to snake_case SessionQueueRecord.
 *
 * Defense-in-depth: validates that project_ref is either null or a
 * hex hash string. If a parser accidentally passes a non-hash value,
 * it gets hashed here as a safety net before any data leaves the device.
 *
 * (Implementation moved to session-sync-helpers.ts.)
 */

// ---------------------------------------------------------------------------
// Main orchestrator
// ---------------------------------------------------------------------------

/**
 * Execute session sync: discover files, full-scan changed files,
 * collect snapshots, deduplicate, and write to session queue.
 */
export async function executeSessionSync(opts: SessionSyncOptions): Promise<SessionSyncResult> {
  return withStateLock(opts.stateDir, () => sessionSyncLocked(opts));
}

async function sessionSyncLocked(opts: SessionSyncOptions): Promise<SessionSyncResult> {
  const { stateDir, onProgress } = opts;

  const cursorStore = new SessionCursorStore(stateDir);
  const queue = new SessionQueue(stateDir, opts.onCorruptLine);
  const cursors = Object.fromEntries(
    Object.entries(await cursorStore.load()).filter(([key]) => key !== "zcodeSqlite"),
  ) as SessionCursorState;
  const activePaths = [
    opts.claudeDir,
    opts.codexSessionsDir,
    ...(opts.multicaCodexDirs ?? []),
    opts.openCodeMessageDir,
    opts.openclawDir,
    opts.piSessionsDir,
    opts.copilotCliLogsDir,
    opts.grokLogsPath,
    opts.grokSessionsDir,
  ];
  cursors.files = Object.fromEntries(
    Object.entries(cursors.files).filter(([path]) => !isRetiredCursorPath(path, activePaths)),
  );

  const allSnapshots: SessionSnapshot[] = [];
  const sourceCounts = {
    antigravity: 0,
    claude: 0,
    codex: 0,
    copilotCli: 0,
    grok: 0,
    opencode: 0,
    openclaw: 0,
    pi: 0,
  };
  const filesScanned = {
    antigravity: 0,
    claude: 0,
    codex: 0,
    copilotCli: 0,
    grok: 0,
    opencode: 0,
    openclaw: 0,
    pi: 0,
  };
  const dbsScanned = { antigravity: 0, opencode: 0 };

  if (opts.antigravityDirs?.length) {
    try {
      const tokenAgy = (await new CursorStore(stateDir).load()).antigravity;
      const cache = tokenAgy?.cacheVersion === ANTIGRAVITY_CACHE_VERSION ? tokenAgy.dbs : undefined;
      const snapshot = await readAntigravitySource(opts.antigravityDirs, {
        cache,
        allowSkipUncachedUnstable: true,
      });
      for (const message of snapshot.warnings) {
        onProgress?.({ source: "antigravity", phase: "warn", message });
      }
      const latestByKey = new Map<string, SessionSnapshot>();
      for (const s of snapshot.snapshots) {
        const existing = latestByKey.get(s.sessionKey);
        if (!existing || s.snapshotAt >= existing.snapshotAt) {
          latestByKey.set(s.sessionKey, s);
        }
      }
      const prevFingerprints = cursors.antigravityFingerprints ?? {};
      const nextFingerprints: Record<string, string> = { ...prevFingerprints };
      const changedSnapshots: SessionSnapshot[] = [];
      for (const [sessionKey, s] of latestByKey) {
        const fp = sessionSnapshotFingerprint(s);
        if (prevFingerprints[sessionKey] !== fp) {
          changedSnapshots.push(s);
          nextFingerprints[sessionKey] = fp;
        }
      }
      cursors.antigravityFingerprints = nextFingerprints;
      allSnapshots.push(...changedSnapshots);
      sourceCounts.antigravity = changedSnapshots.length;
      filesScanned.antigravity = snapshot.dbCount;
      dbsScanned.antigravity = snapshot.dbCount;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        onProgress?.({
          source: "antigravity",
          phase: "warn",
          message: "Antigravity source unavailable or invalid; previous sessions are preserved",
        });
      }
    }
  }

  // Paths surfaced by discovery this run; consumed by the alias-prune
  // pass below.
  const discoveredFiles = new Set<string>();
  const parseFailedPaths = new Set<string>();

  // Build driver sets from options
  const { fileDrivers, dbDrivers } = createSessionDrivers(opts);

  // Discovery options bag
  const discoverOpts = {
    claudeDir: opts.claudeDir,
    codexSessionsDir: opts.codexSessionsDir,
    multicaCodexDirs: opts.multicaCodexDirs,
    copilotCliLogsDir: opts.copilotCliLogsDir,

    openCodeMessageDir: opts.openCodeMessageDir,
    openCodeDbPath: opts.openCodeDbPath,
    openclawDir: opts.openclawDir,
    piSessionsDir: opts.piSessionsDir,
    grokLogsPath: opts.grokLogsPath,
    grokSessionsDir: opts.grokSessionsDir,
  };

  // ---------- Phase 1: File-based drivers (generic loop) ----------
  for (const driver of fileDrivers) {
    const key = sourceKey(driver.source);
    if (!key) continue; // source has no session driver

    onProgress?.({
      source: driver.source,
      phase: "discover",
      message: `Discovering ${driver.source} session files...`,
    });

    const files = await driver.discover(discoverOpts);
    filesScanned[key] += files.length;
    for (const f of files) discoveredFiles.add(f);

    onProgress?.({
      source: driver.source,
      phase: "parse",
      total: files.length,
      message: `Scanning ${files.length} ${driver.source} session files...`,
    });

    for (let i = 0; i < files.length; i++) {
      const filePath = files[i];
      let st: Awaited<ReturnType<typeof stat>>;
      try {
        st = await stat(filePath);
      } catch (err: unknown) {
        parseFailedPaths.add(filePath);
        onProgress?.({
          source: driver.source,
          phase: "warn",
          message: `Skipping ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      const fingerprint: FileFingerprint = {
        inode: st.ino,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ctimeMs: st.ctimeMs,
        ...(Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0
          ? { birthtimeMs: st.birthtimeMs }
          : {}),
      };

      const cursor = cursors.files[filePath] as SessionFileCursor | undefined;

      // Fast skip: file/dir unchanged since last cursor?
      if (driver.shouldSkip(cursor, fingerprint)) {
        onProgress?.({
          source: driver.source,
          phase: "parse",
          current: i + 1,
          total: files.length,
        });
        continue;
      }

      // Full-scan parse — do not persist cursor when parse fails so the next
      // sync retries once the transient failure clears.
      let snapshots: SessionSnapshot[];
      try {
        snapshots = await driver.parse(filePath);
      } catch (err: unknown) {
        parseFailedPaths.add(filePath);
        onProgress?.({
          source: driver.source,
          phase: "warn",
          message: `Skipping ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
        });
        onProgress?.({
          source: driver.source,
          phase: "parse",
          current: i + 1,
          total: files.length,
        });
        continue;
      }

      // Build and persist cursor (cast narrows the registry's
      // SessionFileCursor | unknown union back to SessionFileCursor)
      cursors.files[filePath] = driver.buildCursor(fingerprint) as SessionFileCursor;

      allSnapshots.push(...snapshots);
      sourceCounts[key] += snapshots.length;

      onProgress?.({
        source: driver.source,
        phase: "parse",
        current: i + 1,
        total: files.length,
      });
    }
  }

  // ---------- Phase 2: DB-based drivers ----------
  // SQLite warning paths are handled at the orchestrator level:
  // - "SQLite not available": registry doesn't create a driver (no opener)
  // - "Failed to open": factory returns null, pre-probed here to emit warning
  let activeDbDrivers = dbDrivers;
  if (opts.openCodeDbPath) {
    const dbStat = await stat(opts.openCodeDbPath).catch(() => null);
    if (dbStat) {
      if (!opts.openSessionDb) {
        // Case 1: DB file exists but SQLite adapter is missing (native module not available)
        onProgress?.({
          source: "opencode-sqlite",
          phase: "discover",
          message: "Checking OpenCode SQLite database for sessions...",
        });
        onProgress?.({
          source: "opencode-sqlite",
          phase: "warn",
          message: `OpenCode SQLite database found at ${opts.openCodeDbPath} but SQLite is not available — SQLite session data will NOT be synced`,
        });
        activeDbDrivers = activeDbDrivers.filter((d) => d.source !== "opencode");
      } else {
        // Case 2: Both provided — pre-probe if factory returns null
        const handle = opts.openSessionDb(opts.openCodeDbPath);
        if (!handle) {
          onProgress?.({
            source: "opencode-sqlite",
            phase: "discover",
            message: "Checking OpenCode SQLite database for sessions...",
          });
          onProgress?.({
            source: "opencode-sqlite",
            phase: "warn",
            message: `Failed to open OpenCode SQLite database at ${opts.openCodeDbPath} — SQLite session data will NOT be synced`,
          });
          activeDbDrivers = activeDbDrivers.filter((d) => d.source !== "opencode");
        } else {
          handle.close();
        }
      }
    }
  }

  for (const driver of activeDbDrivers) {
    const key = sourceKey(driver.source);
    if (!key) continue;

    const isOpenCode = driver.source === "opencode";
    const displayName = isOpenCode ? "OpenCode SQLite" : `${driver.source} SQLite`;
    const displayTag = "opencode-sqlite";

    onProgress?.({
      source: displayTag,
      phase: "discover",
      message: `Checking ${displayName} database for sessions...`,
    });

    // Count DB as 1 database scanned for the source
    if (isOpenCode) dbsScanned.opencode += 1;

    let prevCursor: unknown;
    if (isOpenCode) {
      prevCursor = cursors.openCodeSqlite;
    }

    let result: Awaited<ReturnType<typeof driver.run>>;
    try {
      result = await driver.run(prevCursor, {});
    } catch (err) {
      onProgress?.({
        source: displayTag,
        phase: "warn",
        message: `Skipping ${displayName}: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    // Forward non-fatal warnings from the driver
    for (const w of result.warnings ?? []) {
      onProgress?.({
        source: displayTag,
        phase: "warn",
        message: w,
      });
    }

    if (isOpenCode) {
      cursors.openCodeSqlite = result.cursor as OpenCodeSqliteSessionCursor;
    }

    allSnapshots.push(...result.snapshots);
    sourceCounts[key] += result.snapshots.length;

    onProgress?.({
      source: displayTag,
      phase: "parse",
      message:
        result.snapshots.length > 0
          ? `Collected ${result.snapshots.length} sessions from ${result.rowCount} SQLite session rows`
          : `No new ${displayName} sessions found`,
    });
  }

  // ---------- Convert snapshots to queue records ----------
  const records = allSnapshots.map(toQueueRecord);

  // ---------- Deduplicate: keep latest snapshot per session_key ----------
  onProgress?.({
    source: "all",
    phase: "dedup",
    message: `Deduplicating ${records.length} session records...`,
  });
  const deduped = deduplicateSessionRecords(records);

  // ---------- Write to session queue FIRST (before cursor) ----------
  // Queue must be persisted before cursor so that a crash between the two
  // never loses data.  Worst case: queue appended + cursor not saved →
  // next sync re-scans unchanged files → re-appends duplicates.  These
  // duplicates are harmless because:
  //   1. Client-side: upload engine calls deduplicateSessionRecords()
  //      (preprocess) which collapses by session_key, keeping latest
  //      snapshot_at.
  //   2. Server-side: ON CONFLICT (user_id, session_key) with a
  //      monotonic WHERE guard ensures idempotent upserts.
  // This matches the same "prefer duplicates over data loss" invariant
  // used by token sync (sync.ts).
  if (deduped.length > 0) {
    await queue.appendBatch(deduped);
  }

  // ---------- Save cursor state AFTER queue ----------
  // Alias + missing prune. Same narrow rule as token sync (see
  // pruneAliasCursors): drops cursor entries that are stale aliases of
  // a discovered file OR whose underlying path no longer exists on disk,
  // while leaving cursors for files in mtime-skipped directories alone.
  const cursorValidPaths = new Set<string>();
  for (const fp of discoveredFiles) {
    if (!parseFailedPaths.has(fp)) cursorValidPaths.add(fp);
  }
  const pruned = await pruneAliasCursors(cursors.files, cursorValidPaths, undefined, {
    inDiscoveryPaths: discoveredFiles,
  });
  for (const err of pruned.statErrors) {
    onProgress?.({
      source: "all",
      phase: "warn",
      message: `Keeping cursor for ${err.path} (stat failed: ${err.message})`,
    });
  }
  cursors.files = pruned.cursorFiles;

  cursors.updatedAt = new Date().toISOString();
  await cursorStore.save(cursors);

  const parseFailures = parseFailedPaths.size;
  onProgress?.({
    source: "all",
    phase: "done",
    message:
      parseFailures > 0
        ? `Synced ${allSnapshots.length} snapshots → ${deduped.length} records (${parseFailures} file${parseFailures === 1 ? "" : "s"} failed)`
        : `Synced ${allSnapshots.length} snapshots → ${deduped.length} records`,
  });

  return {
    totalSnapshots: allSnapshots.length,
    totalRecords: deduped.length,
    sources: sourceCounts,
    filesScanned,
    dbsScanned,
    parseFailures,
  };
}
