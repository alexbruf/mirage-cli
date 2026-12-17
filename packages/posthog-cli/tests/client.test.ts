import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readConfig, writeConfig } from "../src/config.ts";
import { buildProgram } from "../src/cli.ts";

const original = globalThis.fetch;
const keys = ["POSTHOG_ACCESS_TOKEN", "POSTHOG_CLI_CONFIG", "POSTHOG_ALLOW_WRITES",
  "HOG_PERSONAL_API_KEY", "POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID"];
const saved = keys.map(k => process.env[k]);
let dir: string, expired: boolean;
let calls: unknown[], tokens: string[], output: unknown[];
const log = console.log;
const run = (...args: string[]) => buildProgram().parseAsync(args, { from: "user" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "posthog-test-"));
  for (const k of keys) delete process.env[k];
  process.env.POSTHOG_CLI_CONFIG = join(dir, "config.json");
  process.env.POSTHOG_ACCESS_TOKEN = "injected";
  process.env.POSTHOG_PROJECT_ID = "42";
  calls = []; tokens = []; output = []; expired = false;
  console.log = value => output.push(JSON.parse(value));
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith("/token/")) {
      expect(String(init?.body)).toContain("refresh_token=old");
      return Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 });
    }
    const headers = new Headers(init?.headers);
    expect(headers.get("x-posthog-mcp-mode")).toBe("tools");
    expect(headers.get("x-posthog-read-only")).toBe("true");
    tokens.push(headers.get("authorization")!);
    expect(headers.get("x-posthog-project-id")).toBe("42");
    if (expired) { expired = false; return new Response(null, { status: 401 }); }
    const { method, id, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ id, result }, { headers: { "mcp-session-id": "abc" } });
    if (method === "initialize") return reply({});
    expect(headers.get("mcp-session-id")).toBe("abc");
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return params.cursor ? reply({ tools: [{
      name: "execute-sql", annotations: { readOnlyHint: true },
      inputSchema: { required: ["query"], properties: { query: { type: "string" }, limit: { type: "integer" } } },
    }] }) : reply({ tools: [
      { name: "unknown" },
      { name: "update", annotations: { readOnlyHint: false } },
      { name: "delete", annotations: { readOnlyHint: true, destructiveHint: true } },
    ], nextCursor: "more" });
    calls.push(params);
    return new Response("data: " + JSON.stringify({ id, result: { structuredContent: { ok: true } } }) + "\n\n");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = original;
  console.log = log;
  keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  rmSync(dir, { recursive: true });
});

test("live help, discovery and typed direct invocation", async () => {
  await run("execute-sql", "--help");
  expect(output[0]).toMatchObject({ name: "execute-sql" });
  await run("api", "search", "sql");
  expect(output[1]).toEqual([{ name: "execute-sql" }]);
  await run("execute-sql", "--query", "select 1", "--limit", "2", "--json");
  expect(calls).toEqual([{ name: "execute-sql", arguments: { query: "select 1", limit: 2 } }]);
  expect(output[2]).toEqual({ ok: true });
});

for (const hosted of [false, true]) test("read-only enforcement, hosted=" + hosted, async () => {
  process.env.POSTHOG_ALLOW_WRITES = "1";
  for (const name of ["unknown", "update", "delete"]) {
    for (const args of [[name], ["api", "call", name, "--input", "{}"]]) {
      await expect(buildProgram({ hosted }).parseAsync(args, { from: "user" })).rejects.toThrow("read-only");
    }
  }
  expect(calls).toHaveLength(0);
  await buildProgram({ hosted }).parseAsync(["api", "call", "execute-sql", "--input", '{"query":"select 1"}'], { from: "user" });
  expect(calls).toEqual([{ name: "execute-sql", arguments: { query: "select 1" } }]);
});

test("injected credentials are read per call and never refreshed locally", async () => {
  expired = true;
  await expect(run("api", "search")).rejects.toThrow("401");
  process.env.POSTHOG_ACCESS_TOKEN = "another";
  await run("query", "run", "select 1");
  expect(tokens.slice(0, 2)).toEqual(["Bearer injected", "Bearer another"]);
  expect(calls).toEqual([{ name: "execute-sql", arguments: { query: "select 1" } }]);
});

for (const early of [true, false]) test("refresh and persist rotation " + (early ? "before expiry" : "on 401"), async () => {
  delete process.env.POSTHOG_ACCESS_TOKEN;
  writeConfig({ oauth: { issuer: "https://oauth.posthog.com", tokenEndpoint: "https://oauth.posthog.com/oauth/token/",
    clientId: "id", refreshToken: "old", accessToken: "stale", expiresAt: Date.now() + (early ? 1000 : 3600000) } });
  expired = !early;
  await run("api", "info", "execute-sql");
  expect(tokens.at(-1)).toBe("Bearer new");
  expect(readConfig().oauth?.refreshToken).toBe("rotated");
});

test("hosted mode never falls back to local credentials or exposes login", async () => {
  delete process.env.POSTHOG_ACCESS_TOKEN;
  process.env.HOG_PERSONAL_API_KEY = "personal";
  const program = buildProgram({ hosted: true });
  expect(program.helpInformation()).not.toContain("login");
  await expect(program.parseAsync(["api", "search"], { from: "user" })).rejects.toThrow("POSTHOG_ACCESS_TOKEN");
  expect(tokens).toHaveLength(0);
});
