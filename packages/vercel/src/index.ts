/**
 * @mirage-cli/vercel: read-only Vercel Observability (AI bot traffic and any
 * other metric) as an importable Commander program plus a ready-made mirage
 * CommandFn. The command is `vercel-metrics`, so it can't be mistaken for
 * Vercel's own `vercel` CLI.
 *
 *   import { vercelCommand, buildProgram } from "@mirage-cli/vercel";
 *
 * ## Env vars
 *
 * - `VERCEL_TOKEN=...`: access token from https://vercel.com/account/settings/tokens
 * - `VERCEL_TEAM`, `VERCEL_PROJECT`: optional defaults for --team and --project.
 *
 * ## Worker compatibility
 *
 * Every subcommand is fetch-only and touches no files, so it runs in workerd.
 *
 * ## Read/write boundary
 *
 * Everything is read-only. The client has no generic request method: it calls
 * six fixed read routes. The one POST is the metrics query, which only reads.
 */
import type { Command } from "commander";
import { buildProgram as buildVercelProgram } from "@mirage-cli/vercel-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

export function buildProgram(): Command {
  if (cachedProgram === null) cachedProgram = buildVercelProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

export const vercelCommand: MirageCommandFn = async (accessor, paths, texts, opts) => {
  if (cachedFn === null) cachedFn = toMirageCommandFn(buildProgram());
  return cachedFn(accessor, paths, texts, opts);
};

export const VERCEL_PROMPT =
  "Read-only Vercel Observability CLI. Auth via VERCEL_TOKEN env var; VERCEL_TEAM and VERCEL_PROJECT set defaults. " +
  "Nothing here changes Vercel. Find the site: `teams`, `projects -t <team>`. AI bot traffic: `ai summary`, `ai bots`, " +
  "`ai pages`, `ai errors`, `ai markdown`, `ai trend`, all with -p <team/project or dashboard URL>, --since 24h|7d|ISO, " +
  "--bot gptbot, --type crawler|assistant, --path '/blog/*', --status 4xx. Any metric: `schema <search>` lists metric ids " +
  "and fields, then `query <metric...> --group-by <fields> --filter <kql> [--granularity 1d]`. Results are aggregated " +
  "counts, not log lines; times are UTC; AI traffic goes back about 32 days. Use -f table|json|jsonl|csv, and `vercel-metrics --help` " +
  "for examples.";

let cachedResource: Resource | null = null;
export async function vercelResource(): Promise<Resource> {
  if (cachedResource !== null) return cachedResource;
  const m = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(), {
    IOResult: m.IOResult as unknown as IOResultCtor,
  });
  const commands: readonly RegisteredCommand[] = [
    new m.RegisteredCommand({
      name: "vercel-metrics",
      resource: null,
      spec: new m.CommandSpec({
        rest: new m.Operand({ kind: m.OperandKind.TEXT }),
        description: "Read-only Vercel Observability CLI",
      }),
      fn: fn as unknown as Parameters<typeof m.command>[0]["fn"],
    }),
  ];
  cachedResource = {
    kind: "vercel-metrics",
    isRemote: true,
    prompt: VERCEL_PROMPT,
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  return cachedResource;
}
