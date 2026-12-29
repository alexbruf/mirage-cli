import { describe, expect, test } from "bun:test";
import { runCommander } from "@mirage-cli/core";
import { buildProgram, localseoCommand, localseoResource } from "../src/index.ts";

const decoder = new TextDecoder();

describe("@mirage-cli/localseo", () => {
  test("buildProgram returns a cached configured Commander program", () => {
    const first = buildProgram();
    expect(buildProgram()).toBe(first);
    expect(first.name()).toBe("localseo");
  });

  test("runCommander renders help", async () => {
    const result = await runCommander(buildProgram(), ["--help"]);
    expect(result.exitCode).toBe(0);
    expect(decoder.decode(result.stdout)).toContain("Usage: localseo");
  });

  test("Mirage command routes argv through text operands", async () => {
    const [stdout, ioResult] = await localseoCommand(null, [], ["--version"], { stdin: null, flags: {} });
    const bytes = await new Response(stdout as ReadableStream).arrayBuffer();
    expect(decoder.decode(new Uint8Array(bytes)).trim()).toBe("0.1.0");
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(ioResult.exitCode).toBe(0);
  });

  test("resource names the paid command boundary", async () => {
    const resource = await localseoResource();
    expect(resource.kind).toBe("localseo");
    expect(resource.prompt).toContain("--confirm");
    expect(resource.commands?.()).toHaveLength(1);
  });

  test("programs and resources built with a key stay separate", async () => {
    const original = globalThis.fetch;
    const seen: Array<string | null> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Request(input, init).headers.get("authorization"));
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } });
    }) as typeof fetch;
    try {
      const a = buildProgram({ LOCALSEO_API_KEY: "key-a" });
      const b = buildProgram({ LOCALSEO_API_KEY: "key-b" });
      await Promise.all([runCommander(a, ["account"]), runCommander(b, ["account"])]);
      expect(seen.sort()).toEqual(["Bearer key-a", "Bearer key-b"]);

      const bound = await localseoResource({ LOCALSEO_API_KEY: "key-a" });
      const shared = await localseoResource();
      expect(bound).not.toBe(shared);
      expect(await localseoResource({ LOCALSEO_API_KEY: "key-b" })).not.toBe(bound);
      expect(await localseoResource()).toBe(shared);
    } finally {
      globalThis.fetch = original;
    }
  });
});
