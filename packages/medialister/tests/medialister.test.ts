import { describe, expect, test } from "bun:test";
import { runCommander } from "@mirage-cli/core";
import { GATED_COMMANDS } from "@mirage-cli/medialister-cli";
import { MEDIALISTER_PROMPT, buildProgram, medialisterCommand, medialisterResource } from "../src/index.ts";

const dec = new TextDecoder();

describe("@mirage-cli/medialister", () => {
  test("buildProgram() returns the medialister Command", () => {
    const program = buildProgram();
    expect(program.name()).toBe("medialister");
    expect(program.version()).toBe("0.1.0");
    expect(program.commands.length).toBeGreaterThan(0);
  });

  test("buildProgram() is idempotent (same instance on repeat)", () => {
    expect(buildProgram()).toBe(buildProgram());
  });

  test("runCommander(program, ['--help']) → exitCode 0 + usage on stdout", async () => {
    const r = await runCommander(buildProgram(), ["--help"]);
    expect(r.exitCode).toBe(0);
    expect(dec.decode(r.stdout)).toContain("Usage: medialister");
  });

  test("medialisterCommand (MirageCommandFn) routes argv via texts and produces stdout stream", async () => {
    const [stdout, ioresult] = await medialisterCommand(null, [], ["--version"], {
      stdin: null,
      flags: {},
    });
    expect(stdout).not.toBeNull();
    const bytes = await new Response(stdout as ReadableStream).arrayBuffer();
    expect(dec.decode(new Uint8Array(bytes)).trim()).toBe("0.1.0");
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(ioresult.exitCode).toBe(0);
  });

  test("a missing key fails with a non-zero exit instead of killing the process", async () => {
    const saved = process.env.MEDIALISTER_API_KEY;
    delete process.env.MEDIALISTER_API_KEY;
    try {
      const r = await runCommander(buildProgram(), ["balance"]);
      expect(r.exitCode).not.toBe(0);
      expect(String((r.error as Error)?.message ?? r.error) + dec.decode(r.stderr)).toContain("MEDIALISTER_API_KEY");
    } finally {
      if (saved !== undefined) process.env.MEDIALISTER_API_KEY = saved;
    }
  });

  test("the prompt names every gated command so hosts can write-gate them", () => {
    for (const cmd of GATED_COMMANDS) {
      expect(MEDIALISTER_PROMPT).toContain(cmd.startsWith("api") ? "`api`" : `\`${cmd}\``);
    }
    expect(MEDIALISTER_PROMPT).toContain("SPENDS MONEY");
  });

  test("medialisterResource() registers one remote command", async () => {
    const res = await medialisterResource();
    expect(res.kind).toBe("medialister");
    expect(res.commands!().map((c) => c.name)).toEqual(["medialister"]);
  });
});
