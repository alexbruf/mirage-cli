# @mirage-cli/openrouter-cli

Fetch-only OpenRouter CLI for model and image discovery, API-key quota
inspection, generation cost metadata, chat completions, typed decisions, image
generation, embeddings, and the async Batch API.
It exposes a pure
`buildProgram()` for in-process hosts and a standalone `openrouter` binary.

## Install and authenticate

```sh
bun add @mirage-cli/openrouter-cli
export OPENROUTER_API_KEY='sk-or-v1-...'
```

Optional configuration:

- `OPENROUTER_API_BASE_URL` defaults to `https://openrouter.ai/api/v1`.
- `OPENROUTER_HTTP_REFERER` sets the optional `HTTP-Referer` attribution header.
- `OPENROUTER_APP_TITLE` sets `X-OpenRouter-Title`.
- `OPENROUTER_APP_CATEGORIES` sets `X-OpenRouter-Categories`.

All values also have equivalent global CLI flags. Secrets are never persisted
or printed.

## Commands

```sh
openrouter models list --supports tools --sort pricing-low-to-high -f table
openrouter models get openai/gpt-4o
openrouter models endpoints anthropic/claude-sonnet-4.6
openrouter providers list
openrouter key
openrouter generation gen-abc123
openrouter chat --model openai/gpt-4o --prompt 'Say hello' -f text
openrouter images models -f table
openrouter images endpoints openai/gpt-image-1-mini
openrouter images generate \
  --model openai/gpt-image-1-mini \
  --prompt 'A blue orchid in a glass greenhouse' \
  --output /sessions/example/orchid.png
```

`chat` is billable. It requires an explicit `model` or `models` field and adds
a conservative `max_completion_tokens: 2048` cap when the request omits one.
Override it with `--max-completion-tokens` or in a request file.

For tools, structured output, multimodal messages, fallback models, plugins,
or other OpenRouter fields, pass a complete JSON body:

```sh
openrouter chat --request ./request.json
cat request.json | openrouter chat --request -
```

The request path is fixed to `/chat/completions`; this package intentionally
does not expose arbitrary HTTP methods or API-key management endpoints.

## Decisions

`decisions` calls the OpenRouter Decisions API (`POST /api/alpha/decisions`)
with a decision model such as `typesafe/jev-1.14`. It returns typed answers
with probabilities instead of text: `noul` (probability a condition holds),
`choice` (one of your options), `score` (position on an ordered scale) and,
on jev-1.14, `box` (where a target is in an image). It is billable on input
tokens; output tokens are free.

```bash
openrouter decisions --model typesafe/jev-1.14 \
  --state 'Help! My payouts have been failing for 3 days.' \
  --questions ./questions.json -f text
openrouter decisions --model typesafe/jev-1.14 --state-file ./ticket.json \
  --questions ./questions.json --image ./screenshot.png
openrouter decisions --request ./decision.json
```

`--questions` is a JSON object keyed by question name:

```json
{
  "urgent": { "type": "noul", "instructions": "Is this urgent?",
              "criteria": { "true": "Time-sensitive", "false": "Can wait" } },
  "team": { "type": "choice", "instructions": "Which team should handle it?",
            "criteria": { "billing": "Payments", "technical": "Bugs and outages" } },
  "severity": { "type": "score", "instructions": "How severe is it?",
                "criteria": ["Low", "Medium", "High"] }
}
```

`--state-file` sends a JSON object or array as structured state and anything
else as text. `--image` (repeatable) appends an image URL or a local/mounted
file to the state. `-f text` prints one tab-separated line per answer; the
default JSON output is the full response, including `usage.cost`.

## Image generation

`images models` and `images endpoints` inspect the dedicated OpenRouter Images
API without generating anything. `images generate` is billable and always
requires both an explicit `--model` and `--output` path. No model is silently
selected on the operator's behalf.

The command currently generates exactly one image per invocation. Common image
options are available as flags, and advanced OpenRouter fields can be supplied
in a complete JSON request with `--request <file|->`. `--model` remains
required and overrides the request file. Reference images may be public URLs,
base64 data URLs, or local/Mirage-mounted paths supplied with repeatable
`--reference` flags.

Generated base64 is decoded before output. The image bytes are written directly
to `--output`, while stdout contains only a compact receipt with the selected
model, path, media type, byte count, timestamp, and usage/cost when returned.
Mirage runtimes should use a writable mounted path such as
`/sessions/<session-id>/image.png`; standalone users may use a normal local
path. The command never prints `b64_json` to stdout.

For inexpensive drafts, start with `openai/gpt-image-1-mini`. For final-quality
output, choose `openai/gpt-image-2`. Model capabilities and pricing change, so
inspect `images endpoints <model>` before relying on a quality, resolution,
background, reference-image, or provider-specific option.

## Embeddings

```sh
openrouter embeddings models -f table
openrouter embeddings create --model openai/text-embedding-3-small --input 'hello' --input 'world'
openrouter embeddings create --model openai/text-embedding-3-small \
  --input-file ./texts.txt --dimensions 512 --output ./embeddings.json
openrouter embeddings create --request ./embedding-request.json
```

`embeddings create` is billable and synchronous. `--input` is repeatable, and
`--input-file` reads one input per non-empty line. `--dimensions`,
`--encoding-format float|base64`, `--input-type query|document`, `--user`, and
repeatable `--provider` (routing order) map to the Embeddings API fields. Use
`--request` for multimodal or contextual (nested `string[][]`) input.

With `--output`, the full response is written to that path and stdout shows
only a receipt (model, count, dimensions, usage, bytes). Without it, JSON
prints the upstream response, `-f jsonl` prints one embedding object per line,
and `-f text` prints one vector per line.

## Async batches

The Batch API runs requests in the background at about half the sync price.
Most batches finish in minutes; the limit is 24 hours. It supports
`/v1/embeddings`, `/v1/chat/completions`, `/v1/responses`, and `/v1/messages`,
with one model and one endpoint per batch.

```sh
# Submit: one request per line (or --chunk-size N lines per request)
openrouter batch create --model openai/text-embedding-3-small \
  --input-file ./corpus.txt --chunk-size 50

# Or submit any batch body: {"endpoint", "model", "requests": [{custom_id, body}]}
openrouter batch create --request ./batch.json

openrouter batch list --status validating --status in_progress -f table
openrouter batch status <batch-id>
openrouter batch wait <batch-id> --interval 30 --timeout 3600
openrouter batch results <batch-id> --all --output ./results.jsonl
openrouter batch delete <batch-id>
```

`batch` also answers to `batches`. Notes:

- `--input-file` builds `/v1/embeddings` requests. Each `custom_id` is
  `line-<n>`, the 1-based line number of the request's first input, so results
  map back to the source file. With `--chunk-size` above 1, the result's
  `data[i]` is line `n + i` among the non-empty lines.
- Results are not in request order; match them by `custom_id`. A `completed`
  batch can still contain failed rows, and the `results` receipt counts them.
- `--callback-url <https-url>` asks OpenRouter to POST a webhook when the batch
  finishes. For chat, responses, and messages batches, `--provider <slug>` sets
  `provider.only` and `--no-fallbacks` sets `allow_fallbacks: false`.
  Embeddings batches do not accept provider routing, so the CLI rejects it.
- A `--request` file may set `completion_window`; `24h` is the only accepted
  value. `--limit` is 1 to 100 for `batch list` and 1 to 1000 for
  `batch results`.
- A batch can return `404` for a few seconds after `create`. `wait` retries
  that for up to 60 seconds; `status` does not.
- `results --output` to a local path writes each page as it arrives (to
  `<path>.partial`, renamed when done), so memory stays at one page. Mirage
  mounted paths can only be written whole, so there the rows are held as text
  and written once at the end.
- `status`, `wait`, and `list` omit inline `results`. Read rows with
  `batch results`, which pages through `next_cursor` with `--all`.
- There is no cancel. `delete` works only on a finished batch, removes stored
  requests and results, and does not refund.
- Embeddings batches do not support multimodal input, `input_type`, or
  `provider`.
- `embeddings create` reports its cost to the Mirage runner like `chat` does.
  Batch commands report nothing: usage is null at submit, and the final
  `usage.cost` appears on `batch status` once the batch completes.

## Streaming

`openrouter chat --stream` parses OpenRouter SSE correctly:

- comment heartbeats are ignored;
- `[DONE]` terminates the stream;
- the final usage-only chunk is preserved;
- `X-Generation-Id` is captured;
- an in-band error chunk exits nonzero even though its HTTP status is 200.

The standalone binary writes `-f text` deltas immediately. Mirage command
runtimes may materialize stdout before returning it, so streaming there is
correct but may not appear token by token.

## Output

JSON is the default. `jsonl`, `table`, `csv`, and `text` are available through
`-f, --format`. Chat JSON preserves the upstream OpenAI-compatible response,
including `usage.cost`, finish reasons, tool calls, and provider metadata.
Image generation prints a compact receipt instead of the upstream base64 body.

## Retry behavior

Read-only GET requests retry once only when a `429` or `503` includes a numeric
`Retry-After` of at most 15 seconds. Billable chat, image, embeddings, and batch
POST requests are not automatically retried because a network failure may be ambiguous and the
API does not document an idempotency key for either operation.

## Library use

```ts
import { buildProgram, OpenRouterClient } from "@mirage-cli/openrouter-cli";

const program = buildProgram();
const client = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY! });
```

Requires Bun 1.1+ or Node 18+ with global `fetch`.
