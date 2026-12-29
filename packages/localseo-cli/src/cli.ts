import { Command } from "commander";
import { LocalSeoApiError, LocalSeoClient, type FreeTool, type PaidTool } from "./client.ts";
import { fileHasContent, FORMATS, parseFormat, render, type RowSpec, writeOutput } from "./export.ts";
import { citationAuditRows, findingRows, gridRows, scanRows } from "./rows.ts";

export interface LocalSeoEnv {
  LOCALSEO_API_KEY?: string | null;
}

interface GlobalOptions {
  pretty?: boolean;
  format?: string;
  output?: string;
  rows?: string;
  append?: boolean;
}

const VERSION = "0.1.0";
const SIZES = [3, 5, 7, 9, 11, 13, 15];
const UNITS = ["km", "mi"];
const SCHEDULES = ["none", "daily", "weekly", "monthly", "dates"];
const WAIT_KINDS = ["audit", "grid_run", "grid_scan", "citation_scan", "citation_audit"];
const TIERS = ["1", "2", "3", "paid"];
const TIP_TOPICS = ["relevance", "distance", "prominence", "citations", "reviews", "gbp", "website", "nap", "grid"];
const CONFIRM = "Spend the money. Without it, only the price is printed and nothing runs";

/**
 * Build the program. Pass `env` to bind one caller's key to this program;
 * otherwise the key is read from `process.env` on each call.
 */
export function buildProgram(env?: LocalSeoEnv): Command {
  const program = new Command()
    .name("localseo")
    .description("LocalSEO.to CLI: Google Maps geo-grid rankings, local SEO audits and citation coverage.")
    .version(VERSION)
    .option("--pretty", "Pretty-print JSON output")
    .option("--format <format>", `Output format: ${FORMATS.join(" | ")} (default json)`)
    .option("--output <path>", "Write the output to a file (e.g. /sessions/<id>/grid.csv) and print a summary")
    .option("--append", "With --output and csv/ndjson: add rows to the file (csv skips the header if the file has one)")
    .option("--rows <path>", "Dot path to the rows for csv/ndjson (or json), e.g. reviews.competitors; `.` for the whole value")
    .addHelpText(
      "after",
      `
Environment:
  LOCALSEO_API_KEY   API key from LocalSEO.to, Settings, API & MCP (lss_live_…)

Cost:
  Seven commands spend the account's own DataForSEO balance: businesses search,
  grids create, grids scan, audits run, citations scan, citations run-audit and
  citations gap. Each prints its price and runs nothing until you add --confirm.
  A grid on a schedule is billed for every scheduled run. Everything else is free.

Metrics:
  arp   average rank across the grid; lower is better, not found counts as 21
  atp   percent of grid points where the business is in the top 3
  solv  share of local voice: its share of top-3 spots vs tracked competitors

Examples:
  localseo businesses list --query roofing
  localseo grids summary <business-id>
  localseo scans get <scan-id>
  localseo --format csv --output /sessions/<id>/points.csv scans get <scan-id> --full
  localseo clients get <client-id>
  localseo tips <business-id>
  localseo grids scan <grid-id>              # prints the price
  localseo grids scan <grid-id> --confirm    # runs it
  localseo wait grid_run <run-id>`,
    );

  const opts = (): GlobalOptions => program.opts<GlobalOptions>();
  const client = (): LocalSeoClient => {
    const apiKey = env ? env.LOCALSEO_API_KEY : process.env.LOCALSEO_API_KEY;
    if (!apiKey) throw new Error("Missing API key. Set LOCALSEO_API_KEY.");
    return new LocalSeoClient({ apiKey });
  };
  const free = (name: FreeTool, args: Record<string, unknown> = {}) => client().free(name, args);
  const paid = (name: PaidTool, args: Record<string, unknown>, o: { confirm?: boolean }) =>
    client().paid(name, args, o.confirm === true);

  const out = async (value: unknown, options: GlobalOptions, defaultRows?: RowSpec): Promise<void> => {
    const format = parseFormat(options.format);
    const header = !(options.append && options.output && (await fileHasContent(options.output)));
    const rendered = render(value, { format, pretty: options.pretty, rowsPath: options.rows, defaultRows, header });
    if (!options.output) {
      process.stdout.write(rendered.text);
      return;
    }
    const bytes = await writeOutput(options.output, rendered.text, { append: options.append });
    process.stdout.write(JSON.stringify({
      output: options.output,
      format,
      ...(options.append ? { appended: !header } : {}),
      rows: rendered.rows,
      ...(rendered.rowsFrom ? { rows_from: rendered.rowsFrom } : {}),
      bytes,
    }) + "\n");
  };
  const run = <T extends unknown[]>(action: (...args: T) => Promise<unknown>, rows?: RowSpec) =>
    async (...args: T): Promise<void> => {
      try {
        // Check the output flags before anything is sent or spent, and keep this
        // call's copy: a second call on the same program replaces them.
        const options = { ...opts() };
        const format = parseFormat(options.format);
        if (options.append && !options.output) throw new Error("--append needs --output");
        if (options.append && format === "json") throw new Error("--append needs --format csv or ndjson");
        await out(await action(...args), options, rows);
      } catch (error) {
        fail(error);
      }
    };

  // ── Account and advice ───────────────────────────────────────────────────
  program
    .command("account")
    .description("Plan, limits, DataForSEO balance and this month's spend")
    .action(run(() => free("get_account_status")));
  program
    .command("tips [business-id]")
    .description("One prioritised action plan from a business's stored data, or general tips for a topic")
    .option("--topic <topic>", TIP_TOPICS.join(" | "))
    .action(run((businessId: string | undefined, o: { topic?: string }) =>
      free("get_local_seo_tips", { businessId, topic: o.topic && choice(o.topic, TIP_TOPICS, "--topic") })));
  program
    .command("playbook [topic]")
    .description("LocalSEO.to's method by topic, e.g. 80_20, guardrails, on_page, citations, reviews, multi_location")
    .action(run((topic?: string) => free("get_local_seo_playbook", { topic })));
  program
    .command("wait <kind> <id>")
    .description(`Wait for a run to finish and print its result. kind: ${WAIT_KINDS.join(" | ")} (citation kinds take a business id)`)
    .option("--timeout <seconds>", "1-50 (default 30); run it again if the job is still going", int)
    .action(run((kind: string, id: string, o: { timeout?: number }) =>
      free("wait_for", { kind: choice(kind, WAIT_KINDS, "kind"), id, timeoutSeconds: o.timeout })));

  // ── Businesses and clients ───────────────────────────────────────────────
  const businesses = program.command("businesses").description("Tracked Google Business Profiles");
  businesses
    .command("list")
    .description("List tracked businesses with their ids")
    .option("--query <text>", "Filter by name, city, category or domain")
    .option("--archived", "Include archived businesses")
    .action(run((o: { query?: string; archived?: boolean }) =>
      free("list_businesses", { query: o.query, includeArchived: o.archived }), "businesses"));
  businesses
    .command("get <business-id>")
    .description("Address, phone, categories, location, rating and review link")
    .action(run((businessId: string) => free("get_business", { businessId })));
  businesses
    .command("search <query>")
    .description("Search Google Maps for a business to add (paid, needs --confirm)")
    .option("--near <place>", "City or area, e.g. 'Austin TX'")
    .option("--confirm", CONFIRM)
    .action(run((query: string, o: { near?: string; confirm?: boolean }) =>
      paid("search_businesses", { query, near: o.near }, o)));
  businesses
    .command("add")
    .description("Start tracking a business, using the fields `businesses search` returned (write, free)")
    .requiredOption("--name <name>", "Name exactly as on Google")
    .option("--place-id <id>", "Google place id")
    .option("--cid <cid>", "Google CID")
    .option("--address <address>", "Full street address")
    .option("--city <city>", "City")
    .option("--region <region>", "State or region")
    .option("--postal-code <code>", "Postal code")
    .option("--country-code <code>", "Two letters, e.g. US")
    .option("--lat <n>", "Latitude (grids need it)", num)
    .option("--lng <n>", "Longitude (grids need it)", num)
    .option("--phone <phone>", "Phone number")
    .option("--website <url>", "Website URL")
    .option("--domain <domain>", "Website domain")
    .option("--category <name>", "Primary category")
    .option("--extra-category <name>", "Secondary category; repeat for more", collect)
    .option("--rating <n>", "Average rating, 0-5", num)
    .option("--review-count <n>", "Number of reviews", int)
    .action(run(({ category, extraCategory, ...o }: Record<string, unknown>) =>
      free("add_business", { ...o, primaryCategory: category, extraCategories: extraCategory })));

  const clients = program.command("clients").description("Client groups: several locations under one client");
  clients
    .command("list")
    .description("List client groups with headline figures, and businesses in no group")
    .action(run(() => free("list_clients"), "groups"));
  clients
    .command("get <client-id>")
    .description("One client across all its locations: headline, what needs attention, keyword by location table")
    .action(run((clientId: string) => free("get_client_dashboard", { clientId }), "locations"));

  // ── Grids, runs and scans ────────────────────────────────────────────────
  const grids = program.command("grids").description("Geo-grids: one area and schedule, many keywords");
  grids
    .command("list")
    .description("List grids with each keyword's latest scan")
    .option("--business <id>", "Only this business")
    .action(run((o: { business?: string }) => free("list_grids", { businessId: o.business }), gridRows));
  grids
    .command("summary <business-id>")
    .description("One line per keyword: latest figures, change since the last scan, weak zones, review pace")
    .action(run((businessId: string) => free("get_business_grid_summary", { businessId }), "grids"));
  grids
    .command("estimate <grid-id>")
    .description("What one run of this grid would cost (free)")
    .action(run((gridId: string) => free("estimate_grid_scan", { gridId })));
  grids
    .command("create <business-id> <keyword...>")
    .description("Create a grid and run it once (paid, needs --confirm). No schedule unless you ask for one")
    .requiredOption("--size <n>", `Points per side: ${SIZES.join(", ")}`, int)
    .requiredOption("--radius <n>", "Distance from the pin to the grid edge, 1-25", num)
    .option("--unit <unit>", "km | mi", "km")
    .option("--schedule <cadence>", `${SCHEDULES.join(" | ")}; every scheduled run is billed`, "none")
    .option("--day <n>", "Day of the month for --schedule dates; repeat for more", collectInt)
    .option("--local-pack", "Also check the 3-business box at every point (costs more)")
    .option("--no-run", "Create it without the first run (free; a schedule still needs --confirm)")
    .option("--confirm", CONFIRM)
    .action(run((businessId: string, keywords: string[], o: {
      size: number; radius: number; unit: string; schedule: string; day?: number[];
      localPack?: boolean; run: boolean; confirm?: boolean;
    }) => {
      if (!SIZES.includes(o.size)) throw new Error(`--size must be one of ${SIZES.join(", ")}`);
      const args = {
        businessId,
        keywords,
        size: o.size,
        radius: o.radius,
        radiusUnit: choice(o.unit, UNITS, "--unit"),
        ...scheduleArgs(o.schedule, o.day),
        trackLocalPack: o.localPack,
        runNow: o.run,
      };
      // Without a first run the server creates the grid at once and quotes no
      // price, so a schedule would start billing later without anyone agreeing.
      if (!o.run && o.schedule !== "none") needsConfirm(o.confirm, "a scheduled grid");
      return paid("create_grid", args, o);
    }));
  grids
    .command("scan <grid-id>")
    .description("Run a grid now (paid, needs --confirm). Prints a run id for `wait grid_run`")
    .option("--keyword-id <id>", "Only this keyword; repeat for more", collect)
    .option("--confirm", CONFIRM)
    .action(run((gridId: string, o: { keywordId?: string[]; confirm?: boolean }) =>
      paid("run_grid_scan", { gridId, keywordIds: o.keywordId }, o)));
  grids
    .command("add-keywords <grid-id> <keyword...>")
    .description("Add keywords to a grid (write, free now; each one adds to the cost of every later run)")
    .action(run((gridId: string, keywords: string[]) => free("add_grid_keywords", { gridId, keywords })));
  grids
    .command("schedule <grid-id> [cadence]")
    .description(`Change when a grid runs by itself: ${SCHEDULES.join(" | ")} (write; anything that adds paid runs needs --confirm)`)
    .option("--day <n>", "Day of the month for the dates cadence; repeat for more", collectInt)
    .option("--pause", "Stop automatic runs")
    .option("--resume", "Start automatic runs again")
    .option("--confirm", "Agree to the cost of the scheduled runs (see `grids estimate`)")
    .action(run((gridId: string, cadence: string | undefined, o: {
      day?: number[]; pause?: boolean; resume?: boolean; confirm?: boolean;
    }) => {
      if (o.pause && o.resume) throw new Error("use --pause or --resume, not both");
      if (cadence === undefined && !o.pause && !o.resume) throw new Error("pass a cadence, --pause or --resume");
      const args = {
        gridId,
        ...(cadence === undefined && !o.day ? {} : scheduleArgs(cadence, o.day)),
        active: o.pause ? false : o.resume ? true : undefined,
      };
      if (!o.pause && cadence !== "none") needsConfirm(o.confirm, "this schedule");
      return free("update_grid", args);
    }));

  program
    .command("runs")
    .description("Grid runs")
    .command("get <run-id>")
    .description("Progress of one run, and a scan id per keyword")
    .action(run((runId: string) => free("get_grid_run", { runId }), "keywords"));
  program
    .command("scans")
    .description("Grid scans: one keyword in one run")
    .command("get <scan-id>")
    .description("Figures, text heatmap, weak zones, competitors and tips for one scan")
    .option("--full", "Every grid point with its coordinates and ranks")
    .action(run((scanId: string, o: { full?: boolean }) =>
      free("get_grid_scan", { scanId, format: full(o) }), scanRows));

  // ── Audits ───────────────────────────────────────────────────────────────
  const audits = program.command("audits").description("Local SEO audits of a business for one keyword");
  audits
    .command("list")
    .description("Recent audits, newest first")
    .option("--business <id>", "Only this business")
    .option("--limit <n>", "1-100 (default 25)", int)
    .action(run((o: { business?: string; limit?: number }) =>
      free("list_audits", { businessId: o.business, limit: o.limit }), "audits"));
  audits
    .command("get <audit-id>")
    .description("Score, summary, findings from P0 (urgent) to P3, and the gap to competitors")
    .option("--full", "Every field")
    .action(run((auditId: string, o: { full?: boolean }) =>
      free("get_audit", { auditId, format: full(o) }), findingRows));
  audits
    .command("run <business-id> <keyword>")
    .description("Audit the profile, landing page and reviews (paid, needs --confirm)")
    .option("--url <url>", "Landing page to audit (default: the business website)")
    .option("--confirm", CONFIRM)
    .action(run((businessId: string, keyword: string, o: { url?: string; confirm?: boolean }) =>
      paid("run_audit", { businessId, keyword, url: o.url }, o)));

  // ── Citations ────────────────────────────────────────────────────────────
  const citations = program.command("citations").description("Directory listings and name, address, phone consistency");
  citations
    .command("report <business-id>")
    .description("Citation health: score, wrong details, missing directories, to-do list")
    .option("--full", "Every field")
    .action(run((businessId: string, o: { full?: boolean }) =>
      free("get_citation_report", { businessId, format: full(o) }), "todos"));
  citations
    .command("audit <business-id>")
    .description("Latest stored audit of every site that mentions the business")
    .option("--full", "Every field")
    .action(run((businessId: string, o: { full?: boolean }) =>
      free("get_citation_audit", { businessId, format: full(o) }), citationAuditRows));
  citations
    .command("next-sites <business-id>")
    .description("Directories still to submit to, best first, and listings only the owner can create")
    .option("--count <n>", "1-25 (default 5)", int)
    .option("--tier <tier>", TIERS.join(" | "))
    .option("--include-paid", "Also list directories that charge a fee")
    .action(run((businessId: string, o: { count?: number; tier?: string; includePaid?: boolean }) =>
      free("citation_next_sites", {
        businessId,
        count: o.count,
        tier: o.tier && choice(o.tier, TIERS, "--tier"),
        includePaid: o.includePaid,
      }), "sites"));
  citations
    .command("progress <business-id>")
    .description("How many listings have been built so far")
    .action(run((businessId: string) => free("citation_progress", { businessId })));
  citations
    .command("scan <business-id>")
    .description("Check the recommended directories for the listing (paid, needs --confirm)")
    .option("--confirm", CONFIRM)
    .action(run((businessId: string, o: { confirm?: boolean }) => paid("scan_citations", { businessId }, o)));
  citations
    .command("run-audit <business-id>")
    .description("Find every site that mentions the business and compare its details (paid, needs --confirm)")
    .option("--confirm", CONFIRM)
    .action(run((businessId: string, o: { confirm?: boolean }) => paid("run_citation_audit", { businessId }, o)));
  citations
    .command("gap <business-id> <keyword>")
    .description("Compare its mention count with the top 3 map results (paid, needs --confirm)")
    .option("--confirm", CONFIRM)
    .action(run((businessId: string, keyword: string, o: { confirm?: boolean }) =>
      paid("run_citation_gap", { businessId, keyword }, o)));

  // ── Report links ─────────────────────────────────────────────────────────
  const links = program.command("report-links").description("Live client report pages");
  links
    .command("list <business-id>")
    .description("Existing report links; reuse an active one")
    .action(run((businessId: string) => free("list_report_links", { businessId }), "links"));
  links
    .command("create <business-id>")
    .description("Create a public report page that anyone with the link can open (write, free)")
    .option("--label <text>", "Name for the link, e.g. the client's name")
    .action(run((businessId: string, o: { label?: string }) =>
      free("create_report_link", { businessId, label: o.label })));

  return program;
}

const full = (o: { full?: boolean }) => (o.full ? "full" : undefined);

function scheduleArgs(cadence: string | undefined, days: number[] | undefined) {
  const schedule = choice(cadence ?? "dates", SCHEDULES, "schedule");
  if (schedule === "dates" && !days?.length) throw new Error("the dates cadence needs at least one --day");
  if (schedule !== "dates" && days?.length) throw new Error("--day only works with the dates cadence");
  return { schedule, scheduleDays: days };
}

function needsConfirm(confirmed: boolean | undefined, what: string): void {
  if (!confirmed) {
    throw new Error(`not changed: ${what} bills the DataForSEO balance on every run. Add --confirm to agree.`);
  }
}

function choice(value: string, allowed: readonly string[], label: string): string {
  if (!allowed.includes(value)) throw new Error(`${label} must be one of ${allowed.join(", ")}; got ${JSON.stringify(value)}`);
  return value;
}

function int(value: string): number {
  if (!/^-?\d+$/.test(value)) throw new Error(`expected a whole number, got ${JSON.stringify(value)}`);
  return Number(value);
}

function num(value: string): number {
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error(`expected a number, got ${JSON.stringify(value)}`);
  return Number(value);
}

// No default array: Commander keeps a default between parses of one program.
const collect = (value: string, previous: string[] = []): string[] => [...previous, value];
const collectInt = (value: string, previous: number[] = []): number[] => [...previous, int(value)];

function fail(error: unknown): never {
  const detail = error instanceof LocalSeoApiError
    ? {
      error: error.message,
      ...(error.status ? { status: error.status } : {}),
      kind: error.kind,
      ...(error.code ? { code: error.code } : {}),
      ...(error.hint ? { hint: error.hint } : {}),
      ...(error.retryAfterSeconds !== undefined ? { retry_after_seconds: error.retryAfterSeconds } : {}),
    }
    : { error: error instanceof Error ? error.message : String(error) };
  process.stderr.write(JSON.stringify(detail) + "\n");
  process.exit(1);
}
