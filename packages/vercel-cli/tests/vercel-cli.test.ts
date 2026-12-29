import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildProgram, parseProjectRef } from "../src/cli.ts";
import { VercelClient } from "../src/client.ts";
import { aliases, checkDimensions, defaultAggregation, kqlPath, kqlStatus, timeRange } from "../src/query.ts";

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: any;
}
type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };

const TEAM = "team_abc123";
const ENV = ["VERCEL_TOKEN", "VERCEL_TEAM", "VERCEL_PROJECT"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;

const metric = (id: string, dimensions: string[], extra = {}) => ({
  id, kind: "system", description: id, unit: "count", aggregations: ["count"], dimensions, ...extra,
});
const METRICS = [
  metric("vercel.ai_traffic.count", ["projectId", "environment", "botName", "botCategory"]),
  metric("vercel.ai_traffic.failed_requests.count", ["botName", "requestPath", "httpStatus"]),
  metric("vercel.function_invocation.function_duration_ms", ["route"], { unit: "milliseconds", aggregations: ["sum", "avg", "p95"] }),
];

let calls: Call[] = [];
let result: any;
let override: ((c: Call) => Reply | undefined) | undefined;

function route(c: Call): Reply {
  const o = override?.(c);
  if (o) return o;
  const p = c.url.pathname;
  if (p === "/v2/teams") return { json: { teams: [{ id: TEAM, slug: "acme" }], pagination: { next: null } } };
  if (p === "/v2/teams/acme") return { json: { id: TEAM, slug: "acme" } };
  if (p === "/v9/projects") return { json: { projects: [{ id: "prj_1", name: "site" }], pagination: { next: null } } };
  if (p === "/v9/projects/site") return { json: { id: "prj_1", name: "site" } };
  if (p === "/v1/observability/metrics/schema") {
    const s = c.url.searchParams.get("search") ?? "";
    return { json: { metrics: METRICS.filter((m) => m.id.includes(s)), pagination: { hasMore: false, nextCursor: null } } };
  }
  if (p === "/v1/observability/metrics") return { json: result };
  return { status: 404, json: { error: { code: "not_found", message: "Not found." } } };
}

beforeEach(() => {
  calls = [];
  override = undefined;
  result = { summary: [{ dimensions: { botName: "gptbot" }, values: { requests: 7 } }], pagination: { hasMore: false, nextCursor: null } };
  for (const k of ENV) delete process.env[k];
  process.env.VERCEL_TOKEN = "test-token";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const r = route(call);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function run(...args: string[]): Promise<{ out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    await buildProgram().parseAsync(["node", "vercel-metrics", ...args]);
  } finally {
    console.log = log;
    console.error = error;
  }
  return { out: out.join("\n"), err: err.join("\n") };
}
const sent = () => calls.find((c) => c.method === "POST")!.body;
const P = ["-p", "acme/site"];

describe("read-only", () => {
  const ALLOWED = [
    /^GET \/v2\/teams(\/[^/]+)?$/,
    /^GET \/v9\/projects(\/[^/]+)?$/,
    /^GET \/v1\/observability\/metrics\/schema$/,
    /^POST \/v1\/observability\/metrics$/,
  ];
  const COMMANDS = [
    ["teams"], ["projects"], ["schema"],
    ["ai", "summary", ...P], ["ai", "bots", ...P], ["ai", "pages", ...P], ["ai", "errors", ...P],
    ["ai", "markdown", ...P], ["ai", "trend", ...P],
    ["query", "vercel.ai_traffic.count", ...P],
  ];

  test("every command calls only allowlisted read routes, on Vercel's API host", async () => {
    for (const c of COMMANDS) await run(...c);
    for (const c of calls) {
      expect(c.url.origin).toBe("https://api.vercel.com");
      expect(ALLOWED.some((a) => a.test(`${c.method} ${c.url.pathname}`))).toBe(true);
      expect(c.headers.get("authorization")).toBe("Bearer test-token");
    }
  });

  test("the list above covers every command, so a new one can't skip the check", () => {
    const leaves = buildProgram().commands.flatMap((c) =>
      c.commands.length ? c.commands.map((s) => `${c.name()} ${s.name()}`) : [c.name()],
    );
    const covered = COMMANDS.map((c) => (c[0] === "ai" ? `ai ${c[1]}` : c[0]!));
    expect(covered.sort()).toEqual(leaves.sort());
  });

  test("a project name can't escape its route", async () => {
    await run("ai", "bots", "-t", "acme", "-p", "..").catch(() => {});
    for (const c of calls) expect(ALLOWED.some((a) => a.test(`${c.method} ${c.url.pathname}`))).toBe(true);
  });
});

describe("scope", () => {
  test("parses names, team/project and dashboard URLs", () => {
    expect(parseProjectRef("site")).toEqual({ project: "site" });
    expect(parseProjectRef("acme/site")).toEqual({ team: "acme", project: "site" });
    expect(parseProjectRef("https://vercel.com/acme/site/observability/ai-traffic?x=1")).toEqual({ team: "acme", project: "site" });
    expect(() => parseProjectRef("https://vercel.com/acme")).toThrow("No project");
    expect(() => parseProjectRef("a/b/c")).toThrow("not a project");
  });

  test("resolves ids and sends them", async () => {
    await run("ai", "bots", ...P);
    expect(sent().scope).toEqual({ ownerId: TEAM, projectIds: ["prj_1"] });
  });

  test("needs a project or --all-projects", async () => {
    await expect(run("ai", "bots")).rejects.toThrow("--all-projects");
    await run("ai", "bots", "--all-projects");
    expect(sent().scope).toEqual({ ownerId: TEAM });
  });

  test("asks for a team when the token sees several", async () => {
    override = (c) => (c.url.pathname === "/v2/teams" ? { json: { teams: [{ id: "a", slug: "one" }, { id: "b", slug: "two" }] } } : undefined);
    await expect(run("ai", "bots", "-p", "site")).rejects.toThrow("one, two");
  });

  test("--team and the project's team may be an id and a slug, but must match", async () => {
    await run("ai", "bots", "-t", TEAM, ...P);
    expect(sent().scope.ownerId).toBe(TEAM);
    override = (c) => (c.url.pathname === "/v2/teams/other" ? { json: { id: "team_other", slug: "other" } } : undefined);
    await expect(run("ai", "bots", "-t", "other", ...P)).rejects.toThrow("doesn't match");
  });

  test("missing token", async () => {
    delete process.env.VERCEL_TOKEN;
    await expect(run("teams")).rejects.toThrow("Missing VERCEL_TOKEN");
  });
});

describe("ai reports", () => {
  test("bots uses the cheap metric until a path or status is involved", async () => {
    await run("ai", "bots", ...P, "--type", "crawler");
    expect(sent().metrics).toEqual({ requests: { metric: "vercel.ai_traffic.count", aggregation: "count" } });
    expect(sent().filter).toBe('botCategory:"ai_crawler"');
    calls = [];
    await run("ai", "bots", ...P, "--path", "/blog/*");
    expect(Object.keys(sent().metrics)).toEqual(["crawler", "assistant"]);
    expect(sent().formulas).toEqual({ requests: "crawler + assistant" });
    expect(sent().filter).toBe("requestPath:/blog/*");
    calls = [];
    await run("ai", "bots", ...P, "-q", "httpStatus >= 400");
    expect(Object.keys(sent().metrics)).toEqual(["crawler", "assistant"]);
  });

  test("combines filters", async () => {
    await run("ai", "pages", ...P, "--bot", "gptbot,claudebot", "--status", "4xx", "--env", "production", "-q", "a:1 or b:2");
    expect(sent().filter).toBe(
      '((botName:"gptbot" or botName:"claudebot")) and ((httpStatus >= 400 and httpStatus <= 499)) and (environment:"production") and (a:1 or b:2)',
    );
  });

  test("trend buckets time and ranks bots", async () => {
    result = { summary: [], series: [{ timestamp: "2026-12-01T00:00:00.000Z", dimensions: { botName: "gptbot" }, values: { requests: 3 } }] };
    const r = await run("ai", "trend", ...P, "--by-bot", "-n", "2", "-f", "csv");
    expect(sent().bucketSeconds).toBe(86_400);
    expect(sent().seriesSelection).toEqual({ limit: 2, mode: "exact", rankBy: [{ metric: "requests", direction: "desc" }] });
    expect(sent().rowLimit).toBeUndefined();
    expect(r.out).toBe("timestamp,botName,requests\n2026-12-01T00:00:00.000Z,gptbot,3");
    await expect(run("ai", "trend", ...P, "--by-bot", "--path", "/a")).rejects.toThrow("--type");
  });

  test("says when rows were cut", async () => {
    result.pagination.hasMore = true;
    expect((await run("ai", "bots", ...P, "-f", "json")).err).toContain("Raise --limit");
  });
});

describe("query", () => {
  test("refuses a field the metric doesn't have, before querying", async () => {
    await expect(run("query", "vercel.ai_traffic.count", ...P, "--group-by", "requestPath")).rejects.toThrow("can't be grouped by requestPath");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("several metrics with a formula", async () => {
    await run("query", "vercel.ai_traffic.count", "vercel.ai_traffic.failed_requests.count", ...P,
      "--group-by", "botName", "--formula", "pct=failed_requests / ai_traffic * 100", "-n", "3");
    expect(sent()).toMatchObject({
      metrics: { ai_traffic: { metric: "vercel.ai_traffic.count" }, failed_requests: { metric: "vercel.ai_traffic.failed_requests.count" } },
      formulas: { pct: "failed_requests / ai_traffic * 100" },
      orderBy: [{ metric: "ai_traffic", direction: "desc" }],
      rowLimit: 3,
    });
  });

  test("refuses two formulas with one name", async () => {
    await expect(run("query", "vercel.ai_traffic.count", ...P, "--formula", "r=ai_traffic", "--formula", "r=ai_traffic * 2")).rejects.toThrow("defined twice");
    expect(calls).toEqual([]);
  });

  test("refuses a formula named like another column", async () => {
    for (const name of ["ai_traffic", "project", "timestamp", "botName"]) {
      await expect(run("query", "vercel.ai_traffic.count", ...P, "--group-by", "botName", "--formula", `${name}=1`)).rejects.toThrow("another column");
    }
  });

  test("allows attributes only on custom metrics", () => {
    const custom = metric("db.time", ["route"], { kind: "custom" }) as any;
    expect(() => checkDimensions(custom, ["attributes/'plan'", "attributes.plan"])).not.toThrow();
    expect(() => checkDimensions(METRICS[0] as any, ["attributes/'plan'"])).toThrow("can't be grouped");
  });

  test("unknown metric or aggregation", async () => {
    await expect(run("query", "ai_traffic", ...P)).rejects.toThrow("Did you mean: vercel.ai_traffic.count");
    await expect(run("query", "vercel.ai_traffic.count", ...P, "-a", "p95")).rejects.toThrow("doesn't support p95");
  });

  test("repeated options don't leak between runs of one program", async () => {
    const program = buildProgram();
    const { log, error } = console;
    console.log = console.error = () => {};
    try {
      await program.parseAsync(["node", "x", "ai", "bots", ...P, "--bot", "gptbot"]);
      calls = [];
      await program.parseAsync(["node", "x", "ai", "bots", ...P]);
    } finally {
      console.log = log;
      console.error = error;
    }
    expect(sent().filter).toBeUndefined();
  });
});

describe("helpers", () => {
  test("times", () => {
    const now = Date.parse("2026-12-29T18:00:00.987Z");
    expect(timeRange("24h", undefined, now)).toEqual({ start: "2026-12-28T18:00:00Z", end: "2026-12-29T18:00:00Z" });
    expect(timeRange("2026-12-01", "2026-12-02", now)).toEqual({ start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" });
    expect(() => timeRange("yesterday", undefined, now)).toThrow("--since");
    expect(() => timeRange("1h", "2h", now)).toThrow("earlier");
  });

  test("KQL", () => {
    expect(kqlPath('/a"b')).toBe('requestPath:"/a\\"b"');
    expect(() => kqlPath("/a b*")).toThrow("percent-encode");
    expect(kqlStatus(">=400")).toBe("httpStatus >= 400");
    expect(() => kqlStatus("40")).toThrow("--status");
  });

  test("aliases stay unique", () => {
    expect(aliases(["vercel.ai_traffic.count", "vercel.a.x.count", "vercel.b.x.count", "db.time-ms"])).toEqual(["ai_traffic", "x", "b_x", "time_ms"]);
    expect(aliases(["constructor.count", "timestamp.count", "db.project"])).toEqual(["constructor_2", "timestamp_2", "db_project"]);
    expect(aliases(["app.route"], ["route"])).toEqual(["app_route"]);
  });

  test("default aggregation", () => {
    expect(METRICS.map((m) => defaultAggregation(m as any))).toEqual(["count", "count", "avg"]);
  });
});

describe("client", () => {
  const client = (replies: Response[], slept: number[] = []) =>
    new VercelClient("t", { fetch: async () => replies.shift()!, sleep: async (ms) => void slept.push(ms) });

  test("waits for a short Retry-After, gives up on a long one", async () => {
    const slept: number[] = [];
    const ok = Response.json({ teams: [] });
    expect(await client([new Response("{}", { status: 429, headers: { "retry-after": "2" } }), ok], slept).teams()).toEqual([]);
    expect(slept).toEqual([2000]);
    await expect(client([new Response("{}", { status: 429, headers: { "retry-after": "7200" } })]).teams()).rejects.toThrow("quota");
  });

  test("explains a plan error", async () => {
    await expect(client([Response.json({ error: { message: "Upgrade needed." } }, { status: 402 })]).teams()).rejects.toThrow(
      "[402] Upgrade needed. This data or time range needs a higher plan. Most metrics need Observability Plus.",
    );
  });
});
