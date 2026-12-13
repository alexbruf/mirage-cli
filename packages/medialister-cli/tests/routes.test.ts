import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Command } from "commander";
import { OFFER_FILTERS, buildProgram } from "../src/cli.ts";
import { ROUTES } from "../src/routes.ts";

const spec = (await Bun.file(join(import.meta.dir, "..", "openapi", "medialister.json")).json()) as {
  paths: Record<string, Record<string, { parameters?: { name: string }[] }>>;
};

const METHODS = ["get", "post", "put", "patch", "delete"];

function specRoutes(): string[] {
  const out: string[] = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    for (const m of Object.keys(ops)) if (METHODS.includes(m)) out.push(`${m.toUpperCase()} ${path}`);
  }
  return out.sort();
}

function findCommand(program: Command, words: string[]): Command | undefined {
  let cur: Command | undefined = program;
  for (const w of words) cur = cur?.commands.find((c) => c.name() === w);
  return cur;
}

describe("spec coverage", () => {
  test("every spec route is in the route table and vice versa", () => {
    const table = ROUTES.map((r) => `${r.method} ${r.path}`).sort();
    expect(table).toEqual(specRoutes());
  });

  test("every route's command exists", () => {
    const program = buildProgram();
    for (const r of ROUTES) {
      const [cmdPart, flag] = r.command.split(" --");
      const cmd = findCommand(program, cmdPart!.split(" "));
      expect(cmd, r.command).toBeDefined();
      if (flag) expect(cmd!.options.some((o) => o.long === `--${flag}`), r.command).toBe(true);
    }
  });

  test("every offer search parameter has a flag", () => {
    const params = (spec.paths["/api/offers"]!.get!.parameters ?? []).map((p) => p.name);
    const covered = new Set([...OFFER_FILTERS.map((f) => f.param), "q", "page", "perPage"]);
    expect(params.filter((p) => !covered.has(p))).toEqual([]);
    expect(OFFER_FILTERS.map((f) => f.param).filter((p) => !params.includes(p))).toEqual([]);
  });
});
