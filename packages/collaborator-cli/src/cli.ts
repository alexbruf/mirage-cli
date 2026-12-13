/**
 * collaborator CLI as a commander.js program over Collaborator.pro API v2.
 * `buildProgram()` has no side effects on import and never calls
 * `process.exit`: errors are thrown so in-process runners (Mirage) surface
 * them. Every call is a plain `fetch`, so the program is workerd-safe.
 */
import { Argument, Command, Option } from "commander";
import {
  CollaboratorClient,
  DEFAULT_BASE_URL,
  formatMoney,
  KEY_URL,
  type Method,
  type Page,
  type Query,
  type Row,
} from "./client.ts";
import { CREATOR_FILTERS, CREATOR_SORTS, collect, creatorQuery, flagName } from "./filters.ts";
import { readJsonArg, readTextFile } from "./files.ts";
import { parseFormat, render } from "./format.ts";

export const VERSION = "0.1.0";

/** Every API route and the command that calls it. A test keeps this in step with the spec. */
export const ROUTES: ReadonlyArray<{ method: Method; path: string; command: string }> = [
  { method: "GET", path: "/me/capabilities", command: "whoami" },
  { method: "GET", path: "/project/list", command: "projects" },
  { method: "GET", path: "/article/list", command: "articles list" },
  { method: "POST", path: "/article/create", command: "articles create" },
  { method: "GET", path: "/creator/list", command: "creators search" },
  { method: "GET", path: "/cart/list", command: "cart list" },
  { method: "POST", path: "/cart/add", command: "cart add" },
  { method: "PUT", path: "/cart/update", command: "cart update" },
  { method: "DELETE", path: "/cart/remove", command: "cart remove" },
  { method: "POST", path: "/cart/complete", command: "cart complete" },
  { method: "GET", path: "/deal/list", command: "deals list" },
  { method: "GET", path: "/deal/list-owner", command: "deals list-owner" },
  { method: "POST", path: "/deal/action", command: "deals action" },
  { method: "POST", path: "/deal/action-owner", command: "deals action-owner" },
  { method: "GET", path: "/dictionary/countries", command: "dict countries" },
  { method: "GET", path: "/dictionary/regions", command: "dict regions" },
  { method: "GET", path: "/dictionary/cities", command: "dict cities" },
  { method: "GET", path: "/dictionary/languages", command: "dict languages" },
  { method: "GET", path: "/dictionary/categories", command: "dict categories" },
  { method: "GET", path: "/dictionary/contr-categories", command: "dict sensitive-topics" },
  { method: "GET", path: "/dictionary/deal-reject-reasons", command: "dict reject-reasons" },
  { method: "GET", path: "/dictionary/deal-cancel-reasons", command: "dict cancel-reasons" },
];

const LANGUAGES = ["en", "ua", "pl", "ru", "es", "fr", "de"];
const PER_PAGE = ["20", "40", "60", "100"];
const ARTICLE_STATUSES = ["draft", "moderation", "ready", "in_work", "posted", "disapproved"];
const WRITING_TYPES = ["none", "owner", "copywriter", "pro_copywriter"];
const CUSTOMER_ACTIONS = ["approve", "reject", "cancel"];
const OWNER_ACTIONS = ["accept", "reject", "submit"];
const OWNER_REJECT_REASONS = [
  "topic_not_suitable",
  "language_not_match",
  "redactor_decline",
  "temporarily_dont_accept_tasks",
  "complicated_topic_accept_yours",
  "client_not_respond",
  "other",
];
const DEAL_SORTS = ["created_at", "-created_at", "price", "-price", "last_event_at", "-last_event_at"];

export function getClient(): CollaboratorClient {
  const apiKey = process.env.COLLABORATOR_API_KEY;
  if (!apiKey) {
    throw new Error(
      `Missing COLLABORATOR_API_KEY. Copy your key from ${KEY_URL} and set it in the environment. ` +
        "Write requests (POST, PUT, DELETE) also need a confirmed email on the account, or they answer 403.",
    );
  }
  return new CollaboratorClient(apiKey, { baseUrl: process.env.COLLABORATOR_API_BASE_URL || DEFAULT_BASE_URL });
}

// ---------- output ----------

type Opts = Record<string, any>;

function globals(cmd: Command): Opts {
  return cmd.optsWithGlobals();
}

function withFormat(cmd: Command, fallback: "table" | "json"): Command {
  return cmd.option("-f, --format <fmt>", "table | json | jsonl | csv", fallback);
}

function withPaging(cmd: Command): Command {
  return cmd
    .addOption(new Option("--page <n>", "page number, from 1"))
    .addOption(new Option("--per-page <n>", "items per page").choices(PER_PAGE))
    .option("--all", "follow every page (per page 100 unless --per-page)")
    .option("--max-pages <n>", "page cap for --all", (v: string) => intArg(v, "--max-pages"), 20);
}

function pageQuery(o: Opts): Query {
  return {
    page: o.page !== undefined ? intArg(String(o.page), "--page") : undefined,
    per_page: o.perPage ?? (o.all ? 100 : undefined),
    language: o.language,
  };
}

/** Table and csv get the slim columns; json/jsonl keep full objects. */
function printRows(items: Row[], o: Opts, slim: (r: Row) => Row): void {
  const format = parseFormat(o.format);
  const rows = format === "table" || format === "csv" ? items.map(slim) : items;
  console.log(render(rows, format));
}

function printPage(page: Page & { truncated?: boolean }, o: Opts, slim: (r: Row) => Row): void {
  printRows(page.items ?? [], o, slim);
  const p = page.pagination;
  if (p && parseFormat(o.format) === "table") {
    const shown = page.items?.length ?? 0;
    const more = page.truncated ? ` (stopped at --max-pages ${o.maxPages}; more pages remain)` : "";
    console.error(`${shown} of ${p.total_count} · page ${p.page}/${p.page_count}${more}`);
  }
}

function printObject(value: unknown, o: Opts): void {
  const format = parseFormat(o.format);
  if (format === "json") return console.log(JSON.stringify(value, null, 2));
  if (format === "jsonl") return console.log(JSON.stringify(value));
  const rows = Object.entries((value ?? {}) as Row).map(([key, v]) => ({ key, value: v }));
  console.log(render(rows, format));
}

const money = formatMoney;
const names = (v: unknown): string =>
  Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? (x as Row).name : x)).join(", ") : "";

function articlePrice(r: Row): Row {
  const prices = Array.isArray(r.prices) ? (r.prices as Row[]) : [];
  return prices.find((p) => p.format_id === 1) ?? prices[0] ?? {};
}

const slimCreator = (r: Row): Row => {
  const p = articlePrice(r);
  return {
    id: r.id,
    url: r.url,
    dr: r.dr,
    traffic: r.traffic,
    organic_traffic: r.organic_traffic,
    price: money(p.price_total),
    link_type: p.link_type,
    links: p.number_of_links,
    speed_days: r.placement_speed,
    country: names(r.country),
    languages: names(r.site_languages),
  };
};

const slimCartItem = (r: Row): Row => {
  const pd = (r.price_details ?? {}) as Row;
  return {
    cart_item_id: r.cart_item_id,
    creator_id: r.creator_id,
    domain: r.domain,
    valid: r.is_valid,
    writing_type: r.writing_type,
    project_id: r.project_id,
    folder_id: r.folder_id,
    price: money(pd.total_item_price),
  };
};

const slimDeal = (r: Row): Row => ({
  id: r.id,
  status: r.status_code,
  site: (r.creator as Row | null)?.url ?? (r.creator as Row | null)?.name,
  project: (r.project as Row | null)?.name,
  price: money(r.price),
  created_at: r.created_at,
  published: r.url_of_published_article,
  can_cancel: r.can_cancel,
});

const slimOwnerDeal = (r: Row): Row => ({
  id: r.id,
  status: r.status_code,
  site: r.site,
  customer: r.customer_name,
  price: money(r.price),
  publication_url: r.publication_url,
  found: r.found,
  index_google: r.index_google,
  created_at: r.created_at,
});

const slimArticle = (r: Row): Row => ({
  id: r.id,
  project_id: r.project_id,
  title: r.title,
  status: r.status,
  uniqueness: r.uniqueness_percent,
  url_slug: r.url_slug,
  created_at: r.created_at,
});

const slimProject = (r: Row): Row => ({
  id: r.id,
  name: r.name,
  active: r.is_active,
  folders: Array.isArray(r.folders)
    ? (r.folders as Row[]).map((f) => `${f.id}:${f.name}`).join(", ")
    : "",
});

const asIs = (r: Row): Row => r;

// ---------- helpers ----------

function intArg(value: string, name: string): number {
  const v = String(value).trim();
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new Error(`${name} must be a whole number of 1 or more, got "${value}".`);
  return Number(v);
}

function needYes(o: Opts, message: string): void {
  if (!o.yes) throw new Error(`${message} Re-run with --yes to go ahead.`);
}

/** `--html <text>` or `--file <path>` (Mirage VFS or local), exactly one. */
async function htmlInput(o: Opts, required: boolean): Promise<string | undefined> {
  if (o.html !== undefined && o.file !== undefined) throw new Error("Pass either --html or --file, not both.");
  if (o.file !== undefined) return readTextFile(o.file);
  if (o.html !== undefined) return String(o.html);
  if (required) throw new Error("Provide the article body with --file <path> or --html <text>.");
  return undefined;
}

function parseAnchor(value: string): { anchor: string; url: string } {
  const at = value.indexOf("|");
  if (at < 1 || at === value.length - 1) {
    throw new Error(`Invalid --anchor "${value}". Use "anchor text|https://example.com/page".`);
  }
  return { anchor: value.slice(0, at).trim(), url: value.slice(at + 1).trim() };
}

function sumMoney(items: Row[]): string {
  let cents = 0;
  let currency = "";
  for (const it of items) {
    const m = ((it.price_details ?? {}) as Row).total_item_price as { amount?: string; currency?: string } | undefined;
    if (!m?.amount) continue;
    cents += Math.round(Number(m.amount) * 100);
    currency ||= m.currency ?? "";
  }
  return `${(cents / 100).toFixed(2)} ${currency}`.trim();
}

const CART_MAX_PAGES = 50;

/**
 * The whole cart, for `cart update` and the paying `cart complete`. Never a
 * partial cart: if the pages run past the cap, fail instead of acting on (or
 * paying for) only the first part.
 */
export async function allCartItems(
  client: CollaboratorClient,
  language?: string,
): Promise<{ items: Row[]; summary?: Row }> {
  const page = await client.list("/cart/list", { per_page: 100, language }, { all: true, maxPages: CART_MAX_PAGES });
  if (page.truncated) {
    throw new Error(
      `The cart has more than ${CART_MAX_PAGES * 100} positions, so it could not be read in full. ` +
        "Nothing was changed. Remove positions or order them in smaller batches in the Collaborator dashboard.",
    );
  }
  return { items: page.items, summary: page.summary as Row | undefined };
}

function parseQueryPairs(pairs: string[] = []): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq < 1) throw new Error(`Invalid --query "${p}". Use key=value; repeat a key for an array, e.g. country_ids[]=1.`);
    (out[p.slice(0, eq)] ??= []).push(p.slice(eq + 1));
  }
  return out;
}

// ---------- program ----------

/**
 * Build a fresh, fully configured `collaborator` Commander program. No side
 * effects on import; the caller decides when to `.parseAsync()`.
 */
export function buildProgram(): Command {
  const program = new Command();
  program
    .name("collaborator")
    .description("Collaborator.pro link-building marketplace (API v2): catalog search, cart, articles, deals")
    .version(VERSION)
    .addOption(new Option("--language <code>", "language of translatable text in answers").choices(LANGUAGES));

  // whoami
  withFormat(
    program
      .command("whoami")
      .alias("capabilities")
      .description("Check the API key; shows account_role (customer or owner)"),
    "json",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    printObject(await getClient().get("/me/capabilities", { language: o.language }), o);
  });

  // projects
  withFormat(
    program.command("projects").description("List your projects with their folders (ids for cart update / articles)"),
    "table",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const res = await getClient().get<Page>("/project/list", { language: o.language });
    printRows(res.items ?? [], o, slimProject);
  });

  // articles
  const articles = program.command("articles").description("Your articles (supply your own text for a placement)");
  withFormat(
    withPaging(
      articles
        .command("list")
        .description("List articles, newest first")
        .option("--project-id <id>", "only this project")
        .addOption(new Option("--status <status>", "only this status").choices(ARTICLE_STATUSES)),
    ),
    "table",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const query = {
      ...pageQuery(o),
      project_id: o.projectId !== undefined ? intArg(o.projectId, "--project-id") : undefined,
      status: o.status,
    };
    printPage(await getClient().list("/article/list", query, { all: o.all, maxPages: Number(o.maxPages) }), o, slimArticle);
  });

  withFormat(
    articles
      .command("create")
      .description("Create an article in a project and send it to moderation")
      .requiredOption("--project-id <id>", "project id (see `collaborator projects`)")
      .requiredOption("--title <text>", "article title")
      .requiredOption("--slug <slug>", "URL slug: lowercase letters, digits, hyphens")
      .requiredOption("--content-language <code>", "language the article is written in (en, ua, pl, ...)")
      .option("--file <path>", "article body as HTML, from a file")
      .option("--html <html>", "article body as HTML, inline")
      .option("--meta-title <text>", "SEO title")
      .option("--meta-description <text>", "SEO description")
      .option("--keywords <list>", "comma-separated keywords")
      .option("--idempotency-key <key>", "reuse to make a retry safe (default: a new UUID)"),
    "json",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const body = {
      project_id: intArg(o.projectId, "--project-id"),
      title: o.title,
      url_slug: o.slug,
      content_language: o.contentLanguage,
      content_html: await htmlInput(o, true),
      meta_title: o.metaTitle,
      meta_description: o.metaDescription,
      keywords: o.keywords,
    };
    printObject(
      await getClient().request("POST", "/article/create", {
        body,
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  // creators (catalog)
  const creators = program.command("creators").alias("catalog").description("The site catalog");
  const search = creators
    .command("search")
    .description("Search catalog sites; filters combine (a site must match all)")
    .option(
      "--sort <field>",
      "sort field, prefix - for descending: price, traffic, ahrefs_dr, ahrefs_traffic, semrush_org_traffic, " +
        "speed, domain_age, percent_index, google_ai_overview, ... (default: platform rating)",
    );
  for (const f of CREATOR_FILTERS) {
    const flag = flagName(f.param);
    if (f.kind === "flag") search.option(`--${flag}`, f.help);
    else if (f.kind === "ints" || f.kind === "strings") {
      search.option(`--${flag} <values>`, `${f.help} (repeatable or comma-separated)`, collect);
    } else if (f.kind === "choice") search.option(`--${flag} <value>`, f.help);
    else search.option(`--${flag} <${f.kind === "string" ? "text" : "n"}>`, f.help);
  }
  withFormat(withPaging(search), "table").action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    if (o.sort !== undefined && !CREATOR_SORTS.includes(String(o.sort).replace(/^-/, ""))) {
      throw new Error(`Invalid --sort "${o.sort}". Use one of: ${CREATOR_SORTS.join(", ")} (prefix - for descending).`);
    }
    const query = { ...pageQuery(o), ...creatorQuery(o), sort: o.sort };
    printPage(await getClient().list("/creator/list", query, { all: o.all, maxPages: Number(o.maxPages) }), o, slimCreator);
  });

  // cart
  const cart = program.command("cart").description("Your cart: add sites, configure, pay");
  withFormat(
    withPaging(
      cart
        .command("list")
        .description("List cart positions; prints the cart summary (totals, balance) to stderr in table mode")
        .addOption(new Option("--valid <bool>", "only valid (true) or invalid (false) positions").choices(["true", "false"])),
    ),
    "table",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const page = await getClient().list(
      "/cart/list",
      { ...pageQuery(o), is_valid: o.valid },
      { all: o.all, maxPages: Number(o.maxPages) },
    );
    const format = parseFormat(o.format);
    if (format === "json") {
      console.log(JSON.stringify({ summary: page.summary, items: page.items, pagination: page.pagination }, null, 2));
      return;
    }
    printPage(page, o, slimCartItem);
    const s = page.summary as Row | undefined;
    if (s && format === "table") {
      console.error(
        `cart total ${money(s.total_price)} · ready to order ${money(s.total_price_ready)} · balance ${money(s.user_balance)}`,
      );
    }
  });

  withFormat(
    cart
      .command("add <creator-id>")
      .description("Add a catalog site to the cart as an Article placement (configure it next with `cart update`)")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (creatorId: string, _o: Opts, cmd: Command) => {
    const o = globals(cmd);
    printObject(
      await getClient().request("POST", "/cart/add", {
        body: { creator_id: intArg(creatorId, "creator-id") },
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  withFormat(
    cart
      .command("update <cart-item-id>")
      .description(
        "Configure a position. The API replaces every setting, so this starts from the position's current " +
          "settings and applies your flags on top (use --replace to send only what you pass).",
      )
      .option("--project-id <id>", "project to file it under")
      .option("--folder-id <id>", "folder of that project")
      .addOption(new Option("--writing-type <type>", "who writes the article").choices(WRITING_TYPES))
      .option("--article-id <id>", "your ready article, for --writing-type none")
      .option("--task <text>", "brief for the writer (required unless --writing-type none)")
      .option("--task-file <path>", "brief from a file")
      .option("--anchor <text|url>", 'link to place, "anchor text|https://url" (repeatable, max 3)', collect)
      .option("--writing-language-id <id>", "language to write in (dict languages)")
      .option("--keyword <word>", "keyword for the copywriter (repeatable, max 15)", collect)
      .option("--auto-approve", "approve the copywriter's article without your review")
      .option("--no-auto-approve", "review the copywriter's article yourself")
      .option("--announcement", "order an announcement")
      .option("--no-announcement", "no announcement")
      .option("--extended-insurance", "order extended insurance")
      .option("--no-extended-insurance", "no extended insurance")
      .option("--special-topics", "mark as a sensitive topic")
      .option("--no-special-topics", "not a sensitive topic")
      .option("--body <json|@file>", "full request body as JSON; flags override its fields")
      .option("--replace", "do not start from the current settings")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (itemId: string, _o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const client = getClient();
    const id = intArg(itemId, "cart-item-id");
    let body: Row = {};
    if (!o.replace) {
      const { items } = await allCartItems(client, o.language);
      const current = items.find((it) => it.cart_item_id === id);
      if (!current) throw new Error(`Cart position ${id} is not in your cart (see \`collaborator cart list\`).`);
      const td = (current.task_data ?? {}) as Row;
      body = {
        project_id: current.project_id,
        folder_id: current.folder_id,
        writing_type: current.writing_type,
        article_id: td.article_id,
        task_description: td.task_description,
        anchors: td.anchors,
        writing_language_id: td.writing_language_id,
        keywords: td.keywords,
        auto_approve_article: td.auto_approve_article,
        options: current.options,
      };
    }
    if (o.body !== undefined) Object.assign(body, (await readJsonArg(o.body, "--body")) as Row);
    if (o.projectId !== undefined) body.project_id = intArg(o.projectId, "--project-id");
    if (o.folderId !== undefined) body.folder_id = intArg(o.folderId, "--folder-id");
    if (o.writingType !== undefined) body.writing_type = o.writingType;
    if (o.articleId !== undefined) body.article_id = intArg(o.articleId, "--article-id");
    if (o.task !== undefined && o.taskFile !== undefined) throw new Error("Pass either --task or --task-file, not both.");
    if (o.task !== undefined) body.task_description = o.task;
    if (o.taskFile !== undefined) body.task_description = await readTextFile(o.taskFile);
    if (o.anchor) body.anchors = (o.anchor as string[]).map(parseAnchor);
    if (o.writingLanguageId !== undefined) body.writing_language_id = intArg(o.writingLanguageId, "--writing-language-id");
    if (o.keyword) body.keywords = o.keyword;
    const flagSource = (name: string) => cmd.getOptionValueSource(name);
    if (flagSource("autoApprove") === "cli") body.auto_approve_article = o.autoApprove;
    const options = { ...((body.options as Row | undefined) ?? {}) };
    for (const k of ["announcement", "extendedInsurance", "specialTopics"] as const) {
      if (flagSource(k) === "cli") options[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = o[k];
    }
    if (Object.keys(options).length) body.options = options;
    body.cart_item_id = id;
    if (body.writing_type === "unselected" || body.writing_type === "link_insertion") {
      throw new Error(
        body.writing_type === "link_insertion"
          ? "Link insertion positions can't be configured through the API."
          : "Choose who writes the article with --writing-type none|owner|copywriter|pro_copywriter.",
      );
    }
    for (const k of ["project_id", "folder_id", "writing_type"]) {
      if (body[k] === undefined || body[k] === null) throw new Error(`Missing ${k}: pass --${k.replace(/_/g, "-")}.`);
    }
    for (const k of Object.keys(body)) if (body[k] === undefined || body[k] === null) delete body[k];
    printObject(
      await client.request("PUT", "/cart/update", {
        body,
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  withFormat(
    cart
      .command("remove <cart-item-ids...>")
      .description("Remove positions from the cart (all or nothing). Needs --yes.")
      .option("-y, --yes", "confirm the removal")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (ids: string[], _o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const cartIds = [...new Set(ids.flatMap((v) => v.split(",")).filter(Boolean).map((v) => intArg(v, "cart-item-id")))];
    const client = getClient();
    needYes(o, `This removes ${cartIds.length} cart position(s): ${cartIds.join(", ")}.`);
    printObject(
      await client.request("DELETE", "/cart/remove", {
        body: { cart_item_ids: cartIds },
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  withFormat(
    cart
      .command("complete [cart-item-ids...]")
      .description(
        "Order and PAY for cart positions (spends money). Without --yes it only prints what would be bought.",
      )
      .option("--all-valid", "order every position with is_valid true")
      .option("-y, --yes", "confirm the payment")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (ids: string[], _o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const client = getClient();
    const wanted = [...new Set(ids.flatMap((v) => v.split(",")).filter(Boolean).map((v) => intArg(v, "cart-item-id")))];
    if (!wanted.length && !o.allValid) throw new Error("Name the cart positions to order, or pass --all-valid.");
    if (wanted.length && o.allValid) throw new Error("Pass either cart item ids or --all-valid, not both.");
    const { items } = await allCartItems(client, o.language);
    let selected: Row[];
    if (o.allValid) {
      selected = items.filter((it) => it.is_valid === true);
      if (!selected.length) throw new Error("No cart position is ready to order (is_valid true). Configure them with `cart update`.");
    } else {
      const byId = new Map(items.map((it) => [it.cart_item_id as number, it]));
      const missing = wanted.filter((id) => !byId.has(id));
      if (missing.length) throw new Error(`Not in your cart: ${missing.join(", ")}.`);
      selected = wanted.map((id) => byId.get(id)!);
      const invalid = selected.filter((it) => it.is_valid !== true).map((it) => it.cart_item_id);
      if (invalid.length) {
        throw new Error(`Not ready to order (is_valid false): ${invalid.join(", ")}. Configure them with \`cart update\`.`);
      }
    }
    const total = sumMoney(selected);
    if (!o.yes) {
      console.log(render(selected.map(slimCartItem), "table"));
      throw new Error(`Nothing was bought. Re-run with --yes to pay ${total}.`);
    }
    printObject(
      await client.request("POST", "/cart/complete", {
        body: { cart_item_ids: selected.map((it) => it.cart_item_id) },
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  // deals
  const deals = program.command("deals").description("Deals: your orders as a customer, or deals on your sites as an owner");
  withFormat(
    withPaging(
      deals
        .command("list")
        .description("List your deals as a customer, latest activity first")
        .option("--project <id>", "project id (repeatable or comma-separated)", collect)
        .option("--folder <id>", "folder id (repeatable or comma-separated)", collect)
        .option("--account <id>", "account id (repeatable or comma-separated)", collect)
        .option("--status <code>", "status_code, e.g. new, in_work, ready, complete (repeatable or comma-separated)", collect)
        .option("--created <range>", 'created between two dates, "YYYY-MM-DD YYYY-MM-DD"')
        .option("--text <text>", "search title, published URL, anchor or its URL; a number also matches the id")
        .addOption(new Option("--sort <field>", "sort order").choices(DEAL_SORTS)),
    ),
    "table",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const ints = (v: string[] | undefined, flag: string) =>
      v?.flatMap((x) => x.split(",")).filter(Boolean).map((x) => intArg(x, flag));
    if (o.created !== undefined && !/^\d{4}-\d{2}-\d{2} \d{4}-\d{2}-\d{2}$/.test(o.created)) {
      throw new Error('--created must be two dates separated by a space, e.g. "2026-09-01 2026-09-30".');
    }
    const query: Query = {
      ...pageQuery(o),
      "projects[]": ints(o.project, "--project"),
      "folders[]": ints(o.folder, "--folder"),
      "accounts[]": ints(o.account, "--account"),
      "statuses[]": o.status?.flatMap((x: string) => x.split(",")).filter(Boolean),
      created_at: o.created,
      text: o.text,
      sort: o.sort,
    };
    printPage(await getClient().list("/deal/list", query, { all: o.all, maxPages: Number(o.maxPages) }), o, slimDeal);
  });

  withFormat(
    withPaging(
      deals
        .command("list-owner")
        .description("List the deals placed on your sites (site owner)")
        .addOption(new Option("--found <0|1>", "published deals whose link was (1) or was not (0) found").choices(["0", "1"]))
        .addOption(new Option("--index-google <0|1>", "published deals whose page is (1) or is not (0) indexed").choices(["0", "1"])),
    ),
    "table",
  ).action(async (_o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const query = { ...pageQuery(o), found: o.found, index_google: o.indexGoogle };
    printPage(await getClient().list("/deal/list-owner", query, { all: o.all, maxPages: Number(o.maxPages) }), o, slimOwnerDeal);
  });

  withFormat(
    deals
      .command("action")
      .argument("<deal-id>", "deal id from `deals list`")
      .addArgument(new Argument("<action>", "approve | reject | cancel").choices(CUSTOMER_ACTIONS))
      .description(
        "Act on your deal as a customer. approve (ready → complete, pays the owner), reject (ready → rework, " +
          "needs --reason), cancel (new/in_work → refunded, needs --reason code from `dict cancel-reasons`). Needs --yes.",
      )
      .option("--reason <text>", "reject: text the owner reads; cancel: a reason code")
      .option("--reason-other <text>", "cancel with reason other: your own words")
      .option("-y, --yes", "confirm the action")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (dealId: string, action: string, _o: Opts, cmd: Command) => {
    const o: Opts = { ...globals(cmd), action };
    const id = intArg(dealId, "deal-id");
    if ((o.action === "reject" || o.action === "cancel") && !o.reason) {
      throw new Error(`--reason is required for ${o.action}.`);
    }
    const client = getClient();
    const what: Record<string, string> = {
      approve: `Approving deal ${id} completes it and releases the frozen money to the site owner.`,
      reject: `Rejecting deal ${id} sends the article back to the owner for rework.`,
      cancel: `Cancelling deal ${id} ends it and returns the frozen money; it can't be reopened.`,
    };
    needYes(o, what[o.action]!);
    printObject(
      await client.request("POST", "/deal/action", {
        body: { deal_id: id, action: o.action, reason: o.reason, reason_other: o.reasonOther },
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  withFormat(
    deals
      .command("action-owner")
      .argument("<deal-id>", "deal id from `deals list-owner`")
      .addArgument(new Argument("<action>", "accept | reject | submit").choices(OWNER_ACTIONS))
      .description(
        "Act on a deal on your site (owner). accept (new → in_work), reject (needs --reason and --yes), " +
          "submit (report the publication: --published-url, plus --name/--file when you wrote the article)",
      )
      .addOption(new Option("--reason <code>", "reject reason").choices(OWNER_REJECT_REASONS))
      .option("--reason-other <text>", "your own words (required with --reason other)")
      .option("--published-url <url>", "submit: the published article URL")
      .option("--announcement-url <url>", "submit: the announcement page, when the deal has one")
      .option("--name <title>", "submit: article title, when you wrote it")
      .option("--file <path>", "submit: article HTML from a file, when you wrote it")
      .option("--html <html>", "submit: article HTML inline")
      .option("-y, --yes", "confirm a reject")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (dealId: string, action: string, _o: Opts, cmd: Command) => {
    const o: Opts = { ...globals(cmd), action };
    const id = intArg(dealId, "deal-id");
    if (o.action === "reject" && !o.reason) throw new Error("--reason is required for reject (see `dict reject-reasons`).");
    if (o.action === "submit" && !o.publishedUrl) throw new Error("--published-url is required for submit.");
    const client = getClient();
    if (o.action === "reject") needYes(o, `Rejecting deal ${id} refuses it and refunds the customer.`);
    printObject(
      await client.request("POST", "/deal/action-owner", {
        body: {
          deal_id: id,
          action: o.action,
          reason: o.reason,
          reason_other: o.reasonOther,
          published_url: o.publishedUrl,
          announcement_url: o.announcementUrl,
          name: o.name,
          content_html: await htmlInput(o, false),
        },
        query: { language: o.language },
        idempotencyKey: o.idempotencyKey,
      }),
      o,
    );
  });

  // dictionaries
  const dict = program.command("dict").description("Ids for filters: countries, regions, cities, languages, categories, ...");
  const simple: Array<[string, string, string]> = [
    ["countries", "/dictionary/countries", "Countries (ids for --country-ids, `dict regions`)"],
    ["languages", "/dictionary/languages", "Languages (ids for --language-ids, --writing-language-id)"],
    ["categories", "/dictionary/categories", "Categories (ids for --categories)"],
    ["sensitive-topics", "/dictionary/contr-categories", "Sensitive topics (ids for --contr-categories)"],
    ["reject-reasons", "/dictionary/deal-reject-reasons", "Reasons a site owner can reject a deal with"],
    ["cancel-reasons", "/dictionary/deal-cancel-reasons", "Reasons a customer can cancel a deal with"],
  ];
  for (const [name, path, description] of simple) {
    withFormat(dict.command(name).description(description).argument("[search]", "filter by name"), "table").action(
      async (search: string | undefined, _o: Opts, cmd: Command) => {
        const o = globals(cmd);
        const res = await getClient().get<Page>(path, { language: o.language });
        const q = search?.toLowerCase();
        const items = (res.items ?? []).filter((r) => !q || String(r.name ?? "").toLowerCase().includes(q));
        printRows(items, o, asIs);
      },
    );
  }
  withFormat(dict.command("regions <country-id>").description("Regions of a country (up to 30)"), "table").action(
    async (countryId: string, _o: Opts, cmd: Command) => {
      const o = globals(cmd);
      const res = await getClient().get<Page>("/dictionary/regions", {
        country_id: intArg(countryId, "country-id"),
        language: o.language,
      });
      printRows(res.items ?? [], o, asIs);
    },
  );
  withFormat(dict.command("cities <region-id>").description("Cities of a region (up to 30)"), "table").action(
    async (regionId: string, _o: Opts, cmd: Command) => {
      const o = globals(cmd);
      const res = await getClient().get<Page>("/dictionary/cities", {
        region_id: intArg(regionId, "region-id"),
        language: o.language,
      });
      printRows(res.items ?? [], o, asIs);
    },
  );

  // raw escape hatch
  withFormat(
    program
      .command("api <method> <path>")
      .description(`Raw request to any route under ${DEFAULT_BASE_URL}. Non-GET needs --yes.`)
      .option("-d, --data <json|@file>", "JSON body")
      .option("-q, --query <key=value>", "query param, repeatable (repeat a key for arrays)", collect)
      .option("-y, --yes", "confirm a write")
      .option("--idempotency-key <key>", "reuse to make a retry safe"),
    "json",
  ).action(async (methodArg: string, path: string, _o: Opts, cmd: Command) => {
    const o = globals(cmd);
    const method = methodArg.toUpperCase() as Method;
    if (!["GET", "POST", "PUT", "DELETE"].includes(method)) {
      throw new Error(`Unsupported method "${methodArg}". Use GET, POST, PUT or DELETE.`);
    }
    const query: Query = { ...parseQueryPairs(o.query), language: o.language };
    const body = o.data !== undefined ? await readJsonArg(o.data) : undefined;
    const client = getClient();
    if (method !== "GET") needYes(o, `${method} ${path} can change your account or spend money.`);
    printObject(await client.request(method, path, { query, body, idempotencyKey: o.idempotencyKey }), o);
  });

  program.addHelpText(
    "after",
    `
Find sites and buy a placement:
  collaborator whoami
  collaborator dict countries united                     country ids
  collaborator creators search --country-ids 233 --ahrefs-dr-min 40 --ahrefs-traffic-min 1000 \\
      --price-max 300 --nofollow dofollow --sort -ahrefs_dr
  collaborator cart add 61204
  collaborator projects                                  project and folder ids
  collaborator cart update 129451 --project-id 12 --folder-id 34 --writing-type owner \\
      --task "Review our hiking backpacks" --anchor "hiking backpacks|https://acme.example/backpacks"
  collaborator cart complete --all-valid                 preview only, nothing is paid
  collaborator cart complete --all-valid --yes           pays

Follow deals:
  collaborator deals list --status ready
  collaborator deals action 2332904 approve --yes
  collaborator deals list-owner --found 1 --index-google 0 --all -f csv > /data/deindexed.csv

Spends money or can't be undone (need --yes): cart complete, cart remove, deals action,
deals action-owner <id> reject, api with POST/PUT/DELETE.
Auth: COLLABORATOR_API_KEY (from ${KEY_URL}).
`,
  );

  return program;
}

export { creatorQuery } from "./filters.ts";
