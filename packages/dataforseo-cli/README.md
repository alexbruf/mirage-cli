# dataforseo-cli

`dfs` — an ergonomic CLI **and** a programmatic library for the DataForSEO API.

- Curated commands cover ~30 high-value endpoints.
- `dfs raw` escape hatch hits any of the 437 endpoints by path (driven off the official OpenAPI spec, slimmed at build time to a 327 KiB JSON index).
- Same command definitions are exported as a library — the `command()` factory and `CommandSpec` / `Option` / `Operand` / `OperandKind` / `IOResult` shapes match `@struktoai/mirage-browser`, so a command authored here can be lifted into a mirage workspace later without rewrite.

Bun + TypeScript. Companion Claude Code skill in `skill/`.

## Install

```bash
bun install
bun run build
ln -sf "$PWD/dist/dfs.js" /usr/local/bin/dfs

# Or compile a standalone binary:
bun run compile && cp bin/dfs /usr/local/bin/dfs
```

## Auth

```bash
dfs login --login you@example.com --password <api_password>
# or
export DATAFORSEO_LOGIN=you@example.com
export DATAFORSEO_PASSWORD=...
```

Credentials are written to `~/.config/dataforseo/config.json` (chmod 600).

## Quick tour

```bash
dfs whoami
dfs user

# keyword research (search-volume is queued by default: post, then fetch)
dfs keywords search-volume "seo tools" "keyword research"          # prints task ids
dfs tasks get keywords_data/google_ads/search_volume <id> --wait 60 -o table
dfs keywords search-volume "seo tools" "keyword research" --live -o table
dfs labs bulk-difficulty "seo tools" "ai search" "claude code"
dfs labs intent "buy nike shoes" "how to tie shoelaces" -o table
dfs keywords ranked example.com --limit 500 -o csv > ranked.csv

# SERPs (queued by default: one task per keyword; add --live for one keyword now)
dfs serp google organic "best running shoes" "trail shoes" --depth 10 > post.json
dfs tasks get --ids-file post.json --wait 60 --out-dir serps --name 'serp-{n}.json'
dfs serp google organic "best running shoes" --advanced --device mobile --live
dfs serp google organic "best running shoes" --resolve-poisoned-results false  # on by default; adds one SERP page to the cost
dfs serp google organic "best running shoes" --resolve-goto-urls false  # on by default; real URLs instead of google.com/goto links
dfs serp google news "anthropic claude" --live
dfs serp google images "minimalist desk" --live

# backlinks + gap
dfs backlinks summary example.com -o table
dfs labs competitors example.com --limit 50
dfs labs intersection example.com competitor.com --limit 200

# AI visibility (LLM mentions, top-cited pages/domains, AI search volume)
dfs ai top-domains "claude code" -o table
dfs ai search-volume "seo tools" "keyword research"
dfs ai ask "summarize the latest Claude release" --model claude

# trends
dfs trends explore "chatgpt" "claude" --date-from 2026-01-01
```

## Queued by default (0.2.0)

`dfs serp google organic|maps|news|images`, `dfs serp youtube organic` and
`dfs keywords search-volume` post to DataForSEO's standard queue (`task_post`)
by default. The standard queue is cheaper than live and does not hold the
command open while DataForSEO works. The command prints one JSON object:

```json
{
  "family": "serp/google/organic/regular",
  "task_ids": ["12060139-9743-0066-0000-fb9a3f3da7b7"],
  "tasks": [{ "id": "12060139-9743-0066-0000-fb9a3f3da7b7", "keyword": "dataforseo api" }],
  "cost": 0.0012,
  "fetch": "dfs tasks get serp/google/organic/regular 12060139-... --wait 60 ..."
}
```

`--live` is the old behaviour: the live endpoint, results printed now, same
output as 0.1.x. Live SERP commands take one keyword.

| Command | Default | Batching |
| --- | --- | --- |
| `serp google organic\|maps\|news\|images`, `serp youtube organic` | queued | one task per keyword, 100 tasks per request, more are split |
| `keywords search-volume` | queued | up to 1000 keywords per task (one charge per task), 100 tasks per request |
| `keywords ideas\|suggestions\|ranked`, `labs`, `backlinks`, `ai` | live only | DataForSEO Labs and these APIs have no task_post |
| `trends` | live | `keywords_data/google_trends/explore` has a task_post; reach it with `dfs raw` and fetch with `dfs tasks get keywords_data/google_trends/explore` |

Keywords come as arguments, from `--keywords-file <path>` (one per line), or
from stdin with `--keywords-file -`. Blank lines and exact repeats are dropped.

Read results back with `dfs tasks` (free; nothing is reported as a cost, even
though DataForSEO repeats the post's cost in every task_get response):

```bash
dfs tasks ready serp/google/organic/regular             # finished, not yet fetched
dfs tasks get serp/google/organic/regular <id...>       # same output as --live
dfs tasks get --ids-file post.json --wait 60            # the post's JSON, or ids one per line; '-' is stdin
dfs tasks get --ids-file post.json --out-dir serps --name 'serp-{n}.json'
```

- Output: `tasks get` prints what the `--live` command prints for the same task,
  with the same `-o`, `--columns` and `--full`. For one task, `--full` is
  DataForSEO's task_get response untouched; its envelope, tasks, results and
  items have the same structure as the live response. Values that identify the
  call differ: task `id`, `time`, `path` and `data.function` (`task_get`
  instead of `live`). Several tasks print their items together; `--with-task`
  adds `task_id` and `task_keyword` to each item.
- `--out-dir <dir>` writes one file per task, each exactly what `--live` would
  print for it. `--name` sets the file name: `{n}` (position, from 1), `{slug}`
  (the keyword, or the id), `{id}`; default `{n}-{slug}.json`. Stdout lists the
  files.
- `--wait <secs>` polls tasks still in the queue, up to 240 seconds. It is a
  hard ceiling: the command returns by the wait plus about 3 seconds (the
  shortest timeout a last request gets), whatever the API's speed. Without
  `--wait` it makes one pass, itself bounded to 60 seconds. Standard queue
  tasks usually take one to two minutes. Tasks still queued, or not fetched
  in time, are named on stderr and the exit status is 3; finished ones are
  still printed or written.
- The family is the `family` the post printed: `serp/google/organic/regular`
  (or `/advanced` with `--advanced`), `serp/google/{maps,news,images}/advanced`,
  `serp/youtube/organic/advanced`, `keywords_data/google_ads/search_volume`. Any
  endpoint with a task_get works, so tasks posted with `dfs raw .../task_post`
  can be fetched too.

`dfs serp youtube organic --depth` now sends `block_depth` (default 20, billed
per 20 blocks); up to 0.1.13 it sent `depth`, which the endpoint does not take.

## Discovering endpoints

```bash
dfs endpoints tags
dfs endpoints list --tag KeywordsData -q trends
dfs endpoints show keywords_data/google_trends/explore/live
```

## Raw escape hatch

```bash
# Curated command doesn't exist? Hit the endpoint directly.
dfs raw keywords_data/google_trends/explore/live \
  -d '{"keywords":["seo","sem"],"location_code":2840}'

# Key/value shorthand:
dfs raw serp/google/organic/live/advanced \
  --kv keyword="best laptops" location_code=2840 language_code=en device=mobile

# Batch (cheaper, up to 100 tasks). Google organic tasks get resolve_goto_urls and
# resolve_poisoned_results by default; set either to false on a task to opt out.
dfs raw serp/google/organic/task_post \
  -d '[{"keyword":"seo","location_code":2840,"language_code":"en"},{"keyword":"sem","location_code":2840,"language_code":"en"}]'

# Use the OpenAPI spec's example body:
dfs raw serp/google/organic/live/regular --example
```

## Output

Every data command supports `-o json|ndjson|table|csv|raw` and `--columns col1,col2`. Cost is printed to stderr.

## Programmatic use

The package exports three layers — pick whichever fits.

**1. Plain async functions** — typed wrappers, return the raw `DfsResponse`:

```ts
import { keywordsSearchVolume } from 'dataforseo-cli'

const resp = await keywordsSearchVolume({
  keywords: ['seo tools', 'keyword research'],
  locationName: 'United States',
})
```

The plain functions call the live endpoints, as before. The queued variants
(`keywordsSearchVolumeTasks`, `serpGoogleOrganicTasks`, `serpGoogleMapsTasks`,
`serpGoogleNewsTasks`, `serpGoogleImagesTasks`, `serpYoutubeOrganicTasks`)
post tasks and return `{ family, task_ids, tasks, cost, fetch }`; read them
back with `tasksGet(family, ids, { waitSecs })` and `tasksReady(family)`.

**2. Mirage-shaped command definitions** — call them via `invoke()` for CLI-style argument parsing without spawning a subprocess:

```ts
import { invoke, keywordsSearchVolumeCmd } from 'dataforseo-cli'

const { text, result } = await invoke(keywordsSearchVolumeCmd, {
  texts: ['seo tools'],
  flags: { location: 'United States', output: 'table', live: true },
})
console.log(text)
console.log(`exit: ${result.exitCode}`)

// Or pass argv tokens, like the CLI would receive:
await invoke(keywordsSearchVolumeCmd, ['--location', 'United States', 'seo tools'])
```

**3. Author your own command using the same primitives** — same shape as `@struktoai/mirage-browser`:

```ts
import {
  command,
  CommandSpec,
  IOResult,
  Operand,
  OperandKind,
  Option,
  invoke,
} from 'dataforseo-cli'

const greet = command({
  name: 'greet',
  spec: new CommandSpec({
    description: 'Print hello <name>.',
    options: [new Option({ short: 'u', long: 'upper', description: 'shout it' })],
    positional: [new Operand({ kind: OperandKind.TEXT, name: 'name' })],
  }),
  async fn(parsed) {
    const name = parsed.texts[0] ?? 'world'
    const upper = parsed.flag('upper', false) === true
    const msg = upper ? `HELLO ${name.toUpperCase()}!\n` : `hello ${name}\n`
    return [new TextEncoder().encode(msg), new IOResult({ exitCode: 0 })]
  },
})

await invoke(greet, { texts: ['alex'], flags: { upper: true } })
```

To plug your own commands into the CLI, import `toCommander(cmd)` and add the resulting `Command` to your commander program.

## Refresh the spec

When DataForSEO ships new endpoints:

```bash
bun run spec:refresh
```

Pulls the latest `openapi_specification.yaml` from `dataforseo/OpenApiDocumentation`.

## Companion Claude skill

Drop `skill/` into `~/.claude/skills/dataforseo` (or your skill manager) — it teaches Claude when to reach for `dfs` and how to use the curated commands + raw escape hatch.

## License

MIT
