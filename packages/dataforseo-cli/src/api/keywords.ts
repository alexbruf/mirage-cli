/**
 * Pure async API functions for the "keywords" group. The CLI commands and
 * any programmatic caller delegate to these.
 */
import { call, type DfsResponse } from "../lib/client.ts";
import { postTasks, type TaskPostResult } from "../lib/tasks.ts";

export interface LocLang {
  locationName?: string;
  locationCode?: number;
  languageName?: string;
  languageCode?: string;
}

function locLangPayload(loc: LocLang): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (loc.locationCode !== undefined) body.location_code = loc.locationCode;
  else body.location_name = loc.locationName ?? "United States";
  if (loc.languageCode !== undefined) body.language_code = loc.languageCode;
  else body.language_name = loc.languageName ?? "English";
  return body;
}

/** The task body, identical for live and task_post so both echo the same `data`. */
function searchVolumeBody(opts: LocLang & { keywords: string[]; includeSerpInfo?: boolean }): Record<string, unknown> {
  return {
    ...locLangPayload(opts),
    keywords: opts.keywords,
    include_serp_info: opts.includeSerpInfo ?? false,
  };
}

export async function keywordsSearchVolume(
  opts: LocLang & { keywords: string[]; includeSerpInfo?: boolean },
): Promise<DfsResponse> {
  return call("keywords_data/google_ads/search_volume/live", searchVolumeBody(opts));
}

/** Google Ads search_volume takes up to 1000 keywords in one task. */
export const SEARCH_VOLUME_KEYWORDS_PER_TASK = 1000;

/**
 * Queue search volume through the standard queue: up to 1000 keywords per
 * task (one charge per task, whatever the count), up to 100 tasks per
 * request. Read the results back from `keywords_data/google_ads/search_volume`.
 * Each task carries the same body a live call sends.
 */
export async function keywordsSearchVolumeTasks(
  opts: LocLang & { keywords: string[]; includeSerpInfo?: boolean },
): Promise<TaskPostResult> {
  const bodies: Record<string, unknown>[] = [];
  for (let i = 0; i < opts.keywords.length; i += SEARCH_VOLUME_KEYWORDS_PER_TASK) {
    bodies.push(searchVolumeBody({ ...opts, keywords: opts.keywords.slice(i, i + SEARCH_VOLUME_KEYWORDS_PER_TASK) }));
  }
  return postTasks("keywords_data/google_ads/search_volume", bodies, (body) => ({
    keywords: Array.isArray(body.keywords) ? body.keywords.length : 0,
  }));
}

export async function keywordsIdeas(
  opts: LocLang & { keywords: string[]; limit?: number },
): Promise<DfsResponse> {
  return call("dataforseo_labs/google/keyword_ideas/live", {
    ...locLangPayload(opts),
    keywords: opts.keywords,
    limit: opts.limit ?? 100,
  });
}

export async function keywordsSuggestions(
  opts: LocLang & { keyword: string; limit?: number },
): Promise<DfsResponse> {
  return call("dataforseo_labs/google/keyword_suggestions/live", {
    ...locLangPayload(opts),
    keyword: opts.keyword,
    limit: opts.limit ?? 100,
  });
}

export async function keywordsRanked(
  opts: LocLang & { target: string; limit?: number },
): Promise<DfsResponse> {
  return call("dataforseo_labs/google/ranked_keywords/live", {
    ...locLangPayload(opts),
    target: opts.target,
    limit: opts.limit ?? 100,
  });
}
