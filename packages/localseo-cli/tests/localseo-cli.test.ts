import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { runCommander } from "@mirage-cli/core";
import { buildProgram } from "../src/cli.ts";

const decoder = new TextDecoder();
const originalFetch = globalThis.fetch;
const originalKey = process.env.LOCALSEO_API_KEY;

interface Seen {
  url: string;
  auth: string | null;
  redirect: string;
  name: string;
  args: Record<string, unknown>;
}

function stub(respond: (seen: Seen) => Response | Promise<Response>): Seen[] {
  const calls: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const body = (await request.json()) as { params: { name: string; arguments: Record<string, unknown> } };
    const seen = {
      url: request.url,
      auth: request.headers.get("authorization"),
      redirect: String(init?.redirect),
      name: body.params.name,
      args: body.params.arguments,
    };
    calls.push(seen);
    return respond(seen);
  }) as typeof fetch;
  return calls;
}

const reply = (...parts: unknown[]) =>
  Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: { content: parts.map((part) => ({ type: "text", text: typeof part === "string" ? part : JSON.stringify(part) })) },
  });
const quote = (extra: Record<string, unknown> = {}) => ({
  status: "confirmation_required",
  estimate: { estimatedMicros: 98000, estimatedUsd: 0.098, enoughBalance: true, ...extra },
  message: "Nothing was run.",
});
/** Behaves like the server: a price until `confirm` is true. */
const paidServer = (result: unknown = { runId: "r1" }) => (seen: Seen) =>
  reply(seen.args.confirm === true ? result : quote());

const program = () => buildProgram({ LOCALSEO_API_KEY: "lss_test" });
async function localseo(argv: string[], p: Command = program()) {
  const result = await runCommander(p, argv);
  return { ...result, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.LOCALSEO_API_KEY;
  else process.env.LOCALSEO_API_KEY = originalKey;
});

describe("requests", () => {
  test("go to the fixed MCP endpoint with the key", async () => {
    const calls = stub(() => reply({ businesses: [], count: 0 }));
    const r = await localseo(["businesses", "list", "--query", "roof", "--archived"]);
    expect(r.exitCode).toBe(0);
    expect(calls).toEqual([{
      url: "https://localseo.to/api/mcp",
      auth: "Bearer lss_test",
      redirect: "manual",
      name: "list_businesses",
      args: { query: "roof", includeArchived: true },
    }]);
  });

  test("use the key bound to the program, never the process one", async () => {
    process.env.LOCALSEO_API_KEY = "lss_other";
    const calls = stub(() => reply({}));
    await localseo(["account"]);
    expect(calls[0]!.auth).toBe("Bearer lss_test");
    const r = await localseo(["account"], buildProgram({ LOCALSEO_API_KEY: null }));
    expect(r.exitCode).toBe(1);
    expect(r.err).toContain("Missing API key");
    expect(calls).toHaveLength(1);
    await localseo(["account"], buildProgram());
    expect(calls[1]!.auth).toBe("Bearer lss_other");
  });

  test("no flag can set a key or a host", () => {
    const flags = (c: Command): string[] => [...c.options.map((o) => o.long ?? ""), ...c.commands.flatMap(flags)];
    expect(flags(program()).filter((f) => /key$|token|url$|host/.test(f)).sort()).toEqual(["--url"]);
  });

  test("a redirect is an error and is not followed", async () => {
    const calls = stub(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }));
    const r = await localseo(["account"]);
    expect(r.exitCode).toBe(1);
    expect(calls).toHaveLength(1);
  });
});

describe("spending", () => {
  const paid: Array<[string, string[]]> = [
    ["search_businesses", ["businesses", "search", "Acme", "--near", "Austin TX"]],
    ["create_grid", ["grids", "create", "b1", "plumber", "--size", "7", "--radius", "3"]],
    ["run_grid_scan", ["grids", "scan", "g1"]],
    ["run_audit", ["audits", "run", "b1", "plumber"]],
    ["scan_citations", ["citations", "scan", "b1"]],
    ["run_citation_audit", ["citations", "run-audit", "b1"]],
    ["run_citation_gap", ["citations", "gap", "b1", "plumber"]],
  ];

  test.each(paid)("%s only prints the price without --confirm", async (name, argv) => {
    const calls = stub(paidServer());
    const r = await localseo(argv);
    expect(r.exitCode).toBe(0);
    expect(calls.map((c) => c.name)).toEqual([name]);
    expect(calls[0]!.args).not.toHaveProperty("confirm");
    expect(JSON.parse(r.out).status).toBe("confirmation_required");
    expect(r.costs).toEqual([]);
  });

  test.each(paid)("%s asks the price, then runs once with --confirm", async (name, argv) => {
    const calls = stub(paidServer());
    const r = await localseo([...argv, "--confirm"]);
    expect(calls.map((c) => [c.name, c.args.confirm])).toEqual([[name, undefined], [name, true]]);
    expect(JSON.parse(r.out)).toEqual({ runId: "r1" });
    expect(r.costs).toEqual([{ provider: "localseo", usd: 0.098 }]);
  });

  test("--confirm does not carry over to the next call on the same program", async () => {
    const calls = stub(paidServer());
    const shared = program();
    await localseo(["grids", "scan", "g1", "--keyword-id", "k1", "--confirm"], shared);
    await localseo(["grids", "scan", "g2", "--keyword-id", "k2"], shared);
    expect(calls.map((c) => [c.args.gridId, c.args.confirm])).toEqual([["g1", undefined], ["g1", true], ["g2", undefined]]);
    expect(calls[2]!.args.keywordIds).toEqual(["k2"]);
  });

  test("prefers the actual cost over the estimate", async () => {
    stub(paidServer({ auditId: "a1", costMicros: 7400 }));
    const r = await localseo(["audits", "run", "b1", "plumber", "--confirm"]);
    expect(r.costs).toEqual([{ provider: "localseo", usd: 0.0074 }]);
  });

  test("stops when the balance is too low", async () => {
    const calls = stub(() => reply(quote({ enoughBalance: false })));
    const r = await localseo(["grids", "scan", "g1", "--confirm"]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.err).kind).toBe("insufficient_balance");
    expect(calls).toHaveLength(1);
  });

  test.each([
    ["no estimate", { status: "confirmation_required" }],
    ["no price", quote({ estimatedMicros: undefined })],
    ["no balance check", quote({ enoughBalance: undefined })],
    ["an unknown balance", quote({ enoughBalance: null })],
  ])("does not spend on a quote with %s", async (_name, partial) => {
    const calls = stub(() => reply(partial));
    const r = await localseo(["grids", "scan", "g1", "--confirm"]);
    expect(r.exitCode).toBe(1);
    expect(r.err).toContain("not run");
    expect(calls).toHaveLength(1);
    expect(r.costs).toEqual([]);
  });

  test.each([
    ["a dropped connection", () => { throw new TypeError("socket closed"); }],
    ["a 502", () => new Response("bad gateway", { status: 502 })],
  ])("%s during the paid call is not retried and warns about billing", async (_name, broken) => {
    const calls = stub((seen) => (seen.args.confirm ? broken() : reply(quote())));
    const r = await localseo(["grids", "scan", "g1", "--confirm"]);
    expect(r.exitCode).toBe(1);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(r.err).hint).toContain("may have started");
    expect(r.costs).toEqual([{ provider: "localseo", usd: null }]);
  });

  test("bad output flags are refused before anything is sent", async () => {
    const calls = stub(paidServer());
    const r = await localseo(["--format", "xml", "grids", "scan", "g1", "--confirm"]);
    expect(r.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
  });
});

describe("schedules", () => {
  test("a new grid has no schedule unless asked", async () => {
    const calls = stub(paidServer());
    await localseo(["grids", "create", "b1", "plumber", "drain cleaning", "--size", "5", "--radius", "2.5", "--unit", "mi"]);
    expect(calls[0]!.args).toEqual({
      businessId: "b1", keywords: ["plumber", "drain cleaning"], size: 5, radius: 2.5, radiusUnit: "mi",
      schedule: "none", runNow: true,
    });
  });

  test("--no-run creates the grid in one free call, without --confirm", async () => {
    // The server creates at once when runNow is false; it quotes only for a run.
    const calls = stub((seen) => reply(seen.args.runNow === false ? { gridId: "g9" } : quote()));
    const r = await localseo(["grids", "create", "b1", "plumber", "--size", "5", "--radius", "2", "--no-run"]);
    expect(JSON.parse(r.out)).toEqual({ gridId: "g9" });
    expect(calls).toHaveLength(1);
    expect(r.costs).toEqual([]);
  });

  test("anything that adds scheduled runs needs --confirm", async () => {
    const calls = stub(() => reply({ ok: true }));
    const create = ["grids", "create", "b1", "plumber", "--size", "5", "--radius", "2", "--no-run"];
    for (const argv of [
      [...create, "--schedule", "weekly"],
      ["grids", "schedule", "g1", "daily"],
      ["grids", "schedule", "g1", "--resume"],
      ["grids", "schedule", "g1", "dates", "--day", "8"],
    ]) {
      const r = await localseo(argv);
      expect(r.exitCode).toBe(1);
      expect(r.err).toContain("Add --confirm");
    }
    expect(calls).toHaveLength(0);
    await localseo([...create, "--schedule", "weekly", "--confirm"]);
    await localseo(["grids", "schedule", "g1", "dates", "--day", "8", "--day", "24", "--confirm"]);
    expect(calls.map((c) => c.args)).toMatchObject([
      { schedule: "weekly", runNow: false },
      { gridId: "g1", schedule: "dates", scheduleDays: [8, 24] },
    ]);
  });

  test("stopping runs needs no --confirm", async () => {
    const calls = stub(() => reply({ ok: true }));
    await localseo(["grids", "schedule", "g1", "--pause"]);
    await localseo(["grids", "schedule", "g1", "none"]);
    expect(calls.map((c) => c.args)).toEqual([{ gridId: "g1", active: false }, { gridId: "g1", schedule: "none" }]);
  });

  test.each([
    [["g1"], "pass a cadence"],
    [["g1", "dates", "--confirm"], "at least one --day"],
    [["g1", "weekly", "--day", "3", "--confirm"], "--day only works"],
    [["g1", "--pause", "--resume"], "not both"],
  ])("rejects %p", async (argv, message) => {
    const calls = stub(() => reply({}));
    const r = await localseo(["grids", "schedule", ...argv]);
    expect(r.err).toContain(message);
    expect(calls).toHaveLength(0);
  });
});

describe("output", () => {
  const compact = { scanId: "s1", heatmap: "N 1 2", league: [{ name: "Acme", isYou: true, avgRank: 1.5 }] };
  const fullScan = {
    competitors: [{ key: "p:1", title: "Rival" }, { key: "p:2", title: "Rival" }],
    points: [
      { row: 0, col: 0, lat: 1, lng: -2, status: "done", rank: 3, previousRank: null, competitorRanks: { "p:1": 1, "p:2": null } },
      { row: 0, col: 1, lat: 1, lng: -3, status: "done", rank: null, previousRank: 4, competitorRanks: { "p:1": 2, "p:2": 9 } },
    ],
    league: [],
  };

  test("a scan's drawn heatmap does not corrupt its JSON", async () => {
    stub(() => reply("legend: north up\nN 1 2", compact));
    expect(JSON.parse((await localseo(["scans", "get", "s1"])).out)).toEqual(compact);
  });

  test("scan CSV is the league, or every point with --full", async () => {
    const calls = stub((seen) => reply(seen.args.format === "full" ? fullScan : compact));
    expect((await localseo(["--format", "csv", "scans", "get", "s1"])).out).toBe("name,isYou,avgRank\nAcme,true,1.5\n");
    expect((await localseo(["--format", "csv", "scans", "get", "s1", "--full"])).out).toBe(
      "row,col,lat,lng,status,rank,previousRank,competitor: Rival,competitor: Rival (2)\n" +
      "0,0,1,-2,done,3,,1,\n" +
      "0,1,1,-3,done,,4,2,9\n",
    );
    expect(calls[0]!.args).toEqual({ scanId: "s1" });
  });

  test("grids list CSV has one row per keyword, scanned or not", async () => {
    stub(() => reply({ grids: [{
      id: "g1", businessId: "b1", size: 7, radius: 3, radiusUnit: "km", schedule: "none", active: true,
      keywords: [
        { keywordId: "k1", keyword: "plumber", lastCompleted: { scanId: "s1", finishedAt: "t", arp: 2, atp: 90, solv: 40, found: 49, checked: 49 } },
        { keywordId: "k2", keyword: "drains", lastCompleted: null },
      ],
    }] }));
    const lines = (await localseo(["--format", "csv", "grids", "list"])).out.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe("b1,g1,k1,plumber,7,3,km,none,true,s1,t,2,90,40,49,49");
    expect(lines[2]).toBe("b1,g1,k2,drains,7,3,km,none,true,,,,,,,");
  });

  test("audit findings and citation audit sections become rows", async () => {
    stub((seen) => reply(seen.name === "get_audit"
      ? { findings: { P0: [{ id: "a", priority: "P0" }], P1: [{ id: "b", priority: "P1" }], P3: [] } }
      : { wrongDetails: [{ domain: "x.test" }], consistent: ["y.test"] }));
    expect((await localseo(["--format", "csv", "audits", "get", "a1"])).out).toBe("id,priority\na,P0\nb,P1\n");
    expect((await localseo(["--format", "ndjson", "citations", "audit", "b1"])).out).toBe(
      '{"section":"wrongDetails","domain":"x.test"}\n{"section":"consistent","value":"y.test"}\n');
  });

  test("--output writes a file and prints a summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "localseo-"));
    try {
      stub(() => reply({ audits: [{ id: "a1", score: 88 }] }));
      const file = join(dir, "audits.csv");
      const r = await localseo(["--format", "csv", "--output", file, "audits", "list"]);
      expect(JSON.parse(r.out)).toMatchObject({ output: file, rows: 1, rows_from: "audits" });
      expect(readFileSync(file, "utf8")).toBe("id,score\na1,88\n");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  test("reads an SSE reply", async () => {
    stub(() => new Response(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"plan":"x"}' }] } })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    ));
    expect(JSON.parse((await localseo(["account"])).out)).toEqual({ plan: "x" });
  });
});

describe("errors", () => {
  test("a bad key says which variable to check", async () => {
    stub(() => Response.json({ ok: false, error: "Invalid API key.", code: "bad_key" }, { status: 401 }));
    const r = await localseo(["account"]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.err)).toMatchObject({ status: 401, kind: "authentication", code: "bad_key" });
    expect(r.err).toContain("LOCALSEO_API_KEY");
    expect(r.err).not.toContain("lss_test");
  });

  test("a tool error exits 1 with its message", async () => {
    stub(() => Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Error (grid_not_found): Grid not found" }] } }));
    const r = await localseo(["grids", "estimate", "nope"]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.err)).toEqual({ error: "Grid not found", kind: "tool_error", code: "grid_not_found" });
  });
});

test("businesses add maps its flags, including a negative longitude", async () => {
  const calls = stub(() => reply({ id: "b9" }));
  await localseo(["businesses", "add", "--name", "Acme", "--place-id", "p1", "--lat", "30.2", "--lng", "-97.7",
    "--category", "Plumber", "--extra-category", "Drainage service", "--country-code", "US"]);
  expect(calls[0]).toMatchObject({ name: "add_business", args: {
    name: "Acme", placeId: "p1", lat: 30.2, lng: -97.7, primaryCategory: "Plumber",
    extraCategories: ["Drainage service"], countryCode: "US",
  } });
  expect(calls[0]!.args).not.toHaveProperty("category");
});
