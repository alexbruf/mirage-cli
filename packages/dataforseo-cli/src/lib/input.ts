import type { ByteSource } from "../framework/types.ts";

const DEC = new TextDecoder();
const ENC = new TextEncoder();

/**
 * File access goes through `globalThis.__MIRAGE_CLI_FILE_IO__` when the host
 * installs it (ve-brain does, for paths under its mounts) and falls back to
 * `node:fs`. Same bridge as @mirage-cli/firecrawl's crawl-results.
 */
interface MirageCliFileIoBridge {
  canHandle?(path: unknown): boolean;
  readFileSync?(path: unknown, options?: unknown): Uint8Array | string | null;
  writeFileSync?(path: unknown, data: unknown, options?: unknown): boolean;
}

function bridge(): MirageCliFileIoBridge | undefined {
  return (globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: MirageCliFileIoBridge })
    .__MIRAGE_CLI_FILE_IO__;
}

/** Read a UTF-8 file, or stdin for `-`. */
export async function readInput(path: string, stdin?: ByteSource | null): Promise<string> {
  if (path === "-") return readStdin(stdin);
  const io = bridge();
  if (io?.canHandle?.(path)) {
    const data = io.readFileSync?.(path);
    if (data === null || data === undefined) throw new Error(`cannot read ${path}`);
    return typeof data === "string" ? data : DEC.decode(data);
  }
  const { readFileSync } = await import("node:fs");
  return readFileSync(path, "utf8");
}

/** Write a UTF-8 file, creating its folder. */
export async function writeText(path: string, text: string): Promise<void> {
  const bytes = ENC.encode(text);
  const io = bridge();
  if (io?.canHandle?.(path)) {
    if (io.writeFileSync?.(path, bytes)) return;
    throw new Error(`Mirage VFS refused to write: ${path}`);
  }
  const [{ dirname }, { mkdirSync, writeFileSync }] = await Promise.all([import("node:path"), import("node:fs")]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/**
 * Collect a list of terms (keywords, task ids) from positional words plus an
 * optional file of one term per line. `-` reads stdin, which is the only way
 * in from the ve-brain Worker when the list is not on a mount.
 *
 * Blank lines are skipped and exact repeats dropped (a repeated SERP keyword
 * is a repeated charge); order is kept.
 */
export async function collectTerms(
  positional: readonly string[],
  file: string,
  stdin?: ByteSource | null,
): Promise<string[]> {
  const terms = [...positional];
  if (file) terms.push(...(await readInput(file, stdin)).split(/\r?\n/));
  return dedupe(terms);
}

export function dedupe(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const t = raw.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** Stdin handed to `invoke()` wins; otherwise `process.stdin`, which `@mirage-cli/core` swaps per run. */
async function readStdin(src?: ByteSource | null): Promise<string> {
  if (src instanceof Uint8Array) return DEC.decode(src);
  const chunks: Uint8Array[] = [];
  const source = (src ?? process.stdin) as AsyncIterable<Uint8Array | string>;
  for await (const chunk of source) chunks.push(typeof chunk === "string" ? ENC.encode(chunk) : chunk);
  let len = 0;
  for (const c of chunks) len += c.byteLength;
  const all = new Uint8Array(len);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return DEC.decode(all);
}
