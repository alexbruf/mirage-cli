// File access that works both on a workstation (node:fs) and inside a Mirage
// runtime, where `@mirage-cli/core` installs a VFS bridge on globalThis.
// node:fs is imported lazily so workerd never touches it on the bridge path.

interface MirageFileIoBridge {
  canHandle(path: unknown): boolean;
  readFileSync(path: unknown, options?: unknown): string | Uint8Array | null;
  writeFileSync?(path: unknown, data: unknown, options?: unknown): boolean;
}

function bridge(): MirageFileIoBridge | undefined {
  return (globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: MirageFileIoBridge })
    .__MIRAGE_CLI_FILE_IO__;
}

export async function readText(path: string): Promise<string> {
  const b = bridge();
  if (b?.canHandle(path)) {
    const value = b.readFileSync(path, "utf8");
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
    throw new Error(`Mirage VFS file not found: ${path}`);
  }
  const { readFileSync } = await import("node:fs");
  return readFileSync(path, "utf8");
}

export async function readBytes(path: string): Promise<Uint8Array> {
  const b = bridge();
  if (b?.canHandle(path)) {
    const value = b.readFileSync(path);
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string") return new TextEncoder().encode(value);
    throw new Error(`Mirage VFS file not found: ${path}`);
  }
  const { readFileSync } = await import("node:fs");
  return new Uint8Array(readFileSync(path));
}

export async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
  const b = bridge();
  if (b?.canHandle(path)) {
    if (b.writeFileSync?.(path, bytes)) return;
    throw new Error(`Mirage VFS refused to write: ${path}`);
  }
  const [{ dirname }, { mkdirSync, writeFileSync }] = await Promise.all([
    import("node:path"),
    import("node:fs"),
  ]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/** `--data` style input: inline JSON, `@path` to a JSON file. */
export async function readJsonArg(value: string): Promise<unknown> {
  const text = value.startsWith("@") ? await readText(value.slice(1)) : value;
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid JSON in ${value.startsWith("@") ? value.slice(1) : "--data"}: ${(e as Error).message}`);
  }
}
