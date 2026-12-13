// File input that works in Mirage (VFS bridge) and on a normal filesystem.

interface MirageFileIoBridge {
  canHandle(path: unknown): boolean;
  readFileSync(path: unknown, options?: unknown): string | Uint8Array | null;
  writeFileSync?(path: unknown, data: unknown, options?: unknown): boolean;
}

function fileIoBridge(): MirageFileIoBridge | undefined {
  return (globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: MirageFileIoBridge })
    .__MIRAGE_CLI_FILE_IO__;
}

export async function readTextFile(path: string): Promise<string> {
  const bridge = fileIoBridge();
  if (bridge?.canHandle(path)) {
    const value = bridge.readFileSync(path, "utf8");
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
    throw new Error(`Mirage VFS file not found: ${path}`);
  }
  const { readFileSync } = await import("node:fs");
  return readFileSync(path, "utf8");
}

/** `--data` style input: inline JSON, or `@path` to read JSON from a file. */
export async function readJsonArg(value: string, flag = "--data"): Promise<unknown> {
  const text = value.startsWith("@") ? await readTextFile(value.slice(1)) : value;
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${flag} is not valid JSON${value.startsWith("@") ? ` (${value.slice(1)})` : ""}: ${(e as Error).message}`);
  }
}
