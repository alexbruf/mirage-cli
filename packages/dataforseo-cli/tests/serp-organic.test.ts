import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildProgram } from "../src/dfs.ts";

const realFetch = globalThis.fetch;
const realWrite = process.stdout.write;
const saved = { login: process.env.DATAFORSEO_LOGIN, password: process.env.DATAFORSEO_PASSWORD };
type Task = Record<string, unknown>;
let sent: { url: string; task: Task; tasks: Task[] }[] = [];

beforeEach(() => {
  sent = [];
  process.env.DATAFORSEO_LOGIN = "test@example.com";
  process.env.DATAFORSEO_PASSWORD = "test-password";
  process.stdout.write = (() => true) as typeof process.stdout.write;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const tasks = JSON.parse(String(init.body)) as Task[];
    sent.push({ url, task: tasks[0]!, tasks });
    return new Response(JSON.stringify({ status_code: 20_000, tasks: [{ status_code: 20_000, result: [] }] }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
  if (saved.login === undefined) delete process.env.DATAFORSEO_LOGIN;
  else process.env.DATAFORSEO_LOGIN = saved.login;
  if (saved.password === undefined) delete process.env.DATAFORSEO_PASSWORD;
  else process.env.DATAFORSEO_PASSWORD = saved.password;
});

/** The live path; tests/tasks.test.ts covers the same fields on task_post. */
async function run(...args: string[]) {
  await buildProgram().parseAsync(["serp", "google", ...args, "--live"], { from: "user" });
  return sent[0]!;
}

describe("resolve_poisoned_results", () => {
  test("is on by default for organic, regular and advanced", async () => {
    expect((await run("organic", "seo")).task.resolve_poisoned_results).toBe(true);
    sent = [];
    const advanced = await run("organic", "seo", "--advanced");
    expect(advanced.url).toEndWith("/live/advanced");
    expect(advanced.task.resolve_poisoned_results).toBe(true);
  });

  test("can be turned off", async () => {
    const { task } = await run("organic", "seo", "--resolve-poisoned-results", "false");
    expect(task.resolve_poisoned_results).toBe(false);
  });

  test("is not sent to other SERP types, which do not support it", async () => {
    expect((await run("news", "seo")).task).not.toHaveProperty("resolve_poisoned_results");
  });
});

describe("resolve_goto_urls", () => {
  test("is on by default for organic and news, and can be turned off", async () => {
    for (const type of ["organic", "news"]) {
      sent = [];
      expect((await run(type, "seo")).task.resolve_goto_urls).toBe(true);
      sent = [];
      expect((await run(type, "seo", "--resolve-goto-urls", "false")).task.resolve_goto_urls).toBe(false);
    }
  });
});

describe("dfs raw batches", () => {
  async function raw(path: string, body: unknown) {
    await buildProgram().parseAsync(["raw", path, "-d", JSON.stringify(body)], { from: "user" });
    return sent[0]!.tasks;
  }

  test("turn both on for every organic task, keeping explicit values", async () => {
    const tasks = await raw("serp/google/organic/task_post", [
      { keyword: "a", priority: 2 },
      { keyword: "b", resolve_goto_urls: false, resolve_poisoned_results: false },
    ]);
    expect(tasks[0]).toMatchObject({ resolve_goto_urls: true, resolve_poisoned_results: true });
    expect(tasks[1]).toMatchObject({ resolve_goto_urls: false, resolve_poisoned_results: false });
  });

  test("leave out resolve_poisoned_results where DataForSEO rejects it", async () => {
    const organic = await raw("/v3/serp/google/organic/task_post", [
      { keyword: "a", search_param: "udm=14" },
      { url: "https://www.google.com/search?q=a&udm=web&hl=en" },
    ]);
    sent = [];
    const news = await raw("serp/google/news/task_post", [{ keyword: "a" }]);
    for (const task of [...organic, ...news]) {
      expect(task.resolve_goto_urls).toBe(true);
      expect(task).not.toHaveProperty("resolve_poisoned_results");
    }
  });

  test("leave other endpoints alone", async () => {
    expect(await raw("serp/google/maps/task_post", [{ keyword: "a" }])).toEqual([{ keyword: "a" }]);
  });
});
