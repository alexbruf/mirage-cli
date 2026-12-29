// Pure helpers that turn CLI flags into a metrics query, and results into rows.
import type { MetricDescriptor, MetricSpec, MetricsQuery, MetricsResult, Row } from "./client.ts";

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

export const GRANULARITIES: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14_400,
  "1d": 86_400,
};

/** `90m`, `24h`, `7d`, `2w`, or an ISO 8601 date/time. */
export function parseTime(value: string, now: number, flag: string): number {
  const rel = /^(\d+)([mhdw])$/.exec(value);
  if (rel) return now - Number(rel[1]) * UNIT_MS[rel[2]!]!;
  const abs = /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(abs)) throw new Error(`${flag} "${value}" is not a time. Use 90m, 24h, 7d or an ISO date like 2026-12-01.`);
  return abs;
}

/** AI traffic metrics reject sub-second times, so both ends are floored. */
export function timeRange(since: string, until: string | undefined, now = Date.now()): { start: string; end: string } {
  const iso = (ms: number) => `${new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19)}Z`;
  const start = parseTime(since, now, "--since");
  const end = until === undefined ? now : parseTime(until, now, "--until");
  if (start >= end) throw new Error("--since must be earlier than --until.");
  return { start: iso(start), end: iso(end) };
}

export function autoGranularity(range: { start: string; end: string }): number {
  const hours = (Date.parse(range.end) - Date.parse(range.start)) / 3_600_000;
  if (hours <= 3) return 300;
  if (hours <= 72) return 3600;
  return 86_400;
}

export function parseGranularity(value: string): number {
  const secs = GRANULARITIES[value];
  if (secs === undefined) {
    throw new Error(`Invalid --granularity "${value}". Use one of: ${Object.keys(GRANULARITIES).join(", ")}.`);
  }
  return secs;
}

// ---------- KQL filters ----------

export function kqlEquals(field: string, value: string): string {
  return `${field}:"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function kqlAny(field: string, values: string[]): string | undefined {
  if (!values.length) return undefined;
  const terms = values.map((v) => kqlEquals(field, v));
  return terms.length === 1 ? terms[0] : `(${terms.join(" or ")})`;
}

/** `*` is only a wildcard outside quotes, so wildcard paths go unquoted. */
export function kqlPath(path: string): string {
  if (!path.includes("*")) return kqlEquals("requestPath", path);
  if (!/^[\w/.~%*-]+$/.test(path)) {
    throw new Error(`--path "${path}": with *, use only letters, digits and / . _ - ~ % (percent-encode the rest).`);
  }
  return `requestPath:${path}`;
}

/** `404`, `4xx`, or a comparison such as `>=400`. */
export function kqlStatus(status: string): string {
  const cls = /^([1-5])xx$/i.exec(status);
  if (cls) return `(httpStatus >= ${cls[1]}00 and httpStatus <= ${cls[1]}99)`;
  const cmp = /^(>=|<=|>|<)\s*(\d{3})$/.exec(status);
  if (cmp) return `httpStatus ${cmp[1]} ${cmp[2]}`;
  if (/^\d{3}$/.test(status)) return `httpStatus:"${status}"`;
  throw new Error(`Invalid --status "${status}". Use 404, 4xx or ">=400".`);
}

export function kqlAnd(parts: Array<string | undefined>): string | undefined {
  const kept = parts.filter((p): p is string => !!p?.trim());
  if (!kept.length) return undefined;
  return kept.length === 1 ? kept[0] : kept.map((p) => `(${p})`).join(" and ");
}

// ---------- metrics ----------

export type BotType = "crawler" | "assistant";

export const ai = (kind?: string): MetricSpec => ({
  metric: kind ? `vercel.ai_traffic.${kind}.count` : "vercel.ai_traffic.count",
  aggregation: "count",
});

/**
 * The cheapest metric set that answers the question. `vercel.ai_traffic.count`
 * reads a small pre-aggregated source but knows nothing about paths or
 * statuses; the crawler and assistant metrics do, and add up to the same total.
 */
export function trafficMetrics(
  type: BotType | undefined,
  detailed: boolean,
): { metrics: Record<string, MetricSpec>; formulas?: Record<string, string>; filter?: string } {
  if (!detailed) {
    return { metrics: { requests: ai() }, filter: type && kqlEquals("botCategory", `ai_${type}`) };
  }
  if (type) return { metrics: { requests: ai(type) } };
  return {
    metrics: { crawler: ai("crawler"), assistant: ai("assistant") },
    formulas: { requests: "crawler + assistant" },
  };
}

/** Rejected by Vercel as aliases, or used by `toRows` for its own columns. */
export const RESERVED: readonly string[] = ["timestamp", "__series_remainder", "project", "isRemainder", ...Object.getOwnPropertyNames(Object.prototype)];

/**
 * Short, unique, valid aliases: `vercel.ai_traffic.crawler.count` → `crawler`.
 * `taken` holds names Vercel won't allow in this query (its groupBy fields).
 */
export function aliases(ids: string[], taken: string[] = []): string[] {
  const used = new Set<string>([...RESERVED, ...taken]);
  return ids.map((id) => {
    const parts = id.replace(/^vercel\./, "").replace(/\.count$/, "").split(".");
    for (let n = 1; ; n++) {
      let name = parts.slice(-n).join("_").replace(/\W/g, "_").slice(0, 60);
      if (!/^[A-Za-z_]/.test(name)) name = `m_${name}`.slice(0, 60);
      if (n > parts.length) name = `${name}_${n}`;
      if (!used.has(name)) {
        used.add(name);
        return name;
      }
    }
  });
}

/** `count` for request counts, `avg` for durations and ratios, else `sum`. */
export function defaultAggregation(m: MetricDescriptor): string {
  if (m.id.endsWith(".count") && m.aggregations.includes("count")) return "count";
  const averaged = /(ms|second|percent|ratio)/i.test(m.unit) || /(_ms|_percent|_ratio|_usage)$/.test(m.id);
  const order = averaged ? ["avg", "sum", "count"] : ["sum", "count", "avg"];
  return order.find((a) => m.aggregations.includes(a)) ?? m.aggregations[0] ?? "count";
}

/** Vercel answers an unsupported groupBy with plain totals, so catch it here. */
export function checkDimensions(m: MetricDescriptor, groupBy: string[]): void {
  // Only custom metrics have attributes, and the schema may not list them all.
  const isAttribute = (d: string) => m.kind === "custom" && /^attributes[./]/.test(d);
  const bad = groupBy.filter((d) => !isAttribute(d) && !m.dimensions.includes(d));
  if (bad.length) {
    throw new Error(`${m.id} can't be grouped by ${bad.join(", ")}. It supports: ${m.dimensions.join(", ")}.`);
  }
}

/** Adds ordering and limits in the form the query's shape allows. */
export function shape(
  q: MetricsQuery,
  o: { rank: string; limit: number; direction?: "asc" | "desc" },
): MetricsQuery {
  if (!q.groupBy?.length) return q;
  const order = [{ metric: o.rank, direction: o.direction ?? ("desc" as const) }];
  if (q.bucketSeconds) {
    if (o.limit > 500) throw new Error("--limit can't be more than 500 with time buckets.");
    return { ...q, seriesSelection: { limit: o.limit, mode: "exact", rankBy: order } };
  }
  return { ...q, orderBy: order, rowLimit: o.limit };
}

export function toRows(res: MetricsResult): Row[] {
  const names = new Map((res.meta?.projects ?? []).map((p) => [p.id, p.name]));
  return (res.series ?? res.summary).map((r) => {
    const row: Row = {};
    if (r.timestamp) row.timestamp = r.timestamp;
    for (const [k, v] of Object.entries(r.dimensions)) {
      if (k === "projectId" && v && names.has(v)) row.project = names.get(v);
      row[k] = v;
    }
    if (r.isRemainder) row.isRemainder = true;
    return { ...row, ...r.values };
  });
}
