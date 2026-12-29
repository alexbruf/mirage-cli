/**
 * LocalSEO.to CLI wrapped as an importable Mirage command.
 *
 * Env: `LOCALSEO_API_KEY`, or a key passed per workspace. Fetch-only, so it runs in workerd.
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
import { buildProgram as buildLocalseoProgram, type LocalSeoEnv } from "@mirage-cli/localseo-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

/**
 * With `env`, a new program bound to that key: use one per workspace. Without
 * it, one shared program that reads `process.env` on each call.
 */
export function buildProgram(env?: LocalSeoEnv): Command {
  if (env) return buildLocalseoProgram(env);
  if (cachedProgram === null) cachedProgram = buildLocalseoProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

/** Uses the process-wide key. For several workspaces, use `localseoResource(env)`. */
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

/** Pass `env` to get a separate resource bound to that key. */
export async function localseoResource(env?: LocalSeoEnv): Promise<Resource> {
  if (!env && cachedResource !== null) return cachedResource;
  const mirage = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(env), {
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
  const resource: Resource = {
    kind: "localseo",
    isRemote: true,
    prompt: LOCALSEO_PROMPT,
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  if (!env) cachedResource = resource;
  return resource;
}
