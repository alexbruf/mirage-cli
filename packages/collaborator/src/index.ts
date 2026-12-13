/**
 * @mirage-cli/collaborator — Collaborator.pro CLI (API v2) wrapped as an
 * importable Commander program plus a ready-made mirage CommandFn.
 *
 *   import { collaboratorCommand, buildProgram } from "@mirage-cli/collaborator";
 *
 * ## Env vars
 *
 * - `COLLABORATOR_API_KEY=...` — API key from https://collaborator.pro/user/api
 *   (sent as `X-Api-Key`). Write requests also need a confirmed email on the
 *   account, or they answer 403.
 * - `COLLABORATOR_API_BASE_URL` — optional, default
 *   `https://collaborator.pro/api/v2/public`.
 *
 * ## Worker compatibility
 *
 * Every subcommand is fetch-only. File input (`--file`, `--data @file`) goes
 * through the Mirage VFS bridge when present, so the program runs in workerd.
 *
 * ## Read/write boundary
 *
 * Read-only: whoami, projects, articles list, creators search, cart list,
 * deals list, deals list-owner, dict *, api GET.
 * Writes: articles create, cart add, cart update, deals action-owner accept|submit.
 * Spends money or can't be undone (the CLI also demands --yes):
 * cart complete (pays), cart remove, deals action approve|reject|cancel,
 * deals action-owner reject, api POST|PUT|DELETE.
 */
import type { Command } from "commander";
import { buildProgram as buildCollaboratorProgram } from "@mirage-cli/collaborator-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

export function buildProgram(): Command {
  if (cachedProgram === null) cachedProgram = buildCollaboratorProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

export const collaboratorCommand: MirageCommandFn = async (accessor, paths, texts, opts) => {
  if (cachedFn === null) cachedFn = toMirageCommandFn(buildProgram());
  return cachedFn(accessor, paths, texts, opts);
};

export const COLLABORATOR_PROMPT =
  "Collaborator.pro CLI (API v2, link-building marketplace). Auth via COLLABORATOR_API_KEY env var. " +
  "Read: `whoami`, `projects`, `articles list`, `creators search` (catalog; every filter as a flag, e.g. " +
  "--country-ids 233 --ahrefs-dr-min 40 --price-max 300 --sort -ahrefs_dr), `cart list`, `deals list`, " +
  "`deals list-owner`, `dict countries|regions|cities|languages|categories|sensitive-topics|reject-reasons|" +
  "cancel-reasons`. Writes: `articles create`, `cart add <creator-id>`, `cart update <cart-item-id>`, " +
  "`deals action-owner <id> accept|submit`. SPENDS MONEY or can't be undone (need --yes; write-gate these): " +
  "`cart complete` (pays for the cart; without --yes it only previews), `cart remove`, " +
  "`deals action <id> approve|reject|cancel`, `deals action-owner <id> reject`, `api POST|PUT|DELETE`. " +
  "Lists take --all and -f table|json|jsonl|csv. Use `collaborator --help` for examples.";

let cachedResource: Resource | null = null;
export async function collaboratorResource(): Promise<Resource> {
  if (cachedResource !== null) return cachedResource;
  const m = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(), {
    IOResult: m.IOResult as unknown as IOResultCtor,
  });
  const commands: readonly RegisteredCommand[] = [
    new m.RegisteredCommand({
      name: "collaborator",
      resource: null,
      spec: new m.CommandSpec({
        rest: new m.Operand({ kind: m.OperandKind.TEXT }),
        description: "Collaborator.pro CLI",
      }),
      fn: fn as unknown as Parameters<typeof m.command>[0]["fn"],
    }),
  ];
  cachedResource = {
    kind: "collaborator",
    isRemote: true,
    prompt: COLLABORATOR_PROMPT,
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  return cachedResource;
}
