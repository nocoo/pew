import type { AccountingAck, AccountingRecord } from "@pew/core";

const ID_MATCH =
  "user_id = ? AND device_id = ? AND source = ? AND model = ? AND hour_start = ? AND event_id = ?";
const BASE_MATCH = `${ID_MATCH} AND input_tokens = ? AND cached_input_tokens = ? AND output_tokens = ?
  AND reasoning_output_tokens = ? AND total_tokens = ? AND evidence_snapshot_seq IS ?`;

const UPSERT = `INSERT INTO usage_details
  (user_id, device_id, source, model, hour_start, event_id, input_tokens, cached_input_tokens, output_tokens,
   reasoning_output_tokens, total_tokens, evidence_snapshot_seq, details_version, source_revision, parser_revision, detail_revision, groups_json)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
WHERE EXISTS (SELECT 1 FROM usage_bases WHERE ${BASE_MATCH})
ON CONFLICT(user_id, device_id, source, model, hour_start, event_id) DO UPDATE SET
  input_tokens = excluded.input_tokens, cached_input_tokens = excluded.cached_input_tokens,
  output_tokens = excluded.output_tokens, reasoning_output_tokens = excluded.reasoning_output_tokens,
  total_tokens = excluded.total_tokens, evidence_snapshot_seq = excluded.evidence_snapshot_seq,
  source_revision = excluded.source_revision, parser_revision = excluded.parser_revision,
  detail_revision = excluded.detail_revision, groups_json = excluded.groups_json, updated_at = datetime('now')
WHERE excluded.parser_revision >= usage_details.parser_revision AND
  (excluded.source_revision > usage_details.source_revision OR
    (excluded.source_revision = usage_details.source_revision AND excluded.detail_revision > usage_details.detail_revision
     AND excluded.input_tokens = usage_details.input_tokens AND excluded.cached_input_tokens = usage_details.cached_input_tokens
     AND excluded.output_tokens = usage_details.output_tokens AND excluded.reasoning_output_tokens = usage_details.reasoning_output_tokens
     AND excluded.total_tokens = usage_details.total_tokens AND excluded.evidence_snapshot_seq IS usage_details.evidence_snapshot_seq))
RETURNING source_revision`;

// Only inspect stored state for rows where UPSERT RETURNING produced no row.
// When RETURNING yields a row, base_matches was true and the device was not revoked.
const STATE = `SELECT d.*, EXISTS(SELECT 1 FROM usage_bases WHERE ${BASE_MATCH}) AS base_matches,
  EXISTS(SELECT 1 FROM device_revocations WHERE user_id = ? AND device_id = ?) AS device_revoked
FROM (SELECT 1) LEFT JOIN usage_details d ON ${ID_MATCH.split(" AND ")
  .map((s) => `d.${s}`)
  .join(" AND ")}`;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export async function ingestAccounting(
  db: D1Database,
  userId: string,
  records: AccountingRecord[],
): Promise<AccountingAck[]> {
  const payloads = records.map((r) => {
    const ids = [userId, r.device_id, r.source, r.model, r.hour_start, r.event_id ?? ""];
    const b = r.basis;
    const base = [
      ...ids,
      b.input_tokens,
      b.cached_input_tokens,
      b.output_tokens,
      b.reasoning_output_tokens,
      b.total_tokens,
      r.evidence_snapshot_seq,
    ];
    return { base, ids, groups: canonical(r.groups) };
  });

  const upsertResults = await db.batch(
    records.map((r, i) => {
      const p = payloads[i];
      return db
        .prepare(UPSERT)
        .bind(
          ...p.base,
          r.details_version,
          r.source_revision,
          r.parser_revision,
          r.detail_revision,
          p.groups,
          ...p.base,
        );
    }),
  );

  const noOpIndices: number[] = [];
  for (let i = 0; i < records.length; i++) {
    if (upsertResults[i].results.length === 0) {
      noOpIndices.push(i);
    }
  }

  const stateByIndex = new Map<number, Record<string, unknown>>();
  if (noOpIndices.length > 0) {
    const stateResults = await db.batch(
      noOpIndices.map((i) => {
        const r = records[i];
        const p = payloads[i];
        return db.prepare(STATE).bind(...p.base, userId, r.device_id, ...p.ids);
      }),
    );
    for (let j = 0; j < noOpIndices.length; j++) {
      stateByIndex.set(noOpIndices[j], stateResults[j].results[0] as Record<string, unknown>);
    }
  }

  return records.map((r, i) => {
    let status: AccountingAck["status"];
    if (upsertResults[i].results.length > 0) {
      status = "applied";
    } else {
      const state = stateByIndex.get(i) as Record<string, unknown>;
      const storedMatches =
        Object.entries(r.basis).every(([k, v]) => state[k] === v) &&
        state.evidence_snapshot_seq === r.evidence_snapshot_seq;
      if (state.device_revoked) status = "superseded";
      else if (!state.base_matches) status = "base_mismatch";
      else if (
        storedMatches &&
        state.source_revision === r.source_revision &&
        state.parser_revision === r.parser_revision &&
        state.detail_revision === r.detail_revision &&
        state.groups_json === payloads[i].groups
      )
        status = "duplicate";
      else if (
        storedMatches &&
        (Number(state.source_revision) > r.source_revision ||
          (state.source_revision === r.source_revision &&
            Number(state.detail_revision) > r.detail_revision) ||
          Number(state.parser_revision) > r.parser_revision)
      )
        status = "superseded";
      else status = "conflict";
    }
    return {
      key: JSON.stringify([r.device_id, r.source, r.model, r.hour_start, r.event_id]),
      source_revision: r.source_revision,
      parser_revision: r.parser_revision,
      detail_revision: r.detail_revision,
      status,
    };
  });
}
