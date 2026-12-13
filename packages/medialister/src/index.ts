/**
 * @mirage-cli/medialister — Medialister CLI wrapped as an importable Commander
 * program plus a ready-made mirage CommandFn.
 *
 *   import { medialisterCommand, buildProgram } from "@mirage-cli/medialister";
 *
 * ## Env vars
 *
 * - `MEDIALISTER_API_KEY=...` — client API key (dashboard: API keys). Medialister
 *   must turn the API on for the organization; until then every route except
 *   `offers search` answers 403.
 * - `MEDIALISTER_API_BASE_URL` — optional, defaults to https://api.medialister.com.
 *
 * ## Worker compatibility
 *
 * Every subcommand is fetch-only. File arguments (`--body-file`, `media upload`,
 * `media download -o`, `api -d @file`) go through the Mirage VFS bridge when
 * present and fall back to a lazily imported `node:fs`.
 *
 * ## Read/write boundary
 *
 * Commands that spend money or cannot be undone refuse to run without `--yes`:
 * `cart checkout`, `cart external-checkout`, `cart remove-item`,
 * `orders approve-link`, `orders accept-conditions`, `orders cancel`,
 * `projects delete`, `campaigns delete`, `webhooks rotate-secret`, and `api`
 * with any method but GET. Hosts should gate `--yes` behind a human approval.
 */
import type { Command } from "commander";
import { buildProgram as buildMedialisterProgram } from "@mirage-cli/medialister-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

export function buildProgram(): Command {
  if (cachedProgram === null) cachedProgram = buildMedialisterProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

export const medialisterCommand: MirageCommandFn = async (accessor, paths, texts, opts) => {
  if (cachedFn === null) cachedFn = toMirageCommandFn(buildProgram());
  return cachedFn(accessor, paths, texts, opts);
};

export const MEDIALISTER_PROMPT =
  "Medialister CLI: buy paid media placements (articles, press releases, mentions) on 100,000+ " +
  "outlets. Auth via MEDIALISTER_API_KEY env var. Read: `offers search [query] [--location ...] " +
  "[--ahrefs-dr-min N] [--price-max N] [--format-type Article] [--sort-by ahrefsDr --sort-order desc]` " +
  "(20 searches a minute), `offers get`, `keyword-insights <domain>`, `balance`, `projects list|get`, " +
  "`campaigns list|get`, `cart get|items`, `orders list|get` (orders by uuid or public number like " +
  "Q26030039), `chat list <order>`, `webhooks list|get|events`, `api GET <path>`. Write: `projects " +
  "create|update`, `campaigns create|update`, `cart create|add|add-batch|set-quantity|update-item|" +
  "update-items`, `orders update-content <order> --title T --body-file f.html`, `orders send-to-review`, " +
  "`orders reject-link [--message]`, `orders cancellation-request`, `chat send|read-all|read`, " +
  "`media upload|download`, `webhooks create|update|ping`. SPENDS MONEY (needs --yes; get human " +
  "approval first): `cart checkout`, `cart external-checkout`, `orders approve-link`, " +
  "`orders accept-conditions`. DESTRUCTIVE (needs --yes): `orders cancel`, `cart remove-item`, " +
  "`projects delete`, `campaigns delete`, `webhooks rotate-secret`, `api` with non-GET methods. " +
  "Checkout without --yes prints a preview of items and the total. Use `medialister --help` for examples.";

let cachedResource: Resource | null = null;
export async function medialisterResource(): Promise<Resource> {
  if (cachedResource !== null) return cachedResource;
  const m = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(), {
    IOResult: m.IOResult as unknown as IOResultCtor,
  });
  const commands: readonly RegisteredCommand[] = [
    new m.RegisteredCommand({
      name: "medialister",
      resource: null,
      spec: new m.CommandSpec({
        rest: new m.Operand({ kind: m.OperandKind.TEXT }),
        description: "Medialister CLI",
      }),
      fn: fn as unknown as Parameters<typeof m.command>[0]["fn"],
    }),
  ];
  cachedResource = {
    kind: "medialister",
    isRemote: true,
    prompt: MEDIALISTER_PROMPT,
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  return cachedResource;
}
