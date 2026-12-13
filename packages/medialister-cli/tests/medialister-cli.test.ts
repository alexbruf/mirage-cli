import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildProgram, externalChargeLine, offerQuery } from "../src/cli.ts";
import { ApiError, MedialisterClient, idOf, iri, retryAfterMs, toPage } from "../src/client.ts";

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: Call) => Response | Promise<Response>;

const realFetch = globalThis.fetch;
const realLog = console.log;
const realError = console.error;
let calls: Call[] = [];
let out: string[] = [];
let err: string[] = [];

function mockFetch(handler: Handler): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    const call = { method: init?.method ?? "GET", url: new URL(String(input)), headers, body };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/ld+json", ...headers },
  });
}

async function run(...args: string[]): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  for (const c of program.commands) c.exitOverride();
  await program.parseAsync(["node", "medialister", ...args]);
}

beforeEach(() => {
  calls = [];
  out = [];
  err = [];
  process.env.MEDIALISTER_API_KEY = "test-key";
  delete process.env.MEDIALISTER_API_BASE_URL;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.error = realError;
});

describe("client", () => {
  test("sends the apikey header and ld+json accept to the default base URL", async () => {
    mockFetch(() => json({ "hydra:member": [] }));
    await run("balance");
    expect(calls[0]!.url.origin).toBe("https://api.medialister.com");
    expect(calls[0]!.url.pathname).toBe("/api/balances");
    expect(calls[0]!.headers.apikey).toBe("test-key");
    expect(calls[0]!.headers.accept).toBe("application/ld+json");
  });

  test("MEDIALISTER_API_BASE_URL overrides the base URL", async () => {
    process.env.MEDIALISTER_API_BASE_URL = "https://staging.example.com/";
    mockFetch(() => json({ "hydra:member": [] }));
    await run("balance");
    expect(calls[0]!.url.toString()).toBe("https://staging.example.com/api/balances");
  });

  test("url() only follows absolute links on the API's own origin", () => {
    const client = new MedialisterClient({ apiKey: "k" });
    expect(client.url("https://api.medialister.com/api/orders?page=2")).toBe(
      "https://api.medialister.com/api/orders?page=2",
    );
    expect(() => client.url("https://attacker.example/api/orders")).toThrow(/Refusing to send the API key/);
    expect(() => client.url("//attacker.example/x")).toThrow(/Refusing to send the API key/);
  });

  test("missing key throws a hint instead of exiting", async () => {
    delete process.env.MEDIALISTER_API_KEY;
    await expect(run("balance")).rejects.toThrow(/MEDIALISTER_API_KEY.*API keys/s);
  });

  test("PATCH bodies are merge-patch+json, POST bodies ld+json", async () => {
    mockFetch(() => json({}));
    await run("orders", "send-to-review", "abc");
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.headers["content-type"]).toBe("application/merge-patch+json");
    expect(calls[0]!.body).toEqual({});
    calls = [];
    await run("projects", "create", "Acme");
    expect(calls[0]!.headers["content-type"]).toBe("application/ld+json");
    expect(calls[0]!.body).toEqual({ name: "Acme" });
  });

  test("errors map to [status] hydra:description with violations", async () => {
    mockFetch(() =>
      json(
        {
          "hydra:description": "name: This value should not be blank.",
          violations: [{ propertyPath: "name", message: "This value should not be blank." }],
        },
        422,
      ),
    );
    const e = await run("projects", "create", "x").catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe("[422] name: This value should not be blank.");
  });

  test("violations are appended when the description does not repeat them", () => {
    mockFetch(() =>
      json({ "hydra:description": "Invalid data", violations: [{ propertyPath: "qty", message: "Too many" }] }, 422),
    );
    const c = new MedialisterClient({ apiKey: "k" });
    return expect(c.get("/api/x")).rejects.toThrow("[422] Invalid data; qty: Too many");
  });

  test("429 is retried after Retry-After, up to 3 times", async () => {
    let n = 0;
    mockFetch(() => (++n < 3 ? json({ "hydra:description": "slow down" }, 429, { "retry-after": "0" }) : json({ ok: 1 })));
    const c = new MedialisterClient({ apiKey: "k", sleep: async () => {} });
    expect(await c.get<unknown>("/api/offers")).toEqual({ ok: 1 });
    expect(calls).toHaveLength(3);
  });

  test("429 gives up after 3 retries", async () => {
    mockFetch(() => json({ "hydra:description": "slow down" }, 429, { "retry-after": "1" }));
    const waits: number[] = [];
    const c = new MedialisterClient({ apiKey: "k", sleep: async (ms) => void waits.push(ms) });
    await expect(c.get("/api/offers")).rejects.toThrow(/\[429\] slow down/);
    expect(calls).toHaveLength(4);
    expect(waits).toEqual([1000, 1000, 1000]);
  });

  test("retryAfterMs caps at 60s and handles junk", () => {
    expect(retryAfterMs("5")).toBe(5000);
    expect(retryAfterMs("600")).toBe(60000);
    expect(retryAfterMs(null)).toBe(2000);
    expect(retryAfterMs("nonsense")).toBe(0);
  });

  test("iri and idOf accept ids, IRIs and URLs", () => {
    expect(iri("formats", "abc")).toBe("/api/formats/abc");
    expect(iri("formats", "/api/formats/abc")).toBe("/api/formats/abc");
    expect(iri("formats", "https://api.medialister.com/api/formats/abc")).toBe("/api/formats/abc");
    expect(idOf("/api/orders/xyz")).toBe("xyz");
    expect(idOf("xyz")).toBe("xyz");
  });

  test("toPage unwraps hydra collections", () => {
    const p = toPage({
      "hydra:member": [{ id: 1 }],
      "hydra:totalItems": 5,
      "hydra:view": { "hydra:next": "/api/orders?page=2" },
    });
    expect(p).toEqual({ items: [{ id: 1 }], total: 5, next: "/api/orders?page=2" });
  });
});

describe("offers search", () => {
  test("maps kebab-case flags to the spec's query params", async () => {
    mockFetch(() => json({ "hydra:member": [] }));
    await run(
      "offers",
      "search",
      "fintech",
      "--location",
      "United States",
      "--ahrefs-dr-min",
      "50",
      "--price-max",
      "300",
      "--permanent-placement",
      "--sort-by",
      "ahrefsDr",
      "--per-page",
      "25",
      "--page",
      "2",
    );
    const q = Object.fromEntries(calls[0]!.url.searchParams);
    expect(calls[0]!.url.pathname).toBe("/api/offers");
    expect(q).toEqual({
      q: "fintech",
      location: "United States",
      ahrefsDrMin: "50",
      priceMax: "300",
      permanentPlacement: "true",
      sortBy: "ahrefsDr",
      perPage: "25",
      page: "2",
    });
  });

  test("offerQuery drops unset filters", () => {
    expect(offerQuery(undefined, { withVideo: false })).toEqual({ q: undefined });
  });

  test("--per-page above 100 is refused locally", async () => {
    mockFetch(() => json({ "hydra:member": [] }));
    await expect(run("offers", "search", "--per-page", "200")).rejects.toThrow(/at most 100/);
    expect(calls).toHaveLength(0);
  });

  test("table output picks columns from nested metrics", async () => {
    mockFetch(() =>
      json({
        "hydra:member": [
          {
            id: "o1",
            formatType: "Article",
            price: "250.00",
            mediaProject: { name: "TechDaily" },
            seoMetric: { ahrefsDr: 61, semrushOrganicTraffic: 1200, audience: 50000, mai: 40 },
            options: { hyperlinksAmount: 2, hyperlinksType: "do-follow" },
          },
        ],
      }),
    );
    await run("offers", "search", "tech");
    const table = out.join("\n");
    expect(table).toContain("TechDaily");
    expect(table).toContain("2 do-follow");
    expect(table).not.toContain("seoMetric");
  });
});

describe("paging", () => {
  test("--all follows hydra:next", async () => {
    mockFetch((c) =>
      c.url.searchParams.get("page") === "2"
        ? json({ "hydra:member": [{ id: "b", publicId: "Q2" }] })
        : json({ "hydra:member": [{ id: "a", publicId: "Q1" }], "hydra:view": { "hydra:next": "/api/orders?page=2" } }),
    );
    await run("orders", "list", "--all", "-f", "json");
    expect(calls).toHaveLength(2);
    expect(JSON.parse(out.join("\n")).map((o: { id: string }) => o.id)).toEqual(["a", "b"]);
  });

  test("--max-pages stops early and a table hints at the next page", async () => {
    mockFetch(() => json({ "hydra:member": [{ id: "a" }], "hydra:view": { "hydra:next": "/api/orders?page=9" } }));
    await run("orders", "list", "--all", "--max-pages", "3", "-f", "json");
    expect(calls).toHaveLength(3);
    calls = [];
    await run("orders", "list");
    expect(calls).toHaveLength(1);
    expect(err.join("\n")).toContain("next page");
  });

  test("repeated --tag sends tags[]", async () => {
    mockFetch(() => json({ "hydra:member": [] }));
    await run("orders", "list", "--tag", "Seen By Media", "--tag", "Team Processing", "--per-page", "50");
    expect(calls[0]!.url.searchParams.getAll("tags[]")).toEqual(["Seen By Media", "Team Processing"]);
    expect(calls[0]!.url.searchParams.get("itemsPerPage")).toBe("50");
  });
});

describe("orders", () => {
  test("a public number resolves to the order id through search", async () => {
    mockFetch((c) =>
      c.url.pathname === "/api/orders"
        ? json({ "hydra:member": [{ id: "uuid-1", publicId: "Q26030039" }] })
        : json({ id: "uuid-1" }),
    );
    await run("orders", "get", "Q26030039");
    expect(calls[0]!.url.searchParams.get("search")).toBe("Q26030039");
    expect(calls[1]!.url.pathname).toBe("/api/orders/uuid-1");
  });

  test("update-content sends title and HTML body", async () => {
    mockFetch(() => json({}));
    await run("orders", "update-content", "o1", "--title", "Hello", "--body", "<p>Hi</p>");
    expect(calls[0]!.url.pathname).toBe("/api/orders/o1/update-content");
    expect(calls[0]!.body).toEqual({ contentRevision: { title: "Hello", body: "<p>Hi</p>" } });
  });

  test("approve-link and cancel need --yes", async () => {
    mockFetch(() => json({}));
    await expect(run("orders", "approve-link", "o1")).rejects.toThrow(/--yes/);
    await expect(run("orders", "cancel", "o1")).rejects.toThrow(/--yes/);
    expect(calls).toHaveLength(0);
    await run("orders", "cancel", "o1", "--reason", "late", "--yes");
    expect(calls[0]!.body).toEqual({ declineReason: "late" });
  });

  test("reject-link --message posts to the chat first", async () => {
    mockFetch(() => json({}));
    await run("orders", "reject-link", "o1", "--message", "Fix the anchor");
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "POST /api/chat_messages",
      "PATCH /api/orders/o1/reject-link-placement",
    ]);
    expect(calls[0]!.body).toEqual({ order: "/api/orders/o1", content: "Fix the anchor" });
  });
});

describe("cart", () => {
  const cartHandler: Handler = (c) => {
    if (c.url.pathname === "/api/balances")
      return json({ "hydra:member": [{ type: 0, organization: { id: "org-1", name: "Acme" } }] });
    if (c.url.pathname === "/api/carts/c1")
      return json({ status: 0, subTotal: "200.00", clientFee: "20.00", total: "220.00", topUpQuote: { amount: "70.00" }, remainingBalance: "-70.00" });
    if (c.url.pathname === "/api/carts/c1/cart_items")
      return json({ "hydra:member": [{ id: "i1", price: "200.00", currency: { name: "USD" }, product: { id: "f1", formatType: "Article" } }] });
    return json({ id: "c1", status: 1 });
  };

  test("checkout without --yes previews and sends no POST", async () => {
    mockFetch(cartHandler);
    await expect(run("cart", "checkout", "c1")).rejects.toThrow("Nothing was bought. Re-run with --yes to pay 220.00 USD.");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.find((c) => c.url.pathname === "/api/carts/c1")!.url.searchParams.get("organizationId")).toBe("org-1");
    expect(out.join("\n")).toContain("total 220.00 USD");
  });

  test("checkout --yes pays with the inferred organization IRI", async () => {
    mockFetch(cartHandler);
    await run("cart", "checkout", "c1", "--yes");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url.pathname).toBe("/api/carts/c1/checkout");
    expect(post.body).toEqual({ organization: "/api/organizations/org-1" });
  });

  test("external-checkout preview says what the card pays", async () => {
    mockFetch(cartHandler);
    await expect(run("cart", "external-checkout", "c1", "--customer", "cust-9")).rejects.toThrow(/Nothing was bought/);
    expect(out.join("\n")).toContain("card will be charged at least 70.00 USD");
    expect(out.join("\n")).toContain("plus the top-up service fee");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("external charge uses the available-balance shortfall, not the overdraft-net quote", () => {
    const usd = (v: unknown) => `${v} USD`;
    // Overdraft makes the quote smaller than the real shortfall; fee rate 3% comes from the quote.
    const line = externalChargeLine(
      { remainingBalance: "-100.00", topUpQuote: { amount: "50.00", serviceFee: "1.50", totalCharge: "51.50" } },
      usd,
    );
    expect(line).toContain("about 103.00 USD");
    expect(line).toContain("estimate");
    expect(externalChargeLine({ remainingBalance: "0" }, usd)).toContain("will not be charged");
    expect(externalChargeLine({ remainingBalance: "-0.20" }, usd)).toContain("at least 0.50 USD");
    expect(externalChargeLine({}, usd)).toContain("card charge unknown");
  });

  test("402 at checkout explains that nothing was charged", async () => {
    mockFetch((c) => (c.method === "POST" ? json({ "hydra:description": "Card declined" }, 402) : cartHandler(c)));
    await expect(
      run("cart", "external-checkout", "c1", "--customer", "x", "--organization", "org-1", "--yes"),
    ).rejects.toThrow(/\[402\] Card declined \(.*nothing was charged/);
  });

  test("several organizations need --organization", async () => {
    mockFetch(() =>
      json({
        "hydra:member": [
          { type: 0, organization: { id: "a", name: "A" } },
          { type: 0, organization: { id: "b", name: "B" } },
        ],
      }),
    );
    await expect(run("cart", "checkout", "c1")).rejects.toThrow(/--organization.*A \(a\), B \(b\)/);
  });

  test("add sends the offer IRI, qty and campaign", async () => {
    mockFetch(() => json({}));
    await run("cart", "add", "c1", "f1", "--qty", "2", "--campaign", "camp");
    expect(calls[0]!.body).toEqual({ product: "/api/formats/f1", qty: 2, campaign: "/api/campaigns/camp" });
  });

  test("add and add-batch require --campaign (the API requires it since 2026-12-08)", () => {
    const cart = buildProgram().commands.find((c) => c.name() === "cart")!;
    for (const name of ["add", "add-batch"]) {
      const opt = cart.commands.find((c) => c.name() === name)!.options.find((o) => o.long === "--campaign")!;
      expect(opt.mandatory).toBe(true);
    }
  });

  test("add-batch sends every offer and the campaign", async () => {
    mockFetch(() => json({}));
    await run("cart", "add-batch", "c1", "f1", "f2", "--campaign", "camp");
    expect(calls[0]!.body).toEqual({
      cartItems: [{ product: "/api/formats/f1" }, { product: "/api/formats/f2" }],
      campaign: "/api/campaigns/camp",
    });
  });

  test("update-items builds one entry per item", async () => {
    mockFetch(() => json({}));
    await run("cart", "update-items", "i1", "i2", "--exclude");
    expect(calls[0]!.body).toEqual({
      cartItems: [
        { cartItem: "/api/cart_items/i1", excluded: true },
        { cartItem: "/api/cart_items/i2", excluded: true },
      ],
    });
  });
});

describe("api", () => {
  test("GET runs without --yes and repeats query params", async () => {
    mockFetch(() => json({ ok: true }));
    await run("api", "GET", "orders", "-q", "tags[]=a", "-q", "tags[]=b");
    expect(calls[0]!.url.pathname).toBe("/api/orders");
    expect(calls[0]!.url.searchParams.getAll("tags[]")).toEqual(["a", "b"]);
  });

  test("refuses full URLs, so the key never leaves the API host", async () => {
    mockFetch(() => json({}));
    for (const path of ["https://attacker.example/x", "//attacker.example/x", "HTTP://attacker.example"]) {
      await expect(run("api", "GET", path)).rejects.toThrow(/not a full URL/);
    }
    expect(calls).toHaveLength(0);
  });

  test("POST needs --yes", async () => {
    mockFetch(() => json({}));
    await expect(run("api", "POST", "/api/carts")).rejects.toThrow(/--yes/);
    expect(calls).toHaveLength(0);
    await run("api", "POST", "/api/carts", "--yes", "-d", '{"a":1}');
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.body).toEqual({ a: 1 });
  });
});

describe("campaigns", () => {
  test("create maps enum names and project IRI", async () => {
    mockFetch(() => json({}));
    await run(
      "campaigns",
      "create",
      "--name",
      "Q2",
      "--goal",
      "seo",
      "--project",
      "p1",
      "--budget",
      "medium",
      "--publishing-period",
      "quarter",
    );
    expect(calls[0]!.body).toEqual({
      name: "Q2",
      goal: "seo",
      defaultProject: "/api/default_projects/p1",
      budget: 2,
      publishingPeriod: 3,
    });
  });
});
