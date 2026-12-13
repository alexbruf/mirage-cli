// Every `GET /creator/list` filter, as a kebab-case CLI flag. The flag name is
// the API parameter with `[]` dropped and `_` turned into `-`, so
// `ahrefs_dr_min` is `--ahrefs-dr-min` and `country_ids[]` is `--country-ids`.

import type { Query } from "./client.ts";

export type FilterKind =
  | "int" // whole number
  | "number" // decimal allowed
  | "string"
  | "ints" // repeatable / comma-separated ids
  | "strings" // repeatable / comma-separated text
  | "flag" // presence sends 1
  | "choice"; // named values mapped to what the API takes

export interface CreatorFilter {
  param: string;
  kind: FilterKind;
  help: string;
  /** For `choice`: accepted names → API value. Raw API values are accepted too. */
  choices?: Record<string, string | number>;
}

const range = (stem: string, label: string, kind: "int" | "number" = "number"): CreatorFilter[] => [
  { param: `${stem}_min`, kind, help: `minimum ${label}` },
  { param: `${stem}_max`, kind, help: `maximum ${label}` },
];

export const CREATOR_FILTERS: CreatorFilter[] = [
  { param: "url", kind: "string", help: "part of the site domain" },
  { param: "format_id", kind: "int", help: "placement format; 1 (Article) is the only value" },
  { param: "categories[]", kind: "ints", help: "category ids (dict categories); any of them" },
  { param: "contr_categories[]", kind: "ints", help: "sensitive-topic ids the site accepts (dict sensitive-topics)" },
  { param: "contr_categories_exclude", kind: "flag", help: "invert --contr-categories: sites accepting none of them" },
  { param: "country_ids[]", kind: "ints", help: "country ids (dict countries)" },
  { param: "traffic_from_countries", kind: "flag", help: "match --country-ids against the top traffic country instead" },
  { param: "region_ids[]", kind: "ints", help: "region ids (dict regions <country-id>)" },
  { param: "city_ids[]", kind: "ints", help: "city ids (dict cities <region-id>)" },
  { param: "language_ids[]", kind: "ints", help: "language ids the site publishes in (dict languages)" },
  { param: "domain_zones[]", kind: "strings", help: "domain zones as `domain_zone` shows them, e.g. .com (IDN in punycode)" },
  { param: "keywords[]", kind: "strings", help: "topic keywords matched against the site's tags" },
  { param: "creator_type_ids[]", kind: "ints", help: "site type ids" },
  { param: "max_anchors[]", kind: "ints", help: "allowed links per article equals one of these" },
  ...range("price", "publication price (account currency)"),
  { param: "price_with_writing", kind: "flag", help: "add the writing price before comparing --price-min/--price-max" },
  { param: "traffic", kind: "number", help: "minimum monthly visits in thousands (50 = 50,000)" },
  { param: "speed", kind: "number", help: "maximum placement speed in days" },
  { param: "domain_age", kind: "number", help: "minimum domain age in months" },
  { param: "review", kind: "number", help: "minimum average review rating (1-10)" },
  ...range("cf", "Majestic Citation Flow"),
  ...range("tf", "Majestic Trust Flow"),
  ...range("tr", "Trust Ratio"),
  ...range("moz_da", "Moz DA"),
  ...range("index_google", "pages in Google's index"),
  ...range("majestic_backlinks", "Majestic backlinks", "int"),
  ...range("majestic_referral_domains", "Majestic referring domains", "int"),
  ...range("gsc_clicks", "GSC clicks last month (0 = no bound)", "int"),
  ...range("gsc_impressions", "GSC impressions last month (0 = no bound)", "int"),
  { param: "percent_index_min", kind: "int", help: "minimum % of placed articles indexed" },
  { param: "percent_index_include_new", kind: "flag", help: "also include sites without completed deals" },
  ...range("ahrefs_dr", "Ahrefs DR"),
  ...range("ahrefs_traffic", "Ahrefs organic traffic"),
  ...range("ahrefs_refdomains", "Ahrefs referring domains"),
  ...range("ahrefs_backlinks", "Ahrefs backlinks"),
  ...range("ahrefs_keywords", "Ahrefs organic keywords"),
  ...range("ahrefs_rank", "Ahrefs Rank (lower is stronger)"),
  ...range("ahrefs_linked_domains", "domains the site links to (Ahrefs)"),
  ...range("serp_sdr", "Serpstat Domain Rank"),
  ...range("serp_ref_dom", "Serpstat referring domains"),
  ...range("serp_ref_links", "Serpstat backlinks"),
  ...range("serp_ref_ips", "Serpstat referring IPs"),
  ...range("serp_ext_domains", "domains the site links to (Serpstat)"),
  ...range("serp_keywords", "Serpstat keywords"),
  ...range("google_ai_overview", "keywords in Google AI Overviews"),
  ...range("semrush_rank", "Semrush Rank (lower is better)", "int"),
  ...range("semrush_authority_score", "Semrush Authority Score", "int"),
  ...range("semrush_traffic_cost", "Semrush traffic cost (USD)", "int"),
  ...range("semrush_ref_domains", "Semrush referring domains", "int"),
  ...range("semrush_backlinks", "Semrush backlinks", "int"),
  ...range("semrush_keywords", "Semrush keywords", "int"),
  ...range("semrush_org_traffic", "Semrush organic traffic", "int"),
  { param: "site_protocol", kind: "choice", help: "http | https", choices: { http: "http", https: "https" } },
  {
    param: "nofollow",
    kind: "choice",
    help: "link type: dofollow | nofollow | sponsored",
    choices: { dofollow: 0, nofollow: 1, sponsored: 2 },
  },
  {
    param: "verified_by_gsc",
    kind: "choice",
    help: "GSC-verified: yes | no | any",
    choices: { any: 0, yes: 1, no: 2 },
  },
  {
    param: "google_news",
    kind: "choice",
    help: "in Google News: yes | no | any",
    choices: { any: 0, yes: 1, no: 2 },
  },
  {
    param: "anons_single",
    kind: "choice",
    help: "announcement: free | paid | none",
    choices: { free: 1, paid: 2, none: 3 },
  },
  {
    param: "spelling",
    kind: "choice",
    help: "site writes the article: yes | no",
    choices: { yes: 1, no: 2 },
  },
  {
    param: "add_system",
    kind: "choice",
    help: "joined the catalog within: 7d | 15d | 1m | 3m",
    choices: { "7d": 1, "15d": 2, "1m": 3, "3m": 4 },
  },
  { param: "with_insurance", kind: "flag", help: "only sites offering extended insurance" },
  { param: "is_traffic_grown", kind: "flag", help: "only sites whose traffic grew recently" },
  { param: "exchange", kind: "flag", help: "only sites unique to Collaborator" },
  { param: "advertising_mark", kind: "flag", help: "hide sites that label articles as advertising" },
];

export const CREATOR_SORTS = [
  "speed", "da_moz", "domain_age", "first_moderation_at", "url", "traffic", "tf", "cf", "tr",
  "index_google", "price", "ahrefs_rank", "ahrefs_dr", "ahrefs_backlinks", "ahrefs_refdomains",
  "ahrefs_traffic", "ahrefs_keywords", "ahrefs_linked_root_domains", "serpstat_domain_rank",
  "serpstat_referring_domains", "serpstat_in_top", "percent_index", "google_ai_overview",
  "semrush_rank", "semrush_authority_score", "semrush_traffic_cost", "semrush_ref_domains",
  "semrush_backlinks", "semrush_keywords", "semrush_org_traffic",
];

/** `ahrefs_dr_min` → `ahrefs-dr-min`; `country_ids[]` → `country-ids`. */
export function flagName(param: string): string {
  return param.replace(/\[\]$/, "").replace(/_/g, "-");
}

/** Commander's camelCase key for a flag. */
export function optionKey(param: string): string {
  return flagName(param).replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

export function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function splitList(values: string[]): string[] {
  return values.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}

export function parseIntStrict(value: string, flag: string): number {
  if (!/^-?\d+$/.test(value.trim())) throw new Error(`--${flag} must be a whole number, got "${value}".`);
  return Number(value);
}

function parseNumber(value: string, flag: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) throw new Error(`--${flag} must be a number, got "${value}".`);
  return n;
}

/** Commander options → `/creator/list` query params. */
export function creatorQuery(opts: Record<string, unknown>): Query {
  const q: Query = {};
  for (const f of CREATOR_FILTERS) {
    const raw = opts[optionKey(f.param)];
    if (raw === undefined || raw === false) continue;
    const flag = flagName(f.param);
    switch (f.kind) {
      case "flag":
        q[f.param] = 1;
        break;
      case "int":
        q[f.param] = parseIntStrict(String(raw), flag);
        break;
      case "number":
        q[f.param] = parseNumber(String(raw), flag);
        break;
      case "string":
        q[f.param] = String(raw);
        break;
      case "ints":
        q[f.param] = splitList(raw as string[]).map((v) => parseIntStrict(v, flag));
        break;
      case "strings":
        q[f.param] = splitList(raw as string[]);
        break;
      case "choice": {
        const value = String(raw);
        const choices = f.choices ?? {};
        if (value in choices) q[f.param] = choices[value];
        else if (Object.values(choices).map(String).includes(value)) q[f.param] = value;
        else throw new Error(`--${flag} must be one of: ${Object.keys(choices).join(", ")}.`);
        break;
      }
    }
  }
  return q;
}
