# @mirage-cli/vercel-cli

Read-only CLI for [Vercel Observability](https://vercel.com/docs/observability): the AI Traffic
dashboard and any other Vercel metric. The command is `vercel-metrics`, separate from Vercel's own
`vercel` CLI, which ships as a native binary and can't run inside Mirage or a Worker.

```sh
export VERCEL_TOKEN=...   # https://vercel.com/account/settings/tokens

vercel-metrics ai summary -p my-team/my-site
vercel-metrics ai bots    -p https://vercel.com/my-team/my-site/observability/ai-traffic --since 7d
vercel-metrics ai pages   -p my-team/my-site --bot gptbot,oai-searchbot --path '/blog/*'
```

## Commands

| Command | Shows |
| --- | --- |
| `teams`, `projects` | What the token can see |
| `ai summary` | Total, crawler, assistant, Markdown and failed requests |
| `ai bots` | Requests by bot |
| `ai pages` | Most requested pages, split by crawler and assistant |
| `ai errors` | Failed requests by page and status (`--by-bot`) |
| `ai markdown` | Pages requested as `text/markdown` (`--by-bot`) |
| `ai trend` | Requests over time (`--by-bot`, `--granularity`) |
| `schema [search]` | Every metric you can query; with a search, its fields too |
| `query <metrics...>` | Any metric, with `--group-by`, `--filter`, `--granularity`, `--aggregation`, `--unique`, `--formula` |

Common flags: `--project` (name, id, `team/project` or dashboard URL), `--all-projects`, `--team`,
`--since`, `--until`, `--env`, `--filter`, `--limit`, `--format table|json|jsonl|csv`. The `ai`
reports add `--bot`, `--type crawler|assistant`, `--path` and `--status`.

Filters use Vercel's KQL: `botName:"gptbot"`, `requestPath:/blog/*`, `httpStatus >= 400`,
`not requestPath:/_next/*`. A `*` only works outside quotes.

## Good to know

- Results are aggregated counts, not individual log lines.
- Times are UTC. Vercel's limit is 92 days back, but it varies by metric and plan: AI traffic on a Pro
  team with Observability Plus stopped at 32 days.
- With time buckets, Vercel widens the range to whole buckets, so the first one can start before `--since`.
- Vercel ignores a group-by field that a metric doesn't have and returns plain totals. `query` checks
  the field against the schema first and stops with the list of valid ones.
- `vercel.ai_traffic.count` has no path or status fields. Use the `crawler`, `assistant`,
  `markdown_requests` or `failed_requests` metrics for those.
- Most metrics need Observability Plus. Vercel also caps how much data a team can query per day.

## Read-only

Vercel tokens can usually write, so the client has no generic request method. It calls six fixed
routes: `GET /v2/teams`, `GET /v2/teams/{team}`, `GET /v9/projects`, `GET /v9/projects/{project}`,
`GET /v1/observability/metrics/schema` and `POST /v1/observability/metrics`, a query that only
reads. A test fails if any command calls something else.

## Env vars

- `VERCEL_TOKEN` (required)
- `VERCEL_TEAM`, `VERCEL_PROJECT` (optional defaults)
