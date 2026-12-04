/** Flag parsing, client construction and output helpers shared by the command files. */

import { Option, type Command } from "commander";
import { McpClient } from "./mcp.ts";
import { writeObject, writeOutput, type OutputOpts } from "./output.ts";

export interface RawOpts extends OutputOpts {
  raw?: boolean;
}

export function newClient(globals: { token?: string; url?: string }): McpClient {
  return new McpClient({ token: globals.token, url: globals.url });
}

export function coerceBoolean(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error("value must be 'true' or 'false'");
}

export function splitList(value?: string): string[] | undefined {
  if (!value) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export function writeOutputOrRaw(envelope: unknown, rows: unknown[], opts: RawOpts): void {
  if (opts.raw) writeObject(envelope, opts);
  else writeOutput(rows, opts);
}

export function warn(lines: string[]): void {
  for (const line of lines) console.error(`# ${line}`);
}

export function addFormatFlags<T extends Command>(cmd: T): T {
  return cmd
    .addOption(
      new Option("-f, --format <fmt>", "output format")
        .choices(["ascii", "json", "csv", "markdown", "ndjson"])
        .default("ascii"),
    )
    .option("-o, --output <file>", "write to file instead of stdout") as T;
}
