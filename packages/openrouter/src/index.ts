/**
 * OpenRouter CLI wrapped as an importable Commander program and Mirage command.
 * Every remote operation is fetch-only. Chat, decisions, image generation,
 * embeddings, and batches create billable model inference, so hosts should
 * write-gate `chat`, `decisions`, `images generate`, `embeddings create`,
 * `batch create`, and `batch delete` on read-only mounts.
 */
import type { Command } from "commander";
import { buildProgram as buildOpenRouterProgram } from "@mirage-cli/openrouter-cli";
import {
  toMirageCommandFn,
  type IOResultCtor,
  type MirageCommandFn,
} from "@mirage-cli/core";
import type { RegisteredCommand, Resource } from "@struktoai/mirage-core";

let cachedProgram: Command | null = null;

export function buildProgram(): Command {
  if (cachedProgram === null) cachedProgram = buildOpenRouterProgram();
  return cachedProgram;
}

let cachedFn: MirageCommandFn | null = null;

export const openrouterCommand: MirageCommandFn = async (accessor, paths, texts, opts) => {
  if (cachedFn === null) cachedFn = toMirageCommandFn(buildProgram());
  return cachedFn(accessor, paths, texts, opts);
};

let cachedResource: Resource | null = null;

export async function openrouterResource(): Promise<Resource> {
  if (cachedResource !== null) return cachedResource;
  const mirage = await import("@struktoai/mirage-core");
  const fn = toMirageCommandFn(buildProgram(), {
    IOResult: mirage.IOResult as unknown as IOResultCtor,
  });
  const commands: readonly RegisteredCommand[] = [
    new mirage.RegisteredCommand({
      name: "openrouter",
      resource: null,
      spec: new mirage.CommandSpec({
        rest: new mirage.Operand({ kind: mirage.OperandKind.TEXT }),
        description: "OpenRouter model, image, and embedding catalog, quota, generation metadata, chat, decisions, images, embeddings, and async batch CLI",
      }),
      fn: fn as unknown as Parameters<typeof mirage.command>[0]["fn"],
    }),
  ];
  cachedResource = {
    kind: "openrouter",
    isRemote: true,
    prompt:
      "OpenRouter CLI. Auth via OPENROUTER_API_KEY. Read commands: `models`, `images models`, " +
      "`images endpoints`, `embeddings models`, `batch list|status|wait|results`, `providers list`, " +
      "`key`, and `generation <id>`. `chat`, `decisions`, `images generate`, `embeddings create`, and " +
      "`batch create` create billable inference; `batch delete` removes stored results. Those " +
      "should require a write-mode mount. For large embedding jobs use `batch create --input-file` " +
      "(about half price, async), then `batch wait <id>` and `batch results <id> --all --output <path>`. " +
      "Write generated images and large outputs to a mounted path such as `/sessions/<id>/...`.",
    async open() {},
    async close() {},
    commands(): readonly RegisteredCommand[] {
      return commands;
    },
  };
  return cachedResource;
}
