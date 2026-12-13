import { describe, expect, test } from "bun:test";
import { runCommander } from "@mirage-cli/core";
import { buildProgram, collaboratorCommand } from "../src/index.ts";

const dec = new TextDecoder();

describe("@mirage-cli/collaborator", () => {
  test("buildProgram() returns the collaborator Command", () => {
    const program = buildProgram();
    expect(program.name()).toBe("collaborator");
    expect(program.version()).toMatch(/^\d+\.\d+\.\d+/);
    expect(program.commands.length).toBeGreaterThan(0);
  });

  test("buildProgram() is idempotent (same instance on repeat)", () => {
    const a = buildProgram();
    const b = buildProgram();
    expect(a).toBe(b);
  });

  test("runCommander(program, ['--help']) → exitCode 0 + usage on stdout", async () => {
    const r = await runCommander(buildProgram(), ["--help"]);
    expect(r.exitCode).toBe(0);
    expect(dec.decode(r.stdout)).toContain("Usage: collaborator");
  });

  test("collaboratorCommand (MirageCommandFn) routes argv via texts and produces stdout stream", async () => {
    const [stdout, ioresult] = await collaboratorCommand(null, [], ["--version"], {
      stdin: null,
      flags: {},
    });
    expect(stdout).not.toBeNull();
    const bytes = await new Response(stdout as ReadableStream).arrayBuffer();
    expect(dec.decode(new Uint8Array(bytes)).trim()).toMatch(/^\d+\.\d+\.\d+/);
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(ioresult.exitCode).toBe(0);
  });
});

describe("collaborator resource prompt", () => {
  test("names the money-spending commands so hosts can write-gate them", async () => {
    const { COLLABORATOR_PROMPT } = await import("../src/index.ts");
    for (const c of ["cart complete", "cart remove", "deals action", "--yes"]) {
      expect(COLLABORATOR_PROMPT).toContain(c);
    }
  });
});
