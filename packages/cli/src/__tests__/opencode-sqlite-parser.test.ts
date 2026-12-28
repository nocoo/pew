import { Database } from "bun:sqlite";
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMessageDb } from "../parsers/opencode-sqlite-db.js";
import {
  parseOpenCodeSqlite,
  processOpenCodeMessages,
  type MessageRow,
  type QueryMessagesFn,
} from "../parsers/opencode-sqlite.js";

/** Helper: build a data JSON blob for an assistant message */
function assistantData(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    role: "assistant",
    modelID: "claude-opus-4.6",
    providerID: "github-copilot",
    time: {
      created: 1771120749059,
      completed: 1771120822000,
    },
    tokens: {
      total: 15404,
      input: 14967,
      output: 437,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    ...overrides,
  });
}

/** Helper: build a MessageRow */
function msgRow(
  id: string,
  sessionId: string,
  timeCreated: number,
  data: string,
  role?: string | null,
): MessageRow {
  // If role not explicitly provided, extract from data JSON
  const resolvedRole =
    role !== undefined
      ? role
      : (() => {
          try {
            return ((JSON.parse(data) as Record<string, unknown>).role as string) ?? null;
          } catch {
            return null;
          }
        })();
  return { id, session_id: sessionId, time_created: timeCreated, role: resolvedRole, data };
}

/**
 * Create a mock queryMessages function from an array of MessageRow.
 * Filters rows where time_created > lastTimeCreated, ordered by time_created.
 */
function mockQuery(rows: MessageRow[]): QueryMessagesFn {
  return (lastTimeCreated: number) =>
    rows
      .filter((r) => r.time_created > lastTimeCreated)
      .sort((a, b) => a.time_created - b.time_created);
}

describe("processOpenCodeMessages", () => {
  it("should parse assistant messages", () => {
    const rows: MessageRow[] = [
      msgRow("msg_001", "ses_001", 1771120749059, assistantData()),
      msgRow(
        "msg_002",
        "ses_001",
        1771120822000,
        assistantData({
          modelID: "gemini-2.5-pro",
          tokens: {
            total: 5000,
            input: 4000,
            output: 1000,
            reasoning: 0,
            cache: { read: 500, write: 100 },
          },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(2);
    expect(result.deltas[0].source).toBe("opencode");
    expect(result.deltas[0].model).toBe("claude-opus-4.6");
    expect(result.deltas[0].tokens.inputTokens).toBe(14967);
    expect(result.deltas[0].tokens.outputTokens).toBe(437);
    expect(result.deltas[1].model).toBe("gemini-2.5-pro");
    expect(result.deltas[1].tokens.inputTokens).toBe(4100); // 4000 + 100 cache.write
    expect(result.deltas[1].tokens.cachedInputTokens).toBe(500);
    expect(result.maxTimeCreated).toBe(1771120822000);
  });

  it("should skip non-assistant messages", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_user",
        "ses_001",
        1771120749059,
        JSON.stringify({
          role: "user",
          time: { created: 1771120749059 },
        }),
      ),
      msgRow("msg_asst", "ses_001", 1771120822000, assistantData()),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].source).toBe("opencode");
  });

  it("should return empty deltas for empty input", () => {
    const result = processOpenCodeMessages([]);

    expect(result.deltas).toHaveLength(0);
    expect(result.maxTimeCreated).toBe(0);
  });

  it("should handle corrupted data JSON gracefully", () => {
    const rows: MessageRow[] = [
      msgRow("msg_bad", "ses_001", 1771120749059, "{{corrupted}}"),
      msgRow("msg_good", "ses_001", 1771120822000, assistantData()),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    expect(result.maxTimeCreated).toBe(1771120822000);
  });

  it("should skip messages with zero tokens", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_zero",
        "ses_001",
        1771120749059,
        assistantData({
          tokens: {
            total: 0,
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(0);
  });

  it("should skip messages with missing tokens", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_notokens",
        "ses_001",
        1771120749059,
        JSON.stringify({
          role: "assistant",
          modelID: "test-model",
          time: { completed: 1771120749059 },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(0);
  });

  it("should skip messages with missing time fields", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_notime",
        "ses_001",
        1771120749059,
        JSON.stringify({
          role: "assistant",
          modelID: "test-model",
          time: {},
          tokens: {
            total: 100,
            input: 80,
            output: 20,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(0);
  });

  it("should populate messageKeys for dedup", () => {
    const rows: MessageRow[] = [
      msgRow("msg_001", "ses_001", 1771120749059, assistantData()),
      msgRow("msg_002", "ses_002", 1771120822000, assistantData()),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.messageKeys).toEqual(new Set(["ses_001|msg_001", "ses_002|msg_002"]));
  });

  it("should handle reasoning tokens", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_think",
        "ses_001",
        1771120749059,
        assistantData({
          tokens: {
            total: 1000,
            input: 500,
            output: 300,
            reasoning: 200,
            cache: { read: 0, write: 0 },
          },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].tokens.reasoningOutputTokens).toBe(200);
  });

  it("should fallback model from modelID to model field", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_model",
        "ses_001",
        1771120749059,
        assistantData({
          modelID: undefined,
          model: "gpt-4o",
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].model).toBe("gpt-4o");
  });

  it("should use 'unknown' when both modelID and model are missing", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_nomodel",
        "ses_001",
        1771120749059,
        JSON.stringify({
          role: "assistant",
          time: { completed: 1771120822000 },
          tokens: {
            total: 100,
            input: 80,
            output: 20,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].model).toBe("unknown");
  });

  it("should handle epoch seconds in time fields (coercion)", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_epoch",
        "ses_001",
        1771120749059,
        assistantData({
          time: { created: 1771120749, completed: 1771120822 },
        }),
      ),
    ];

    const result = processOpenCodeMessages(rows);

    expect(result.deltas).toHaveLength(1);
    const ts = new Date(result.deltas[0].timestamp).getTime();
    expect(ts).toBe(1771120822000);
  });

  it("should track max time_created even for non-assistant rows", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_user",
        "ses_001",
        9999999999999,
        JSON.stringify({
          role: "user",
          time: { created: 9999999999999 },
        }),
      ),
      msgRow("msg_asst", "ses_001", 1771120822000, assistantData()),
    ];

    const result = processOpenCodeMessages(rows);

    // max should include non-assistant rows for cursor tracking
    expect(result.maxTimeCreated).toBe(9999999999999);
  });
});

describe("parseOpenCodeSqlite (integration)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "pew-opencode-sqlite-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("should return empty deltas when database does not exist", async () => {
    const result = await parseOpenCodeSqlite({
      dbPath: join(tempDir, "nonexistent.db"),
      lastTimeCreated: 0,
    });

    expect(result.deltas).toHaveLength(0);
    expect(result.maxTimeCreated).toBe(0);
    expect(result.inode).toBe(0);
  });

  it("should return inode and use queryMessages", async () => {
    // Create a dummy file to get an inode
    const dbPath = join(tempDir, "opencode.db");
    await writeFile(dbPath, "dummy");

    const rows: MessageRow[] = [msgRow("msg_001", "ses_001", 1771120749059, assistantData())];

    const result = await parseOpenCodeSqlite({
      dbPath,
      lastTimeCreated: 0,
      queryMessages: mockQuery(rows),
    });

    expect(result.inode).toBeGreaterThan(0);
    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].source).toBe("opencode");
  });

  it("should use incremental cursor via queryMessages", async () => {
    const dbPath = join(tempDir, "opencode.db");
    await writeFile(dbPath, "dummy");

    const rows: MessageRow[] = [
      msgRow("msg_old", "ses_001", 1000000, assistantData()),
      msgRow(
        "msg_new",
        "ses_001",
        2000000,
        assistantData({
          tokens: {
            total: 100,
            input: 80,
            output: 20,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        }),
      ),
    ];

    const result = await parseOpenCodeSqlite({
      dbPath,
      lastTimeCreated: 1000000,
      queryMessages: mockQuery(rows),
    });

    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].tokens.inputTokens).toBe(80);
    expect(result.maxTimeCreated).toBe(2000000);
  });

  it("should return empty when queryMessages is not provided", async () => {
    const dbPath = join(tempDir, "opencode.db");
    await writeFile(dbPath, "dummy");

    const result = await parseOpenCodeSqlite({
      dbPath,
      lastTimeCreated: 0,
      // no queryMessages
    });

    expect(result.deltas).toHaveLength(0);
  });

  it("should handle queryMessages throwing", async () => {
    const dbPath = join(tempDir, "opencode.db");
    await writeFile(dbPath, "dummy");

    const result = await parseOpenCodeSqlite({
      dbPath,
      lastTimeCreated: 0,
      queryMessages: () => {
        throw new Error("DB corrupted");
      },
    });

    expect(result.deltas).toHaveLength(0);
    expect(result.inode).toBe(0);
  });

  it("should extract model.id and model.providerID from OpenCode v2 object model", () => {
    const rows: MessageRow[] = [
      msgRow(
        "msg_v2",
        "ses_v2",
        1771120822000,
        JSON.stringify({
          model: { providerID: "anthropic", id: "claude-sonnet-4-5", variant: "high" },
          time: { created: 1771120749059, completed: 1771120822000 },
          tokens: { input: 1000, output: 200, reasoning: 50, cache: { read: 300, write: 100 } },
          cost: 0.012,
        }),
        "assistant",
      ),
    ];

    const result = processOpenCodeMessages(rows, true);
    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0].model).toBe("claude-sonnet-4-5");
    expect(result.deltas[0].tokens).toEqual({
      inputTokens: 1100,
      cachedInputTokens: 300,
      outputTokens: 200,
      reasoningOutputTokens: 50,
    });
    expect(result.deltas[0].accounting?.provider).toBe("anthropic");
  });
});

describe("openMessageDb (OpenCode v1/v2 SQLite schemas)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "pew-opencode-db-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("reads OpenCode v2-only databases (session_message + session_v2) without message table and excludes pre-fork copies", () => {
    const dbPath = join(tempDir, "opencode-v2.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        fork_session_id TEXT,
        title TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);
    db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)").run(
      "ses_main",
      "proj_1",
      null,
      "Main",
      1000,
      3000,
    );
    db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)").run(
      "ses_fork",
      "proj_1",
      "ses_main",
      "Fork",
      2500,
      4000,
    );
    const v2Data = JSON.stringify({
      model: { providerID: "openai", id: "gpt-5.4" },
      time: { created: 1771120749059, completed: 1771120822000 },
      tokens: { input: 500, output: 100, reasoning: 0, cache: { read: 50, write: 0 } },
    });
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_1",
      "ses_main",
      "assistant",
      1,
      2000,
      2000,
      v2Data,
    );
    // Copied pre-fork message (time_created 2000 < fork session time_created 2500) must be excluded
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_fork_old",
      "ses_fork",
      "assistant",
      1,
      2000,
      2000,
      v2Data,
    );
    // New post-fork message (time_created 3000 >= 2500) must be included
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_fork_new",
      "ses_fork",
      "assistant",
      2,
      3000,
      3000,
      v2Data,
    );
    db.close();

    const handle = openMessageDb(dbPath);
    expect(handle).not.toBeNull();
    const rows = handle!.queryMessages(0);
    handle!.close();

    expect(rows.map((r) => [r.id, r.role])).toEqual([
      ["msg_1", "assistant"],
      ["msg_fork_new", "assistant"],
    ]);
    const parsed = processOpenCodeMessages(rows);
    expect(parsed.deltas).toHaveLength(2);
    expect(parsed.deltas[0].model).toBe("gpt-5.4");
  });

  it("merges and deduplicates dual v1 + v2 databases preferring session_message", () => {
    const dbPath = join(tempDir, "opencode-dual.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(
      "msg_v1_only",
      "ses_1",
      1000,
      assistantData(),
    );
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(
      "msg_migrated",
      "ses_1",
      2000,
      assistantData({ modelID: "old-model" }),
    );
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_migrated",
      "ses_1",
      "assistant",
      1,
      2000,
      2000,
      JSON.stringify({
        model: { id: "new-model", providerID: "anthropic" },
        time: { created: 1771120749059, completed: 1771120822000 },
        tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    );
    db.close();

    const handle = openMessageDb(dbPath);
    expect(handle).not.toBeNull();
    const rows = handle!.queryMessages(0);
    handle!.close();

    expect(rows.map((r) => r.id)).toEqual(["msg_v1_only", "msg_migrated"]);
    const parsed = processOpenCodeMessages(rows);
    expect(parsed.deltas.map((d) => d.model)).toEqual(["claude-opus-4.6", "new-model"]);
  });

  it("returns null instead of throwing when database has neither message nor session_message table", () => {
    const dbPath = join(tempDir, "opencode-empty.db");
    const db = new Database(dbPath);
    db.exec("CREATE TABLE migration (name TEXT PRIMARY KEY)");
    db.close();

    expect(openMessageDb(dbPath)).toBeNull();
  });
});
