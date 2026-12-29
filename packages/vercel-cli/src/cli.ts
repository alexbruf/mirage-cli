/**
 * vercel-metrics: a read-only commander.js program over Vercel Observability.
 * `buildProgram()` has no side effects on import and never calls
 * `process.exit`: errors are thrown so in-process runners (Mirage) surface
 * them. Every call is a plain `fetch`, so the program is workerd-safe.
 */
import { Command, Option } from "commander";
import {
  ApiError,
  TOKEN_URL,
  VercelClient,
  type MetricSpec,
  type MetricsQuery,
  type Row,
  type Team,
} from "./client.ts";
import { parseFormat, render } from "./format.ts";
import {
  ai,
  aliases,
  autoGranularity,
  checkDimensions,
  defaultAggregation,
  GRANULARITIES,
  kqlAnd,
  kqlAny,
  kqlEquals,
  kqlPath,
  kqlStatus,
  parseGranularity,
  RESERVED,
  shape,
  timeRange,
  toRows,
  trafficMetrics,
  type BotType,
} from "./query.ts";

export const VERSION = "0.1.0";

type Opts = Record<string, any>;

export function getClient(): VercelClient {
  const token = process.env.VERCEL_TOKEN;
  if (!token) throw new Error(`Missing VERCEL_TOKEN. Create a token at ${TOKEN_URL} and set it in the environment.`);
  return new VercelClient(token);
}

// ---------- options ----------

const collect = (value: string, prev: string[]): string[] => [...prev, ...value.split(",").map((s) => s.trim()).filter(Boolean)];
const collectRaw = (value: string, prev: string[]): string[] => [...prev, value];

function positiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`"${value}" must be a whole number of 1 or more.`);
  return n;
}

const withFormat = (cmd: Command): Command => cmd.option("-f, --format <fmt>", "table | json | jsonl | csv", "table");
const withTeam = (cmd: Command): Command => cmd.option("-t, --team <slug|id>", "team (default: VERCEL_TEAM, or your only team)");

function withScope(cmd: Command, since: string): Command {
  return withFormat(withTeam(cmd))
    .option("-p, --project <name>", "project name, id, team/project, or a vercel.com dashboard URL (default: VERCEL_PROJECT)")
    .option("--all-projects", "every project in the team")
    .option("-s, --since <time>", "start: 90m, 24h, 7d or an ISO date (AI traffic: about 32 days back)", since)
    .option("-u, --until <time>", "end, same forms (default: now)")
    .option("-e, --env <environment>", "production, preview, ...")
    .option("-q, --filter <kql>", "extra KQL filter, repeatable (ANDed)", collectRaw, []);
}

const withLimit = (cmd: Command, n: number): Command => cmd.option("-n, --limit <n>", "most rows (or groups, with time buckets)", positiveInt, n);

function withBots(cmd: Command, detail = true): Command {
  cmd
    .option("-b, --bot <name>", "bot name, e.g. gptbot; repeatable or comma-separated", collect, [])
    .addOption(new Option("--type <type>", "only one kind of bot").choices(["crawler", "assistant"]));
  if (detail) {
    cmd
      .option("--path <path>", "exact request path, or with wildcards: '/blog/*'")
      .option("--status <code>", "HTTP status: 404, 4xx or '>=400'");
  }
  return cmd;
}

// ---------- scope ----------

/** Accepts `project`, `team/project`, or any dashboard URL under a project. */
export function parseProjectRef(ref: string): { team?: string; project: string } {
  const url = /^(?:https?:\/\/)?(?:www\.)?vercel\.com\/([^?#]*)/i.exec(ref);
  const parts = (url ? url[1]! : ref).split("/").filter(Boolean);
  if (url && parts.length < 2) throw new Error(`No project in "${ref}". Expected https://vercel.com/<team>/<project>/...`);
  if (!url && parts.length > 2) throw new Error(`"${ref}" is not a project. Use a name, an id, team/project or a dashboard URL.`);
  if (!parts.length) throw new Error("--project is empty.");
  return parts.length === 1 ? { project: parts[0]! } : { team: parts[0], project: parts[1]! };
}

async function resolveTeam(client: VercelClient, ref: string | undefined): Promise<string> {
  if (ref) return /^team_[A-Za-z0-9]+$/.test(ref) ? ref : (await client.team(ref)).id;
  const teams = await client.teams();
  if (teams.length === 1) return teams[0]!.id;
  if (!teams.length) throw new Error("This token can't see any team. Pass --team, or use a token scoped to the team.");
  throw new Error(`This token can see ${teams.length} teams. Pass --team with one of: ${teams.map((t) => t.slug).join(", ")}.`);
}

async function resolveScope(client: VercelClient, o: Opts): Promise<MetricsQuery["scope"]> {
  if (o.allProjects && o.project) throw new Error("Use --project or --all-projects, not both.");
  const raw: string | undefined = o.allProjects ? undefined : o.project || process.env.VERCEL_PROJECT;
  const ref = raw ? parseProjectRef(raw) : undefined;
  if (!ref && !o.allProjects) throw new Error("Pass --project (see `vercel-metrics projects`) or --all-projects.");
  const ownerId = await resolveTeam(client, o.team || ref?.team || process.env.VERCEL_TEAM);
  // One may be a slug and the other an id, so compare what they resolve to.
  if (o.team && ref?.team && o.team !== ref.team && (await resolveTeam(client, ref.team)) !== ownerId) {
    throw new Error(`--team ${o.team} doesn't match the team in the project (${ref.team}).`);
  }
  if (!ref) return { ownerId };
  if (/^prj_[A-Za-z0-9]+$/.test(ref.project)) return { ownerId, projectIds: [ref.project] };
  try {
    return { ownerId, projectIds: [(await client.project(ownerId, ref.project)).id] };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      throw new Error(`No project "${ref.project}" in this team. List them with \`vercel-metrics projects\`.`);
    }
    throw e;
  }
}

// ---------- output ----------

function print(rows: Row[], o: Opts): void {
  console.log(render(rows, parseFormat(o.format)));
}

async function runQuery(client: VercelClient, q: MetricsQuery, o: Opts, map: (r: Row) => Row = (r) => r): Promise<void> {
  const res = await client.query(q);
  print(toRows(res).map(map), o);
  const range = res.meta?.effectiveTimeRange;
  if (range && parseFormat(o.format) === "table") console.error(`${range.start} to ${range.end} (UTC)`);
  if (res.meta?.sources?.some((s) => s.sampled)) console.error("Sampled data: these numbers are estimates.");
  // With time buckets every bucket of the chosen groups is returned; only groups are cut.
  if (res.pagination?.hasMore) console.error("More rows exist. Raise --limit to see them.");
  else if (q.seriesSelection) console.error(`Showing at most the top ${q.seriesSelection.limit} groups. Raise --limit for more.`);
}

// ---------- program ----------

/** Shared body of every `ai` report. */
async function aiReport(
  o: Opts,
  spec: {
    metrics: Record<string, MetricSpec>;
    formulas?: Record<string, string>;
    filter?: string;
    groupBy?: string[];
    bucketSeconds?: number;
    timeRange?: MetricsQuery["timeRange"];
    rank?: string;
  },
): Promise<void> {
  parseFormat(o.format);
  const filter = kqlAnd([
    spec.filter,
    kqlAny("botName", o.bot ?? []),
    o.path && kqlPath(o.path),
    o.status && kqlStatus(o.status),
    o.env && kqlEquals("environment", o.env),
    ...o.filter,
  ]);
  const range = spec.timeRange ?? timeRange(o.since, o.until);
  const client = getClient();
  const q: MetricsQuery = {
    scope: await resolveScope(client, o),
    timeRange: range,
    metrics: spec.metrics,
    formulas: spec.formulas,
    groupBy: spec.groupBy,
    bucketSeconds: spec.bucketSeconds,
    filter,
  };
  await runQuery(client, shape(q, { rank: spec.rank ?? "requests", limit: o.limit ?? 1 }), o);
}

/** Paths and statuses exist only on the crawler/assistant metrics. */
const needsDetail = (o: Opts): boolean =>
  !!(o.path || o.status) || (o.filter as string[]).some((f) => /requestPath|httpStatus|pathType/.test(f));

export function buildProgram(): Command {
  const program = new Command("vercel-metrics")
    .version(VERSION)
    .description("Read-only Vercel Observability: AI bot traffic and any other metric, from the terminal.");

  withFormat(program.command("teams").description("Teams this token can see")).action(async (o: Opts) => {
    parseFormat(o.format);
    const teams = await getClient().teams();
    print(teams.map((t: Team) => ({ slug: t.slug, name: t.name, plan: t.billing?.plan, id: t.id })), o);
  });

  withFormat(withTeam(program.command("projects").description("Projects in a team")))
    .option("--search <text>", "match on name")
    .action(async (o: Opts) => {
      parseFormat(o.format);
      const client = getClient();
      const team = await resolveTeam(client, o.team || process.env.VERCEL_TEAM);
      const projects = await client.projects(team, o.search);
      print(projects.map((p) => ({ name: p.name, framework: p.framework, id: p.id })), o);
    });

  const aiCmd = program.command("ai").description("AI traffic reports (dashboard: Observability > AI Traffic)");

  withBots(withScope(aiCmd.command("summary").description("Totals: all, crawler, assistant, Markdown and failed requests"), "24h"), true).action(
    async (o: Opts) => {
      if (o.type) throw new Error("summary already splits crawler and assistant. Use --type with the other reports.");
      await aiReport(o, {
        metrics: {
          crawler: ai("crawler"),
          assistant: ai("assistant"),
          markdown: ai("markdown_requests"),
          failed: ai("failed_requests"),
        },
        formulas: { requests: "crawler + assistant" },
      });
    },
  );

  withLimit(withBots(withScope(aiCmd.command("bots").description("Requests by bot"), "24h")), 50).action(async (o: Opts) => {
    await aiReport(o, { ...trafficMetrics(o.type, needsDetail(o)), groupBy: ["botName", "botCategory"] });
  });

  withLimit(withBots(withScope(aiCmd.command("pages").description("Most requested pages, split by crawler and assistant"), "24h")), 50).action(
    async (o: Opts) => {
      await aiReport(o, { ...trafficMetrics(o.type as BotType | undefined, true), groupBy: ["requestPath"] });
    },
  );

  withLimit(withBots(withScope(aiCmd.command("errors").description("Failed AI bot requests by page and status"), "24h")), 50)
    .option("--by-bot", "also split by bot")
    .action(async (o: Opts) => {
      await aiReport(o, {
        metrics: { requests: ai("failed_requests") },
        filter: o.type && kqlEquals("botCategory", `ai_${o.type}`),
        groupBy: ["requestPath", "httpStatus", ...(o.byBot ? ["botName"] : [])],
      });
    });

  withLimit(withBots(withScope(aiCmd.command("markdown").description("Pages AI bots asked for as text/markdown"), "24h")), 50)
    .option("--by-bot", "also split by bot")
    .action(async (o: Opts) => {
      await aiReport(o, {
        metrics: { requests: ai("markdown_requests") },
        filter: o.type && kqlEquals("botCategory", `ai_${o.type}`),
        groupBy: ["requestPath", ...(o.byBot ? ["botName"] : [])],
      });
    });

  withLimit(withBots(withScope(aiCmd.command("trend").description("Requests over time"), "7d")), 5)
    .option("-g, --granularity <size>", `${Object.keys(GRANULARITIES).join(", ")} (default: fits the range)`)
    .option("--by-bot", "one series per bot, for the top --limit bots")
    .action(async (o: Opts) => {
      const detailed = needsDetail(o);
      if (detailed && o.byBot && !o.type) {
        throw new Error("--by-bot with a path or status filter also needs --type crawler or --type assistant.");
      }
      const range = timeRange(o.since, o.until);
      await aiReport(o, {
        ...trafficMetrics(o.type, detailed),
        timeRange: range,
        groupBy: o.byBot ? ["botName"] : undefined,
        bucketSeconds: o.granularity ? parseGranularity(o.granularity) : autoGranularity(range),
      });
    });

  withFormat(withTeam(program.command("schema [search]").description("Metrics you can query, with their fields; search matches ids and descriptions"))).action(
    async (search: string | undefined, o: Opts) => {
      const format = parseFormat(o.format);
      const client = getClient();
      const team = await resolveTeam(client, o.team || process.env.VERCEL_TEAM);
      const metrics = await client.schema(team, { search });
      const flat = format === "table" || format === "csv";
      print(
        metrics.map((m) =>
          !flat
            ? { ...m }
            : search
              ? { id: m.id, unit: m.unit, aggregations: m.aggregations.join(" "), dimensions: m.dimensions.join(" ") }
              : { id: m.id, unit: m.unit, description: m.description },
        ),
        o,
      );
    },
  );

  withLimit(withScope(program.command("query <metrics...>").description("Query any metric (find them with `schema`)"), "24h"), 50)
    .option("-a, --aggregation <fn>", "count, sum, avg, min, max, p50, p75, p90, p95, p99, stddev (default: fits the metric)")
    .option("--unique <field>", "count distinct values of a field instead; repeatable", collect, [])
    .option("--group-by <field>", "split by field; repeatable or comma-separated", collect, [])
    .option("-g, --granularity <size>", `return a time series: ${Object.keys(GRANULARITIES).join(", ")}`)
    .option("--formula <name=expr>", "arithmetic over the metric names in the output, e.g. rate='failed_requests / ai_traffic * 100'; repeatable", collectRaw, [])
    .addOption(new Option("--order <dir>", "sort on the first metric").choices(["asc", "desc"]).default("desc"))
    .action(async (ids: string[], o: Opts) => {
      parseFormat(o.format);
      if (o.aggregation && o.unique.length) throw new Error("Use --aggregation or --unique, not both.");
      const range = timeRange(o.since, o.until);
      const bucketSeconds = o.granularity ? parseGranularity(o.granularity) : undefined;
      const formulas = parseFormulas(o.formula);
      const client = getClient();
      const scope = await resolveScope(client, o);

      const unique = [...new Set(ids)];
      const names = aliases(unique, o.groupBy);
      const clash = Object.keys(formulas ?? {}).find((f) => [...RESERVED, ...names, ...o.groupBy].includes(f));
      if (clash) throw new Error(`--formula "${clash}" is already the name of another column. Pick a different name.`);
      const specs = await Promise.all(
        unique.map(async (id): Promise<MetricSpec> => {
          const found = await client.schema(scope.ownerId, { search: id, activeSince: activeSince(range.start) });
          const m = found.find((x) => x.id === id);
          if (!m) {
            const near = found.slice(0, 10).map((x) => x.id);
            throw new Error(`No metric "${id}".${near.length ? ` Did you mean: ${near.join(", ")}?` : " List them with `vercel-metrics schema`."}`);
          }
          checkDimensions(m, [...o.groupBy, ...o.unique]);
          if (o.unique.length) return { metric: id, aggregation: "unique", dimensions: o.unique };
          if (o.aggregation && !m.aggregations.includes(o.aggregation)) {
            throw new Error(`${id} doesn't support ${o.aggregation}. It supports: ${m.aggregations.join(", ")}.`);
          }
          return { metric: id, aggregation: o.aggregation ?? defaultAggregation(m) };
        }),
      );
      const q: MetricsQuery = {
        scope,
        timeRange: range,
        metrics: Object.fromEntries(names.map((n, i) => [n, specs[i]!])),
        formulas,
        groupBy: o.groupBy.length ? o.groupBy : undefined,
        bucketSeconds,
        filter: kqlAnd([o.env && kqlEquals("environment", o.env), ...o.filter]),
      };
      await runQuery(client, shape(q, { rank: names[0]!, limit: o.limit, direction: o.order }), o);
    });

  program.addHelpText(
    "after",
    `
AI bot traffic:
  vercel-metrics ai summary -p my-team/my-site
  vercel-metrics ai bots    -p https://vercel.com/my-team/my-site/observability/ai-traffic --since 7d
  vercel-metrics ai pages   -p my-team/my-site --bot gptbot,oai-searchbot --path '/blog/*'
  vercel-metrics ai errors  -p my-team/my-site --status 4xx --by-bot
  vercel-metrics ai trend   -p my-team/my-site --since 30d --by-bot -f csv

Any metric:
  vercel-metrics schema ai_traffic
  vercel-metrics query vercel.ai_traffic.crawler.count -p my-team/my-site --group-by botName,requestPath \\
      --filter 'not requestPath:/_next/*'
  vercel-metrics query vercel.ai_traffic.count vercel.ai_traffic.failed_requests.count -p my-team/my-site \\
      --group-by botName --formula 'fail_pct=failed_requests / ai_traffic * 100'

Results are counts and aggregates, not individual log lines. Times are UTC.
Read-only: no command changes anything in Vercel.
Auth: VERCEL_TOKEN (from ${TOKEN_URL}). Most metrics need Observability Plus.
Defaults: VERCEL_TEAM, VERCEL_PROJECT.
`,
  );

  return program;
}

function parseFormulas(pairs: string[]): Record<string, string> | undefined {
  if (!pairs.length) return undefined;
  const out = new Map<string, string>();
  for (const p of pairs) {
    const m = /^([A-Za-z_]\w{0,63})=(.+)$/s.exec(p);
    if (!m) throw new Error(`--formula "${p}" must look like name=expression.`);
    if (out.has(m[1]!)) throw new Error(`--formula "${m[1]}" is defined twice. Give each formula its own name.`);
    out.set(m[1]!, m[2]!.trim());
  }
  return Object.fromEntries(out);
}

/** Custom metrics are only listed if active since this time; Vercel caps it at 90 days. */
function activeSince(start: string): string {
  const floor = Date.now() - 89 * 86_400_000;
  return new Date(Math.min(Math.max(Date.parse(start), floor), Date.now() - 86_400_000)).toISOString();
}
