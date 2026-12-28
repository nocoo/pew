import { createRequire } from "node:module";
import type { MessageRow, QueryMessagesFn } from "./opencode-sqlite.js";
import type { SessionRow, SessionMessageRow } from "./opencode-sqlite-session.js";

/**
 * Unified SQLite database interface that works across Bun and Node.js runtimes.
 * - In Bun: uses native bun:sqlite (fast, zero deps)
 * - In Node.js (>= 22.5): uses built-in node:sqlite (zero deps)
 *
 * No native/compiled dependencies are required — both paths use
 * platform-provided SQLite bindings.
 *
 * NOTE: The package ships as ESM ("type": "module"), so bare `require()` is
 * not defined when Node.js loads the compiled .js files. We use
 * `createRequire(import.meta.url)` to get a CJS-compatible require that
 * works in both ESM and CJS contexts. Bun supports require() everywhere,
 * but we use createRequire uniformly for consistency.
 */

const esmRequire = createRequire(import.meta.url);

interface SqliteDb {
  prepare(sql: string): SqliteStmt;
  close(): void;
}

interface SqliteStmt {
  all(...params: unknown[]): unknown[];
}

// Cache the resolved SQLite implementation
let cachedSqliteImpl: ((dbPath: string) => SqliteDb) | null = null;
let sqliteLoadAttempted = false;

/**
 * Synchronously get a SQLite database opener.
 * Uses bun:sqlite under Bun, node:sqlite under Node.js (>= 22.5).
 * Returns null if neither is available.
 */
function getSqliteOpener(): ((dbPath: string) => SqliteDb) | null {
  if (sqliteLoadAttempted) return cachedSqliteImpl;
  sqliteLoadAttempted = true;

  const isBun = typeof globalThis.Bun !== "undefined";

  if (isBun) {
    // Bun: use bun:sqlite (synchronous require works in Bun)
    try {
      const { Database } = esmRequire("bun:sqlite");
      cachedSqliteImpl = (dbPath: string) => new Database(dbPath, { readonly: true });
      return cachedSqliteImpl;
    } catch {
      // bun:sqlite not available (shouldn't happen in Bun)
    }
  } else {
    // Node.js >= 22.5: use built-in node:sqlite (experimental but stable API).
    // DatabaseSync is the synchronous interface — matches bun:sqlite's API shape.
    // Option is `readOnly` (camelCase), not `readonly` like bun:sqlite.
    //
    // Suppress the ExperimentalWarning that Node.js emits on first
    // require("node:sqlite"). Intercept process.emit, swallow the
    // specific SQLite warning, then restore normal behaviour.
    const origEmit = process.emit;
    const processEmitter = process as unknown as {
      emit: (event: string, ...args: unknown[]) => boolean;
    };
    processEmitter.emit = (event: string, ...args: unknown[]) => {
      if (
        event === "warning" &&
        args[0] instanceof Error &&
        args[0].name === "ExperimentalWarning" &&
        args[0].message.includes("SQLite")
      ) {
        return false;
      }
      return origEmit.apply(process, [event, ...args] as never);
    };
    try {
      const { DatabaseSync } = esmRequire("node:sqlite");
      cachedSqliteImpl = (dbPath: string) => new DatabaseSync(dbPath, { readOnly: true });
      return cachedSqliteImpl;
    } catch {
      // node:sqlite not available (Node.js < 22.5)
    } finally {
      process.emit = origEmit;
    }
  }

  return null;
}

function listTables(db: SqliteDb): Set<string> {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
    name: string;
  }>;
  return new Set(rows.map((row) => row.name));
}

function mergeById<T extends { id: string }>(
  primary: T[],
  fallback: T[],
  compare: (a: T, b: T) => number,
): T[] {
  if (fallback.length === 0) return primary;
  if (primary.length === 0) return fallback;
  const seen = new Set(primary.map((row) => row.id));
  const merged = [...primary];
  for (const row of fallback) {
    if (!seen.has(row.id)) merged.push(row);
  }
  merged.sort(compare);
  return merged;
}

/**
 * Open an OpenCode SQLite database in read-only mode
 * and return a queryMessages function for use with parseOpenCodeSqlite().
 *
 * Supports both OpenCode v2 (`session_message` / `session_v2`) and v1 (`message`),
 * as well as upgraded databases containing both table sets.
 * Returns null if the database cannot be opened or contains no message table.
 */
export function openMessageDb(
  dbPath: string,
): { queryMessages: QueryMessagesFn; close: () => void } | null {
  const opener = getSqliteOpener();
  if (!opener) return null;

  let db: SqliteDb;
  try {
    db = opener(dbPath);
  } catch {
    return null;
  }

  let v2Stmt: SqliteStmt | null = null;
  let v1Stmt: SqliteStmt | null = null;
  try {
    const tables = listTables(db);
    if (tables.has("session_message")) {
      v2Stmt = db.prepare(
        tables.has("session_v2")
          ? `SELECT m.id, m.session_id, m.time_created, m.type as role, m.data
             FROM session_message m
             LEFT JOIN session_v2 s ON s.id = m.session_id
             WHERE m.time_created >= ?
               AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)
             ORDER BY m.time_created ASC`
          : `SELECT id, session_id, time_created, type as role, data
             FROM session_message
             WHERE time_created >= ?
             ORDER BY time_created ASC`,
      );
    }
    if (tables.has("message")) {
      v1Stmt = db.prepare(
        `SELECT id, session_id, time_created, json_extract(data, '$.role') as role, data
         FROM message
         WHERE time_created >= ?
         ORDER BY time_created ASC`,
      );
    }
  } catch {
    db.close();
    return null;
  }

  if (!v2Stmt && !v1Stmt) {
    db.close();
    return null;
  }

  return {
    queryMessages: (lastTimeCreated: number) => {
      const v2Rows = v2Stmt ? (v2Stmt.all(lastTimeCreated) as MessageRow[]) : [];
      const v1Rows = v1Stmt ? (v1Stmt.all(lastTimeCreated) as MessageRow[]) : [];
      return mergeById(v2Rows, v1Rows, (a, b) => a.time_created - b.time_created);
    },
    close: () => db.close(),
  };
}

/** Function type for querying sessions updated since a given timestamp */
export type QuerySessionsFn = (lastTimeUpdated: number) => SessionRow[];

/** Function type for querying messages belonging to given session IDs */
export type QuerySessionMessagesFn = (sessionIds: string[]) => SessionMessageRow[];

interface KeyedSessionMessageRow extends SessionMessageRow {
  id: string;
}

/**
 * Open an OpenCode SQLite database in read-only mode
 * and return session query functions for use with collectOpenCodeSqliteSessions().
 *
 * Supports both OpenCode v2 (`session_v2` / `session_message`) and v1 (`session` / `message`).
 * Returns null if the database cannot be opened or contains no session tables.
 */
export function openSessionDb(dbPath: string): {
  querySessions: QuerySessionsFn;
  querySessionMessages: QuerySessionMessagesFn;
  close: () => void;
} | null {
  const opener = getSqliteOpener();
  if (!opener) return null;

  let db: SqliteDb;
  try {
    db = opener(dbPath);
  } catch {
    return null;
  }

  let v2SessionStmt: SqliteStmt | null = null;
  let v1SessionStmt: SqliteStmt | null = null;
  let hasV2Messages = false;
  let hasV1Messages = false;
  try {
    const tables = listTables(db);
    if (tables.has("session_v2")) {
      v2SessionStmt = db.prepare(
        `SELECT id, project_id, title, time_created, time_updated
         FROM session_v2
         WHERE time_updated >= ?
         ORDER BY time_updated ASC`,
      );
      hasV2Messages = tables.has("session_message");
    }
    if (tables.has("session")) {
      v1SessionStmt = db.prepare(
        `SELECT id, project_id, title, time_created, time_updated
         FROM session
         WHERE time_updated >= ?
         ORDER BY time_updated ASC`,
      );
      hasV1Messages = tables.has("message");
    }
  } catch {
    db.close();
    return null;
  }

  if (!v2SessionStmt && !v1SessionStmt) {
    db.close();
    return null;
  }

  return {
    querySessions: (lastTimeUpdated: number) => {
      const v2Rows = v2SessionStmt ? (v2SessionStmt.all(lastTimeUpdated) as SessionRow[]) : [];
      const v1Rows = v1SessionStmt ? (v1SessionStmt.all(lastTimeUpdated) as SessionRow[]) : [];
      return mergeById(v2Rows, v1Rows, (a, b) => a.time_updated - b.time_updated);
    },

    querySessionMessages: (sessionIds: string[]) => {
      if (sessionIds.length === 0) return [];
      const CHUNK_SIZE = 500;
      const v2Results: KeyedSessionMessageRow[] = [];
      const v1Results: KeyedSessionMessageRow[] = [];
      for (let i = 0; i < sessionIds.length; i += CHUNK_SIZE) {
        const chunk = sessionIds.slice(i, i + CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(",");
        if (hasV2Messages) {
          const stmt = db.prepare(
            `SELECT id, session_id, type as role, time_created, data
             FROM session_message
             WHERE session_id IN (${placeholders})
             ORDER BY time_created ASC`,
          );
          v2Results.push(...(stmt.all(...chunk) as KeyedSessionMessageRow[]));
        }
        if (hasV1Messages) {
          const stmt = db.prepare(
            `SELECT id, session_id, json_extract(data, '$.role') as role, time_created, data
             FROM message
             WHERE session_id IN (${placeholders})
             ORDER BY time_created ASC`,
          );
          v1Results.push(...(stmt.all(...chunk) as KeyedSessionMessageRow[]));
        }
      }
      const merged = mergeById(v2Results, v1Results, (a, b) => a.time_created - b.time_created);
      return merged.map(({ session_id, role, time_created, data }) => ({
        session_id,
        role,
        time_created,
        data,
      }));
    },

    close: () => db.close(),
  };
}
