import { call, type DfsResponse } from "../lib/client.ts";
import { SERP_TIMEOUT_MS } from "../lib/serp-defaults.ts";
import { postTasks, type TaskPostResult } from "../lib/tasks.ts";
import type { LocLang } from "./keywords.ts";

function locLangPayload(loc: LocLang): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (loc.locationCode !== undefined) body.location_code = loc.locationCode;
  else body.location_name = loc.locationName ?? "United States";
  if (loc.languageCode !== undefined) body.language_code = loc.languageCode;
  else body.language_name = loc.languageName ?? "English";
  return body;
}

export interface SerpOpts extends LocLang {
  keyword: string;
  device?: "desktop" | "mobile";
  depth?: number;
}

export interface SerpGoogleNewsOpts extends SerpOpts {
  /**
   * Replace `google.com/goto` redirect links with the real URLs. Default: true.
   * Slower: a live call can take up to 260 seconds.
   */
  resolveGotoUrls?: boolean;
}

export interface SerpGoogleOrganicOpts extends SerpGoogleNewsOpts {
  advanced?: boolean;
  /**
   * Detect poisoned SERPs and restore the affected organic results from
   * Google's Web mode. Default: true. DataForSEO charges one extra SERP page
   * per task for this, whether or not poisoning is found.
   */
  resolvePoisonedResults?: boolean;
}

/** The same options for many keywords: one queued task per keyword. */
export type SerpTasksOpts<O extends SerpOpts> = Omit<O, "keyword"> & { keywords: string[] };

// --- Task bodies: identical for live and task_post ---------------------------

function organicBody(opts: SerpGoogleOrganicOpts): Record<string, unknown> {
  return {
    ...locLangPayload(opts),
    keyword: opts.keyword,
    device: opts.device ?? "desktop",
    depth: opts.depth ?? 100,
    resolve_goto_urls: opts.resolveGotoUrls ?? true,
    resolve_poisoned_results: opts.resolvePoisonedResults ?? true,
  };
}

function mapsBody(opts: SerpOpts): Record<string, unknown> {
  return { ...locLangPayload(opts), keyword: opts.keyword, device: opts.device ?? "desktop", depth: opts.depth ?? 100 };
}

/**
 * YouTube has no `depth`; its field is `block_depth` (blocks of results,
 * default 20, billed per 20). Up to 0.1.13 this sent `depth`, which the
 * endpoint does not take, so `depth` here now maps to `block_depth`.
 */
function youtubeBody(opts: SerpOpts): Record<string, unknown> {
  return { ...locLangPayload(opts), keyword: opts.keyword, block_depth: opts.depth ?? 20 };
}

function newsBody(opts: SerpGoogleNewsOpts): Record<string, unknown> {
  return {
    ...locLangPayload(opts),
    keyword: opts.keyword,
    device: opts.device ?? "desktop",
    depth: opts.depth ?? 100,
    resolve_goto_urls: opts.resolveGotoUrls ?? true,
  };
}

function imagesBody(opts: SerpOpts): Record<string, unknown> {
  return { ...locLangPayload(opts), keyword: opts.keyword, device: opts.device ?? "desktop", depth: opts.depth ?? 100 };
}

const keywordLabel = (body: Record<string, unknown>) => ({ keyword: body.keyword });

function postEach<O extends SerpOpts>(
  family: string,
  opts: SerpTasksOpts<O>,
  body: (o: O) => Record<string, unknown>,
): Promise<TaskPostResult> {
  const { keywords, ...shared } = opts;
  return postTasks(
    family,
    keywords.map((keyword) => body({ ...shared, keyword } as unknown as O)),
    keywordLabel,
  );
}

// --- Live ---------------------------------------------------------------------

export async function serpGoogleOrganic(opts: SerpGoogleOrganicOpts): Promise<DfsResponse> {
  const path = opts.advanced ? "serp/google/organic/live/advanced" : "serp/google/organic/live/regular";
  return call(path, organicBody(opts), { timeoutMs: SERP_TIMEOUT_MS });
}

export async function serpGoogleMaps(opts: SerpOpts): Promise<DfsResponse> {
  return call("serp/google/maps/live/advanced", mapsBody(opts));
}

export async function serpYoutubeOrganic(opts: SerpOpts): Promise<DfsResponse> {
  return call("serp/youtube/organic/live/advanced", youtubeBody(opts));
}

export async function serpGoogleNews(opts: SerpGoogleNewsOpts): Promise<DfsResponse> {
  return call("serp/google/news/live/advanced", newsBody(opts), { timeoutMs: SERP_TIMEOUT_MS });
}

export async function serpGoogleImages(opts: SerpOpts): Promise<DfsResponse> {
  return call("serp/google/images/live/advanced", imagesBody(opts));
}

// --- Standard queue (task_post): one task per keyword, 100 per request ------

/** Results are read from `serp/google/organic/regular` or `.../advanced` (with `advanced`). */
export async function serpGoogleOrganicTasks(opts: SerpTasksOpts<SerpGoogleOrganicOpts>): Promise<TaskPostResult> {
  const family = opts.advanced ? "serp/google/organic/advanced" : "serp/google/organic/regular";
  return postEach(family, opts, organicBody);
}

export async function serpGoogleMapsTasks(opts: SerpTasksOpts<SerpOpts>): Promise<TaskPostResult> {
  return postEach("serp/google/maps/advanced", opts, mapsBody);
}

export async function serpGoogleNewsTasks(opts: SerpTasksOpts<SerpGoogleNewsOpts>): Promise<TaskPostResult> {
  return postEach("serp/google/news/advanced", opts, newsBody);
}

export async function serpGoogleImagesTasks(opts: SerpTasksOpts<SerpOpts>): Promise<TaskPostResult> {
  return postEach("serp/google/images/advanced", opts, imagesBody);
}

export async function serpYoutubeOrganicTasks(opts: SerpTasksOpts<SerpOpts>): Promise<TaskPostResult> {
  return postEach("serp/youtube/organic/advanced", opts, youtubeBody);
}
