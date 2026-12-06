// Queued (task_post) is the default for `dfs serp ...` and `dfs keywords
// search-volume`; `--live` keeps the old behaviour; `dfs tasks get` reads the
// results back in exactly the live command's output without billing again.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommander } from "@mirage-cli/core";
import { buildProgram } from "../src/dfs.ts";
import { resolveTaskFamily, tasksGet } from "../src/lib/tasks.ts";

type Task = Record<string, unknown>;
type Sent = { method: string; path: string; tasks: Task[] };

const realFetch = globalThis.fetch;
const saved = {
  login: process.env.DATAFORSEO_LOGIN,
  password: process.env.DATAFORSEO_PASSWORD,
  poll: process.env.DFS_TASKS_POLL_MS,
};
const DEC = new TextDecoder();
const ENC = new TextEncoder();

let sent: Sent[] = [];
/** task id -> how many more task_get calls report it as still queued. */
let queued: Map<string, number>;
/** task_post requests (0-based) that fail outright. */
let failPost: Set<number>;
/** task_get latency: a delay in ms, or hang until the request is aborted. */
let delayMs = 0;
let hang = false;
/** Leave the envelope-level `cost` off task_post responses (per-task costs only). */
let noEnvelopeCost = false;

/** Wait out the configured latency, rejecting like fetch does when the request is aborted. */
function stall(signal?: AbortSignal | null): Promise<void> {
  if (!hang && delayMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = hang ? undefined : setTimeout(resolve, delayMs);
    signal?.addEventListener(
      "abort",
      () => {
        if (timer) clearTimeout(timer);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      },
      { once: true },
    );
  });
}

/** Posted task bodies by id, so task_get can answer for them. */
const posted = new Map<string, { base: string; body: Task }>();

/** The endpoint an API path belongs to, without live/task_post/task_get. */
function baseOf(path: string): string {
  return path.replace(/\/(live|task_post|task_get)(\/.*)?$/, "");
}

/** Same task, same id, whether it ran live or was queued. */
function idFor(base: string, body: Task): string {
  const h = Bun.hash(base + JSON.stringify(body)).toString(16).padStart(16, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-0000-000000000000`;
}

/**
 * One finished task as DataForSEO returns it, from live or task_get: the
 * envelope, the task with its echoed `data`, and a realistic result. Live
 * and task_get get the same fixture, so any difference in what the CLI
 * prints comes from the CLI.
 */
function fixture(base: string, body: Task): Record<string, unknown> {
  const id = idFor(base, body);
  const kw = String(body.keyword ?? "");
  const result = base.includes("search_volume")
    ? ((body.keywords as string[]) ?? []).map((k, i) => ({
        keyword: k,
        spell: null,
        location_code: 2840,
        language_code: "en",
        search_partners: false,
        competition: "LOW",
        competition_index: 12 + i,
        search_volume: 1000 * (i + 1),
        low_top_of_page_bid: 0.5,
        high_top_of_page_bid: 2.25,
        cpc: 1.5,
        monthly_searches: [{ year: 2026, month: 11, search_volume: 900 }],
      }))
    : [
        {
          keyword: kw,
          type: base.split("/")[2] ?? "organic",
          se_domain: "google.com",
          location_code: 2840,
          language_code: "en",
          check_url: `https://www.google.com/search?q=${encodeURIComponent(kw)}`,
          datetime: "2026-12-05 12:00:00 +00:00",
          spell: null,
          item_types: ["organic", "people_also_ask", "related_searches"],
          se_results_count: 123456,
          items_count: 4,
          items: [
            {
              type: "organic", rank_group: 1, rank_absolute: 1, position: "left", xpath: "/html/body/div[1]",
              domain: "one.example", title: "One, with a comma", url: `https://one.example/${kw}`,
              description: 'Says "hello"\nacross lines', breadcrumb: "https://one.example", is_featured_snippet: false,
            },
            {
              type: "people_also_ask", rank_group: 1, rank_absolute: 2, position: "left",
              items: [{ type: "people_also_ask_element", title: `What is ${kw}?`, expanded_element: null }],
            },
            {
              type: "organic", rank_group: 2, rank_absolute: 3, position: "left",
              domain: "two.example", title: "Two", url: `https://two.example/${kw}`, description: null,
            },
            { type: "related_searches", rank_group: 1, rank_absolute: 4, items: [`${kw} tools`, `${kw} guide`] },
          ],
        },
      ];
  return {
    version: "0.1.20261117",
    status_code: 20_000,
    status_message: "Ok.",
    time: "0.1 sec.",
    cost: 0.0006,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [
      {
        id, status_code: 20_000, status_message: "Ok.", time: "0.1 sec.", cost: 0.0006,
        result_count: result.length, path: ["v3", ...base.split("/")], data: body, result,
      },
    ],
  };
}

beforeEach(() => {
  sent = [];
  queued = new Map();
  failPost = new Set();
  posted.clear();
  delayMs = 0;
  hang = false;
  noEnvelopeCost = false;
  process.env.DATAFORSEO_LOGIN = "test@example.com";
  process.env.DATAFORSEO_PASSWORD = "test-password";
  process.env.DFS_TASKS_POLL_MS = "1";
  let postCount = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace(/^\/v3\//, "");
    const method = init.method ?? "GET";
    const tasks = init.body ? (JSON.parse(String(init.body)) as Task[]) : [];
    sent.push({ method, path, tasks });
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    const base = baseOf(path);

    if (path.endsWith("/task_post")) {
      if (failPost.has(postCount++)) return reply({ status_code: 50_000, status_message: "Internal error.", cost: 0 });
      const out = tasks.map((body) => {
        const id = idFor(base, body);
        posted.set(id, { base, body });
        return { id, status_code: 20_100, status_message: "Task Created.", cost: 0.0006, data: body, result: null };
      });
      const envelope = { status_code: 20_000, cost: 0.0006 * out.length, tasks_count: out.length, tasks: out };
      if (noEnvelopeCost) delete (envelope as { cost?: number }).cost;
      return reply(envelope);
    }
    if (path.includes("/live")) return reply(fixture(base, tasks[0]!));
    if (path.includes("/task_get/")) {
      await stall(init.signal);
      const id = path.split("/").pop()!;
      const left = queued.get(id) ?? 0;
      if (left > 0) {
        queued.set(id, left - 1);
        return reply({ status_code: 20_000, cost: 0, tasks: [{ id, status_code: 40_602, status_message: "Task In Queue.", cost: 0, result: null }] });
      }
      const p = posted.get(id);
      if (!p) return reply({ status_code: 20_000, cost: 0, tasks: [{ id, status_code: 40_401, status_message: "Task Not Found.", result: null }] });
      // DataForSEO repeats the post's cost on task_get.
      return reply(fixture(p.base, p.body));
    }
    if (path.endsWith("/tasks_ready")) {
      const ready = [...posted.keys()].map((id) => ({ id, se: "google", se_type: "organic", tag: null }));
      return reply({ status_code: 20_000, cost: 0, tasks: [{ status_code: 20_000, result: ready }] });
    }
    return reply({ status_code: 40_400, status_message: "Not Found." });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of [
    ["DATAFORSEO_LOGIN", saved.login],
    ["DATAFORSEO_PASSWORD", saved.password],
    ["DFS_TASKS_POLL_MS", saved.poll],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** Run argv through @mirage-cli/core, the way the ve-brain Worker runs dfs. */
async function dfs(argv: string[], stdin?: string) {
  const r = await runCommander(buildProgram(), argv, stdin === undefined ? {} : { stdin: ENC.encode(stdin) });
  return { ...r, out: DEC.decode(r.stdout), err: DEC.decode(r.stderr) };
}

/** Post, then forget the requests so assertions see only what follows. */
async function post(argv: string[]): Promise<{ family: string; task_ids: string[]; tasks: Task[] }> {
  const r = await dfs(argv);
  expect(r.exitCode).toBe(0);
  sent = [];
  return JSON.parse(r.out);
}

function keywordsList(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `kw ${i}`);
}

const ORGANIC_BODY = {
  location_name: "United States",
  language_name: "English",
  device: "desktop",
  resolve_goto_urls: true,
  resolve_poisoned_results: true,
};

describe("SERP commands queue by default", () => {
  test("one task per keyword to task_post, with the live body", async () => {
    const r = await dfs(["serp", "google", "organic", "seo", "ppc", "--depth", "10"]);
    expect(r.exitCode).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.path).toBe("serp/google/organic/task_post");
    expect(sent[0]!.tasks).toEqual([
      { ...ORGANIC_BODY, keyword: "seo", depth: 10 },
      { ...ORGANIC_BODY, keyword: "ppc", depth: 10 },
    ]);

    const out = JSON.parse(r.out);
    expect(out.family).toBe("serp/google/organic/regular");
    expect(out.task_ids).toHaveLength(2);
    // The id-to-keyword mapping, in posted order.
    expect(out.tasks).toEqual([
      { id: out.task_ids[0], keyword: "seo" },
      { id: out.task_ids[1], keyword: "ppc" },
    ]);
    expect(out.cost).toBeCloseTo(0.0012);
    expect(out.fetch).toContain(`dfs tasks get serp/google/organic/regular ${out.task_ids.join(" ")}`);
    expect(r.err).toContain("[cost] $0.0012");
    // The post is billed: one report per request.
    expect(r.costs).toEqual([{ provider: "dataforseo", usd: 0.0012, statusCode: 200 }]);
  });

  test("the queued body equals the live body", async () => {
    await dfs(["serp", "google", "organic", "seo", "--depth", "10", "--live"]);
    const live = sent[0]!.tasks[0];
    sent = [];
    await dfs(["serp", "google", "organic", "seo", "--depth", "10"]);
    expect(sent[0]!.tasks[0]).toEqual(live!);
  });

  test("more than 100 keywords are split into requests of at most 100", async () => {
    const r = await dfs(["serp", "google", "organic", ...keywordsList(250)]);
    expect(r.exitCode).toBe(0);
    expect(sent.map((s) => s.tasks.length)).toEqual([100, 100, 50]);
    expect(sent.every((s) => s.path === "serp/google/organic/task_post")).toBe(true);
    expect(JSON.parse(r.out).task_ids).toHaveLength(250);
    expect(r.costs).toHaveLength(3);
  });

  test("--advanced reads back from the advanced variant", async () => {
    const r = await dfs(["serp", "google", "organic", "seo", "--advanced"]);
    expect(sent[0]!.path).toBe("serp/google/organic/task_post");
    expect(JSON.parse(r.out).family).toBe("serp/google/organic/advanced");
  });

  test("the resolve options are task_post fields too, and can be turned off", async () => {
    await dfs(["serp", "google", "organic", "seo", "--resolve-goto-urls", "false", "--resolve-poisoned-results", "false"]);
    expect(sent[0]!.tasks[0]).toMatchObject({ resolve_goto_urls: false, resolve_poisoned_results: false });
    sent = [];
    await dfs(["serp", "google", "news", "seo"]);
    expect(sent[0]!.path).toBe("serp/google/news/task_post");
    expect(sent[0]!.tasks[0]!.resolve_goto_urls).toBe(true);
    expect(sent[0]!.tasks[0]).not.toHaveProperty("resolve_poisoned_results");
  });

  test("every SERP command posts to its own task_post and names a family that resolves", async () => {
    const cases: [string[], string, string][] = [
      [["serp", "google", "maps"], "serp/google/maps/task_post", "serp/google/maps/advanced"],
      [["serp", "google", "news"], "serp/google/news/task_post", "serp/google/news/advanced"],
      [["serp", "google", "images"], "serp/google/images/task_post", "serp/google/images/advanced"],
      [["serp", "youtube", "organic"], "serp/youtube/organic/task_post", "serp/youtube/organic/advanced"],
    ];
    for (const [cmd, path, family] of cases) {
      sent = [];
      const r = await dfs([...cmd, "seo"]);
      expect(sent[0]!.path).toBe(path);
      expect(JSON.parse(r.out).family).toBe(family);
      expect(resolveTaskFamily(family).postPath).toBe(path);
    }
  });

  test("YouTube sends block_depth, which it takes, not depth, which it does not", async () => {
    await dfs(["serp", "youtube", "organic", "seo", "--live"]);
    expect(sent[0]!.tasks[0]).toMatchObject({ keyword: "seo", block_depth: 20 });
    expect(sent[0]!.tasks[0]).not.toHaveProperty("depth");
    sent = [];
    await dfs(["serp", "youtube", "organic", "seo", "--depth", "40"]);
    expect(sent[0]!.tasks[0]).toMatchObject({ block_depth: 40 });
    expect(sent[0]!.tasks[0]).not.toHaveProperty("depth");
  });

  test("a failed request keeps the tasks earlier requests created", async () => {
    failPost.add(1);
    const r = await dfs(["serp", "google", "organic", ...keywordsList(150)]);
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.task_ids).toHaveLength(100);
    expect(out.errors).toHaveLength(50);
    expect(out.errors[0].keyword).toBe("kw 100");
  });

  test("without an envelope cost, the summary sums the task costs, as the cost report does", async () => {
    noEnvelopeCost = true;
    const r = await dfs(["serp", "google", "organic", "seo", "ppc"]);
    expect(r.exitCode).toBe(0);
    expect(r.costs).toEqual([{ provider: "dataforseo", usd: 0.0012, statusCode: 200 }]);
    expect(JSON.parse(r.out).cost).toBe(0.0012);
    expect(r.err).toContain("[cost] $0.0012");
  });

  test("nothing created is an error", async () => {
    failPost.add(0);
    const r = await dfs(["serp", "google", "organic", "seo"]);
    expect(r.exitCode).toBe(1);
    expect(String(r.error)).toContain("50000");
  });
});

describe("--live keeps the old behaviour", () => {
  test("each SERP command hits its old live endpoint", async () => {
    const cases: [string[], string][] = [
      [["serp", "google", "organic"], "serp/google/organic/live/regular"],
      [["serp", "google", "organic", "--advanced"], "serp/google/organic/live/advanced"],
      [["serp", "google", "maps"], "serp/google/maps/live/advanced"],
      [["serp", "google", "news"], "serp/google/news/live/advanced"],
      [["serp", "google", "images"], "serp/google/images/live/advanced"],
      [["serp", "youtube", "organic"], "serp/youtube/organic/live/advanced"],
    ];
    for (const [cmd, path] of cases) {
      sent = [];
      const r = await dfs([...cmd, "seo", "--live"]);
      expect(r.exitCode).toBe(0);
      expect(sent.map((s) => s.path)).toEqual([path]);
      expect(JSON.parse(r.out)[0]).toMatchObject({ type: "organic", rank_group: 1, rank_absolute: 1, domain: "one.example" });
      expect(r.err).toContain("[cost] $0.0006");
    }
  });

  test("a live SERP takes one keyword", async () => {
    const r = await dfs(["serp", "google", "organic", "a", "b", "--live"]);
    expect(r.exitCode).toBe(1);
    expect(String(r.error)).toContain("--live takes one keyword");
    expect(sent).toHaveLength(0);
  });

  test("search-volume --live sends every keyword to live in one task", async () => {
    const r = await dfs(["keywords", "search-volume", "seo", "ppc", "--live"]);
    expect(sent.map((s) => s.path)).toEqual(["keywords_data/google_ads/search_volume/live"]);
    expect(sent[0]!.tasks[0]).toMatchObject({ keywords: ["seo", "ppc"], include_serp_info: false });
    expect(JSON.parse(r.out)).toHaveLength(2);
  });
});

describe("keywords search-volume queues by default", () => {
  test("packs up to 1000 keywords per task, all tasks in one request", async () => {
    const r = await dfs(["keywords", "search-volume", ...keywordsList(2500)]);
    expect(r.exitCode).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe("keywords_data/google_ads/search_volume/task_post");
    expect(sent[0]!.tasks.map((t) => (t.keywords as string[]).length)).toEqual([1000, 1000, 500]);
    expect(sent[0]!.tasks[0]).toMatchObject({ include_serp_info: false, location_name: "United States" });
    const out = JSON.parse(r.out);
    expect(out.family).toBe("keywords_data/google_ads/search_volume");
    expect(out.tasks.map((t: Task) => t.keywords)).toEqual([1000, 1000, 500]);
  });

  test("Labs subcommands stay live", async () => {
    for (const [cmd, path] of [
      [["keywords", "ideas", "seo"], "dataforseo_labs/google/keyword_ideas/live"],
      [["keywords", "suggestions", "seo"], "dataforseo_labs/google/keyword_suggestions/live"],
      [["keywords", "ranked", "example.com"], "dataforseo_labs/google/ranked_keywords/live"],
    ] as const) {
      sent = [];
      await dfs([...cmd]);
      expect(sent.map((s) => s.path)).toEqual([path]);
    }
  });
});

describe("keywords from stdin", () => {
  test("--keywords-file - reads one keyword per line, skipping blanks and repeats", async () => {
    const r = await dfs(["serp", "google", "organic", "first", "--keywords-file", "-"], "seo\n\n  ppc  \r\nseo\nfirst\n");
    expect(r.exitCode).toBe(0);
    expect(sent[0]!.tasks.map((t) => t.keyword)).toEqual(["first", "seo", "ppc"]);
  });

  test("works for search-volume with no positional keywords", async () => {
    const r = await dfs(["keywords", "search-volume", "--keywords-file", "-"], "a\nb\n");
    expect(r.exitCode).toBe(0);
    expect(sent[0]!.tasks[0]!.keywords).toEqual(["a", "b"]);
  });

  test("no keywords at all is an error, not an empty post", async () => {
    const r = await dfs(["serp", "google", "organic", "--keywords-file", "-"], "\n\n");
    expect(r.exitCode).toBe(1);
    expect(String(r.error)).toContain("no keywords given");
    expect(sent).toHaveLength(0);
  });
});

describe("dfs tasks get prints byte for byte what --live prints", () => {
  const FORMATS: string[][] = [
    [],
    ["-o", "json"],
    ["-o", "ndjson"],
    ["-o", "csv"],
    ["-o", "csv", "--columns", "type,rank_group,rank_absolute,domain,url,title,description"],
    ["--full"],
    ["--full", "-o", "csv"],
  ];
  const COMMANDS: string[][] = [
    ["serp", "google", "organic", "seo", "--depth", "10"],
    ["serp", "google", "organic", "seo", "--advanced"],
    ["serp", "google", "news", "seo"],
    ["serp", "google", "maps", "plumber"],
    ["serp", "google", "images", "desk"],
    ["serp", "youtube", "organic", "seo"],
    ["keywords", "search-volume", "seo", "ppc"],
  ];

  for (const cmd of COMMANDS) {
    test(cmd.join(" "), async () => {
      const { family, task_ids } = await post(cmd);
      expect(task_ids).toHaveLength(1);
      for (const fmt of FORMATS) {
        const live = await dfs([...cmd, "--live", ...fmt]);
        const got = await dfs(["tasks", "get", family, ...task_ids, ...fmt]);
        expect(live.exitCode).toBe(0);
        expect(got.exitCode).toBe(0);
        expect(got.out).toBe(live.out);
      }
    });
  }

  test("--full keeps people_also_ask and related_searches", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo"]);
    const full = JSON.parse((await dfs(["tasks", "get", family, ...task_ids, "--full"])).out);
    const types = full.tasks[0].result[0].items.map((i: Task) => i.type);
    expect(types).toEqual(["organic", "people_also_ask", "organic", "related_searches"]);
  });

  test("reads from the right task_get endpoint with GET", async () => {
    const serp = await post(["serp", "google", "organic", "seo"]);
    await dfs(["tasks", "get", serp.family, ...serp.task_ids]);
    expect(sent.map((s) => [s.method, s.path])).toEqual([
      ["GET", `serp/google/organic/task_get/regular/${serp.task_ids[0]}`],
    ]);
    const sv = await post(["keywords", "search-volume", "seo"]);
    await dfs(["tasks", "get", sv.family, ...sv.task_ids]);
    expect(sent.map((s) => [s.method, s.path])).toEqual([
      ["GET", `keywords_data/google_ads/search_volume/task_get/${sv.task_ids[0]}`],
    ]);
  });
});

describe("dfs tasks get", () => {
  test("reports no cost and prints none, though DataForSEO repeats the post's cost", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo", "ppc"]);
    const got = await dfs(["tasks", "get", family, ...task_ids]);
    expect(got.exitCode).toBe(0);
    expect(got.costs).toEqual([]);
    expect(got.err).toBe("");
    expect(JSON.parse(got.out)).toHaveLength(8);

    const ready = await dfs(["tasks", "ready", family]);
    expect(ready.exitCode).toBe(0);
    expect(ready.costs).toEqual([]);
    expect(JSON.parse(ready.out).map((t: Task) => t.id)).toEqual(task_ids);
    expect(sent.find((s) => s.path.endsWith("tasks_ready"))?.path).toBe("serp/google/organic/tasks_ready");
  });

  test("several tasks print their items together, and --full as one envelope", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo", "ppc"]);
    const items = JSON.parse((await dfs(["tasks", "get", family, ...task_ids])).out);
    expect(items.filter((i: Task) => i.type === "organic").map((i: Task) => i.url)).toEqual([
      "https://one.example/seo", "https://two.example/seo", "https://one.example/ppc", "https://two.example/ppc",
    ]);
    const full = JSON.parse((await dfs(["tasks", "get", family, ...task_ids, "--full"])).out);
    expect(full.tasks.map((t: Task) => t.id)).toEqual(task_ids);
    expect(full.tasks_count).toBe(2);
  });

  test("queued tasks are named on stderr with exit status 3; finished ones still print", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo", "ppc"]);
    queued.set(task_ids[1]!, 99);
    const got = await dfs(["tasks", "get", family, ...task_ids]);
    expect(got.exitCode).toBe(3);
    expect(got.err).toContain(`pending: 1 of 2 task(s) not finished, or not fetched before the wait ran out: ${task_ids[1]}`);
    expect(JSON.parse(got.out).map((i: Task) => i.domain).filter(Boolean)).toEqual(["one.example", "two.example"]);
  });

  test("--wait polls until the tasks finish", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo"]);
    queued.set(task_ids[0]!, 2);
    const got = await dfs(["tasks", "get", family, task_ids[0]!, "--wait", "5"]);
    expect(got.exitCode).toBe(0);
    expect(got.err).toBe("");
    expect(sent.filter((s) => s.path.includes("task_get"))).toHaveLength(3);
  });

  test("--wait gives up when it runs out and says what is still pending", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo"]);
    queued.set(task_ids[0]!, 1e9);
    process.env.DFS_TASKS_POLL_MS = "300";
    const started = Date.now();
    const got = await dfs(["tasks", "get", family, task_ids[0]!, "--wait", "1"]);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(got.exitCode).toBe(3);
    expect(got.err).toContain("pending: 1 of 1");
  });

  test("ids can come from stdin, one per line", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo", "ppc"]);
    const got = await dfs(["tasks", "get", family, "--ids-file", "-"], task_ids.join("\n") + "\n");
    expect(got.exitCode).toBe(0);
    expect(JSON.parse(got.out)).toHaveLength(8);
  });

  test("--ids-file takes the queued command's JSON, family included", async () => {
    const r = await dfs(["serp", "google", "organic", "seo", "ppc"]);
    const got = await dfs(["tasks", "get", "--ids-file", "-"], r.out);
    expect(got.exitCode).toBe(0);
    expect(JSON.parse(got.out)).toHaveLength(8);
    const clash = await dfs(["tasks", "get", "serp/google/news/advanced", "--ids-file", "-"], r.out);
    expect(String(clash.error)).toContain("does not match");
  });

  test("--with-task tags each item with its task and keyword", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo", "ppc"]);
    const items = JSON.parse((await dfs(["tasks", "get", family, ...task_ids, "--with-task"])).out);
    expect(items.map((i: Task) => i.task_keyword)).toEqual(["seo", "seo", "seo", "seo", "ppc", "ppc", "ppc", "ppc"]);
    expect(items[0].task_id).toBe(task_ids[0]);
  });

  test("a task that does not exist is an error", async () => {
    const got = await dfs(["tasks", "get", "serp/google/organic/regular", "00000000-0000-0000-0000-999999999999"]);
    expect(got.exitCode).toBe(1);
    expect(String(got.error)).toContain("40401");
  });
});

describe("--wait is a hard ceiling", () => {
  test("a slow API cannot hold the call past the wait: unfetched tasks come back pending", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", ...keywordsList(100)]);
    delayMs = 400; // ten batches of ten would take 4s
    const started = Date.now();
    const r = await tasksGet(family, task_ids, { waitSecs: 1, minRequestMs: 200 });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1800);
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.pending.length).toBeGreaterThan(0);
    expect(r.results.length + r.pending.length).toBe(100);
    // Finished first, in order; the rest are named.
    expect(r.results.map((t) => t.id)).toEqual(task_ids.slice(0, r.results.length));
    expect(r.pending).toEqual(task_ids.slice(r.results.length));
  });

  test("a request that hangs is cut off at the deadline and its tasks stay pending", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", ...keywordsList(15)]);
    hang = true;
    const started = Date.now();
    const r = await tasksGet(family, task_ids, { waitSecs: 1, minRequestMs: 200 });
    expect(Date.now() - started).toBeLessThan(1600);
    expect(r.results).toEqual([]);
    expect(r.pending).toEqual(task_ids);
  });

  test("without --wait there is one pass and no polling", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", ...keywordsList(25)]);
    queued.set(task_ids[3]!, 1);
    const got = await dfs(["tasks", "get", family, ...task_ids]);
    expect(got.exitCode).toBe(3);
    expect(sent.filter((s) => s.path.includes("task_get"))).toHaveLength(25);
    expect(JSON.parse(got.out)).toHaveLength(24 * 4);
  });

  test("a wait shorter than the poll interval still polls once more", async () => {
    const { family, task_ids } = await post(["serp", "google", "organic", "seo"]);
    queued.set(task_ids[0]!, 1);
    process.env.DFS_TASKS_POLL_MS = "5000";
    const started = Date.now();
    const got = await dfs(["tasks", "get", family, task_ids[0]!, "--wait", "1"]);
    expect(Date.now() - started).toBeLessThan(2500);
    expect(got.exitCode).toBe(0);
    expect(sent.filter((s) => s.path.includes("task_get"))).toHaveLength(2);
    expect(JSON.parse(got.out)).toHaveLength(4);
  });
});

describe("dfs tasks get --out-dir", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dfs-tasks-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("one file per task, each what --live prints for that keyword", async () => {
    const cmd = ["serp", "google", "organic", "--depth", "10"];
    const posted = await post([...cmd, "best shoes", "seo"]);
    const got = await dfs(["tasks", "get", posted.family, ...posted.task_ids, "--out-dir", dir, "--name", "serp-{n}.json"]);
    expect(got.exitCode).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["serp-1.json", "serp-2.json"]);
    expect(JSON.parse(got.out)).toEqual([
      { n: 1, id: posted.task_ids[0], keyword: "best shoes", file: `${dir}/serp-1.json`, items: 4 },
      { n: 2, id: posted.task_ids[1], keyword: "seo", file: `${dir}/serp-2.json`, items: 4 },
    ]);
    for (const [i, kw] of ["best shoes", "seo"].entries()) {
      const live = await dfs([...cmd, kw, "--live"]);
      expect(readFileSync(join(dir, `serp-${i + 1}.json`), "utf8")).toBe(live.out);
    }
  });

  test("the default name uses the keyword, and -o / --full apply per file", async () => {
    const posted = await post(["serp", "google", "organic", "Best Shoes!", "seo"]);
    await dfs(["tasks", "get", posted.family, ...posted.task_ids, "--out-dir", dir, "--full"]);
    expect(readdirSync(dir).sort()).toEqual(["1-best-shoes.json", "2-seo.json"]);
    const live = await dfs(["serp", "google", "organic", "seo", "--live", "--full"]);
    expect(readFileSync(join(dir, "2-seo.json"), "utf8")).toBe(live.out);
  });

  test("a task without a single keyword is named by id", async () => {
    const posted = await post(["keywords", "search-volume", "seo", "ppc"]);
    await dfs(["tasks", "get", posted.family, ...posted.task_ids, "--out-dir", dir, "--name", "{slug}.csv", "-o", "csv"]);
    expect(readdirSync(dir)).toEqual([`${posted.task_ids[0]}.csv`]);
  });

  test("names stay unique when a suffix would hit a name already taken", async () => {
    // Copilot's case: FOO collides with foo.json, and a position suffix
    // (foo-3.json) would overwrite the first task's file. Then foo-2 collides
    // with the foo-2.json FOO took, so the suffix has to keep counting.
    const posted = await post(["serp", "google", "organic", "foo-3", "foo", "FOO", "foo-2"]);
    const got = await dfs(["tasks", "get", posted.family, ...posted.task_ids, "--out-dir", dir, "--name", "{slug}.json"]);
    expect(got.exitCode).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["foo-2-2.json", "foo-2.json", "foo-3.json", "foo.json"]);
    const urlIn = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"))[0].url;
    expect(urlIn("foo-3.json")).toBe("https://one.example/foo-3");
    expect(urlIn("foo.json")).toBe("https://one.example/foo");
    expect(urlIn("foo-2.json")).toBe("https://one.example/FOO");
    expect(urlIn("foo-2-2.json")).toBe("https://one.example/foo-2");
    expect(JSON.parse(got.out).map((f: Task) => String(f.file).split("/").pop())).toEqual([
      "foo-3.json", "foo.json", "foo-2.json", "foo-2-2.json",
    ]);
  });

  test("a name that would leave the folder is refused", async () => {
    const posted = await post(["serp", "google", "organic", "seo"]);
    const got = await dfs(["tasks", "get", posted.family, ...posted.task_ids, "--out-dir", dir, "--name", "../{n}.json"]);
    expect(got.exitCode).toBe(1);
    expect(String(got.error)).toContain("plain file name");
  });
});

describe("task families", () => {
  test("resolve against the spec, with or without a result variant", () => {
    expect(resolveTaskFamily("serp/google/organic/regular").getPath("abc")).toBe("serp/google/organic/task_get/regular/abc");
    expect(resolveTaskFamily("/v3/serp/google/organic/advanced/").readyPath).toBe("serp/google/organic/tasks_ready");
    expect(resolveTaskFamily("keywords_data/google_ads/search_volume").getPath("abc")).toBe(
      "keywords_data/google_ads/search_volume/task_get/abc",
    );
    // Anything with a task_get works, e.g. a task posted with `dfs raw`.
    expect(resolveTaskFamily("keywords_data/google_trends/explore").getPath("abc")).toBe(
      "keywords_data/google_trends/explore/task_get/abc",
    );
  });

  test("reject what cannot be fetched", () => {
    expect(() => resolveTaskFamily("serp/google/organic")).toThrow("serp/google/organic/regular");
    expect(() => resolveTaskFamily("dataforseo_labs/google/keyword_ideas")).toThrow("no task_get endpoint");
    expect(() => resolveTaskFamily("serp/google/organic/task_get/regular")).toThrow("drop the task_post/task_get/live part");
    expect(() => resolveTaskFamily("serp/../user_data")).toThrow("invalid task family");
    expect(() => resolveTaskFamily("serp/google/organic/regular").getPath("../x")).toThrow("invalid task id");
  });
});
