/** Resolving goto URLs can take DataForSEO up to 260 seconds, past `call`'s default timeout. */
export const SERP_TIMEOUT_MS = 300_000;

const SERP_PATH = /^\/?(?:v3\/)?serp\/google\/(organic|news|local_finder)\/(?:task_post|live\/(?:regular|advanced))\/?$/;
/** DataForSEO rejects `resolve_poisoned_results` on searches already in Google's Web mode. */
const WEB_MODE = /(?:^|[?&])udm=(?:web|14)(?:&|$)/;

/** True for the SERP endpoints that `withSerpDefaults` fills in. */
export function hasSerpDefaults(path: string): boolean {
  return SERP_PATH.test(path.trim());
}

/**
 * Turn on `resolve_goto_urls` and (organic only) `resolve_poisoned_results` for
 * every task in a raw SERP body, including `task_post` batches. A value already
 * set on a task is kept, so `false` opts that task out.
 */
export function withSerpDefaults(path: string, body: unknown): unknown {
  const type = SERP_PATH.exec(path.trim())?.[1];
  if (!type) return body;
  const fill = (task: unknown): unknown => {
    if (!task || typeof task !== "object" || Array.isArray(task)) return task;
    const t = task as Record<string, unknown>;
    const webMode = [t.url, t.search_param].some((v) => typeof v === "string" && WEB_MODE.test(v));
    return {
      resolve_goto_urls: true,
      ...(type === "organic" && !webMode ? { resolve_poisoned_results: true } : {}),
      ...t,
    };
  };
  return Array.isArray(body) ? body.map(fill) : fill(body);
}
