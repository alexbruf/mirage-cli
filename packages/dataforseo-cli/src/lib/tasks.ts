/**
 * DataForSEO's standard queue: post tasks with `task_post`, read them back
 * with `task_get`, list finished ones with `tasks_ready`.
 *
 * Posting is billed; reading back and listing are free. A task_get response
 * still carries the post's `cost`, so reads here never call `reportCost`:
 * reporting that figure again would bill the same task twice.
 *
 * A "family" names where a task's results are read from. It is the endpoint
 * path without `task_post`/`task_get`, plus the task_get variant when the API
 * has several:
 *
 *   serp/google/organic/regular      -> serp/google/organic/task_get/regular/{id}
 *   serp/google/organic/advanced     -> serp/google/organic/task_get/advanced/{id}
 *   keywords_data/google_ads/search_volume -> .../search_volume/task_get/{id}
 *
 * Families are checked against the bundled spec, so any endpoint with a
 * task_get works, including ones posted with `dfs raw .../task_post`.
 */
import { call, describeDfsError, get, isSuccess, type DfsResponse } from "./client.ts";
import { findEndpoint } from "./spec.ts";

/** DataForSEO returns 40006 for every task past the 100th in one POST. */
export const MAX_TASKS_PER_POST = 100;
/** `--wait` is capped so a fetch cannot hold a command open indefinitely. */
export const MAX_WAIT_SECS = 240;
/** 40601 "Task Handed", 40602 "Task in Queue": posted, not finished yet. */
export const PENDING_CODES: ReadonlySet<number> = new Set([40_601, 40_602]);
/** DataForSEO allows 30 simultaneous requests per account; stay well under. */
const GET_CONCURRENCY = 10;
const DEFAULT_POLL_MS = 5_000;
/** Without `--wait` there is one pass, still bounded so a fetch cannot hang a command. */
const NO_WAIT_BUDGET_MS = 60_000;
/** Longest a single task_get may take. */
const MAX_REQUEST_MS = 60_000;
/** Shortest timeout a request gets, even at the deadline, so the last poll can land. */
const DEFAULT_MIN_REQUEST_MS = 3_000;

export interface TaskFamily {
  /** The family as the caller should pass it to `dfs tasks get`. */
  family: string;
  postPath: string;
  readyPath: string;
  getPath(id: string): string;
}

const SEGMENT = /^[a-z0-9_]+$/;
const TASK_ID = /^[A-Za-z0-9-]+$/;

/** Resolve a family string to its endpoints, or throw naming what is wrong. */
export function resolveTaskFamily(input: string): TaskFamily {
  const family = input.trim().replace(/^\/?(?:v3\/)?/, "").replace(/\/+$/, "");
  const parts = family.split("/");
  if (!family || !parts.every((p) => SEGMENT.test(p))) {
    throw new Error(`invalid task family "${input}": expected a path like serp/google/organic/regular`);
  }
  if (parts.includes("task_post") || parts.includes("task_get") || parts.includes("tasks_ready") || parts.includes("live")) {
    throw new Error(
      `invalid task family "${input}": drop the task_post/task_get/live part, e.g. serp/google/organic/regular`,
    );
  }

  // Endpoints whose task_get has no variant: keywords_data/google_ads/search_volume.
  if (findEndpoint(`${family}/task_get/{id}`)) {
    return build(family, family, (id) => `${family}/task_get/${id}`);
  }
  // Endpoints with variants: serp/google/organic/{regular,advanced,html}.
  const variant = parts[parts.length - 1]!;
  const base = parts.slice(0, -1).join("/");
  if (base && findEndpoint(`${base}/task_get/${variant}/{id}`)) {
    return build(family, base, (id) => `${base}/task_get/${variant}/${id}`);
  }
  const variants = ["regular", "advanced", "html"].filter((v) => findEndpoint(`${family}/task_get/${v}/{id}`));
  const hint = variants.length
    ? ` Name the result variant: ${variants.map((v) => `${family}/${v}`).join(", ")}.`
    : " See `dfs endpoints list task_get` for the endpoints that have one.";
  throw new Error(`no task_get endpoint for task family "${input}".${hint}`);
}

function build(family: string, base: string, getPath: (id: string) => string): TaskFamily {
  return {
    family,
    postPath: `${base}/task_post`,
    readyPath: `${base}/tasks_ready`,
    getPath: (id) => {
      if (!TASK_ID.test(id)) throw new Error(`invalid task id "${id}"`);
      return getPath(id);
    },
  };
}

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

export interface PostedTask {
  id: string;
  [label: string]: unknown;
}

export interface TaskError {
  status_code?: number;
  status_message?: string;
  [label: string]: unknown;
}

export interface TaskPostResult {
  /** Pass to `dfs tasks get` / `dfs tasks ready`. */
  family: string;
  task_ids: string[];
  /** One entry per created task, with what it was posted for (keyword, count). */
  tasks: PostedTask[];
  /** USD actually charged for the posts, as DataForSEO reported it. */
  cost: number;
  /** Tasks DataForSEO refused. Present only when some were. */
  errors?: TaskError[];
  /** How to read the results back. */
  fetch: string;
}

/**
 * Post task bodies to a family's task_post, at most 100 per request. `label`
 * picks the fields that identify a task in the output (its keyword, say).
 *
 * A request that fails outright does not lose the tasks already created by
 * earlier requests: they are paid for, so their ids are still returned, and
 * the failure is listed under `errors`. Only when nothing was created does
 * this throw.
 */
export async function postTasks(
  familyName: string,
  bodies: readonly Record<string, unknown>[],
  label: (body: Record<string, unknown>) => Record<string, unknown>,
): Promise<TaskPostResult> {
  const family = resolveTaskFamily(familyName);
  if (bodies.length === 0) throw new Error("no keywords given");

  const tasks: PostedTask[] = [];
  const errors: TaskError[] = [];
  let cost = 0;
  let firstFailure: unknown;

  for (let i = 0; i < bodies.length; i += MAX_TASKS_PER_POST) {
    const chunk = bodies.slice(i, i + MAX_TASKS_PER_POST);
    let resp: DfsResponse;
    try {
      resp = await call(family.postPath, [...chunk], { assertOk: false });
    } catch (err) {
      firstFailure ??= err;
      const message = err instanceof Error ? err.message : String(err);
      for (const body of chunk) errors.push({ ...label(body), status_message: message });
      continue;
    }
    cost += chargedCost(resp);
    if (resp.status_code !== undefined && !isSuccess(resp.status_code)) {
      const message = describeDfsError(resp.status_code, resp.status_message);
      firstFailure ??= new Error(message);
      for (const body of chunk) errors.push({ ...label(body), status_code: resp.status_code, status_message: message });
      continue;
    }
    (resp.tasks ?? []).forEach((t, j) => {
      // DataForSEO echoes the posted fields as `data`; fall back to position.
      const posted = (t.data as Record<string, unknown> | undefined) ?? chunk[j] ?? {};
      const id = typeof t.id === "string" ? t.id : undefined;
      if (isSuccess(t.status_code) && id) {
        tasks.push({ id, ...label(posted) });
      } else {
        const message = describeDfsError(t.status_code, t.status_message);
        firstFailure ??= new Error(message);
        errors.push({ ...label(posted), status_code: t.status_code, status_message: message });
      }
    });
  }

  if (tasks.length === 0) {
    throw firstFailure instanceof Error ? firstFailure : new Error("DataForSEO created no tasks");
  }
  for (const e of errors) console.error(`warning: task not created: ${JSON.stringify(e)}`);

  const ids = tasks.map((t) => t.id);
  const out: TaskPostResult = {
    family: family.family,
    task_ids: ids,
    tasks,
    cost: round(cost),
    fetch: fetchHint(family.family, ids),
  };
  if (errors.length > 0) out.errors = errors;
  return out;
}

function fetchHint(family: string, ids: readonly string[]): string {
  const idsArg = ids.length <= 5 ? ids.join(" ") : "<task_ids...>";
  return (
    `dfs tasks get ${family} ${idsArg} --wait 60` +
    ` (free; or save this JSON and pass it: dfs tasks get --ids-file <file|-> --wait 60 [--out-dir <dir>])`
  );
}

/**
 * What a post charged, the way `reportDfsCost` reads it: the envelope's `cost`,
 * or the sum of per-task costs when the envelope has none.
 */
function chargedCost(resp: DfsResponse): number {
  if (typeof resp.cost === "number") return resp.cost;
  return (resp.tasks ?? []).reduce((sum, t) => sum + (typeof t.cost === "number" ? t.cost : 0), 0);
}

function round(usd: number): number {
  return Math.round(usd * 1e6) / 1e6;
}

// ---------------------------------------------------------------------------
// Reading back
// ---------------------------------------------------------------------------

/** List finished, not-yet-collected tasks for a family. Free. */
export async function tasksReady(familyName: string): Promise<DfsResponse> {
  const family = resolveTaskFamily(familyName);
  return get(family.readyPath, { reportCost: false });
}

export interface TasksGetOptions {
  /**
   * Keep polling pending tasks for up to this many seconds (capped at 240).
   * A hard ceiling: the call returns by `waitSecs` plus `minRequestMs`, with
   * anything not fetched by then returned as pending. Default 0: one pass,
   * itself bounded to 60 seconds.
   */
  waitSecs?: number;
  /** Delay between polls; a shorter remaining wait sleeps only that long. Default 5000. */
  pollMs?: number;
  /** Shortest per-request timeout, even at the deadline. Default 3000. */
  minRequestMs?: number;
}

export interface FetchedTask {
  id: string;
  /** DataForSEO's task_get response for this id, untouched. */
  response: DfsResponse;
}

export interface TasksGetResult {
  /** Every finished task (succeeded or failed), in the order asked for. */
  results: FetchedTask[];
  /**
   * The finished tasks as one response. For a single task this is DataForSEO's
   * response exactly, so it renders byte for byte like the live call that
   * returned the same task. For several, the first envelope with every task
   * in it and `tasks_count`, `tasks_error` and `cost` totalled.
   */
  response: DfsResponse;
  /** Ids still queued when the wait ran out. */
  pending: string[];
}

/**
 * Read tasks back with task_get. Free, so nothing is reported to the cost
 * meter. Tasks still in the queue (40601/40602) are returned as `pending`
 * instead of failing; with `waitSecs` they are polled until they finish or
 * the wait runs out. Whether failed tasks are an error is the caller's call
 * (`assertResponseOk` on `response`: all failed throws, some failed warns).
 */
export async function tasksGet(
  familyName: string,
  ids: readonly string[],
  opts: TasksGetOptions = {},
): Promise<TasksGetResult> {
  const family = resolveTaskFamily(familyName);
  const unique = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
  if (unique.length === 0) throw new Error("no task ids given");
  for (const id of unique) family.getPath(id); // validate every id before any request

  const waitMs = Math.min(Math.max(opts.waitSecs ?? 0, 0), MAX_WAIT_SECS) * 1000;
  const pollMs = Math.max(opts.pollMs ?? DEFAULT_POLL_MS, 1);
  const minRequestMs = Math.max(opts.minRequestMs ?? DEFAULT_MIN_REQUEST_MS, 1);
  const deadline = Date.now() + (waitMs > 0 ? waitMs : NO_WAIT_BUDGET_MS);

  const done = new Map<string, DfsResponse>();
  let pending = unique;

  while (true) {
    const stillPending: string[] = [];
    for (let i = 0; i < pending.length; i += GET_CONCURRENCY) {
      const batch = pending.slice(i, i + GET_CONCURRENCY);
      // Past the deadline only the first batch of a pass starts (the final
      // poll); the rest stay pending.
      const left = deadline - Date.now();
      if (i > 0 && left <= 0) {
        stillPending.push(...pending.slice(i));
        break;
      }
      const timeoutMs = Math.min(Math.max(left, minRequestMs), MAX_REQUEST_MS);
      const resps = await Promise.all(batch.map((id) => fetchTask(family.getPath(id), timeoutMs)));
      resps.forEach((resp, j) => {
        const id = batch[j]!;
        if (resp === TIMED_OUT) {
          stillPending.push(id);
          return;
        }
        if (resp.status_code !== undefined && !isSuccess(resp.status_code)) {
          throw new Error(describeDfsError(resp.status_code, resp.status_message));
        }
        const code = resp.tasks?.[0]?.status_code;
        if (typeof code === "number" && PENDING_CODES.has(code)) stillPending.push(id);
        else done.set(id, resp);
      });
    }
    pending = stillPending;
    const remaining = deadline - Date.now();
    if (pending.length === 0 || waitMs === 0 || remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)));
  }

  const results = unique.filter((id) => done.has(id)).map((id) => ({ id, response: done.get(id)! }));
  return { results, response: merge(results.map((r) => r.response)), pending };
}

const TIMED_OUT = Symbol("timed out");

/** task_get, with a request that runs out of time counted as still pending rather than failing. */
async function fetchTask(path: string, timeoutMs: number): Promise<DfsResponse | typeof TIMED_OUT> {
  try {
    return await get(path, { reportCost: false, assertOk: false, timeoutMs });
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") return TIMED_OUT;
    throw err;
  }
}

function merge(responses: DfsResponse[]): DfsResponse {
  if (responses.length === 1) return responses[0]!;
  const tasks = responses.flatMap((r) => r.tasks ?? []);
  const cost = tasks.reduce((sum, t) => sum + (typeof t.cost === "number" ? t.cost : 0), 0);
  return {
    ...(responses[0] ?? { status_code: 20_000, status_message: "Ok." }),
    cost: round(cost),
    tasks_count: tasks.length,
    tasks_error: tasks.filter((t) => !isSuccess(t.status_code)).length,
    tasks,
  };
}
