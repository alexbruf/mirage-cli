/**
 * LocalSEO.to CLI wrapped as an importable Mirage command.
 *
 * Env: `LOCALSEO_API_KEY`. Fetch-only, so it runs in workerd.
 *
 * ## Read/write boundary
 *
 * Seven commands spend the account's DataForSEO balance: `businesses search`,
 * `grids create`, `grids scan`, `audits run`, `citations scan`,
 * `citations run-audit` and `citations gap`. Each prints a price and runs
 * nothing without `--confirm`. `businesses add`, `grids add-keywords`,
 * `grids schedule` and `report-links create` change stored data. Gate both
 * groups at the workspace layer when a caller should only read. Nothing here
 * can delete.
 */
import type { Command } from "commander";
import { buildProgram as buildLocalseoProgram } from "@mirage-cli/localseo-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

export function buildProgram(): Command {
  if (cachedProgram === null) cachedProgram = buildLocalseoProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

export const localseoCommand: MirageCommandFn = async (accessor, paths, texts, opts) => {
  if (cachedFn === null) cachedFn = toMirageCommandFn(buildProgram());
  return cachedFn(accessor, paths, texts, opts);
};

export const LOCALSEO_PROMPT =
  "LocalSEO.to CLI: Google Maps geo-grid rankings, local SEO audits, citations. Auth uses LOCALSEO_API_KEY. " +
  "Start with `localseo businesses list --query <name>` for the business id. " +
  "Free reads: account, clients list|get, grids list|summary|estimate, runs get, scans get [--full], audits list|get, " +
  "citations report|audit|next-sites|progress, report-links list, tips, playbook, wait. " +
  "Paid from the account's DataForSEO balance: businesses search, grids create|scan, audits run, " +
  "citations scan|run-audit|gap. Without --confirm they print the price and run nothing; get the person's OK, then add --confirm. " +
  "Free writes: businesses add, grids add-keywords|schedule, report-links create (a public page). " +
  "Use `localseo --help` for examples.";

let cachedResource: Resource | null = null;

export async function localseoResource(): Promise<Resource> {
  if (cachedResource !== null) return cachedResource;
  const mirage = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(), {
    IOResult: mirage.IOResult as unknown as IOResultCtor,
  });
  const commands: readonly RegisteredCommand[] = [
    new mirage.RegisteredCommand({
      name: "localseo",
      resource: null,
      spec: new mirage.CommandSpec({
        rest: new mirage.Operand({ kind: mirage.OperandKind.TEXT }),
        description: "LocalSEO.to geo-grid rankings, audits and citations (paid runs need --confirm)",
      }),
      fn: fn as unknown as Parameters<typeof mirage.command>[0]["fn"],
    }),
  ];
  cachedResource = {
    kind: "localseo",
    isRemote: true,
    prompt: LOCALSEO_PROMPT,
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  return cachedResource;
}
