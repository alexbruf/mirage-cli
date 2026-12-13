/**
 * medialister CLI as a commander.js program. `buildProgram()` has no side
 * effects on import; there is no top-level `.parseAsync()`. Every command is
 * a fetch against the Medialister client API, so the program runs in
 * workerd. Errors are thrown, never `process.exit`, so they surface cleanly
 * through in-process runners.
 *
 * Commands that spend money or cannot be undone refuse to run without
 * `--yes` (see GATED_COMMANDS in routes.ts).
 */
import { Command } from "commander";
import {
  ApiError,
  DEFAULT_BASE_URL,
  MedialisterClient,
  idOf,
  iri,
  type Page,
  type Query,
  type Row,
} from "./client.ts";
import { parseFormat, render } from "./format.ts";
import { readBytes, readJsonArg, readText, writeBytes } from "./io.ts";

export const VERSION = "0.1.0";

export function getClient(): MedialisterClient {
  const apiKey = process.env.MEDIALISTER_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Missing MEDIALISTER_API_KEY. Create a key in the Medialister dashboard under API keys " +
        "(or ask support@medialister.com). Medialister must also turn the API on for your " +
        "organization; until then every route except `offers search` answers 403.",
    );
  }
  return new MedialisterClient({
    apiKey,
    baseUrl: process.env.MEDIALISTER_API_BASE_URL || DEFAULT_BASE_URL,
  });
}

// ---------------------------------------------------------------------------
// Offer search filters: every query parameter of GET /api/offers except
// `q` (the positional query) and the paging params. Kept in step with the
// spec by tests/routes.test.ts.

type FilterKind = "string" | "int" | "bool";
export interface OfferFilter {
  param: string;
  kind: FilterKind;
  help: string;
}

const OR = " (comma or | for OR)";
export const OFFER_FILTERS: readonly OfferFilter[] = [
  { param: "formatType", kind: "string", help: `format type, e.g. Article, "Press Release"${OR}` },
  { param: "mediaType", kind: "string", help: `media type, e.g. Blog, News${OR}` },
  { param: "mediaCategory", kind: "string", help: `media category, e.g. Technology${OR}` },
  { param: "mediaAudience", kind: "string", help: `media audience${OR}` },
  { param: "location", kind: "string", help: `location, e.g. "United States", Miami${OR}` },
  { param: "language", kind: "string", help: `language code, e.g. en, es${OR}` },
  { param: "mediaBadge", kind: "string", help: `media badge${OR}` },
  { param: "formatBadge", kind: "string", help: `format badge${OR}` },
  { param: "audienceByCountry", kind: "string", help: `leading audience country${OR}` },
  { param: "acceptedTopic", kind: "string", help: `sensitive topic that must be accepted, e.g. Crypto${OR}` },
  { param: "hyperlinksType", kind: "string", help: `do-follow | no-follow | sponsored-hyperlinks${OR}` },
  {
    param: "textCondition",
    kind: "string",
    help: `changes-in-text-are-possible | text-without-changes | ...${OR}`,
  },
  { param: "adLabel", kind: "string", help: `with-adv-mark | without-adv-mark | adv-mark-may-be-added${OR}` },
  { param: "priceMin", kind: "int", help: "minimum price (USD)" },
  { param: "priceMax", kind: "int", help: "maximum price (USD)" },
  { param: "audienceMin", kind: "int", help: "minimum monthly audience" },
  { param: "audienceMax", kind: "int", help: "maximum monthly audience" },
  { param: "ahrefsDrMin", kind: "int", help: "minimum Ahrefs DR" },
  { param: "ahrefsDrMax", kind: "int", help: "maximum Ahrefs DR" },
  { param: "semrushTrafficMin", kind: "int", help: "minimum Semrush organic traffic" },
  { param: "semrushTrafficMax", kind: "int", help: "maximum Semrush organic traffic" },
  { param: "maiMin", kind: "int", help: "minimum Medialister Attention Index" },
  { param: "maiMax", kind: "int", help: "maximum Medialister Attention Index" },
  { param: "ratingMin", kind: "int", help: "minimum rating" },
  { param: "ratingMax", kind: "int", help: "maximum rating" },
  { param: "estimatedViewsMin", kind: "int", help: "minimum estimated views" },
  { param: "estimatedViewsMax", kind: "int", help: "maximum estimated views" },
  { param: "successRateMin", kind: "int", help: "minimum success rate 0-100" },
  { param: "successRateMax", kind: "int", help: "maximum success rate 0-100" },
  { param: "turnAroundTimeMax", kind: "int", help: "maximum turnaround time in days" },
  { param: "hyperlinksAmountMin", kind: "int", help: "minimum number of links allowed" },
  { param: "homePageAnnounce", kind: "bool", help: "only offers with a homepage announcement" },
  { param: "permanentPlacement", kind: "bool", help: "only offers with permanent placement" },
  { param: "pageIndex", kind: "bool", help: "only offers whose page is indexed" },
  { param: "uniqueText", kind: "bool", help: "only offers requiring unique text" },
  { param: "withVideo", kind: "bool", help: "only offers with video support" },
  {
    param: "sortBy",
    kind: "string",
    help: "price | name | turnAroundTime | createdAt | updatedAt | audience | ahrefsDr | semrushOrganicTraffic | ...",
  },
  { param: "sortOrder", kind: "string", help: "asc | desc (default asc)" },
];

export function kebab(param: string): string {
  return param.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** Map parsed `offers search` options to the GET /api/offers query. Exported for tests. */
export function offerQuery(query: string | undefined, o: Record<string, unknown>): Query {
  const q: Query = { q: query || undefined };
  for (const f of OFFER_FILTERS) {
    const v = o[f.param];
    if (v === undefined || v === false) continue;
    q[f.param] = f.kind === "bool" ? "true" : String(v);
  }
  if (o.page !== undefined) q.page = String(o.page);
  if (o.perPage !== undefined) q.perPage = String(o.perPage);
  return q;
}

// ---------------------------------------------------------------------------
// Small helpers

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function int(name: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return (value: string): number => {
    if (!/^-?\d+$/.test(value)) throw new Error(`Invalid ${name} "${value}". Use a whole number.`);
    const n = Number(value);
    if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}.`);
    return n;
  };
}

function get(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Row)[key];
  }
  return cur;
}

/** A related object may come back as an IRI or embedded; show a readable label. */
function label(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== "object") return v;
  const r = v as Row;
  return r.name ?? r.title ?? r.domain ?? r.url ?? r.publicId ?? r.id ?? r["@id"];
}

/** Money fields are decimal strings, or `{ amount, currency }`-style objects. */
function money(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== "object") return v;
  const r = v as Row;
  return r.amount ?? r.value ?? r.total ?? JSON.stringify(r);
}

function stripHtml(v: unknown): unknown {
  return typeof v === "string" ? v.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : v;
}

function requireYes(o: { yes?: boolean }, what: string): void {
  if (!o.yes) throw new Error(`${what} Re-run with --yes to confirm.`);
}

// ---------------------------------------------------------------------------
// Output

type Picker = (row: Row) => Row;

function withFormat(cmd: Command, fallback: "table" | "json"): Command {
  return cmd.option("-f, --format <fmt>", "table | json | jsonl | csv", fallback);
}

function printRows(rows: Row[], format: string, pick?: Picker): void {
  const f = parseFormat(format);
  const shaped = f === "table" || f === "csv" ? rows.map((r) => (pick ? pick(r) : r)) : rows;
  console.log(render(shaped, f));
}

function printOne(value: unknown, format: string): void {
  const f = parseFormat(format);
  if (f === "json") return console.log(JSON.stringify(value, null, 2));
  if (f === "jsonl") return console.log(JSON.stringify(value));
  const r = (value ?? {}) as Row;
  const rows = Object.entries(r)
    .filter(([k]) => !k.startsWith("@"))
    .map(([field, v]) => ({ field, value: v }));
  console.log(render(rows, f));
}

function printPage(page: Page, format: string, pick: Picker, all: boolean): void {
  printRows(page.items, format, pick);
  if (parseFormat(format) === "table" && !all && page.next) {
    const total = page.total !== undefined ? ` of ${page.total}` : "";
    console.error(`(${page.items.length}${total} shown; next page: --page <n>, or --all)`);
  }
}

function withPaging(cmd: Command, perPageHelp = "items per page"): Command {
  return cmd
    .option("--page <n>", "page number (starts at 1)", int("--page", 1))
    .option("--per-page <n>", perPageHelp, int("--per-page", 1, 1000))
    .option("--all", "follow hydra:next through every page")
    .option("--max-pages <n>", "page cap for --all", int("--max-pages", 1), 20);
}

interface PagingOpts {
  page?: number;
  perPage?: number;
  all?: boolean;
  maxPages: number;
}

async function fetchList(
  client: MedialisterClient,
  path: string,
  query: Query,
  o: PagingOpts,
  perPageParam = "itemsPerPage",
): Promise<Page> {
  const q: Query = { ...query };
  if (o.page !== undefined) q.page = String(o.page);
  if (o.perPage !== undefined) q[perPageParam] = String(o.perPage);
  return o.all ? client.all(path, q, o.maxPages) : client.page(path, q);
}

// ---------------------------------------------------------------------------
// Row shapes for table / csv output (json keeps the full objects)

const offerRow: Picker = (r) => ({
  id: r.id,
  media: label(r.mediaProject),
  format: r.formatType,
  price: r.price,
  dr: get(r, "seoMetric.ahrefsDr"),
  semrush: get(r, "seoMetric.semrushOrganicTraffic"),
  audience: get(r, "seoMetric.audience"),
  mai: get(r, "seoMetric.mai"),
  links: [get(r, "options.hyperlinksAmount"), get(r, "options.hyperlinksType")].filter((x) => x !== undefined).join(" "),
  tat: r.turnAroundTime,
});

const orderRow: Picker = (r) => ({
  id: r.id,
  publicId: r.publicId,
  status: r.textStatus ?? r.status,
  media: label(get(r, "mediaFormat.mediaProject")),
  format: get(r, "mediaFormat.formatType"),
  total: money(r.total),
  publishDate: r.publishDate,
  link: r.linkToContent,
  updatedAt: r.updatedAt,
});

const cartItemRow: Picker = (r) => ({
  id: r.id,
  offer: get(r, "product.id") ?? r.product,
  media: label(get(r, "product.mediaProject")),
  format: get(r, "product.formatType"),
  price: r.price,
  currency: get(r, "currency.name") ?? label(r.currency),
  campaign: label(r.campaign),
  excluded: r.excluded,
});

const BALANCE_TYPES: Record<number, string> = { 0: "client", 1: "media" };
const balanceRow: Picker = (r) => ({
  organization: get(r, "organization.name") ?? label(r.organization),
  organizationId: get(r, "organization.id"),
  type: BALANCE_TYPES[r.type as number] ?? r.type,
  available: r.available,
  reserved: r.reserved,
  currency: get(r, "currency.name") ?? label(r.currency),
  overdraftLimit: r.overdraftLimit,
});

const projectRow: Picker = (r) => ({
  id: r.id,
  publicId: r.publicId,
  name: r.name,
  domain: r.domain ?? r.url,
  createdAt: r.createdAt,
});

const campaignRow: Picker = (r) => ({
  id: r.id,
  name: r.name,
  goal: r.goal,
  domain: r.domain,
  budget: r.budget,
  attention: r.notificationsCount,
  createdAt: r.createdAt,
});

const messageRow: Picker = (r) => ({
  id: r.id,
  createdAt: r.createdAt,
  from: r.ownMessage ? "you" : (r.publicSenderName ?? r.senderName),
  read: r.readAt ? "yes" : "no",
  content: stripHtml(r.content),
});

const webhookRow: Picker = (r) => ({
  id: r.id,
  audience: r.audience,
  url: r.url,
  enabled: r.enabled,
  status: r.status,
  lastDeliveredAt: r.lastDeliveredAt,
  lastError: r.lastError,
});

const eventRow: Picker = (r) => ({
  id: r.id,
  type: r.type,
  reason: r.reason,
  orderId: r.orderId,
  status: r.status,
  attempts: r.attempts,
  createdAt: r.createdAt,
  deliveredAt: r.deliveredAt,
});

// ---------------------------------------------------------------------------
// Lookups

/** Orders can be named by uuid, IRI, or public number (`Q26030039`). */
export async function resolveOrderId(client: MedialisterClient, value: string): Promise<string> {
  const v = value.trim();
  if (!/^Q\d+$/i.test(v)) return idOf(v);
  const page = await client.page("/api/orders", { search: v.toUpperCase() });
  const hit = page.items.find((o) => String(o.publicId ?? "").toUpperCase() === v.toUpperCase());
  if (!hit?.id) throw new Error(`No order with public number ${v} is visible to this key.`);
  return String(hit.id);
}

/** The organization that pays: `--organization`, or the only one the key's client balances belong to. */
export async function resolveOrganization(client: MedialisterClient, given?: string): Promise<string> {
  if (given) return idOf(given);
  const page = await client.page("/api/balances");
  const orgs = new Map<string, string>();
  for (const b of page.items) {
    if (b.type !== undefined && b.type !== 0) continue;
    const org = b.organization;
    const id = typeof org === "string" ? idOf(org) : (get(org, "id") as string | undefined);
    if (id) orgs.set(id, String(get(org, "name") ?? id));
  }
  if (orgs.size === 1) return [...orgs.keys()][0]!;
  const list = [...orgs].map(([id, name]) => `${name} (${id})`).join(", ");
  throw new Error(
    orgs.size
      ? `Pass --organization <id>: this key sees several organizations: ${list}.`
      : "Pass --organization <id>: no client balance was found to infer it from (see `medialister balance`).",
  );
}

const CHECKOUT_HINTS: Record<number, string> = {
  402: "the saved card was declined, lacks funds or needs authentication; nothing was charged. Save the card again in the dashboard under Settings > Billing",
  409: "a payment for this cart is still settling; nothing new was booked. Do not pay again: re-run the same command later",
  422: "the balance does not cover the cart, no card or billing details are saved, or the cart cannot be checked out",
};

/**
 * What `external_checkout` will charge the saved card. It does not use the
 * overdraft, so the base is the available-balance shortfall (`remainingBalance`,
 * negative), not `topUpQuote.amount` (which is net of the overdraft). The card
 * also pays the top-up service fee; its rate is taken from `topUpQuote` when the
 * cart has one, so the result is an estimate.
 */
export function externalChargeLine(cart: Row, amount: (v: unknown) => string): string {
  const remaining = Number(money(cart.remainingBalance));
  if (cart.remainingBalance === undefined || cart.remainingBalance === null || Number.isNaN(remaining)) {
    return "card charge unknown: the cart did not report remainingBalance. The card pays any shortfall of the available balance plus the top-up service fee";
  }
  if (remaining >= 0) return "the available balance covers the total; the card will not be charged";
  const shortfall = Math.max(-remaining, 0.5);
  const quote = (cart.topUpQuote ?? undefined) as Row | undefined;
  const quoteAmount = Number(money(quote?.amount));
  const quoteFee = Number(money(quote?.serviceFee));
  if (quoteAmount > 0 && Number.isFinite(quoteFee)) {
    const fee = Math.ceil(shortfall * (quoteFee / quoteAmount) * 100) / 100;
    return (
      `the saved card will be charged about ${amount((shortfall + fee).toFixed(2))} ` +
      `(estimate: balance short by ${shortfall.toFixed(2)} + top-up service fee about ${fee.toFixed(2)}; the overdraft is not used)`
    );
  }
  return (
    `the saved card will be charged at least ${amount(shortfall.toFixed(2))} ` +
    "(the balance shortfall; the overdraft is not used) plus the top-up service fee"
  );
}

async function checkoutPreview(
  client: MedialisterClient,
  cartId: string,
  organization: string,
  external: boolean,
): Promise<string> {
  const cart = await client.get<Row>(`/api/carts/${encodeURIComponent(cartId)}`, { organizationId: organization });
  const items = await client.all(`/api/carts/${encodeURIComponent(cartId)}/cart_items`, {}, 20);
  const currency = String(get(items.items[0], "currency.name") ?? "");
  const amount = (v: unknown) => `${money(v) ?? "?"}${currency ? ` ${currency}` : ""}`;
  printRows(items.items, "table", cartItemRow);
  const lines = [
    `cart ${cartId}  status ${cart.status === 0 ? "open" : String(cart.status)}  organization ${organization}`,
    `subtotal ${amount(cart.subTotal)}  client fee ${amount(cart.clientFee)}  total ${amount(cart.total)}`,
  ];
  if (external) lines.push(externalChargeLine(cart, amount));
  console.log(lines.join("\n"));
  return amount(cart.total);
}

// ---------------------------------------------------------------------------
// Program

const CAMPAIGN_ENUMS = {
  budget: { try: 0, beginner: 1, medium: 2, big: 3, enterprise: 4 },
  mode: { packages: 0, insights: 1, marketplace: 2 },
  publishingPeriod: { week: 0, month: 1, year: 2, quarter: 3, undecided: 4 },
} as const;

function enumValue(name: keyof typeof CAMPAIGN_ENUMS) {
  const map = CAMPAIGN_ENUMS[name] as Record<string, number>;
  return (value: string): number => {
    if (/^\d+$/.test(value) && Object.values(map).includes(Number(value))) return Number(value);
    const hit = map[value.toLowerCase()];
    if (hit === undefined) throw new Error(`Invalid ${name} "${value}". Use one of: ${Object.keys(map).join(", ")}.`);
    return hit;
  };
}

function campaignBody(o: Row, create: boolean): Row {
  const body: Row = {};
  if (o.name !== undefined) body.name = o.name;
  if (o.goal !== undefined) body.goal = o.goal;
  if (o.goalDetails !== undefined) body.goalDetails = o.goalDetails;
  if (o.domain !== undefined) body.domain = o.domain;
  if (o.project !== undefined) body.defaultProject = iri("default_projects", String(o.project));
  if (o.mode !== undefined) body.mode = o.mode;
  if (o.budget !== undefined) body.budget = o.budget;
  if (o.publishingPeriod !== undefined) body.publishingPeriod = o.publishingPeriod;
  if (o.region !== undefined) body.regions = o.region;
  if (!create && !Object.keys(body).length) throw new Error("Nothing to update: pass at least one option.");
  return body;
}

function campaignOptions(cmd: Command): Command {
  return cmd
    .option("--goal-details <text>", "refinement of the goal, e.g. seo-in-new-articles")
    .option("--domain <site>", "website the campaign promotes")
    .option("--project <id>", "project (uuid or /api/default_projects/<id>)")
    .option("--mode <mode>", "packages | insights | marketplace", enumValue("mode"))
    .option("--budget <size>", "try | beginner | medium | big | enterprise", enumValue("budget"))
    .option(
      "--publishing-period <p>",
      "week | month | quarter | year | undecided",
      enumValue("publishingPeriod"),
    )
    .option("--region <providerId>", "target location providerId, repeatable", collect);
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

/**
 * Build a fresh, fully-configured `medialister` Commander program. No side
 * effects on import; the caller decides when to `.parseAsync()`.
 */
export function buildProgram(): Command {
  const program = new Command();
  program
    .name("medialister")
    .description(
      "Medialister client API: search media offers, buy placements, send articles and follow orders to publication",
    )
    .version(VERSION);

  // ----- offers -------------------------------------------------------------
  const offers = program.command("offers").description("Search the marketplace offers (20 searches a minute)");

  const search = offers
    .command("search [query]")
    .description("Search offers: free text, a domain, or a comma/newline-separated list of domains");
  for (const f of OFFER_FILTERS) {
    const flag = `--${kebab(f.param)}`;
    if (f.kind === "bool") search.option(flag, f.help);
    else if (f.kind === "int") search.option(`${flag} <n>`, f.help, int(flag));
    else search.option(`${flag} <value>`, f.help);
  }
  withFormat(withPaging(search, "results per page (default 10, max 100)"), "table").action(
    async (query: string | undefined, o: any) => {
      if (o.perPage !== undefined && o.perPage > 100) throw new Error("--per-page is at most 100 for offers.");
      const q = offerQuery(query, { ...o, page: undefined, perPage: undefined });
      const page = await fetchList(getClient(), "/api/offers", q, o, "perPage");
      printPage(page, o.format, offerRow, !!o.all);
    },
  );

  withFormat(offers.command("get <offer>").description("One offer (uuid or /api/formats/<id>)"), "json").action(
    async (offer: string, o: any) => {
      printOne(await getClient().get(`/api/offers/${encodeURIComponent(idOf(offer))}`), o.format);
    },
  );

  // ----- keyword insights ---------------------------------------------------
  withFormat(
    program
      .command("keyword-insights <domain>")
      .description("Striking-distance keywords of any domain, with the offers whose media cover them"),
    "table",
  ).action(async (domain: string, o: any) => {
    const res = await getClient().get<Row>("/api/keyword_insights", { domain });
    if (res.built === false) console.error("Keywords for this domain are still being collected; try again later.");
    if (parseFormat(o.format) === "json") return printOne(res, "json");
    const rows = ((res.keywords ?? []) as Row[]).map((k) => {
      const best = ((k.matches ?? []) as Row[])[0];
      return {
        query: k.query,
        impressions: k.impressions,
        position: k.avgPosition,
        difficulty: k.keywordDifficulty,
        refDomains: k.targetReferringDomains,
        matches: ((k.matches ?? []) as Row[]).length,
        bestMatch: best ? (label(best.offer) ?? label(best.mediaProject) ?? label(best)) : undefined,
      };
    });
    printRows(rows, o.format);
  });

  // ----- balance --------------------------------------------------------------
  withFormat(
    withPaging(program.command("balance").description("Your organizations' balances (available and reserved)")),
    "table",
  ).action(async (o: any) => {
    printPage(await fetchList(getClient(), "/api/balances", {}, o), o.format, balanceRow, !!o.all);
  });

  // ----- projects -------------------------------------------------------------
  const projects = program.command("projects").description("Projects of your current organization");
  withFormat(withPaging(projects.command("list").option("--search <text>", "filter by name")), "table").action(
    async (o: any) => {
      const page = await fetchList(getClient(), "/api/default_projects", { search: o.search }, o);
      printPage(page, o.format, projectRow, !!o.all);
    },
  );
  withFormat(projects.command("get <project>"), "json").action(async (id: string, o: any) => {
    printOne(await getClient().get(`/api/default_projects/${encodeURIComponent(idOf(id))}`), o.format);
  });
  withFormat(projects.command("create <name>").description("Create a project"), "json").action(
    async (name: string, o: any) => {
      printOne(await getClient().request("POST", "/api/default_projects", { body: { name } }), o.format);
    },
  );
  withFormat(
    projects
      .command("update <project>")
      .option("--name <name>", "new name")
      .option("--domain <site>", "new website (empty string clears it)"),
    "json",
  ).action(async (id: string, o: any) => {
    const body: Row = {};
    if (o.name !== undefined) body.name = o.name;
    if (o.domain !== undefined) body.domain = o.domain;
    if (!Object.keys(body).length) throw new Error("Nothing to update: pass --name and/or --domain.");
    printOne(
      await getClient().request("PATCH", `/api/default_projects/${encodeURIComponent(idOf(id))}`, { body }),
      o.format,
    );
  });
  projects
    .command("delete <project>")
    .description("Delete a project (needs --yes)")
    .option("-y, --yes", "confirm")
    .action(async (id: string, o: any) => {
      requireYes(o, `Deleting project ${id} cannot be undone.`);
      await getClient().request("DELETE", `/api/default_projects/${encodeURIComponent(idOf(id))}`);
      console.log(`Deleted project ${idOf(id)}.`);
    });

  // ----- campaigns ------------------------------------------------------------
  const campaigns = program.command("campaigns").description("Campaigns inside projects");
  withFormat(
    withPaging(campaigns.command("list").option("--project <id>", "only this project (uuid or IRI)")),
    "table",
  ).action(async (o: any) => {
    const q: Query = { defaultProject: o.project ? iri("default_projects", o.project) : undefined };
    printPage(await fetchList(getClient(), "/api/campaigns", q, o), o.format, campaignRow, !!o.all);
  });
  withFormat(campaigns.command("get <campaign>"), "json").action(async (id: string, o: any) => {
    printOne(await getClient().get(`/api/campaigns/${encodeURIComponent(idOf(id))}`), o.format);
  });
  withFormat(
    campaignOptions(
      campaigns
        .command("create")
        .description("Create a campaign")
        .requiredOption("--name <name>", "campaign name, unique within its project")
        .requiredOption("--goal <goal>", "main goal of the campaign"),
    ),
    "json",
  ).action(async (o: any) => {
    printOne(await getClient().request("POST", "/api/campaigns", { body: campaignBody(o, true) }), o.format);
  });
  withFormat(
    campaignOptions(
      campaigns.command("update <campaign>").option("--name <name>", "new name").option("--goal <goal>", "new goal"),
    ),
    "json",
  ).action(async (id: string, o: any) => {
    const body = campaignBody(o, false);
    printOne(await getClient().request("PATCH", `/api/campaigns/${encodeURIComponent(idOf(id))}`, { body }), o.format);
  });
  campaigns
    .command("delete <campaign>")
    .description("Delete a campaign (needs --yes)")
    .option("-y, --yes", "confirm")
    .action(async (id: string, o: any) => {
      requireYes(o, `Deleting campaign ${id} cannot be undone.`);
      await getClient().request("DELETE", `/api/campaigns/${encodeURIComponent(idOf(id))}`);
      console.log(`Deleted campaign ${idOf(id)}.`);
    });

  // ----- cart -------------------------------------------------------------
  const cart = program.command("cart").description("API carts: add offers, then check out (each item becomes an order)");
  withFormat(cart.command("create").description("Create a new empty cart and print its id"), "json").action(
    async (o: any) => {
      printOne(await getClient().request("POST", "/api/carts"), o.format);
    },
  );
  withFormat(
    cart
      .command("get <cart>")
      .description("Read a cart with its totals")
      .option("--organization <id>", "paying organization: fills remainingBalance and topUpQuote"),
    "json",
  ).action(async (id: string, o: any) => {
    const q = { organizationId: o.organization ? idOf(o.organization) : undefined };
    printOne(await getClient().get(`/api/carts/${encodeURIComponent(idOf(id))}`, q), o.format);
  });
  withFormat(withPaging(cart.command("items <cart>").description("List the items of a cart")), "table").action(
    async (id: string, o: any) => {
      const page = await fetchList(getClient(), `/api/carts/${encodeURIComponent(idOf(id))}/cart_items`, {}, o);
      printPage(page, o.format, cartItemRow, !!o.all);
    },
  );
  withFormat(
    cart
      .command("add <cart> <offer>")
      .description("Add an offer (uuid or /api/formats/<id>) to a cart")
      .option("--qty <n>", "how many items, 1-50 (each becomes an order)", int("--qty", 1, 50), 1)
      .requiredOption("--campaign <id>", "campaign the items are booked for (required by the API)"),
    "json",
  ).action(async (id: string, offer: string, o: any) => {
    const body: Row = { product: iri("formats", offer), qty: o.qty, campaign: iri("campaigns", o.campaign) };
    printOne(
      await getClient().request("POST", `/api/carts/${encodeURIComponent(idOf(id))}/cart_items`, { body }),
      o.format,
    );
  });
  withFormat(
    cart
      .command("add-batch <cart> <offers...>")
      .description("Add several offers at once (all or nothing)")
      .requiredOption("--campaign <id>", "campaign the items are booked for (required by the API)"),
    "json",
  ).action(async (id: string, offerIds: string[], o: any) => {
    const body: Row = {
      cartItems: offerIds.map((x) => ({ product: iri("formats", x) })),
      campaign: iri("campaigns", o.campaign),
    };
    printOne(
      await getClient().request("POST", `/api/carts/${encodeURIComponent(idOf(id))}/cart_items/batch_create`, {
        body,
      }),
      o.format,
    );
  });
  withFormat(
    cart
      .command("set-quantity <cart> <offer> <qty>")
      .description("Set how many items of an offer the cart holds (0 removes it)"),
    "json",
  ).action(async (id: string, offer: string, qty: string, o: any) => {
    const body = { product: iri("formats", offer), qty: int("qty", 0, 50)(qty) };
    printOne(
      await getClient().request("POST", `/api/carts/${encodeURIComponent(idOf(id))}/change-product-quantity`, {
        body,
      }),
      o.format,
    );
  });
  withFormat(
    cart
      .command("update-item <item>")
      .description("Change a cart item's campaign, or leave it out of / put it back into the checkout")
      .option("--campaign <id>", "book the item for this campaign")
      .option("--exclude", "leave the item out of the checkout")
      .option("--include", "put an excluded item back"),
    "json",
  ).action(async (item: string, o: any) => {
    const body = cartItemChange(o);
    if (!Object.keys(body).length) throw new Error("Nothing to update: pass --campaign, --exclude or --include.");
    printOne(await getClient().request("PATCH", `/api/cart_items/${encodeURIComponent(idOf(item))}`, { body }), o.format);
  });
  withFormat(
    cart
      .command("update-items <items...>")
      .description("Apply the same change to several cart items at once (all or nothing)")
      .option("--campaign <id>", "book the items for this campaign")
      .option("--exclude", "leave the items out of the checkout")
      .option("--include", "put the items back (the default when neither is given)"),
    "json",
  ).action(async (items: string[], o: any) => {
    const change = cartItemChange(o);
    const cartItems = items.map((x) => ({ cartItem: iri("cart_items", x), excluded: false, ...change }));
    printOne(await getClient().request("PATCH", "/api/cart_items/batch", { body: { cartItems } }), o.format);
  });
  cart
    .command("remove-item <item>")
    .description("Remove an item from its cart (needs --yes)")
    .option("-y, --yes", "confirm")
    .action(async (item: string, o: any) => {
      requireYes(o, `Removing cart item ${item}.`);
      await getClient().request("DELETE", `/api/cart_items/${encodeURIComponent(idOf(item))}`);
      console.log(`Removed cart item ${idOf(item)}.`);
    });
  withFormat(
    cart
      .command("checkout <cart>")
      .description("Book the cart's orders, paid from the organization's balance only. Without --yes: preview only")
      .option("--organization <id>", "paying organization (default: the only one your key has)")
      .option("-y, --yes", "really pay"),
    "json",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const cartId = idOf(id);
    const org = await resolveOrganization(client, o.organization);
    if (!o.yes) {
      const total = await checkoutPreview(client, cartId, org, false);
      throw new Error(`Nothing was bought. Re-run with --yes to pay ${total}.`);
    }
    const res = await client.request("POST", `/api/carts/${encodeURIComponent(cartId)}/checkout`, {
      body: { organization: iri("organizations", org) },
      hints: {
        ...CHECKOUT_HINTS,
        422: "insufficient funds or the cart cannot be checked out: top up, or use `cart external-checkout` to charge the saved card",
      },
    });
    printOne(res, o.format);
  });
  withFormat(
    cart
      .command("external-checkout <cart>")
      .description(
        "Book the orders of an API cart for one of your end clients; the saved card pays what the balance lacks. Without --yes: preview only",
      )
      .requiredOption("--customer <externalCustomerId>", "your end client the orders are placed for")
      .option("--organization <id>", "paying organization (default: the only one your key has)")
      .option("-y, --yes", "really pay"),
    "json",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const cartId = idOf(id);
    const org = await resolveOrganization(client, o.organization);
    if (!o.yes) {
      const total = await checkoutPreview(client, cartId, org, true);
      throw new Error(`Nothing was bought. Re-run with --yes to pay ${total}.`);
    }
    const res = await client.request("POST", `/api/carts/${encodeURIComponent(cartId)}/external_checkout`, {
      body: { externalCustomerId: o.customer, organization: iri("organizations", org) },
      hints: CHECKOUT_HINTS,
    });
    printOne(res, o.format);
  });

  // ----- orders -----------------------------------------------------------
  const orders = program
    .command("orders")
    .description("Your orders. An order is named by uuid, IRI or public number (Q26030039)");
  withFormat(
    withPaging(
      orders
        .command("list")
        .option("--search <text>", "full-text: media, website, article title/text, published link, public number")
        .option("--tag <tag>", 'only orders with this tag, repeatable (any of), e.g. "Seen By Media"', collect),
      "items per page (max 1000)",
    ),
    "table",
  ).action(async (o: any) => {
    const q: Query = { search: o.search };
    if (o.tag?.length === 1) q.tags = o.tag[0];
    else if (o.tag?.length > 1) q["tags[]"] = o.tag;
    printPage(await fetchList(getClient(), "/api/orders", q, o), o.format, orderRow, !!o.all);
  });
  withFormat(orders.command("get <order>"), "json").action(async (id: string, o: any) => {
    const client = getClient();
    printOne(await client.get(`/api/orders/${encodeURIComponent(await resolveOrderId(client, id))}`), o.format);
  });
  withFormat(
    orders
      .command("update-content <order>")
      .description("Send the article: title and HTML body exactly as it should be published")
      .requiredOption("--title <title>", "article title")
      .option("--body <html>", "article body as HTML")
      .option("--body-file <path>", "read the HTML body from a file"),
    "json",
  ).action(async (id: string, o: any) => {
    if (!o.body === !o.bodyFile) throw new Error("Pass exactly one of --body or --body-file.");
    const body = o.bodyFile ? await readText(o.bodyFile) : String(o.body);
    const client = getClient();
    const orderId = await resolveOrderId(client, id);
    const res = await client.request("PATCH", `/api/orders/${encodeURIComponent(orderId)}/update-content`, {
      body: { contentRevision: { title: o.title, body } },
    });
    printOne(res, o.format);
  });

  const simpleOrderAction = (
    name: string,
    path: string,
    description: string,
    gate?: (id: string) => string,
  ) => {
    const cmd = orders.command(`${name} <order>`).description(description);
    if (gate) cmd.option("-y, --yes", "confirm");
    withFormat(cmd, "json").action(async (id: string, o: any) => {
      if (gate) requireYes(o, gate(id));
      const client = getClient();
      const orderId = await resolveOrderId(client, id);
      printOne(await client.request("PATCH", `/api/orders/${encodeURIComponent(orderId)}/${path}`, { body: {} }), o.format);
    });
    return cmd;
  };
  simpleOrderAction("send-to-review", "send-to-review", "Send the order (with its content) to the publisher");
  simpleOrderAction(
    "accept-conditions",
    "accept-conditions",
    "Accept the publisher's changed price/options (needs --yes; a higher price is reserved on your balance)",
    (id) => `Accepting new conditions on ${id} may reserve more money on your balance.`,
  );
  simpleOrderAction(
    "approve-link",
    "approve-link-placement",
    "Approve the published article: the reserved amount is charged and the publisher paid (needs --yes)",
    (id) => `Approving ${id} pays the publisher and cannot be undone.`,
  );
  withFormat(
    orders
      .command("reject-link <order>")
      .description("Ask the publisher to change the placed article")
      .option("--message <text>", "post what to change in the order chat first"),
    "json",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const orderId = await resolveOrderId(client, id);
    if (o.message) {
      await client.request("POST", "/api/chat_messages", {
        body: { order: iri("orders", orderId), content: o.message },
      });
    }
    printOne(
      await client.request("PATCH", `/api/orders/${encodeURIComponent(orderId)}/reject-link-placement`, { body: {} }),
      o.format,
    );
  });
  withFormat(
    orders
      .command("cancel <order>")
      .description("Cancel an order while it is Booked or changes are requested from you (needs --yes)")
      .option("--reason <text>", "posted to the order chat before cancelling")
      .option("-y, --yes", "confirm"),
    "json",
  ).action(async (id: string, o: any) => {
    requireYes(o, `Cancelling order ${id} cannot be undone.`);
    const client = getClient();
    const orderId = await resolveOrderId(client, id);
    const body: Row = o.reason ? { declineReason: o.reason } : {};
    printOne(await client.request("POST", `/api/orders/${encodeURIComponent(orderId)}/cancel`, { body }), o.format);
  });
  withFormat(
    orders
      .command("cancellation-request <order>")
      .description("Ask the publisher to cancel an order it is reviewing"),
    "json",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const orderId = await resolveOrderId(client, id);
    printOne(await client.request("POST", `/api/orders/${encodeURIComponent(orderId)}/cancellation-request`), o.format);
  });

  // ----- chat -------------------------------------------------------------
  const chat = program.command("chat").description("The conversation of an order with its publisher");
  withFormat(
    withPaging(
      chat
        .command("list <order>")
        .description("Messages of an order")
        .option("--external-customer <id>", "the conversation as this end client sees it"),
    ),
    "table",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const orderId = encodeURIComponent(await resolveOrderId(client, id));
    const page = o.externalCustomer
      ? await fetchList(client, `/api/orders/${orderId}/external_messages`, { externalCustomerId: o.externalCustomer }, o)
      : await fetchList(client, `/api/orders/${orderId}/messages`, {}, o);
    printPage(page, o.format, messageRow, !!o.all);
  });
  withFormat(
    chat
      .command("send <order> [text]")
      .description("Write in an order's conversation (basic HTML is kept)")
      .option("--file <path>", "read the message from a file")
      .option("--external-customer <id>", "write for this end client"),
    "json",
  ).action(async (id: string, text: string | undefined, o: any) => {
    if (!text === !o.file) throw new Error("Pass the message text or --file, not both.");
    const content = o.file ? await readText(o.file) : String(text);
    const client = getClient();
    const order = iri("orders", await resolveOrderId(client, id));
    const res = o.externalCustomer
      ? await client.request("POST", "/api/external_chat_messages", {
          body: { order, externalCustomerId: o.externalCustomer, content },
        })
      : await client.request("POST", "/api/chat_messages", { body: { order, content } });
    printOne(res, o.format);
  });
  withFormat(
    chat
      .command("read-all <order>")
      .description("Mark an order's messages as read (up to 100 per call)")
      .option("--external-customer <id>", "mark them read for this end client"),
    "json",
  ).action(async (id: string, o: any) => {
    const client = getClient();
    const order = iri("orders", await resolveOrderId(client, id));
    const res = o.externalCustomer
      ? await client.request("PATCH", "/api/external_chat_messages/read-all", {
          body: { order, externalCustomerId: o.externalCustomer },
        })
      : await client.request("PATCH", "/api/chat_messages/read-all", { body: { order } });
    printOne(res, o.format);
  });
  withFormat(chat.command("read <message>").description("Mark one message as read"), "json").action(
    async (id: string, o: any) => {
      printOne(
        await getClient().request("PATCH", `/api/chat_messages/${encodeURIComponent(idOf(id))}/read`, { body: {} }),
        o.format,
      );
    },
  );

  // ----- media ------------------------------------------------------------
  const media = program.command("media").description("Images for order content");
  withFormat(
    media
      .command("upload <file>")
      .description("Upload an image; use the printed url as <img src> in the article body")
      .option("--order <order>", "order the image belongs to"),
    "json",
  ).action(async (path: string, o: any) => {
    const client = getClient();
    const bytes = await readBytes(path);
    const name = path.split(/[\\/]/).pop() || "image";
    const type = MIME[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
    const form = new FormData();
    form.append("file", new Blob([bytes as BlobPart], { type }), name);
    if (o.order) form.append("order", await resolveOrderId(client, o.order));
    const res = await client.request<Row>("POST", "/api/media_objects", { form });
    const id = res?.id ?? (typeof res?.["@id"] === "string" ? idOf(res["@id"] as string) : undefined);
    printOne(id ? { ...res, url: `${client.baseUrl}/api/media_objects/${id}` } : res, o.format);
  });
  media
    .command("download <media>")
    .description("Download an image of an order's content")
    .requiredOption("-o, --output <path>", "where to write the file")
    .action(async (id: string, o: any) => {
      const res = await getClient().request<Response>("GET", `/api/media_objects/${encodeURIComponent(idOf(id))}`, {
        raw: true,
      });
      const bytes = new Uint8Array(await res.arrayBuffer());
      await writeBytes(o.output, bytes);
      console.log(`Wrote ${bytes.byteLength} bytes to ${o.output}.`);
    });

  // ----- webhooks ---------------------------------------------------------
  const webhooks = program
    .command("webhooks")
    .description("Callback URLs Medialister calls when an order needs you");
  withFormat(webhooks.command("list"), "table").action(async (o: any) => {
    printPage(await getClient().page("/api/webhook_endpoints"), o.format, webhookRow, true);
  });
  withFormat(webhooks.command("get <endpoint>"), "json").action(async (id: string, o: any) => {
    printOne(await getClient().get(`/api/webhook_endpoints/${encodeURIComponent(idOf(id))}`), o.format);
  });
  withFormat(
    webhooks
      .command("create <url>")
      .description("Register an https callback URL (it must answer the signed ping). Prints the secret once")
      .option("--audience <side>", "client (orders you placed) | publisher (orders of your media)", "client")
      .option("--disabled", "register it paused"),
    "json",
  ).action(async (url: string, o: any) => {
    const body: Row = { url, audience: o.audience };
    if (o.disabled) body.enabled = false;
    const res = await getClient().request("POST", "/api/webhook_endpoints", { body });
    console.error("Store the signing secret now: Medialister never shows it again.");
    printOne(res, o.format);
  });
  withFormat(
    webhooks
      .command("update <endpoint>")
      .option("--url <url>", "new callback URL")
      .option("--audience <side>", "client | publisher")
      .option("--enable", "resume deliveries")
      .option("--disable", "pause deliveries"),
    "json",
  ).action(async (id: string, o: any) => {
    if (o.enable && o.disable) throw new Error("Pass --enable or --disable, not both.");
    const body: Row = {};
    if (o.url) body.url = o.url;
    if (o.audience) body.audience = o.audience;
    if (o.enable) body.enabled = true;
    if (o.disable) body.enabled = false;
    if (!Object.keys(body).length) throw new Error("Nothing to update: pass --url, --audience, --enable or --disable.");
    printOne(
      await getClient().request("PATCH", `/api/webhook_endpoints/${encodeURIComponent(idOf(id))}`, { body }),
      o.format,
    );
  });
  withFormat(webhooks.command("ping <endpoint>").description("Send a test event"), "json").action(
    async (id: string, o: any) => {
      printOne(
        await getClient().request("POST", `/api/webhook_endpoints/${encodeURIComponent(idOf(id))}/ping`),
        o.format,
      );
    },
  );
  withFormat(
    webhooks
      .command("rotate-secret <endpoint>")
      .description("Replace the signing secret; the old one stops working (needs --yes)")
      .option("-y, --yes", "confirm"),
    "json",
  ).action(async (id: string, o: any) => {
    requireYes(o, `Rotating the secret of ${id} breaks receivers that still use the old one.`);
    const res = await getClient().request(
      "POST",
      `/api/webhook_endpoints/${encodeURIComponent(idOf(id))}/rotate-secret`,
    );
    console.error("Store the new signing secret now: Medialister never shows it again.");
    printOne(res, o.format);
  });
  withFormat(webhooks.command("events <endpoint>").description("What was sent to an endpoint"), "table").action(
    async (id: string, o: any) => {
      const page = await getClient().page(`/api/webhook_endpoints/${encodeURIComponent(idOf(id))}/events`);
      printPage(page, o.format, eventRow, true);
    },
  );

  // ----- raw ----------------------------------------------------------------
  program
    .command("api <method> <path>")
    .description("Call any route directly, e.g. `api GET /api/orders --query search=acme`. Non-GET needs --yes")
    .option("-d, --data <json>", "JSON body, or @file.json")
    .option("-q, --query <key=value>", "query parameter, repeatable", collect)
    .option("-y, --yes", "confirm a non-GET call")
    .action(async (method: string, path: string, o: any) => {
      const m = method.toUpperCase();
      if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(m)) throw new Error(`Unsupported method ${method}.`);
      if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) {
        throw new Error(`Pass a path such as /api/orders, not a full URL: ${path}`);
      }
      if (m !== "GET") requireYes(o, `${m} ${path} may change data or spend money.`);
      const query: Query = {};
      for (const kv of o.query ?? []) {
        const eq = kv.indexOf("=");
        if (eq < 1) throw new Error(`Invalid --query "${kv}". Use key=value.`);
        const k = kv.slice(0, eq);
        const v = kv.slice(eq + 1);
        const prev = query[k];
        query[k] = prev === undefined ? v : [...(Array.isArray(prev) ? prev : [String(prev)]), v];
      }
      const full = path.startsWith("/") ? path : `/api/${path}`;
      const body = o.data !== undefined ? await readJsonArg(o.data) : m === "PATCH" ? {} : undefined;
      const res = await getClient().request(m, full, { query, body });
      console.log(JSON.stringify(res, null, 2));
    });

  program.addHelpText(
    "after",
    `
Find and buy:
  medialister offers search fintech --location "United States" --ahrefs-dr-min 50 --price-max 300
  medialister offers search --format-type Article --hyperlinks-type do-follow --sort-by ahrefsDr --sort-order desc
  medialister balance
  medialister cart create                                  prints the new cart id
  medialister cart add <cart> <offer> --campaign <campaign>
  medialister cart checkout <cart>                         preview: items, fees, total
  medialister cart checkout <cart> --yes                   pays from the balance

Deliver and follow:
  medialister orders list --search acme
  medialister orders update-content Q26030039 --title "..." --body-file article.html
  medialister orders send-to-review Q26030039
  medialister chat list Q26030039
  medialister orders approve-link Q26030039 --yes

Needs --yes: cart checkout, cart external-checkout, cart remove-item, orders approve-link,
orders accept-conditions, orders cancel, projects delete, campaigns delete,
webhooks rotate-secret, api with any method but GET.
`,
  );

  return program;
}

function cartItemChange(o: { campaign?: string; exclude?: boolean; include?: boolean }): Row {
  if (o.exclude && o.include) throw new Error("Pass --exclude or --include, not both.");
  const body: Row = {};
  if (o.campaign) body.campaign = iri("campaigns", o.campaign);
  if (o.exclude) body.excluded = true;
  if (o.include) body.excluded = false;
  return body;
}

export { ApiError };
