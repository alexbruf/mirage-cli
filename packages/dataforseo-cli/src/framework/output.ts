/**
 * Shared option mixins (`OUTPUT_OPTIONS`, `LOC_LANG_OPTIONS`) and the
 * `applyOutput()` helper that every data command uses to render its
 * DfsResponse into bytes + IOResult per the user's --output/--columns/etc.
 */
import type { DfsResponse } from "../lib/client.ts";
import { collectTerms } from "../lib/input.ts";
import { render, type OutputFormat } from "../lib/output.ts";
import type { TaskPostResult } from "../lib/tasks.ts";
import type { CommandFnResult, CommandOpts } from "./runtime.ts";
import { IOResult, Operand, OperandKind, Option } from "./types.ts";

const ENC = new TextEncoder();

export const OUTPUT_OPTIONS: readonly Option[] = Object.freeze([
  new Option({
    short: "o",
    long: "output",
    valueKind: OperandKind.TEXT,
    description: "Output format: json|ndjson|table|csv|raw (default json).",
    defaultValue: "json",
  }),
  new Option({
    long: "columns",
    valueKind: OperandKind.TEXT,
    description: "Comma-separated columns for table/csv output.",
  }),
  new Option({
    long: "full",
    valueKind: OperandKind.NONE,
    description: "Emit the full response (skip the items extraction).",
  }),
  new Option({
    long: "no-cost",
    valueKind: OperandKind.NONE,
    description: "Don't print the response cost on stderr.",
  }),
]);

export function applyOutput(resp: DfsResponse, opts: CommandOpts): CommandFnResult {
  const flags = opts.flags ?? {};
  const format = (flags.output as OutputFormat) ?? "json";
  const full = flags.full === true;
  const noCost = flags["no-cost"] === true;
  const colsRaw = flags.columns;
  const columns =
    typeof colsRaw === "string"
      ? colsRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

  const text = render(resp, { format, full, columns });
  const stdout = ENC.encode(text.endsWith("\n") ? text : text + "\n");
  const stderr =
    !noCost && typeof resp.cost === "number" && resp.cost > 0
      ? `[cost] $${resp.cost.toFixed(4)}\n`
      : null;

  return [stdout, new IOResult({ exitCode: 0, stderr })];
}

export const LOC_LANG_OPTIONS: readonly Option[] = Object.freeze([
  new Option({
    long: "location",
    valueKind: OperandKind.TEXT,
    description: 'Location name (default "United States").',
    defaultValue: "United States",
  }),
  new Option({
    long: "location-code",
    valueKind: OperandKind.TEXT,
    description: "Location code, overrides --location.",
  }),
  new Option({
    long: "language",
    valueKind: OperandKind.TEXT,
    description: 'Language name (default "English").',
    defaultValue: "English",
  }),
  new Option({
    long: "language-code",
    valueKind: OperandKind.TEXT,
    description: "Language code, overrides --language.",
  }),
]);

export interface LocLangResolved {
  locationName?: string;
  locationCode?: number;
  languageName?: string;
  languageCode?: string;
}

export function resolveLocLang(opts: CommandOpts): LocLangResolved {
  const flags = opts.flags ?? {};
  const out: LocLangResolved = {};
  const locCode = flags["location-code"];
  if (typeof locCode === "string" && locCode) out.locationCode = Number(locCode);
  else out.locationName = (flags.location as string | undefined) ?? "United States";

  const langCode = flags["language-code"];
  if (typeof langCode === "string" && langCode) out.languageCode = langCode;
  else out.languageName = (flags.language as string | undefined) ?? "English";

  return out;
}

export function textOp(name: string, opts: { variadic?: boolean; required?: boolean } = {}): Operand {
  return new Operand({ kind: OperandKind.TEXT, name, ...opts });
}

export function flagStr(opts: CommandOpts, key: string, fallback?: string): string {
  const v = opts.flags?.[key];
  return typeof v === "string" ? v : (fallback ?? "");
}

export function flagBool(opts: CommandOpts, key: string): boolean {
  return opts.flags?.[key] === true;
}

export function flagNum(opts: CommandOpts, key: string, fallback: number): number {
  const v = opts.flags?.[key];
  if (typeof v === "string" && v) return Number(v);
  return fallback;
}

// ---------------------------------------------------------------------------
// Standard queue (task_post) mode, shared by `serp` and `keywords search-volume`
// ---------------------------------------------------------------------------

export const LIVE_OPTION: Option = new Option({
  long: "live",
  valueKind: OperandKind.NONE,
  description:
    "Call the live endpoint and print results now (the pre-0.2 behaviour). Default: queue tasks, print their ids, fetch with `dfs tasks get`.",
});

export const KEYWORDS_FILE_OPTION: Option = new Option({
  long: "keywords-file",
  valueKind: OperandKind.TEXT,
  description: "Read more keywords from a file, one per line. '-' reads stdin.",
});

/** Positional keywords plus `--keywords-file`; throws when there are none. */
export async function keywordsArg(texts: readonly string[], opts: CommandOpts): Promise<string[]> {
  const keywords = await collectTerms(texts, flagStr(opts, "keywords-file"), opts.stdin ?? null);
  if (keywords.length === 0) throw new Error("no keywords given (pass them as arguments or with --keywords-file)");
  return keywords;
}

/** Live SERP endpoints take one keyword; say so rather than silently using the first. */
export function oneKeyword(keywords: readonly string[]): string {
  if (keywords.length !== 1) {
    throw new Error(
      `--live takes one keyword, got ${keywords.length}. Drop --live to queue them all in one batch.`,
    );
  }
  return keywords[0]!;
}

/**
 * Print what a task_post created as one JSON object (task ids, the family to
 * read them from, the cost and how to fetch). `-o` does not apply: the
 * result is always this object. The cost goes to stderr as with live calls.
 */
export function applyTaskPost(result: TaskPostResult, opts: CommandOpts): CommandFnResult {
  const noCost = opts.flags?.["no-cost"] === true;
  const stdout = ENC.encode(JSON.stringify(result, null, 2) + "\n");
  const stderr = !noCost && result.cost > 0 ? `[cost] $${result.cost.toFixed(4)}\n` : null;
  return [stdout, new IOResult({ exitCode: 0, stderr })];
}
