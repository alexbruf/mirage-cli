/** Natural CSV/NDJSON tables for responses whose rows are not one flat array. */
import type { RowSpec } from "./export.ts";

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {});
const list = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);

/** `grids list`: one row per tracked keyword, with its grid's shape. */
export const gridRows: RowSpec = {
  label: "grids[].keywords",
  extract: (value) =>
    list(rec(value).grids).flatMap((grid) =>
      list(grid.keywords).map((keyword) => {
        const last = rec(keyword.lastCompleted);
        return {
          businessId: grid.businessId,
          gridId: grid.id,
          keywordId: keyword.keywordId,
          keyword: keyword.keyword,
          size: grid.size,
          radius: grid.radius,
          radiusUnit: grid.radiusUnit,
          schedule: grid.schedule,
          active: grid.active,
          scanId: last.scanId ?? null,
          finishedAt: last.finishedAt ?? null,
          arp: last.arp ?? null,
          atp: last.atp ?? null,
          solv: last.solv ?? null,
          found: last.found ?? null,
          checked: last.checked ?? null,
        };
      }),
    ),
};

/**
 * `scans get`: with `--full`, one row per grid point with a rank column per
 * tracked competitor. Without it there are no points, so the league table.
 */
export const scanRows: RowSpec = {
  label: "points (with --full) or league",
  extract: (value) => {
    const scan = rec(value);
    if (!Array.isArray(scan.points)) return list(scan.league);
    const seen = new Map<string, number>();
    const columns = list(scan.competitors).map((competitor) => {
      const title = String(competitor.title ?? competitor.key);
      const count = (seen.get(title) ?? 0) + 1;
      seen.set(title, count);
      // Two branches of one company share a name; keep both columns.
      return [String(competitor.key), `competitor: ${title}${count > 1 ? ` (${count})` : ""}`] as const;
    });
    return list(scan.points).map((point) => {
      const ranks = rec(point.competitorRanks);
      return {
        row: point.row,
        col: point.col,
        lat: point.lat,
        lng: point.lng,
        status: point.status,
        rank: point.rank ?? null,
        previousRank: point.previousRank ?? null,
        ...Object.fromEntries(columns.map(([key, column]) => [column, ranks[key] ?? null])),
      };
    });
  },
};

/** `audits get`: one row per finding, most urgent first. */
export const findingRows: RowSpec = {
  label: "findings",
  extract: (value) => {
    const findings = rec(value).findings;
    if (Array.isArray(findings)) return findings;
    return Object.values(rec(findings)).flatMap((group) => list(group));
  },
};

/** `citations audit`: every page found, tagged with what is wrong with it. */
export const citationAuditRows: RowSpec = {
  label: "wrongDetails, missingDetails, consistent, notYourListing",
  extract: (value) =>
    ["wrongDetails", "missingDetails", "consistent", "notYourListing"].flatMap((section) => {
      const items = rec(value)[section];
      return (Array.isArray(items) ? items : []).map((item) =>
        item && typeof item === "object" ? { section, ...item } : { section, value: item });
    }),
};
