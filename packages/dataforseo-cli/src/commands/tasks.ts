import {
  command,
  CommandSpec,
  group,
  IOResult,
  Option,
  OperandKind,
  type CommandDef,
  type CommandOpts,
} from "../framework/index.ts";
import { applyOutput, flagBool, flagStr, OUTPUT_OPTIONS, textOp } from "../framework/output.ts";
import { assertResponseOk, extractItems, type DfsResponse } from "../lib/client.ts";
import { dedupe, readInput, writeText } from "../lib/input.ts";
import { render, type OutputFormat } from "../lib/output.ts";
import { MAX_WAIT_SECS, tasksGet, tasksReady, type FetchedTask } from "../lib/tasks.ts";

const RESOURCE = "ram";

/** Exit status when some tasks are still queued: what finished is still printed or written. */
export const EXIT_PENDING = 3;

const FAMILY_HELP =
  "<family> is the `family` a queued command printed, e.g. serp/google/organic/regular," +
  " serp/google/organic/advanced, keywords_data/google_ads/search_volume.";
const DEFAULT_NAME = "{n}-{slug}.json";

export const tasksReadyCmd: CommandDef = command({
  name: "ready",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "List finished tasks not yet fetched for a family (tasks_ready; free). " + FAMILY_HELP,
    positional: [textOp("family")],
    options: [...OUTPUT_OPTIONS],
  }),
  fn: async (_acc, _paths, texts, opts) => applyOutput(await tasksReady(texts[0] ?? ""), opts),
});

export const tasksGetCmd: CommandDef = command({
  name: "get",
  resource: RESOURCE,
  spec: new CommandSpec({
    description:
      "Fetch queued task results (task_get; free). Prints what the --live command prints for the same task" +
      " (default items, -o, --columns, --full); several ids print their items together, or one file each" +
      ` with --out-dir. Tasks still queued are named on stderr and the exit status is ${EXIT_PENDING}. ` +
      FAMILY_HELP +
      " It can be left out when --ids-file is the JSON a queued command printed.",
    positional: [textOp("family", { required: false }), textOp("ids", { variadic: true, required: false })],
    options: [
      new Option({
        long: "ids-file",
        valueKind: OperandKind.TEXT,
        description:
          "Task ids, one per line, or the JSON a queued command printed (its family and task_ids are used). '-' reads stdin.",
      }),
      new Option({
        long: "wait",
        valueKind: OperandKind.TEXT,
        description:
          `Poll queued tasks for up to this many seconds (max ${MAX_WAIT_SECS}); a hard ceiling, returns by then plus ~3s.` +
          " Default: one pass, no polling.",
        defaultValue: "0",
      }),
      new Option({
        long: "out-dir",
        valueKind: OperandKind.TEXT,
        description:
          "Write one file per finished task into this folder, each exactly what --live would print for it;" +
          " stdout lists the files.",
      }),
      new Option({
        long: "name",
        valueKind: OperandKind.TEXT,
        description:
          "File name template for --out-dir: {n} (position, from 1), {slug} (keyword, or the id), {id}." +
          ` e.g. serp-{n}.json. Default ${DEFAULT_NAME}.`,
        defaultValue: DEFAULT_NAME,
      }),
      new Option({
        long: "with-task",
        valueKind: OperandKind.NONE,
        description: "Add task_id (and task_keyword, when the task had one) to every item, to tell a batch apart.",
      }),
      ...OUTPUT_OPTIONS,
    ],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const { family, ids } = await idsArg(texts, opts);
    const wait = Number(flagStr(opts, "wait", "0") || "0");
    if (!Number.isFinite(wait) || wait < 0) throw new Error(`--wait must be a number of seconds, got "${flagStr(opts, "wait")}"`);
    const notes: string[] = [];
    if (wait > MAX_WAIT_SECS) notes.push(`note: --wait capped at ${MAX_WAIT_SECS}s`);

    const pollMs = Number(process.env.DFS_TASKS_POLL_MS) || undefined;
    const { results, response, pending } = await tasksGet(family, ids, { waitSecs: wait, pollMs });

    if (pending.length > 0) {
      notes.push(
        `pending: ${pending.length} of ${ids.length} task(s) not finished, or not fetched before the wait ran out: ${pending.join(" ")}\n` +
          `fetch them later (free): dfs tasks get ${family} ${pending.join(" ")} --wait 60`,
      );
    }
    // Same rule as a live call: every finished task failed -> error, some -> warn.
    // A batch that is only pending has no finished tasks and is not an error.
    try {
      assertResponseOk(response);
    } catch (err) {
      if (notes.length) console.error(notes.join("\n"));
      throw err;
    }

    // Reading back is free; DataForSEO's echo of the post's cost is not a charge.
    const quiet: CommandOpts = { ...opts, flags: { ...opts.flags, "no-cost": true } };
    const outDir = flagStr(opts, "out-dir");
    let result = outDir
      ? await writeFiles(results, ids, outDir, flagStr(opts, "name", DEFAULT_NAME) || DEFAULT_NAME, quiet)
      : applyOutput(flagBool(opts, "with-task") ? withTask(response) : response, quiet);
    if (notes.length > 0 && result) {
      const [stdout, io] = result;
      result = [stdout, new IOResult({ exitCode: pending.length > 0 ? EXIT_PENDING : io.exitCode, stderr: notes.join("\n") + "\n" })];
    }
    return result;
  },
});

/** Ids from the operands and `--ids-file`, which may be a queued command's JSON output. */
async function idsArg(texts: readonly string[], opts: CommandOpts): Promise<{ family: string; ids: string[] }> {
  let [family = "", ...ids] = texts;
  const file = flagStr(opts, "ids-file");
  if (file) {
    const text = await readInput(file, opts.stdin ?? null);
    const posted = parsePosted(text);
    if (posted) {
      if (family && posted.family && family !== posted.family) {
        throw new Error(`family "${family}" does not match the file's "${posted.family}"`);
      }
      family ||= posted.family ?? "";
      ids.push(...posted.task_ids);
    } else {
      ids.push(...text.split(/\r?\n/));
    }
  }
  if (!family) throw new Error("missing <family> (pass it, or pass the queued command's JSON with --ids-file)");
  return { family, ids: dedupe(ids) };
}

function parsePosted(text: string): { family?: string; task_ids: string[] } | null {
  const t = text.trim();
  if (!t.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch {
    return null;
  }
  const p = parsed as { family?: unknown; task_ids?: unknown };
  if (!Array.isArray(p.task_ids)) return null;
  return {
    family: typeof p.family === "string" ? p.family : undefined,
    task_ids: p.task_ids.filter((x): x is string => typeof x === "string"),
  };
}

/**
 * One file per finished task, each rendered exactly as stdout would be for
 * that task alone. Stdout lists what was written. Failed tasks are skipped
 * (and were already warned about).
 */
async function writeFiles(
  results: readonly FetchedTask[],
  order: readonly string[],
  dir: string,
  template: string,
  opts: CommandOpts,
): Promise<[Uint8Array, IOResult]> {
  if (!/\{(n|id|slug)\}/.test(template)) throw new Error(`--name must contain {n}, {id} or {slug}: "${template}"`);
  const flags = opts.flags ?? {};
  const format = (flags.output as OutputFormat) ?? "json";
  const columns =
    typeof flags.columns === "string" ? flags.columns.split(",").map((c) => c.trim()).filter(Boolean) : undefined;
  const full = flags.full === true;
  const tag = flags["with-task"] === true;

  const used = new Set<string>();
  const written: Record<string, unknown>[] = [];
  for (const { id, response } of results) {
    const task = response.tasks?.[0];
    if (!task || typeof task.status_code !== "number" || task.status_code < 20_000 || task.status_code >= 30_000) continue;
    const keyword = keywordOf(task);
    const n = order.indexOf(id) + 1;
    let name = template
      .replaceAll("{n}", String(n))
      .replaceAll("{id}", id)
      .replaceAll("{slug}", (keyword && slug(keyword)) || id);
    if (name.includes("/") || name.includes("\\") || name.startsWith(".")) {
      throw new Error(`--name must give a plain file name, got "${name}"`);
    }
    name = uniqueName(name, used);
    used.add(name);
    const path = `${dir.replace(/\/+$/, "")}/${name}`;
    const shown = tag ? withTask(response) : response;
    const text = render(shown, { format, full, columns });
    await writeText(path, text.endsWith("\n") ? text : text + "\n");
    written.push({ n, id, ...(keyword ? { keyword } : {}), file: path, items: extractItems(response).length });
  }
  const stdout = new TextEncoder().encode(JSON.stringify(written, null, 2) + "\n");
  return [stdout, new IOResult({ exitCode: 0 })];
}

/** The task's one keyword (SERP tasks); none for a task of many (search volume). */
/** `name`, or `stem-2.ext`, `stem-3.ext`, ... until it is not taken. */
export function uniqueName(name: string, used: ReadonlySet<string>): string {
  if (!used.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let k = 2;
  while (used.has(`${stem}-${k}${ext}`)) k++;
  return `${stem}-${k}${ext}`;
}

function keywordOf(task: NonNullable<DfsResponse["tasks"]>[number]): string | undefined {
  const data = (task.data ?? {}) as Record<string, unknown>;
  if (Array.isArray(data.keywords)) return undefined;
  const first = Array.isArray(task.result) ? (task.result[0] as Record<string, unknown> | undefined) : undefined;
  const k = data.keyword ?? first?.keyword;
  return typeof k === "string" ? k : undefined;
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Copy of the response with each item tagged with the task it came from. */
function withTask(resp: DfsResponse): DfsResponse {
  return {
    ...resp,
    tasks: (resp.tasks ?? []).map((task) => {
      if (!Array.isArray(task.result)) return task;
      const keyword = keywordOf(task);
      const tag = { task_id: task.id, ...(keyword ? { task_keyword: keyword } : {}) };
      return {
        ...task,
        result: task.result.map((r) => {
          if (!r || typeof r !== "object") return r;
          const row = r as Record<string, unknown>;
          if (Array.isArray(row.items)) {
            return {
              ...row,
              items: row.items.map((it) => (it && typeof it === "object" && !Array.isArray(it) ? { ...tag, ...it } : it)),
            };
          }
          return { task_id: task.id, ...row };
        }),
      };
    }),
  };
}

export const tasksGroup = group({
  name: "tasks",
  description: "Read back queued (task_post) results: ready lists finished tasks, get fetches them. Both free.",
  commands: [tasksReadyCmd, tasksGetCmd],
});
