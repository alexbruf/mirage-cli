/**
 * Commands that manage SEO Gets configuration: portfolios, content groups,
 * topic clusters, annotations, tracked 301 redirects and One Click Setup.
 * Every command marked [write] needs the global `--allow-write` flag.
 */

import { Option, type Command } from "commander";
import {
  addFormatFlags,
  coerceBoolean,
  newClient,
  splitList,
  writeOutputOrRaw,
  type RawOpts,
} from "./cli-shared.ts";
import { unwrapToolResult } from "./mcp.ts";
import { writeObject, type OutputOpts } from "./output.ts";
import { listRows } from "./site-data.ts";
import { assertWriteAllowed, writeFailure } from "./writes.ts";

type Args = Record<string, unknown>;

async function runWrite(tool: string, args: Args, opts: OutputOpts, cmd: Command): Promise<void> {
  const globals = cmd.optsWithGlobals();
  assertWriteAllowed(tool, globals);
  const sent = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
  const envelope = unwrapToolResult(await newClient(globals).callTool(tool, sent));
  const failure = writeFailure(tool, sent, envelope);
  if (failure !== null) throw new Error(failure);
  writeObject(envelope, opts);
}

function parseJsonArray(value: string): unknown[] {
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) throw new Error("value must be a JSON array");
  return parsed;
}

const isUrl = (value: string) => /^https?:\/\//i.test(value);

const LARGE_PORTFOLIO_HELP =
  "allow more than 20 sites, which turns off the portfolio's deep-dive panels and `portfolio perf`";

interface PortfolioOpts extends OutputOpts {
  sites?: string;
  kind?: string;
  color?: string;
  confirmLarge?: boolean;
}

export function addPortfolioWrites(portfolio: Command): void {
  addFormatFlags(
    portfolio
      .command("create <name>")
      .description("[write] Create a portfolio or site migration (MCP: create_portfolio)")
      .option("--sites <list>", "comma-separated sites; for a migration, old site first, new second")
      .addOption(new Option("--kind <kind>").choices(["portfolio", "migration"]))
      .option("--color <hex>", "portfolio color")
      .option("--confirm-large", LARGE_PORTFOLIO_HELP),
  ).action(async (name: string, opts: PortfolioOpts, cmd: Command) => {
    const args = {
      name,
      properties: splitList(opts.sites),
      kind: opts.kind,
      color: opts.color,
      confirm_large_portfolio: opts.confirmLarge,
    };
    await runWrite("create_portfolio", args, opts, cmd);
  });

  addFormatFlags(
    portfolio
      .command("add-sites <portfolio> <sites...>")
      .description("[write] Add sites to a portfolio (MCP: add_portfolio_sites)")
      .option("--confirm-large", LARGE_PORTFOLIO_HELP),
  ).action(async (name: string, properties: string[], opts: PortfolioOpts, cmd: Command) => {
    const args = { portfolio: name, properties, confirm_large_portfolio: opts.confirmLarge };
    await runWrite("add_portfolio_sites", args, opts, cmd);
  });

  addFormatFlags(
    portfolio
      .command("remove-sites <portfolio> <sites...>")
      .description("[write] Remove sites from a portfolio (MCP: remove_portfolio_sites)"),
  ).action(async (name: string, properties: string[], opts: OutputOpts, cmd: Command) => {
    await runWrite("remove_portfolio_sites", { portfolio: name, properties }, opts, cmd);
  });

  addFormatFlags(
    portfolio
      .command("delete <portfolio>")
      .description("[write] Delete a portfolio and its annotations (MCP: delete_portfolio)"),
  ).action(async (name: string, opts: OutputOpts, cmd: Command) => {
    await runWrite("delete_portfolio", { portfolio: name }, opts, cmd);
  });
}

interface SegmentOpts extends OutputOpts {
  filters?: unknown[];
  priority?: boolean;
  newName?: string;
}

/** Content groups and topic clusters share one shape: a name plus AND-joined filters. */
function addSegmentCommands(
  program: Command,
  name: string,
  label: string,
  toolSuffix: string,
  nameKey: string,
  matches: string,
): void {
  const segment = program
    .command(name)
    .description(`Create, update or delete a ${label} (list them with \`${name}s\`)`);
  const filtersHelp =
    `JSON array of filters on ${matches}, AND-joined, e.g. ` +
    `'[{"operator":"contains","expression":"a|b"}]'`;

  addFormatFlags(
    segment
      .command("create <site> <name>")
      .description(`[write] Create a ${label} (MCP: create_${toolSuffix})`)
      .requiredOption("--filters <json>", filtersHelp, parseJsonArray)
      .option("--priority <bool>", "mark as priority", coerceBoolean),
  ).action(async (site: string, value: string, opts: SegmentOpts, cmd: Command) => {
    const args = {
      property: site,
      [nameKey]: value,
      filters: opts.filters,
      is_priority: opts.priority,
    };
    await runWrite(`create_${toolSuffix}`, args, opts, cmd);
  });

  addFormatFlags(
    segment
      .command("update <site> <name>")
      .description(`[write] Change a ${label}; omitted fields are kept (MCP: update_${toolSuffix})`)
      .option("--new-name <name>", "rename it")
      .option("--filters <json>", `replacement ${filtersHelp}`, parseJsonArray)
      .option("--priority <bool>", "set or clear the priority flag", coerceBoolean),
  ).action(async (site: string, value: string, opts: SegmentOpts, cmd: Command) => {
    const args = {
      property: site,
      [nameKey]: value,
      new_name: opts.newName,
      filters: opts.filters,
      is_priority: opts.priority,
    };
    await runWrite(`update_${toolSuffix}`, args, opts, cmd);
  });

  addFormatFlags(
    segment
      .command("delete <site> <name>")
      .description(`[write] Delete a ${label} (MCP: delete_${toolSuffix})`),
  ).action(async (site: string, value: string, opts: OutputOpts, cmd: Command) => {
    await runWrite(`delete_${toolSuffix}`, { property: site, [nameKey]: value }, opts, cmd);
  });
}

interface AnnotationOpts extends OutputOpts {
  date?: string;
  title?: string;
  description?: string;
  urls?: string;
  group?: string;
  allPages?: boolean;
}

function annotationTarget(opts: AnnotationOpts): Args {
  if ([opts.urls, opts.group, opts.allPages].filter((value) => value !== undefined).length > 1) {
    throw new Error("use only one of --urls, --group and --all-pages");
  }
  // An empty value (say, an unset shell variable) must not widen the scope to every page.
  if (opts.urls?.trim() === "" || opts.group?.trim() === "") {
    throw new Error("--urls and --group cannot be empty");
  }
  if (opts.urls !== undefined) {
    // URLs may contain commas, so only split where the next URL starts.
    const urls = opts.urls.split(/,(?=\s*https?:\/\/)/i).map((url) => url.trim());
    return { target: "pages", target_urls: urls };
  }
  if (opts.group !== undefined) return { target: "group", target_group: opts.group };
  return opts.allPages ? { target: "all" } : {};
}

function addAnnotationCommands(program: Command): void {
  const annotation = program
    .command("annotation")
    .description("Create, update or delete an annotation (list them with `changes --types annotations`)");

  addFormatFlags(
    annotation
      .command("create <site> <date> <title>")
      .description("[write] Annotate a date; title is at most 40 characters (MCP: create_site_annotation)")
      .option("--description <text>", "annotation body")
      .option("--urls <list>", "apply only to these comma-separated page URLs")
      .option("--group <name>", "apply only to this content group"),
  ).action(async (site: string, date: string, title: string, opts: AnnotationOpts, cmd: Command) => {
    const args = {
      property: site,
      date,
      title,
      description: opts.description,
      ...annotationTarget(opts),
    };
    await runWrite("create_site_annotation", args, opts, cmd);
  });

  addFormatFlags(
    annotation
      .command("update <site> <id>")
      .description("[write] Change an annotation; omitted fields are kept (MCP: update_site_annotation)")
      .option("--date <date>", "new date (YYYY-MM-DD)")
      .option("--title <title>", "new title")
      .option("--description <text>", "new body")
      .option("--urls <list>", "apply only to these comma-separated page URLs")
      .option("--group <name>", "apply only to this content group")
      .option("--all-pages", "apply to every page"),
  ).action(async (site: string, id: string, opts: AnnotationOpts, cmd: Command) => {
    const args = {
      property: site,
      annotation_id: id,
      date: opts.date,
      title: opts.title,
      description: opts.description,
      ...annotationTarget(opts),
    };
    await runWrite("update_site_annotation", args, opts, cmd);
  });

  addFormatFlags(
    annotation
      .command("delete <site> <id>")
      .description("[write] Delete an annotation (MCP: delete_site_annotation)"),
  ).action(async (site: string, id: string, opts: OutputOpts, cmd: Command) => {
    await runWrite("delete_site_annotation", { property: site, annotation_id: id }, opts, cmd);
  });
}

interface RedirectOpts extends OutputOpts {
  redirects?: unknown[];
  from?: string;
  to?: string;
  startDate?: string;
}

function addRedirectCommands(program: Command): void {
  const redirects = program
    .command("redirects")
    .description("Tracked 301 redirects: a redirected page's analytics count toward its target");

  addFormatFlags(
    redirects
      .command("list <site>")
      .description("Redirects tracked on a site (MCP: list_page_redirects)")
      .option("--raw", "emit the upstream envelope instead of rows"),
  ).action(async (site: string, opts: RawOpts, cmd: Command) => {
    const envelope = unwrapToolResult(
      await newClient(cmd.optsWithGlobals()).callTool("list_page_redirects", { property: site }),
    );
    writeOutputOrRaw(envelope, listRows(envelope, "redirects"), opts);
  });

  addFormatFlags(
    redirects
      .command("create <site> [from] [to] [start_date]")
      .description("[write] Track one redirect, or many with --redirects (MCP: create_page_redirects)")
      .option(
        "--redirects <json>",
        'JSON array of {"from","to","start_date"}; all are saved or none',
        parseJsonArray,
      ),
  ).action(
    async (
      site: string,
      from: string | undefined,
      to: string | undefined,
      startDate: string | undefined,
      opts: RedirectOpts,
      cmd: Command,
    ) => {
      if (opts.redirects ? from !== undefined : !startDate) {
        throw new Error("give either <from> <to> <start_date> or --redirects");
      }
      const list = opts.redirects ?? [{ from, to, start_date: startDate }];
      await runWrite("create_page_redirects", { property: site, redirects: list }, opts, cmd);
    },
  );

  addFormatFlags(
    redirects
      .command("update <site> <id_or_url>")
      .description("[write] Change a redirect, found by id or source URL (MCP: update_page_redirect)")
      .option("--from <url>", "new page that redirects")
      .option("--to <url>", "new page it redirects to")
      .option("--start-date <date>", "new date it went live (YYYY-MM-DD)"),
  ).action(async (site: string, target: string, opts: RedirectOpts, cmd: Command) => {
    const args = {
      property: site,
      [isUrl(target) ? "from" : "id"]: target,
      new_from: opts.from,
      new_to: opts.to,
      new_start_date: opts.startDate,
    };
    await runWrite("update_page_redirect", args, opts, cmd);
  });

  addFormatFlags(
    redirects
      .command("delete <site> <ids_or_urls...>")
      .description("[write] Stop tracking redirects, by id or source URL (MCP: delete_page_redirects)"),
  ).action(async (site: string, targets: string[], opts: OutputOpts, cmd: Command) => {
    const from = targets.filter(isUrl);
    const ids = targets.filter((target) => !isUrl(target));
    const args = {
      property: site,
      from: from.length > 0 ? from : undefined,
      ids: ids.length > 0 ? ids : undefined,
    };
    await runWrite("delete_page_redirects", args, opts, cmd);
  });
}

function addSetupCommands(program: Command): void {
  const setup = program
    .command("setup")
    .description("SEO Gets One Click Setup: brand summary, branded keywords, groups and clusters");

  addFormatFlags(
    setup
      .command("status <site>")
      .description("What is set up and prioritized on a site (MCP: get_property_setup)"),
  ).action(async (site: string, opts: OutputOpts, cmd: Command) => {
    const result = await newClient(cmd.optsWithGlobals()).callTool("get_property_setup", {
      property: site,
    });
    writeObject(unwrapToolResult(result), opts);
  });

  addFormatFlags(
    setup
      .command("run <site>")
      .description("[write] Create whatever setup is missing; spends AI credits (MCP: setup_property)"),
  ).action(async (site: string, opts: OutputOpts, cmd: Command) => {
    await runWrite("setup_property", { property: site }, opts, cmd);
  });

  addFormatFlags(
    setup
      .command("prioritize <site>")
      .description(
        "[write] Replace the priority groups and clusters; spends AI credits (MCP: prioritize_property_groups)",
      ),
  ).action(async (site: string, opts: OutputOpts, cmd: Command) => {
    await runWrite("prioritize_property_groups", { property: site }, opts, cmd);
  });
}

export function addManageCommands(program: Command): void {
  addSegmentCommands(program, "group", "content group", "content_group", "group_name", "page URLs");
  addSegmentCommands(
    program,
    "cluster",
    "topic cluster",
    "topic_cluster",
    "cluster_name",
    "search queries",
  );
  addAnnotationCommands(program);
  addRedirectCommands(program);
  addSetupCommands(program);
}
