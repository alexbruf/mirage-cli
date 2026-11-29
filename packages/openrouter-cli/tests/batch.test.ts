import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProgram } from "../src/cli.ts";
import { ApiError, OpenRouterClient } from "../src/client.ts";

const originalFetch = globalThis.fetch;
const originalLog = console.log;
const originalKey = process.env.OPENROUTER_API_KEY;

type Recorded = { method: string; url: URL; body?: string };

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function recordFetch(respond: (call: Recorded, index: number) => Response): Recorded[] {
  const calls: Recorded[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return respond(call, calls.length - 1);
  }) as typeof fetch;
  return calls;
}

function captureLog(): string[] {
  const lines: string[] = [];
  console.log = (value?: unknown) => lines.push(String(value));
  return lines;
}

type FileIo = {
  canHandle(path: unknown): boolean;
  readFileSync(path: unknown, options?: unknown): string | Uint8Array | null;
  writeFileSync(path: unknown, data: unknown): boolean;
};

function installVfs(files: Record<string, string>, written: Record<string, string>): void {
  (globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: FileIo }).__MIRAGE_CLI_FILE_IO__ = {
    canHandle: (path) => String(path).startsWith("/vfs/"),
    readFileSync: (path) => files[String(path)] ?? null,
    writeFileSync: (path, data) => {
      written[String(path)] = new TextDecoder().decode(data as Uint8Array);
      return true;
    },
  };
}

const run = (...args: string[]) => buildProgram().parseAsync(["node", "openrouter", ...args]);

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.log = originalLog;
  if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = originalKey;
  delete (globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: unknown }).__MIRAGE_CLI_FILE_IO__;
});

describe("embeddings", () => {
  test("lists embedding models", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch(() => json({ data: [{ id: "openai/text-embedding-3-small" }] }));
    const out = captureLog();
    await run("embeddings", "models", "-f", "jsonl");
    expect(calls[0]!.url.pathname).toBe("/api/v1/embeddings/models");
    expect(JSON.parse(out[0]!)).toEqual({ id: "openai/text-embedding-3-small" });
  });

  test("creates embeddings once from repeated --input with options", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch(() =>
      json({
        object: "list",
        model: "openai/text-embedding-3-small",
        data: [
          { object: "embedding", index: 0, embedding: [0.1, 0.2] },
          { object: "embedding", index: 1, embedding: [0.3, 0.4] },
        ],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      }),
    );
    const out = captureLog();
    await run(
      "embeddings", "create",
      "--model", "openai/text-embedding-3-small",
      "--input", "hello", "--input", "world",
      "--dimensions", "2", "--provider", "openai",
      "-f", "text",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/api/v1/embeddings");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      model: "openai/text-embedding-3-small",
      input: ["hello", "world"],
      dimensions: 2,
      provider: { order: ["openai"] },
    });
    expect(out).toEqual(["[0.1,0.2]\n[0.3,0.4]"]);
  });

  test("writes the full response to --output and prints only a receipt", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const written: Record<string, string> = {};
    installVfs({ "/vfs/in.txt": "alpha\n\nbeta\r\n" }, written);
    const calls = recordFetch(() =>
      json({ model: "m/e", data: [{ embedding: [1, 2, 3] }, { embedding: [4, 5, 6] }] }),
    );
    const out = captureLog();
    await run("embeddings", "create", "--model", "m/e", "--input-file", "/vfs/in.txt", "--output", "/vfs/out.json");
    expect(JSON.parse(calls[0]!.body!).input).toEqual(["alpha", "beta"]);
    expect(JSON.parse(written["/vfs/out.json"]!).data).toHaveLength(2);
    const receipt = JSON.parse(out[0]!);
    expect(receipt).toMatchObject({ model: "m/e", count: 2, dimensions: 3, path: "/vfs/out.json" });
    expect(out[0]).not.toContain("[1,2,3]");
  });

  test("requires model and input before fetching", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch(() => json({}));
    await expect(run("embeddings", "create", "--input", "x")).rejects.toThrow("A model is required");
    await expect(run("embeddings", "create", "--model", "m/e")).rejects.toThrow("Input is required");
    expect(calls).toHaveLength(0);
  });
});

describe("batch", () => {
  test("registers batch with a batches alias", () => {
    const batch = buildProgram().commands.find((command) => command.name() === "batch");
    expect(batch?.aliases()).toEqual(["batches"]);
    expect(batch?.commands.map((command) => command.name()).sort()).toEqual(
      ["create", "delete", "list", "results", "status", "wait"],
    );
  });

  test("builds an embeddings batch from lines with requests serialized last", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    installVfs({ "/vfs/corpus.txt": "one\ntwo\n\nthree\n" }, {});
    const calls = recordFetch(() => json({ id: "batch_1", status: "validating", results: null }, 202));
    const out = captureLog();
    await run(
      "batch", "create",
      "--model", "openai/text-embedding-3-small",
      "--input-file", "/vfs/corpus.txt",
      "--chunk-size", "2",
      "--callback-url", "https://example.com/hook",
    );
    expect(calls[0]!.url.pathname).toBe("/api/v1/batches");
    const body = calls[0]!.body!;
    expect(Object.keys(JSON.parse(body))).toEqual(["endpoint", "model", "callback_url", "requests"]);
    expect(JSON.parse(body)).toEqual({
      endpoint: "/v1/embeddings",
      model: "openai/text-embedding-3-small",
      callback_url: "https://example.com/hook",
      requests: [
        { custom_id: "line-1", body: { input: ["one", "two"] } },
        { custom_id: "line-4", body: { input: ["three"] } },
      ],
    });
    expect(JSON.parse(out[0]!)).toEqual({ id: "batch_1", status: "validating" });
  });

  test("accepts a request file, rejects duplicate custom_ids and bad endpoints before fetching", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    installVfs({
      "/vfs/dup.json": JSON.stringify([
        { custom_id: "a", body: { input: "x" } },
        { custom_id: "a", body: { input: "y" } },
      ]),
      "/vfs/chat.json": JSON.stringify({
        endpoint: "/v1/chat/completions",
        model: "m/chat",
        requests: [{ custom_id: "c1", body: { messages: [] } }],
      }),
    }, {});
    const calls = recordFetch(() => json({ id: "batch_2", status: "validating" }, 202));
    captureLog();
    await expect(run("batch", "create", "--model", "m/e", "--request", "/vfs/dup.json")).rejects.toThrow("Duplicate custom_id");
    await expect(run("batch", "create", "--model", "m/e", "--endpoint", "/v1/images", "--request", "/vfs/dup.json"))
      .rejects.toThrow("Unsupported batch endpoint");
    expect(calls).toHaveLength(0);

    await run("batch", "create", "--request", "/vfs/chat.json");
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ endpoint: "/v1/chat/completions", model: "m/chat" });
  });

  test("rejects provider routing on embeddings batches before fetching", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    installVfs({ "/vfs/c.txt": "one\n" }, {});
    const calls = recordFetch(() => json({ id: "b", status: "validating" }, 202));
    await expect(run("batch", "create", "--model", "m/e", "--input-file", "/vfs/c.txt", "--provider", "openai"))
      .rejects.toThrow("does not support provider routing");
    await expect(run("batch", "create", "--model", "m/e", "--input-file", "/vfs/c.txt", "--no-fallbacks"))
      .rejects.toThrow("does not support provider routing");
    expect(calls).toHaveLength(0);
  });

  test("keeps provider routing and completion_window on a chat batch", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    installVfs({
      "/vfs/chat.json": JSON.stringify({
        endpoint: "/v1/chat/completions",
        model: "m/chat",
        completion_window: "24h",
        requests: [{ custom_id: "c1", body: { messages: [] } }],
      }),
      "/vfs/bad.json": JSON.stringify({
        endpoint: "/v1/chat/completions",
        model: "m/chat",
        completion_window: "48h",
        requests: [{ custom_id: "c1", body: { messages: [] } }],
      }),
    }, {});
    const calls = recordFetch(() => json({ id: "b", status: "validating" }, 202));
    captureLog();
    await expect(run("batch", "create", "--request", "/vfs/bad.json")).rejects.toThrow('completion_window must be "24h"');
    expect(calls).toHaveLength(0);
    await run("batch", "create", "--request", "/vfs/chat.json", "--provider", "anthropic", "--no-fallbacks");
    const body = JSON.parse(calls[0]!.body!);
    expect(Object.keys(body)).toEqual(["endpoint", "model", "provider", "completion_window", "requests"]);
    expect(body.provider).toEqual({ only: ["anthropic"], allow_fallbacks: false });
    expect(body.completion_window).toBe("24h");
  });

  test("list and results enforce --limit bounds before fetching", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch(() => json({ data: [] }));
    await expect(run("batch", "list", "--limit", "0")).rejects.toThrow("between 1 and 100");
    await expect(run("batch", "list", "--limit", "101")).rejects.toThrow("between 1 and 100");
    await expect(run("batch", "results", "b1", "--limit", "1001")).rejects.toThrow("between 1 and 1000");
    expect(calls).toHaveLength(0);
  });

  test("list -f json strips inline results too", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    recordFetch(() => json({ object: "list", data: [{ id: "b", status: "completed", results: [{ custom_id: "x" }] }], has_more: false }));
    const out = captureLog();
    await run("batch", "list");
    const parsed = JSON.parse(out[0]!);
    expect(parsed.data).toEqual([{ id: "b", status: "completed" }]);
    expect(parsed.has_more).toBe(false);
  });

  test("list sends repeated status filters and strips results", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch(() =>
      json({ data: [{ id: "b", status: "in_progress", results: null }], has_more: false }),
    );
    const out = captureLog();
    await run("batch", "list", "--status", "validating", "--status", "in_progress", "--limit", "5", "-f", "jsonl");
    expect(calls[0]!.url.searchParams.getAll("status")).toEqual(["validating", "in_progress"]);
    expect(calls[0]!.url.searchParams.get("limit")).toBe("5");
    expect(JSON.parse(out[0]!)).toEqual({ id: "b", status: "in_progress" });
  });

  test("wait polls until a final status", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const statuses = ["validating", "in_progress", "completed"];
    const calls = recordFetch((_call, index) =>
      json({ id: "b1", status: statuses[index], request_counts: { total: 1 }, results: [{ custom_id: "x" }] }),
    );
    const out = captureLog();
    await run("batch", "wait", "b1", "--interval", "0.01", "--timeout", "5");
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.url.pathname === "/api/v1/batches/b1")).toBe(true);
    expect(JSON.parse(out[0]!)).toEqual({ id: "b1", status: "completed", request_counts: { total: 1 } });
  });

  test("wait retries a 404 right after submit, then polls normally", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const calls = recordFetch((_call, index) =>
      index === 0
        ? json({ error: { code: 404, message: "Batch job b1 not found." } }, 404)
        : json({ id: "b1", status: "completed" }),
    );
    const out = captureLog();
    await run("batch", "wait", "b1", "--interval", "0.01", "--timeout", "5");
    expect(calls).toHaveLength(2);
    expect(JSON.parse(out[0]!)).toEqual({ id: "b1", status: "completed" });
  });

  test("wait keeps 404 retries inside --timeout", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    recordFetch(() => json({ error: { code: 404, message: "Batch job b1 not found." } }, 404));
    const started = Date.now();
    await expect(run("batch", "wait", "b1", "--interval", "30", "--timeout", "0.2")).rejects.toThrow(
      "was not found within 0.2s",
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("wait gives up after the timeout", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    recordFetch(() => json({ id: "b1", status: "in_progress" }));
    await expect(run("batch", "wait", "b1", "--interval", "0.05", "--timeout", "0.01")).rejects.toThrow(
      "still in_progress",
    );
  });

  test("results --all follows next_cursor and writes JSONL", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const written: Record<string, string> = {};
    installVfs({}, written);
    const pages = [
      { data: [{ custom_id: "a", response: { body: {} }, error: null }], has_more: true, next_cursor: "c2" },
      { data: [{ custom_id: "b", response: null, error: { message: "bad" } }], has_more: false, next_cursor: null },
    ];
    const calls = recordFetch((_call, index) => json(pages[index]));
    const out = captureLog();
    await run("batch", "results", "b1", "--all", "--limit", "1", "--output", "/vfs/r.jsonl");
    expect(calls.map((call) => call.url.searchParams.get("cursor"))).toEqual([null, "c2"]);
    expect(calls[0]!.url.searchParams.get("limit")).toBe("1");
    expect(written["/vfs/r.jsonl"]!.trim().split("\n").map((line) => JSON.parse(line).custom_id)).toEqual(["a", "b"]);
    expect(JSON.parse(out[0]!)).toMatchObject({ rows: 2, failed: 1, has_more: false });
  });

  test("results --all --output streams pages to a local file and leaves nothing on failure", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    const dir = mkdtempSync(join(tmpdir(), "or-results-"));
    try {
      const path = join(dir, "nested", "r.jsonl");
      const pages = [
        { data: [{ custom_id: "a", response: { body: {} }, error: null }], has_more: true, next_cursor: "c2" },
        { data: [{ custom_id: "b", response: { body: {} }, error: null }], has_more: false, next_cursor: null },
      ];
      let partialSeenMidway = false;
      recordFetch((_call, index) => {
        if (index === 1) partialSeenMidway = readFileSync(`${path}.partial`, "utf8").includes('"custom_id":"a"');
        return json(pages[index]);
      });
      const out = captureLog();
      await run("batch", "results", "b1", "--all", "--output", path);
      expect(partialSeenMidway).toBe(true);
      expect(existsSync(`${path}.partial`)).toBe(false);
      expect(readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line).custom_id)).toEqual(["a", "b"]);
      expect(JSON.parse(out[0]!)).toMatchObject({ rows: 2, failed: 0, has_more: false });

      const failPath = join(dir, "fail.jsonl");
      recordFetch((_call, index) =>
        index === 0 ? json(pages[0]) : json({ error: { message: "rate limited" } }, 500),
      );
      await expect(run("batch", "results", "b1", "--all", "--output", failPath)).rejects.toThrow();
      expect(existsSync(failPath)).toBe(false);
      expect(existsSync(`${failPath}.partial`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("results explains a 409 for an unfinished batch", async () => {
    process.env.OPENROUTER_API_KEY = "sk-test";
    recordFetch(() => json({ error: { code: 409, message: "Batch is in_progress" } }, 409));
    await expect(run("batch", "results", "b1")).rejects.toThrow("not finished yet");
  });

  test("delete sends DELETE once", async () => {
    let calls = 0;
    let method: string | undefined;
    const client = new OpenRouterClient({
      apiKey: "k",
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        method = init?.method;
        return json({ error: { message: "still running" } }, 409);
      }) as typeof fetch,
    });
    await expect(client.deleteBatch("b1")).rejects.toBeInstanceOf(ApiError);
    expect(calls).toBe(1);
    expect(method).toBe("DELETE");
  });
});
