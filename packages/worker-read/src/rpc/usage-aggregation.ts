import {
  sumCounts,
  type AccountingAnnotation,
  type AccountingGroup,
  type LegacyTokenCounts,
} from "@pew/core";
import { withAccounting } from "./accounting";

type PartialRow = Record<string, unknown> & { accounting_json?: string; accounting_count?: number };
const BASIS_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
] as const;
const COUNTERS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
  "evidence_tokens",
  "approximate_tokens",
] as const;

function multiply(value: number, count: number): number {
  const result = value * count;
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(result) ||
    result < 0
  )
    throw new Error("Count exceeds supported integer range");
  return result;
}

function scaleAnnotation(annotation: AccountingAnnotation, count: number): AccountingAnnotation {
  const scale = <T extends object>(values: T): T =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        value === null ? null : multiply(value, count),
      ]),
    ) as T;
  return {
    ...annotation,
    basis: scale(annotation.basis),
    groups: annotation.groups.map(
      (group): AccountingGroup => ({
        ...group,
        basis: scale(group.basis),
        counts: group.counts ? scale(group.counts) : null,
        request_count: group.request_count === null ? null : multiply(group.request_count, count),
        diagnostics: group.diagnostics.map((d) => ({
          ...d,
          raw_total_tokens:
            d.raw_total_tokens === null ? null : multiply(d.raw_total_tokens, count),
        })),
        reported_costs: group.reported_costs.map((cost) => ({
          ...cost,
          units: (BigInt(cost.units) * BigInt(count)).toString(),
        })),
      }),
    ),
  };
}

function contextBand(n: number | null): number | null {
  if (n === null) return null;
  if (n > 272_000) return 4;
  if (n === 272_000) return 3;
  if (n > 200_000) return 2;
  if (n === 200_000) return 1;
  return 0;
}

function sumCountFields<T extends object>(a: T, b: T): T {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(a) as Array<keyof T>) {
    const va = a[key] as unknown as number | null;
    const vb = b[key] as unknown as number | null;
    result[key as string] = va === null || vb === null ? null : sumCounts(va, vb);
  }
  return result as T;
}

function mergeReportedCosts(
  target: AccountingGroup["reported_costs"],
  incoming: AccountingGroup["reported_costs"],
): AccountingGroup["reported_costs"] {
  const byKey = new Map<string, AccountingGroup["reported_costs"][number]>();
  for (const cost of [...target, ...incoming]) {
    const key = JSON.stringify([cost.source, cost.status, cost.currency, cost.scale, cost.kind]);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, { ...cost });
      continue;
    }
    previous.units = (BigInt(previous.units) + BigInt(cost.units)).toString();
  }
  return [...byKey.values()];
}

function mergeDiagnostics(
  target: AccountingGroup["diagnostics"],
  incoming: AccountingGroup["diagnostics"],
): AccountingGroup["diagnostics"] {
  const byKey = new Map<string, AccountingGroup["diagnostics"][number]>();
  for (const diag of [...target, ...incoming]) {
    const key = JSON.stringify([diag.code, diag.raw_total_tokens === null]);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, { ...diag });
      continue;
    }
    if (previous.raw_total_tokens !== null && diag.raw_total_tokens !== null) {
      previous.raw_total_tokens = sumCounts(previous.raw_total_tokens, diag.raw_total_tokens);
    }
  }
  return [...byKey.values()];
}

function compactAccountingGroups(groups: AccountingGroup[]): AccountingGroup[] {
  const byKey = new Map<string, AccountingGroup>();
  for (const g of groups) {
    const nullCounts =
      g.counts === null
        ? null
        : Object.entries(g.counts)
            .filter(([, v]) => v === null)
            .map(([k]) => k)
            .sort();
    const key = JSON.stringify([
      g.origin,
      g.model,
      g.provider,
      g.route,
      g.service_tier,
      g.quality,
      contextBand(g.context_tokens_min),
      contextBand(g.context_tokens_max),
      g.request_count === null,
      nullCounts,
    ]);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, {
        ...g,
        basis: { ...g.basis },
        counts: g.counts ? { ...g.counts } : null,
        reported_costs: mergeReportedCosts([], g.reported_costs),
        diagnostics: mergeDiagnostics([], g.diagnostics),
      });
      continue;
    }
    previous.basis = sumCountFields(previous.basis, g.basis);
    if (previous.counts && g.counts) {
      previous.counts = sumCountFields(previous.counts, g.counts);
    }
    if (previous.request_count !== null && g.request_count !== null) {
      previous.request_count = sumCounts(previous.request_count, g.request_count);
    }
    if (previous.context_tokens_min !== null && g.context_tokens_min !== null) {
      previous.context_tokens_min = Math.min(previous.context_tokens_min, g.context_tokens_min);
    }
    if (previous.context_tokens_max !== null && g.context_tokens_max !== null) {
      previous.context_tokens_max = Math.max(previous.context_tokens_max, g.context_tokens_max);
    }
    previous.reported_costs = mergeReportedCosts(previous.reported_costs, g.reported_costs);
    previous.diagnostics = mergeDiagnostics(previous.diagnostics, g.diagnostics);
  }
  return [...byKey.values()];
}

export function compactAccountingAnnotations(
  annotations: AccountingAnnotation[],
): AccountingAnnotation[] {
  const byStatus = new Map<AccountingAnnotation["status"], AccountingAnnotation>();
  for (const annotation of annotations) {
    const previous = byStatus.get(annotation.status);
    if (!previous) {
      byStatus.set(annotation.status, {
        status: annotation.status,
        basis: { ...annotation.basis },
        groups: annotation.status === "matched" ? compactAccountingGroups(annotation.groups) : [],
      });
      continue;
    }
    previous.basis = sumCountFields(previous.basis, annotation.basis);
    if (annotation.status === "matched") {
      previous.groups = compactAccountingGroups([...previous.groups, ...annotation.groups]);
    }
  }
  return [...byStatus.values()];
}

export function projectDisplayCounters(
  row: PartialRow,
  annotations: AccountingAnnotation[],
): LegacyTokenCounts | undefined {
  const input_tokens = Number(row.input_tokens ?? 0);
  const cached_input_tokens = Number(row.cached_input_tokens ?? 0);
  const output_tokens = Number(row.output_tokens ?? 0);
  const reasoning_output_tokens = Number(row.reasoning_output_tokens ?? 0);
  const total_tokens =
    typeof row.total_tokens === "number"
      ? row.total_tokens
      : input_tokens + cached_input_tokens + output_tokens + reasoning_output_tokens;
  const original: LegacyTokenCounts = {
    input_tokens,
    cached_input_tokens,
    output_tokens,
    reasoning_output_tokens,
    total_tokens,
  };
  const remaining: LegacyTokenCounts = { ...original };
  const groups: AccountingGroup[] = [];
  for (const a of annotations) {
    if (a.status !== "matched") continue;
    if (
      BASIS_FIELDS.some(
        (f) =>
          !Number.isSafeInteger(a.basis[f]) ||
          a.basis[f] < 0 ||
          a.groups.reduce((n, g) => n + g.basis[f], 0) !== a.basis[f],
      )
    ) {
      return undefined;
    }
    for (const f of BASIS_FIELDS) remaining[f] -= a.basis[f];
    groups.push(...a.groups);
  }
  if (BASIS_FIELDS.some((f) => remaining[f] < 0)) return undefined;
  const out: LegacyTokenCounts = { ...remaining };
  for (const g of groups) {
    const c = g.counts;
    if (!c) {
      for (const f of BASIS_FIELDS) out[f] += g.basis[f];
      continue;
    }
    const read = c.cache_read_input_tokens ?? g.basis.cached_input_tokens;
    const reasoning = c.reasoning_output_tokens ?? g.basis.reasoning_output_tokens;
    out.input_tokens += c.input_total_tokens - read;
    out.cached_input_tokens += read;
    out.output_tokens += c.output_total_tokens - reasoning;
    out.reasoning_output_tokens += reasoning;
    out.total_tokens += c.input_total_tokens + c.output_total_tokens;
  }
  return BASIS_FIELDS.some((f) => out[f] !== original[f]) ? out : undefined;
}

/** Partition SQL by one annotation so no device/day result concatenates unbounded history into a D1 value. */
export function mergeUsageRows<T extends object>(
  rows: T[],
  dimensions: string[],
  includeReportedCosts = false,
  mode: "compact" | "display-only" = "compact",
): Array<
  Omit<T, "accounting_json" | "accounting_count"> & {
    accounting?: AccountingAnnotation[];
    display?: LegacyTokenCounts;
  }
> {
  const merged = new Map<string, PartialRow & { accounting?: AccountingAnnotation[] }>();
  for (const raw of rows) {
    const { accounting_count = 1, ...row } = raw as PartialRow;
    const value = withAccounting(row, includeReportedCosts);
    if (value.accounting)
      value.accounting = value.accounting.map((a) => scaleAnnotation(a, accounting_count));
    const key = JSON.stringify(dimensions.map((field) => value[field]));
    const previous = merged.get(key);
    if (!previous) {
      merged.set(key, value);
      continue;
    }
    for (const field of COUNTERS) {
      if (typeof value[field] === "number")
        previous[field] = sumCounts(Number(previous[field] ?? 0), value[field]);
    }
    for (const field of ["first_seen", "last_seen"]) {
      if (
        typeof value[field] === "string" &&
        (typeof previous[field] !== "string" ||
          (field === "first_seen"
            ? Date.parse(value[field]) < Date.parse(previous[field])
            : Date.parse(value[field]) > Date.parse(previous[field])))
      ) {
        previous[field] = value[field];
      }
    }
    for (const field of ["sources", "models"]) {
      if (typeof value[field] === "string")
        previous[field] = [
          ...new Set(`${previous[field] ?? ""},${value[field]}`.split(",").filter(Boolean)),
        ].join(",");
    }
    if (value.accounting) {
      previous.accounting ??= [];
      for (const annotation of value.accounting) previous.accounting.push(annotation);
    }
  }
  const results = [...merged.values()];
  if (mode === "display-only") {
    return results.map((entry) => {
      const { accounting, ...rest } = entry;
      const display = accounting ? projectDisplayCounters(rest, accounting) : undefined;
      return (display ? { ...rest, display } : rest) as Omit<
        T,
        "accounting_json" | "accounting_count"
      > & { accounting?: AccountingAnnotation[]; display?: LegacyTokenCounts };
    });
  }
  for (const entry of results) {
    if (entry.accounting) {
      entry.accounting = compactAccountingAnnotations(entry.accounting);
    }
  }
  return results as Array<
    Omit<T, "accounting_json" | "accounting_count"> & {
      accounting?: AccountingAnnotation[];
      display?: LegacyTokenCounts;
    }
  >;
}
