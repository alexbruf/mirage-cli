---
"@mirage-cli/dataforseo-cli": minor
---

**Default-behaviour change: SERP and search-volume commands now queue tasks instead of calling live.** Migration: add `--live` to keep the 0.1.x behaviour and output.

`dfs serp google organic|maps|news|images`, `dfs serp youtube organic` and `dfs keywords search-volume` now post to DataForSEO's standard queue (`task_post`) by default. It costs less than live (a Google organic page at depth 10 is $0.0012 queued against $0.0040 live, both with poisoned-SERP repair) and the command returns at once instead of holding open while DataForSEO works (a live organic SERP with goto-URL resolution took 99 to 106 seconds). The command prints `{family, task_ids, tasks, cost, fetch}`, where `tasks` maps each id to its keyword.

- Batching: SERP commands take many keywords and post one task per keyword, 100 per request, splitting larger lists. `keywords search-volume` packs up to 1000 keywords per task (one charge per task). Keywords come as arguments, from `--keywords-file <path>`, or from stdin with `--keywords-file -`.
- New `dfs tasks ready <family>` (tasks_ready) and `dfs tasks get <family> <id...>` (task_get). Both are free and report no cost, although DataForSEO repeats the post's cost in every task_get. `tasks get` prints exactly what the `--live` command prints for the same task, with the same `-o`, `--columns` and `--full`. `--ids-file` takes ids one per line or the post's JSON (family included). `--wait <secs>` (max 240) polls queued tasks and is a hard ceiling (returns by the wait plus about 3 seconds); tasks still queued are named on stderr with exit status 3. `--out-dir <dir>` with `--name` (`{n}`, `{slug}`, `{id}`) writes one file per task. `--with-task` tags items with `task_id` and `task_keyword`.
- `--live` with several keywords on a SERP command is an error, since live SERP endpoints take one keyword.
- `dfs serp youtube organic --depth` now sends `block_depth` (default 20). It used to send `depth`, which the endpoint does not take.
- `keywords ideas|suggestions|ranked` (DataForSEO Labs, live only), `labs`, `backlinks`, `ai`, `trends` and `raw` are unchanged. The API functions (`serpGoogleOrganic`, `keywordsSearchVolume`, ...) still call live; queued variants are `*Tasks`, plus `tasksGet`, `tasksReady` and `postTasks`.
