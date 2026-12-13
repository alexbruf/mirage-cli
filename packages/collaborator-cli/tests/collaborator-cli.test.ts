import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { buildProgram, ROUTES } from "../src/cli.ts";
import { CollaboratorClient } from "../src/client.ts";
import { CREATOR_FILTERS } from "../src/filters.ts";

const spec = JSON.parse(readFileSync(join(import.meta.dir, "../openapi/collaborator.json"), "utf8"));

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: any;
}

type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };

let calls: Call[] = [];
let handler: (c: Call) => Reply = () => ({ json: {} });
const realFetch = globalThis.fetch;
const realEnv = { key: process.env.COLLABORATOR_API_KEY, base: process.env.COLLABORATOR_API_BASE_URL };

function reply(r: Reply): Response {
  return new Response(r.json === undefined ? "" : JSON.stringify(r.json), {
    status: r.status ?? 200,
    headers: { "content-type": "application/json", ...(r.headers ?? {}) },
  });
}

beforeEach(() => {
  calls = [];
  handler = () => ({ json: {} });
  process.env.COLLABORATOR_API_KEY = "test-key";
  delete process.env.COLLABORATOR_API_BASE_URL;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return reply(handler(call));
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realEnv.key === undefined) delete process.env.COLLABORATOR_API_KEY;
  else process.env.COLLABORATOR_API_KEY = realEnv.key;
  if (realEnv.base === undefined) delete process.env.COLLABORATOR_API_BASE_URL;
  else process.env.COLLABORATOR_API_BASE_URL = realEnv.base;
});

async function run(...args: string[]): Promise<{ out: string; err: string; error?: Error }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => void out.push(a.map(String).join(" "));
  console.error = (...a: unknown[]) => void err.push(a.map(String).join(" "));
  try {
    await buildProgram().parseAsync(["node", "collaborator", ...args]);
    return { out: out.join("\n"), err: err.join("\n") };
  } catch (e) {
    return { out: out.join("\n"), err: err.join("\n"), error: e as Error };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const page = (items: unknown[], p: number, count: number, extra: object = {}) => ({
  items,
  pagination: { total_count: items.length * count, page_size: items.length, page: p, page_count: count },
  ...extra,
});

const cartItem = (id: number, valid: boolean, amount: string) => ({
  cart_item_id: id,
  creator_id: id + 1000,
  domain: `site${id}.example`,
  is_valid: valid,
  writing_type: "owner",
  project_id: 12,
  folder_id: 34,
  task_data: {
    anchors: [{ anchor: "old", url: "https://old.example" }],
    article_id: null,
    auto_approve_article: false,
    keywords: [],
    task_description: "old brief",
    writing_language_id: null,
  },
  options: { announcement: false, extended_insurance: true, special_topics: false },
  price_details: { total_item_price: { amount, currency: "USD" } },
});

describe("auth and base URL", () => {
  test("sends X-Api-Key to the default base URL", async () => {
    handler = () => ({ json: { account_role: "customer", tools: [] } });
    const r = await run("whoami");
    expect(r.error).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.toString()).toBe("https://collaborator.pro/api/v2/public/me/capabilities");
    expect(calls[0]!.headers["x-api-key"]).toBe("test-key");
    expect(JSON.parse(r.out).account_role).toBe("customer");
  });

  test("COLLABORATOR_API_BASE_URL overrides the base URL; --language is passed through", async () => {
    process.env.COLLABORATOR_API_BASE_URL = "https://staging.example/api/v2/public/";
    await run("projects", "--language", "de");
    expect(calls[0]!.url.toString()).toBe("https://staging.example/api/v2/public/project/list?language=de");
  });

  test("missing key throws a hint and sends nothing", async () => {
    delete process.env.COLLABORATOR_API_KEY;
    const r = await run("whoami");
    expect(r.error?.message).toContain("Missing COLLABORATOR_API_KEY");
    expect(r.error?.message).toContain("https://collaborator.pro/user/api");
    expect(r.error?.message).toContain("confirmed email");
    expect(calls).toHaveLength(0);
  });

  test("writes carry an Idempotency-Key; reads don't", async () => {
    handler = () => ({ json: { cart_item_id: 1, summary: {} } });
    await run("cart", "add", "61204");
    await run("cart", "add", "61204", "--idempotency-key", "fixed-key");
    await run("whoami");
    expect(calls[0]!.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]!.body).toEqual({ creator_id: 61204 });
    expect(calls[1]!.headers["idempotency-key"]).toBe("fixed-key");
    expect(calls[2]!.headers["idempotency-key"]).toBeUndefined();
  });
});

describe("creators search", () => {
  test("maps kebab-case flags to the API's query params", async () => {
    handler = () => ({ json: page([], 1, 1) });
    const r = await run(
      "creators", "search",
      "--country-ids", "233,1", "--country-ids", "5",
      "--keywords", "crypto",
      "--ahrefs-dr-min", "40", "--price-max", "299.5",
      "--semrush-org-traffic-min", "1000",
      "--nofollow", "dofollow", "--google-news", "yes", "--add-system", "1m",
      "--with-insurance", "--url", "news",
      "--sort", "-ahrefs_dr", "--per-page", "100", "--page", "2",
    );
    expect(r.error).toBeUndefined();
    const q = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe("/api/v2/public/creator/list");
    expect(q.getAll("country_ids[]")).toEqual(["233", "1", "5"]);
    expect(q.getAll("keywords[]")).toEqual(["crypto"]);
    expect(q.get("ahrefs_dr_min")).toBe("40");
    expect(q.get("price_max")).toBe("299.5");
    expect(q.get("semrush_org_traffic_min")).toBe("1000");
    expect(q.get("nofollow")).toBe("0");
    expect(q.get("google_news")).toBe("1");
    expect(q.get("add_system")).toBe("3");
    expect(q.get("with_insurance")).toBe("1");
    expect(q.get("url")).toBe("news");
    expect(q.get("sort")).toBe("-ahrefs_dr");
    expect(q.get("per_page")).toBe("100");
    expect(q.get("page")).toBe("2");
    expect(q.has("exchange")).toBe(false);
  });

  test("rejects bad values before calling the API", async () => {
    expect((await run("creators", "search", "--ahrefs-dr-min", "lots")).error?.message).toContain("--ahrefs-dr-min");
    expect((await run("creators", "search", "--semrush-rank-min", "1.5")).error?.message).toContain("whole number");
    expect((await run("creators", "search", "--nofollow", "maybe")).error?.message).toContain("dofollow");
    expect((await run("creators", "search", "--sort", "-bogus")).error?.message).toContain("Invalid --sort");
    expect(calls).toHaveLength(0);
  });

  test("every /creator/list filter in the spec has a flag", () => {
    const specParams = (spec.paths["/creator/list"].get.parameters as any[])
      .filter((p) => p.name && p.name !== "sort")
      .map((p) => p.name)
      .sort();
    expect(CREATOR_FILTERS.map((f) => f.param).sort()).toEqual(specParams);
  });

  test("table output shows slim columns with the article price", async () => {
    handler = () => ({
      json: page(
        [
          {
            id: 61204,
            url: "trailnotes.example",
            dr: 52,
            traffic: 1200,
            organic_traffic: 900,
            placement_speed: 3,
            country: [{ id: 233, name: "United States" }],
            site_languages: [{ id: 1, name: "English" }],
            prices: [{ format_id: 1, price_total: { amount: "120.00", currency: "USD" }, link_type: "dofollow", number_of_links: 2 }],
            description: "long text that table mode drops",
          },
        ],
        1,
        1,
      ),
    });
    const r = await run("creators", "search");
    expect(r.out).toContain("trailnotes.example");
    expect(r.out).toContain("120.00 USD");
    expect(r.out).toContain("United States");
    expect(r.out).not.toContain("long text");
    expect(r.err).toContain("1 of 1 · page 1/1");
  });
});

describe("lists and paging", () => {
  test("--all follows every page and json keeps full objects", async () => {
    handler = (c) => {
      const p = Number(c.url.searchParams.get("page") ?? 1);
      return { json: page([{ id: p * 10, status_code: "new", extra: { deep: true } }], p, 3) };
    };
    const r = await run("deals", "list", "--all", "-f", "json", "--status", "new,ready", "--project", "7");
    expect(r.error).toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.url.searchParams.get("page"))).toEqual([null, "2", "3"]);
    expect(calls[0]!.url.searchParams.get("per_page")).toBe("100");
    expect(calls[0]!.url.searchParams.getAll("statuses[]")).toEqual(["new", "ready"]);
    expect(calls[0]!.url.searchParams.getAll("projects[]")).toEqual(["7"]);
    const rows = JSON.parse(r.out);
    expect(rows.map((x: any) => x.id)).toEqual([10, 20, 30]);
    expect(rows[0].extra).toEqual({ deep: true });
  });

  test("--max-pages stops early and says so", async () => {
    handler = (c) => {
      const p = Number(c.url.searchParams.get("page") ?? 1);
      return { json: page([{ id: p }], p, 9) };
    };
    const r = await run("deals", "list-owner", "--all", "--max-pages", "2", "--found", "0");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.get("found")).toBe("0");
    expect(r.err).toContain("more pages remain");
  });

  test("dictionaries unwrap items and filter by name", async () => {
    handler = () => ({ json: { items: [{ id: 1, name: "Ukraine" }, { id: 233, name: "United States" }] } });
    const r = await run("dict", "countries", "united", "-f", "jsonl");
    expect(r.out.trim()).toBe(JSON.stringify({ id: 233, name: "United States" }));
    await run("dict", "regions", "233");
    expect(calls[1]!.url.searchParams.get("country_id")).toBe("233");
  });
});

describe("errors and retries", () => {
  test("Problem Details map to [status] detail (field: messages)", async () => {
    handler = () => ({
      status: 422,
      json: {
        title: "Unprocessable Entity",
        status: 422,
        detail: "One or more parameters failed validation.",
        errors: { foo: ["Unknown query parameter."], per_page: ["Must be 20, 40, 60 or 100."] },
      },
    });
    const r = await run("articles", "list");
    expect(r.error?.message).toBe(
      "[422] One or more parameters failed validation. (foo: Unknown query parameter.; per_page: Must be 20, 40, 60 or 100.)",
    );
  });

  test("403 explains API access and confirmed email", async () => {
    handler = () => ({ status: 403, json: { title: "Forbidden", status: 403, detail: "Email not confirmed." } });
    const r = await run("cart", "add", "5");
    expect(r.error?.message).toContain("[403] Email not confirmed.");
    expect(r.error?.message).toContain("confirmed email");
  });

  test("429 honours Retry-After (capped) and keeps the same Idempotency-Key", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const seen: Call[] = [];
    const client = new CollaboratorClient("k", {
      sleep: async (ms) => void sleeps.push(ms),
      fetch: async (url, init) => {
        seen.push({ method: init?.method ?? "GET", url: new URL(url), headers: init?.headers as any, body: init?.body });
        n += 1;
        if (n === 1) return reply({ status: 429, headers: { "retry-after": "5" }, json: { status: 429 } });
        if (n === 2) return reply({ status: 429, headers: { "retry-after": "999" }, json: { status: 429 } });
        if (n === 3) return reply({ status: 503, json: { status: 503 } });
        return reply({ json: { ok: true } });
      },
    });
    const res = await client.request("POST", "/cart/add", { body: { creator_id: 1 } });
    expect(res).toEqual({ ok: true });
    expect(sleeps).toEqual([5000, 60000, 8000]);
    const keys = seen.map((c) => (c.headers as Record<string, string>)["Idempotency-Key"]);
    expect(new Set(keys).size).toBe(1);
  });

  test("gives up after 3 retries", async () => {
    const client = new CollaboratorClient("k", {
      sleep: async () => {},
      fetch: async () => reply({ status: 429, json: { title: "Too Many Requests", status: 429 } }),
    });
    await expect(client.get("/me/capabilities")).rejects.toThrow("[429] Too Many Requests");
  });
});

describe("money and destructive actions need --yes", () => {
  const cart = [cartItem(1, true, "120.00"), cartItem(2, true, "80.50"), cartItem(3, false, "10.00")];

  test("cart complete without --yes previews and sends no POST", async () => {
    handler = () => ({ json: page(cart, 1, 1, { summary: { total_price_ready: { amount: "200.50", currency: "USD" } } }) });
    const r = await run("cart", "complete", "--all-valid");
    expect(r.error?.message).toBe("Nothing was bought. Re-run with --yes to pay 200.50 USD.");
    expect(r.out).toContain("site1.example");
    expect(r.out).toContain("site2.example");
    expect(r.out).not.toContain("site3.example");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("cart complete --yes orders the named positions", async () => {
    handler = (c) =>
      c.method === "GET" ? { json: page(cart, 1, 1) } : { json: { success: true, processed_deals: [], total_frozen: {} } };
    const r = await run("cart", "complete", "2", "--yes");
    expect(r.error).toBeUndefined();
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url.pathname).toBe("/api/v2/public/cart/complete");
    expect(post.body).toEqual({ cart_item_ids: [2] });
  });

  test("cart complete refuses positions that aren't ready or aren't in the cart", async () => {
    handler = () => ({ json: page(cart, 1, 1) });
    expect((await run("cart", "complete", "3", "--yes")).error?.message).toContain("is_valid false");
    expect((await run("cart", "complete", "99", "--yes")).error?.message).toContain("Not in your cart: 99");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("--max-pages and --page must be whole numbers of 1 or more", async () => {
    for (const args of [["--all", "--max-pages", "0"], ["--all", "--max-pages", "abc"], ["--page", "0"]]) {
      const r = await run("creators", "search", ...args);
      expect(r.error?.message).toMatch(/whole number of 1 or more/);
    }
    expect(calls).toHaveLength(0);
  });

  test("cart complete never pays for a partially read cart", async () => {
    // The cart reports more pages than the fetch cap (50 x 100 positions).
    handler = (c) => ({ json: page(cart, Number(c.url.searchParams.get("page") ?? 1), 51) });
    const r = await run("cart", "complete", "--all-valid", "--yes");
    expect(r.error?.message).toContain("could not be read in full");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("cart remove and deal actions need --yes", async () => {
    expect((await run("cart", "remove", "1", "2")).error?.message).toContain("--yes");
    expect((await run("deals", "action", "5", "approve")).error?.message).toContain("--yes");
    expect((await run("deals", "action", "5", "cancel")).error?.message).toContain("--reason is required");
    expect((await run("deals", "action-owner", "5", "reject", "--reason", "other")).error?.message).toContain("--yes");
    expect(calls).toHaveLength(0);

    handler = () => ({ json: { success: true, deal_id: 5, new_status_code: "reject_client" } });
    await run("deals", "action", "5", "cancel", "--reason", "other", "--reason-other", "changed plans", "--yes");
    expect(calls[0]!.body).toEqual({ deal_id: 5, action: "cancel", reason: "other", reason_other: "changed plans" });
    await run("cart", "remove", "1,2", "--yes");
    expect(calls[1]!.method).toBe("DELETE");
    expect(calls[1]!.body).toEqual({ cart_item_ids: [1, 2] });
  });

  test("api: GET runs, writes need --yes, full URLs are refused", async () => {
    handler = () => ({ json: { items: [] } });
    await run("api", "get", "/deal/list", "-q", "statuses[]=new", "-q", "statuses[]=ready");
    expect(calls[0]!.url.searchParams.getAll("statuses[]")).toEqual(["new", "ready"]);
    const w = await run("api", "POST", "/cart/complete", "-d", '{"cart_item_ids":[1]}');
    expect(w.error?.message).toContain("--yes");
    expect(calls).toHaveLength(1);
    const u = await run("api", "GET", "https://evil.example/steal");
    expect(u.error?.message).toContain("not a full URL");
    expect(calls).toHaveLength(1);
    await run("api", "POST", "/cart/add", "-d", '{"creator_id":3}', "--yes");
    expect(calls[1]!.body).toEqual({ creator_id: 3 });
  });
});

describe("cart update", () => {
  test("starts from the position's current settings and applies flags on top", async () => {
    handler = (c) => (c.method === "GET" ? { json: page([cartItem(7, false, "50.00")], 1, 1) } : { json: { item: {}, summary: {} } });
    const r = await run(
      "cart", "update", "7",
      "--task", "new brief",
      "--anchor", "hiking backpacks|https://acme.example/backpacks",
      "--announcement", "--no-extended-insurance",
    );
    expect(r.error).toBeUndefined();
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).toEqual({
      cart_item_id: 7,
      project_id: 12,
      folder_id: 34,
      writing_type: "owner",
      task_description: "new brief",
      anchors: [{ anchor: "hiking backpacks", url: "https://acme.example/backpacks" }],
      keywords: [],
      auto_approve_article: false,
      options: { announcement: true, extended_insurance: false, special_topics: false },
    });
  });

  test("--replace sends only what you pass and needs the required fields", async () => {
    const r = await run("cart", "update", "7", "--replace", "--project-id", "1");
    expect(r.error?.message).toContain("folder_id");
    expect(calls).toHaveLength(0);
  });
});

describe("articles create", () => {
  test("reads the body from --file", async () => {
    const dir = join(import.meta.dir, "..", "node_modules", ".tmp-collab-test");
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "a.html");
    writeFileSync(file, "<p>Hello <a href='https://x.example'>x</a></p>");
    handler = () => ({ json: { id: 1, status: "moderation" } });
    const r = await run(
      "articles", "create", "--project-id", "12", "--title", "T", "--slug", "t",
      "--content-language", "en", "--file", file,
    );
    rmSync(dir, { recursive: true, force: true });
    expect(r.error).toBeUndefined();
    expect(calls[0]!.body.content_html).toContain("Hello");
    expect(calls[0]!.body.project_id).toBe(12);
    expect("meta_title" in calls[0]!.body).toBe(false);
  });
});

describe("spec coverage", () => {
  test("every spec route has exactly one command, and every command exists", () => {
    const specRoutes = Object.entries(spec.paths as Record<string, Record<string, unknown>>)
      .flatMap(([path, ops]) =>
        Object.keys(ops)
          .filter((m) => ["get", "post", "put", "delete", "patch"].includes(m))
          .map((m) => `${m.toUpperCase()} ${path}`),
      )
      .sort();
    expect(ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(specRoutes);

    const program = buildProgram();
    const find = (cmd: Command, names: string[]): Command | undefined => {
      if (!names.length) return cmd;
      const next = cmd.commands.find((c) => c.name() === names[0] || c.aliases().includes(names[0]!));
      return next ? find(next, names.slice(1)) : undefined;
    };
    for (const r of ROUTES) expect(find(program, r.command.split(" "))?.name()).toBe(r.command.split(" ").at(-1));
  });
});
