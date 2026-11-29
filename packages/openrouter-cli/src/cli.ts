import { Command } from "commander";
import { Buffer } from "node:buffer";
import {
  ApiError,
  type Batch,
  BATCH_ENDPOINTS,
  type BatchCreateRequest,
  type BatchEndpoint,
  type BatchRequestItem,
  type BatchResult,
  type ChatRequest,
  type ChatResponse,
  type DecisionsRequest,
  type DecisionsResponse,
  type EmbeddingRequest,
  type EmbeddingResponse,
  FINAL_BATCH_STATUSES,
  type ImageGenerationRequest,
  type ImageGenerationResponse,
  type ImageReference,
  type JsonRecord,
  OpenRouterClient,
  type Query,
} from "./client.ts";
import { resolveConfig } from "./config.ts";
import { parseFormat, renderList, renderObject, type Format } from "./output.ts";

const VERSION = "0.3.0";

interface GlobalOptions {
  apiKey?: string;
  baseUrl?: string;
  httpReferer?: string;
  appTitle?: string;
  appCategories?: string;
  format?: string;
}

interface ChatOptions {
  model?: string;
  prompt?: string;
  system?: string;
  request?: string;
  maxCompletionTokens?: string;
  temperature?: string;
  provider: string[];
  requireParameters?: boolean;
  zdr?: boolean;
  sessionId?: string;
  user?: string;
  stream?: boolean;
}

interface DecisionsOptions {
  model?: string;
  request?: string;
  state?: string;
  stateFile?: string;
  questions?: string;
  image: string[];
  sessionId?: string;
  user?: string;
}

interface ImageGenerateOptions {
  model?: string;
  prompt?: string;
  request?: string;
  output?: string;
  size?: string;
  resolution?: string;
  aspectRatio?: string;
  quality?: string;
  outputFormat?: string;
  background?: string;
  outputCompression?: string;
  seed?: string;
  reference: string[];
}

interface EmbeddingsCreateOptions {
  model?: string;
  input: string[];
  inputFile?: string;
  request?: string;
  dimensions?: string;
  encodingFormat?: string;
  inputType?: string;
  user?: string;
  provider: string[];
  output?: string;
}

interface BatchCreateOptions {
  model?: string;
  endpoint: string;
  request?: string;
  inputFile?: string;
  chunkSize: string;
  dimensions?: string;
  callbackUrl?: string;
  provider: string[];
  fallbacks: boolean;
}

interface BatchListOptions {
  status: string[];
  limit?: string;
  after?: string;
  createdAfter?: string;
  createdBefore?: string;
}

interface BatchWaitOptions {
  interval: string;
  timeout: string;
}

interface BatchResultsOptions {
  limit?: string;
  cursor?: string;
  all?: boolean;
  output?: string;
}

interface MirageFileIoBridge {
  canHandle(path: unknown): boolean;
  readFileSync(path: unknown, options?: unknown): string | Uint8Array | null;
  writeFileSync?(path: unknown, data: unknown, options?: unknown): boolean;
}

interface PreparedImage {
  path: string;
  media_type: string;
  bytes: Uint8Array;
}

const MAX_GENERATED_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_REFERENCE_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_REFERENCE_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 4;
const DEFAULT_BATCH_CHUNK_SIZE = 1;
const NEW_BATCH_404_GRACE_MS = 60_000;

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("openrouter")
    .description(
      "OpenRouter CLI for model discovery, quota inspection, generation metadata, chat, typed decisions, images, embeddings, and async batches.",
    )
    .version(VERSION)
    .option("--api-key <key>", "API key (or OPENROUTER_API_KEY)")
    .option("--base-url <url>", "API base URL (or OPENROUTER_API_BASE_URL)")
    .option("--http-referer <url>", "Optional HTTP-Referer app attribution header")
    .option("--app-title <name>", "Optional X-OpenRouter-Title app attribution header")
    .option("--app-categories <list>", "Optional X-OpenRouter-Categories header")
    .option("-f, --format <fmt>", "Output: json | jsonl | table | csv | text", "json");

  const globals = (): GlobalOptions => program.opts<GlobalOptions>();
  const format = (): Format => parseFormat(globals().format);
  const client = (): OpenRouterClient => {
    const cfg = resolveConfig(globals());
    return new OpenRouterClient(cfg);
  };

  const models = program.command("models").description("Discover OpenRouter models and endpoints");
  models
    .command("list")
    .description("List models, optionally filtered and server-sorted")
    .option("-q, --query <text>", "Free-text model name or slug search")
    .option("--supports <list>", "Required supported parameters, comma-separated")
    .option("--input-modality <list>", "Input modalities, comma-separated")
    .option("--output-modality <list>", "Output modalities, comma-separated")
    .option("--sort <order>", "Server sort, such as pricing-low-to-high or context-high-to-low")
    .option("--context <tokens>", "Minimum context length")
    .option("--min-price <amount>", "Minimum prompt price in dollars per million tokens")
    .option("--max-price <amount>", "Maximum prompt price in dollars per million tokens")
    .option("--author <list>", "Model author slugs, comma-separated")
    .option("--provider <list>", "Hosting providers, comma-separated")
    .option("--arch <name>", "Architecture or model family")
    .option("--zdr", "Only zero-data-retention models")
    .option("--region <region>", "Data region, currently eu")
    .option("--eligible", "Use the API-key-filtered /models/user catalog")
    .action(async (opts: Record<string, string | boolean | undefined>) => {
      const query: Query = {
        q: stringOpt(opts.query),
        supported_parameters: stringOpt(opts.supports),
        input_modalities: stringOpt(opts.inputModality),
        output_modalities: stringOpt(opts.outputModality),
        sort: stringOpt(opts.sort),
        context: numberOpt(opts.context),
        min_price: numberOpt(opts.minPrice),
        max_price: numberOpt(opts.maxPrice),
        model_authors: stringOpt(opts.author),
        providers: stringOpt(opts.provider),
        arch: stringOpt(opts.arch),
        zdr: opts.zdr ? "true" : undefined,
        region: stringOpt(opts.region),
      };
      const result = await client().models(query, Boolean(opts.eligible));
      const rows = Array.isArray(result.data) ? result.data : [];
      console.log(renderList(result, rows, format()));
    });
  models
    .command("get <model>")
    .description("Get one model by author/slug")
    .action(async (model: string) => console.log(renderObject(await client().model(model), format())));
  models
    .command("endpoints <model>")
    .description("List provider endpoints for one author/slug model")
    .action(async (model: string) =>
      console.log(renderObject(await client().modelEndpoints(model), format())),
    );

  const images = program.command("images").description("Discover and generate images with OpenRouter");
  images
    .command("models")
    .description("List models available through the dedicated Images API")
    .action(async () => {
      const result = await client().imageModels();
      console.log(renderList(result, Array.isArray(result.data) ? result.data : [], format()));
    });
  images
    .command("endpoints <model>")
    .description("List provider endpoints, capabilities, and pricing for an image model")
    .action(async (model: string) =>
      console.log(renderObject(await client().imageModelEndpoints(model), format())),
    );
  images
    .command("generate")
    .description("Generate one image, write it to a file, and print a compact receipt")
    .option("--model <slug>", "Explicit image model slug (required)")
    .option("--prompt <text>", "Image prompt. Required unless supplied by --request")
    .option("--request <path>", "Full Images API JSON body from a file, or - for stdin")
    .option("--output <path>", "Destination image file, such as /sessions/<id>/image.png (required)")
    .option("--size <size>", "Resolution tier or explicit dimensions, such as 1024x1024")
    .option("--resolution <tier>", "Resolution tier, such as 1K, 2K, or 4K")
    .option("--aspect-ratio <ratio>", "Aspect ratio, such as 1:1 or 16:9")
    .option("--quality <quality>", "Provider quality setting, such as low, medium, or high")
    .option("--output-format <format>", "png, jpeg, webp, or another model-supported format")
    .option("--background <mode>", "auto, transparent, or opaque")
    .option("--output-compression <n>", "JPEG/WebP compression from 0 to 100")
    .option("--seed <n>", "Deterministic seed when supported")
    .option(
      "--reference <url-or-path>",
      "Reference image URL, data URL, or local/mounted path; repeatable",
      collect,
      [],
    )
    .action(async (opts: ImageGenerateOptions) => runImageGeneration(client(), opts, format()));

  const embeddings = program.command("embeddings").description("Discover embedding models and create embeddings");
  embeddings
    .command("models")
    .description("List models available through the Embeddings API")
    .action(async () => {
      const result = await client().embeddingModels();
      console.log(renderList(result, Array.isArray(result.data) ? result.data : [], format()));
    });
  embeddings
    .command("create")
    .description("Create embeddings synchronously (billable). Use `batch create` for large async jobs")
    .option("--model <slug>", "Embedding model slug. Required unless supplied by --request")
    .option("--input <text>", "Text to embed; repeatable", collect, [])
    .option("--input-file <path>", "Text file with one input per non-empty line, or - for stdin")
    .option("--request <path>", "Full Embeddings API JSON body from a file, or - for stdin")
    .option("--dimensions <n>", "Output vector size, when the model supports it")
    .option("--encoding-format <fmt>", "float or base64")
    .option("--input-type <type>", "query or document, for models that require it")
    .option("--user <id>", "Stable end-user identifier")
    .option("--provider <slug>", "Preferred provider slug; repeatable", collect, [])
    .option("--output <path>", "Write the full response JSON here and print a compact receipt")
    .action(async (opts: EmbeddingsCreateOptions) => runEmbeddings(client(), opts, format()));

  const batch = program
    .command("batch")
    .alias("batches")
    .description("Async Batch API: about half price, results usually in minutes and within 24h");
  batch
    .command("create")
    .description("Submit a batch (billable when processed) and print its id and status")
    .option("--model <slug>", "Model for every request. Required unless supplied by --request")
    .option(
      "--endpoint <path>",
      `Batch endpoint: ${BATCH_ENDPOINTS.join(", ")}`,
      "/v1/embeddings",
    )
    .option("--input-file <path>", "Embeddings only: one input per non-empty line, or - for stdin")
    .option(
      "--chunk-size <n>",
      "Embeddings only: inputs per request; custom_id is line-<first line number>",
      String(DEFAULT_BATCH_CHUNK_SIZE),
    )
    .option("--dimensions <n>", "Embeddings only: output vector size, when supported")
    .option("--request <path>", "Batch JSON ({requests:[{custom_id, body}], ...}) from a file, or - for stdin")
    .option("--callback-url <url>", "Public HTTPS URL that receives a webhook when the batch finishes")
    .option("--provider <slug>", "Chat/responses/messages only: restrict to this provider (provider.only); repeatable", collect, [])
    .option("--no-fallbacks", "Chat/responses/messages only: set provider.allow_fallbacks to false")
    .action(async (opts: BatchCreateOptions) => runBatchCreate(client(), opts, format()));
  batch
    .command("list")
    .description("List batches, newest first")
    .option("--status <status>", "validating, in_progress, completed, failed, expired, cancelled; repeatable", collect, [])
    .option("--limit <n>", "1 to 100; defaults to 20")
    .option("--after <id>", "Cursor: the previous page's last_id")
    .option("--created-after <time>", "Unix seconds or ISO 8601 datetime")
    .option("--created-before <time>", "Unix seconds or ISO 8601 datetime")
    .action(async (opts: BatchListOptions) => {
      const result = await client().listBatches({
        status: opts.status.length > 0 ? opts.status : undefined,
        limit: opts.limit === undefined ? undefined : boundedInteger(opts.limit, "limit", 1, 100),
        after: stringOpt(opts.after),
        created_after: stringOpt(opts.createdAfter),
        created_before: stringOpt(opts.createdBefore),
      });
      const rows = Array.isArray(result.data) ? result.data.map(batchSummary) : [];
      console.log(renderList({ ...result, data: rows }, rows, format()));
    });
  batch
    .command("status <id>")
    .description("Show batch status, request counts, usage, and error without inline results")
    .action(async (id: string) => console.log(renderObject(batchSummary(await client().batch(id)), format())));
  batch
    .command("wait <id>")
    .description("Poll until the batch reaches a final status, then print its status")
    .option("--interval <seconds>", "Seconds between polls", "30")
    .option("--timeout <seconds>", "Give up after this many seconds", "3600")
    .action(async (id: string, opts: BatchWaitOptions) => runBatchWait(client(), id, opts, format()));
  batch
    .command("results <id>")
    .description("Read result rows (one page, or every page with --all)")
    .option("--limit <n>", "Rows per page, 1 to 1000; defaults to 500")
    .option("--cursor <token>", "next_cursor from the previous page")
    .option("--all", "Follow next_cursor until every row is read")
    .option("--output <path>", "Write rows as JSONL here and print a compact receipt")
    .action(async (id: string, opts: BatchResultsOptions) => runBatchResults(client(), id, opts, format()));
  batch
    .command("delete <id>")
    .description("Delete a finished batch's stored requests and results (no refund)")
    .action(async (id: string) => console.log(renderObject(await client().deleteBatch(id), format())));

  const providers = program.command("providers").description("Inspect OpenRouter providers");
  providers
    .command("list")
    .description("List provider slugs and metadata")
    .action(async () => {
      const result = await client().providers();
      console.log(renderList(result, Array.isArray(result.data) ? result.data : [], format()));
    });

  program
    .command("key")
    .description("Show current key limits and usage without exposing the secret")
    .action(async () => console.log(renderObject(await client().key(), format())));

  program
    .command("generation <id>")
    .description("Get request, provider, token, timing, and cost metadata for a generation")
    .action(async (id: string) => console.log(renderObject(await client().generation(id), format())));

  program
    .command("chat")
    .description("Create a billable chat completion")
    .option("--model <slug>", "Model slug. Required unless supplied by --request")
    .option("--prompt <text>", "User prompt. Required unless supplied by --request")
    .option("--system <text>", "Optional system prompt")
    .option("--request <path>", "Full JSON request body from a file, or - for stdin")
    .option("--max-completion-tokens <n>", "Completion cap; defaults to 2048")
    .option("--temperature <n>", "Sampling temperature from 0 to 2")
    .option("--provider <slug>", "Preferred provider slug; repeatable", collect, [])
    .option("--require-parameters", "Only route to providers supporting every request parameter")
    .option("--zdr", "Only route to zero-data-retention endpoints")
    .option("--session-id <id>", "Sticky routing and observability session id")
    .option("--user <id>", "Stable end-user identifier")
    .option("--stream", "Request SSE streaming; Mirage still materializes command output")
    .action(async (opts: ChatOptions) => runChat(client(), opts, format()));

  program
    .command("decisions")
    .description(
      "Billable typed decision (Decisions API, e.g. typesafe/jev-1.14): yes/no probability, choice, score or box",
    )
    .option("--model <slug>", "Decision model, such as typesafe/jev-1.14. Required unless in --request")
    .option("--request <path>", "Full Decisions JSON body from a file, or - for stdin")
    .option("--state <text>", "State to evaluate, as text")
    .option("--state-file <path>", "State from a file: a JSON object/array is sent as JSON, anything else as text")
    .option("--questions <path>", "Questions JSON object from a file, or - for stdin")
    .option(
      "--image <url-or-path>",
      "Image to add to the state (URL, data URL, or local/mounted path); repeatable",
      collect,
      [],
    )
    .option("--session-id <id>", "Observability session id")
    .option("--user <id>", "Stable end-user identifier")
    .action(async (opts: DecisionsOptions) => runDecisions(client(), opts, format()));

  program.addHelpText(
    "after",
    `
Examples:
  openrouter models list --supports tools --sort pricing-low-to-high -f table
  openrouter images models -f table
  openrouter images endpoints openai/gpt-image-1-mini
  openrouter images generate --model openai/gpt-image-1-mini --prompt "A blue orchid" --output /sessions/<id>/orchid.png
  openrouter embeddings models -f table
  openrouter embeddings create --model openai/text-embedding-3-small --input "hello" --input "world"
  openrouter batch create --model openai/text-embedding-3-small --input-file /data/corpus.txt --chunk-size 50
  openrouter batch wait <batch-id>
  openrouter batch results <batch-id> --all --output /sessions/<id>/embeddings.jsonl
  openrouter key
  openrouter chat --model anthropic/claude-sonnet-4.6 --prompt "Summarize this"
  openrouter chat --request /data/openrouter-request.json
  openrouter decisions --model typesafe/jev-1.14 --state-file /data/ticket.txt --questions /data/questions.json -f text
  cat /data/openrouter-request.json | openrouter chat --request -

Decisions questions are a JSON object keyed by name, each with a type:
  {"urgent":  {"type":"noul",   "instructions":"Is this urgent?", "criteria":{"true":"Time-sensitive","false":"Can wait"}},
   "team":    {"type":"choice", "instructions":"Which team?",     "criteria":{"billing":"Payments","tech":"Bugs"}},
   "severity":{"type":"score",  "instructions":"How severe?",     "criteria":["Low","Medium","High"]}}
  box (jev-1.14 only) takes instructions naming an image target and no criteria.

Auth: OPENROUTER_API_KEY or --api-key. chat, decisions, images generate, embeddings create, batch create,
and batch delete should be write-gated in Mirage; all but batch delete are billable.
`,
  );
  return program;
}

async function runEmbeddings(
  client: OpenRouterClient,
  opts: EmbeddingsCreateOptions,
  format: Format,
): Promise<void> {
  const request = (opts.request ? await readJsonRequest(opts.request) : {}) as Partial<EmbeddingRequest> & JsonRecord;
  const cliInputs = [...opts.input, ...(opts.inputFile ? await readInputLines(opts.inputFile) : [])];
  if (opts.request && cliInputs.length > 0) {
    throw new Error("Use either --input/--input-file or --request, not both.");
  }
  if (cliInputs.length > 0) request.input = cliInputs.length === 1 ? cliInputs[0]! : cliInputs;
  if (opts.model) request.model = opts.model;
  if (typeof request.model !== "string" || request.model === "") {
    throw new Error("A model is required. Pass --model <author/slug> or include model in --request.");
  }
  if (request.input === undefined || (Array.isArray(request.input) && request.input.length === 0)) {
    throw new Error("Input is required. Pass --input, --input-file, or include input in --request.");
  }
  if (opts.dimensions !== undefined) request.dimensions = positiveInteger(opts.dimensions, "dimensions");
  if (opts.encodingFormat !== undefined) {
    if (opts.encodingFormat !== "float" && opts.encodingFormat !== "base64") {
      throw new Error("encoding-format must be float or base64.");
    }
    request.encoding_format = opts.encodingFormat;
  }
  if (opts.inputType) request.input_type = opts.inputType;
  if (opts.user) request.user = opts.user;
  if (opts.provider.length > 0) {
    request.provider = { ...(isRecord(request.provider) ? request.provider : {}), order: opts.provider };
  }

  const response = await client.createEmbeddings(request as EmbeddingRequest);
  if (!Array.isArray(response.data)) {
    throw new Error("OpenRouter embeddings response is missing a data array.");
  }
  if (opts.output) {
    const bytes = new TextEncoder().encode(JSON.stringify(response));
    await writeFile(opts.output, bytes);
    console.log(renderObject({ ...embeddingReceipt(response), path: opts.output, bytes: bytes.byteLength }, format));
    return;
  }
  if (format === "text") {
    console.log(response.data.map((item) => JSON.stringify(item.embedding)).join("\n"));
    return;
  }
  console.log(renderList(response, response.data, format));
}

function embeddingReceipt(response: EmbeddingResponse): JsonRecord {
  const first = response.data[0]?.embedding;
  return {
    model: response.model,
    count: response.data.length,
    ...(Array.isArray(first) ? { dimensions: first.length } : {}),
    ...(response.usage === undefined ? {} : { usage: response.usage }),
  };
}

async function runBatchCreate(
  client: OpenRouterClient,
  opts: BatchCreateOptions,
  format: Format,
): Promise<void> {
  if (opts.request && opts.inputFile) throw new Error("Use either --input-file or --request, not both.");
  const fromFile = opts.request ? await readJsonOrArray(opts.request) : undefined;
  const base: JsonRecord = Array.isArray(fromFile) ? { requests: fromFile } : (fromFile ?? {});
  const endpoint = (opts.endpoint !== "/v1/embeddings" || base.endpoint === undefined
    ? opts.endpoint
    : base.endpoint) as BatchEndpoint;
  if (!(BATCH_ENDPOINTS as readonly string[]).includes(endpoint)) {
    throw new Error(`Unsupported batch endpoint ${String(endpoint)}. Use one of: ${BATCH_ENDPOINTS.join(", ")}`);
  }
  const model = opts.model ?? (typeof base.model === "string" ? base.model : undefined);
  if (!model) throw new Error("A model is required. Pass --model <author/slug> or include model in --request.");

  let requests: BatchRequestItem[];
  if (opts.inputFile) {
    if (endpoint !== "/v1/embeddings") throw new Error("--input-file only builds /v1/embeddings batches.");
    const chunkSize = positiveInteger(opts.chunkSize, "chunk-size");
    const dimensions = opts.dimensions === undefined ? undefined : positiveInteger(opts.dimensions, "dimensions");
    requests = embeddingBatchRequests(await readInputLines(opts.inputFile, true), chunkSize, dimensions);
  } else {
    if (opts.dimensions !== undefined) throw new Error("--dimensions only applies with --input-file.");
    requests = validateBatchRequests(base.requests);
  }

  const body: BatchCreateRequest = { endpoint, model, requests };
  const provider: { only?: string[]; allow_fallbacks?: boolean } = isRecord(base.provider)
    ? { ...(base.provider as { only?: string[]; allow_fallbacks?: boolean }) }
    : {};
  if (opts.provider.length > 0) provider.only = opts.provider;
  if (opts.fallbacks === false) provider.allow_fallbacks = false;
  if (Object.keys(provider).length > 0) {
    if (endpoint === "/v1/embeddings") {
      throw new Error("OpenRouter does not support provider routing on /v1/embeddings batches; drop --provider, --no-fallbacks, and provider.");
    }
    body.provider = provider;
  }
  if (base.completion_window !== undefined) {
    if (base.completion_window !== "24h") {
      throw new Error(`completion_window must be "24h", the only value OpenRouter accepts.`);
    }
    body.completion_window = "24h";
  }
  const callbackUrl = opts.callbackUrl ?? (typeof base.callback_url === "string" ? base.callback_url : undefined);
  if (callbackUrl) {
    if (!/^https:\/\//i.test(callbackUrl)) throw new Error("callback-url must be a public https:// URL.");
    body.callback_url = callbackUrl;
  }

  const created = await client.createBatch(body);
  console.log(renderObject(batchSummary(created), format));
}

/** One request per chunk of non-empty lines; custom_id records the 1-based first line number. */
function embeddingBatchRequests(
  lines: { line: number; text: string }[],
  chunkSize: number,
  dimensions: number | undefined,
): BatchRequestItem[] {
  if (lines.length === 0) throw new Error("The input file has no non-empty lines.");
  const requests: BatchRequestItem[] = [];
  for (let i = 0; i < lines.length; i += chunkSize) {
    const chunk = lines.slice(i, i + chunkSize);
    requests.push({
      custom_id: `line-${chunk[0]!.line}`,
      body: {
        input: chunkSize === 1 ? chunk[0]!.text : chunk.map((entry) => entry.text),
        ...(dimensions === undefined ? {} : { dimensions }),
      },
    });
  }
  return requests;
}

function validateBatchRequests(value: unknown): BatchRequestItem[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("Batch requests are required: pass --input-file, or --request with a non-empty requests array.");
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.custom_id !== "string" || entry.custom_id === "" || !isRecord(entry.body)) {
      throw new Error(`Batch request ${index} must be an object with a string custom_id and an object body.`);
    }
    if (seen.has(entry.custom_id)) throw new Error(`Duplicate custom_id in batch: ${entry.custom_id}`);
    seen.add(entry.custom_id);
    return { custom_id: entry.custom_id, body: entry.body };
  });
}

function batchSummary(batch: Batch): JsonRecord {
  const { results: _results, ...rest } = batch;
  return rest;
}

async function runBatchWait(
  client: OpenRouterClient,
  id: string,
  opts: BatchWaitOptions,
  format: Format,
): Promise<void> {
  const interval = positiveNumber(opts.interval, "interval");
  const timeout = positiveNumber(opts.timeout, "timeout");
  const started = Date.now();
  const deadline = started + timeout * 1000;
  for (;;) {
    let current: Batch;
    try {
      current = await client.batch(id);
    } catch (error) {
      // A just-submitted batch can 404 for a few seconds before it becomes visible.
      if (error instanceof ApiError && error.status === 404 && Date.now() - started < NEW_BATCH_404_GRACE_MS) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Batch ${id} was not found within ${timeout}s. Check the id, or run \`openrouter batch wait ${id}\` again.`);
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(interval * 1000, 5000, remaining)));
        continue;
      }
      throw error;
    }
    if ((FINAL_BATCH_STATUSES as readonly string[]).includes(current.status)) {
      console.log(renderObject(batchSummary(current), format));
      return;
    }
    if (Date.now() + interval * 1000 > deadline) {
      throw new Error(
        `Batch ${id} is still ${current.status} after ${timeout}s. Run \`openrouter batch wait ${id}\` again later.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
}

async function runBatchResults(
  client: OpenRouterClient,
  id: string,
  opts: BatchResultsOptions,
  format: Format,
): Promise<void> {
  const limit = opts.limit === undefined ? undefined : boundedInteger(opts.limit, "limit", 1, 1000);
  let cursor = stringOpt(opts.cursor);
  // With --output, each page goes straight to the sink, so memory stays at one page
  // on local disk. Without --output, rows are collected for rendering.
  const sink = opts.output ? await openJsonlSink(opts.output) : undefined;
  const rows: BatchResult[] = [];
  let count = 0;
  let failed = 0;
  let hasMore = false;
  let nextCursor: string | null | undefined;
  try {
    do {
      const page = await client.batchResults(id, { limit, cursor });
      const pageRows = Array.isArray(page.data) ? page.data : [];
      count += pageRows.length;
      failed += pageRows.filter((row) => row.error !== null && row.error !== undefined).length;
      if (sink) {
        if (pageRows.length > 0) await sink.append(pageRows.map((row) => `${JSON.stringify(row)}\n`).join(""));
      } else {
        rows.push(...pageRows);
      }
      hasMore = page.has_more === true && typeof page.next_cursor === "string";
      nextCursor = page.next_cursor;
      cursor = page.next_cursor ?? undefined;
    } while (opts.all && hasMore);
  } catch (error) {
    await sink?.abort();
    if (error instanceof ApiError && error.status === 409) {
      throw new Error(`Batch ${id} is not finished yet. Run \`openrouter batch wait ${id}\` first.`);
    }
    throw error;
  }

  if (sink) {
    const bytes = await sink.finish();
    console.log(renderObject({
      id,
      path: opts.output,
      rows: count,
      failed,
      bytes,
      has_more: hasMore,
      ...(hasMore ? { next_cursor: nextCursor } : {}),
    }, format));
    return;
  }
  const envelope = { data: rows, has_more: hasMore, next_cursor: hasMore ? nextCursor : null };
  console.log(renderList(envelope, rows, format));
}

interface JsonlSink {
  append(text: string): Promise<void>;
  /** Moves the finished file into place and returns its byte count. */
  finish(): Promise<number>;
  /** Drops a partial file so a failed run leaves nothing at the output path. */
  abort(): Promise<void>;
}

/**
 * Local paths are appended page by page to `<path>.partial`, then renamed on
 * success. The Mirage VFS bridge only writes whole files, so a mounted path is
 * buffered as text and written once at the end.
 */
async function openJsonlSink(path: string): Promise<JsonlSink> {
  const encoder = new TextEncoder();
  let bytes = 0;
  const bridge = fileIoBridge();
  if (bridge?.canHandle(path)) {
    const chunks: string[] = [];
    return {
      async append(text) {
        chunks.push(text);
        bytes += encoder.encode(text).byteLength;
      },
      async finish() {
        await writeFile(path, encoder.encode(chunks.join("")));
        return bytes;
      },
      async abort() {},
    };
  }
  const [{ dirname }, fs] = await Promise.all([import("node:path"), import("node:fs")]);
  const partial = `${path}.partial`;
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(partial, "");
  return {
    async append(text) {
      fs.appendFileSync(partial, text);
      bytes += encoder.encode(text).byteLength;
    },
    async finish() {
      fs.renameSync(partial, path);
      return bytes;
    },
    async abort() {
      fs.rmSync(partial, { force: true });
    },
  };
}

async function runImageGeneration(
  client: OpenRouterClient,
  opts: ImageGenerateOptions,
  format: Format,
): Promise<void> {
  if (!opts.model) throw new Error("An explicit image model is required. Pass --model <author/slug>.");
  if (!opts.output) throw new Error("An image output path is required. Pass --output <path>.");
  const requestValue = opts.request ? await readJsonRequest(opts.request) : {};
  if (opts.prompt && opts.request) throw new Error("Use either --prompt or --request, not both.");
  const request = requestValue as Partial<ImageGenerationRequest> & JsonRecord;
  request.model = opts.model;
  if (opts.prompt) request.prompt = opts.prompt;
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") {
    throw new Error("A prompt is required. Pass --prompt or include prompt in --request.");
  }
  if (request.n !== undefined && request.n !== 1) {
    throw new Error("Image generation currently supports exactly one image per command; set n to 1.");
  }
  request.n = 1;
  request.stream = false;
  if (opts.size) request.size = opts.size;
  if (opts.resolution) request.resolution = opts.resolution;
  if (opts.aspectRatio) request.aspect_ratio = opts.aspectRatio;
  if (opts.quality) request.quality = opts.quality;
  if (opts.outputFormat) request.output_format = opts.outputFormat;
  if (opts.background) request.background = opts.background;
  if (opts.outputCompression !== undefined) {
    const compression = requiredInteger(opts.outputCompression, "output-compression");
    if (compression < 0 || compression > 100) {
      throw new Error("output-compression must be between 0 and 100.");
    }
    request.output_compression = compression;
  }
  if (opts.seed !== undefined) request.seed = requiredInteger(opts.seed, "seed");
  if (request.input_references !== undefined || opts.reference.length > 0) {
    request.input_references = await normalizeImageReferences(
      request.input_references,
      opts.reference,
    );
  }

  const response = await client.generateImages(request as ImageGenerationRequest);
  const prepared = prepareGeneratedImages(response, opts.output, request.output_format);
  for (const image of prepared) await writeFile(image.path, image.bytes);

  const receipt = {
    model: request.model,
    created: response.created,
    files: prepared.map((image) => ({
      path: image.path,
      media_type: image.media_type,
      bytes: image.bytes.byteLength,
    })),
    ...(response.usage === undefined ? {} : { usage: response.usage }),
  };
  if (format === "text") {
    console.log(prepared.map((image) => image.path).join("\n"));
    return;
  }
  console.log(renderObject(receipt, format));
}

function prepareGeneratedImages(
  response: ImageGenerationResponse,
  output: string,
  requestedFormat: unknown,
): PreparedImage[] {
  if (!Number.isFinite(response.created)) {
    throw new Error("OpenRouter image response is missing a valid created timestamp.");
  }
  if (!Array.isArray(response.data) || response.data.length !== 1) {
    throw new Error("OpenRouter image response must contain exactly one data image.");
  }

  return response.data.map((image) => {
    if (!isRecord(image) || typeof image.b64_json !== "string" || image.b64_json === "") {
      throw new Error("OpenRouter image response contains an invalid b64_json image payload.");
    }
    const mediaType = normalizedImageMediaType(image.media_type, requestedFormat);
    return {
      path: output,
      media_type: mediaType,
      bytes: decodeGeneratedImage(image.b64_json),
    };
  });
}

function decodeGeneratedImage(value: string): Uint8Array {
  return decodeBase64(value, MAX_GENERATED_IMAGE_BYTES, "Generated image");
}

function normalizedImageMediaType(mediaType: unknown, requestedFormat: unknown): string {
  const value = typeof mediaType === "string" && mediaType !== ""
    ? mediaType.toLowerCase()
    : mediaTypeForFormat(requestedFormat) ?? "image/png";
  if (!/^image\/[a-z0-9.+-]+$/.test(value)) {
    throw new Error(`OpenRouter returned an invalid image media type: ${String(mediaType)}`);
  }
  return value;
}

function mediaTypeForFormat(format: unknown): string | undefined {
  if (typeof format !== "string") return undefined;
  const normalized = format.toLowerCase();
  if (normalized === "jpg" || normalized === "jpeg") return "image/jpeg";
  if (normalized === "svg") return "image/svg+xml";
  if (normalized === "png" || normalized === "webp") return `image/${normalized}`;
  return undefined;
}

async function toImageReference(value: string): Promise<ImageReference> {
  if (/^https?:\/\//i.test(value) || /^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) {
    return { type: "image_url", image_url: { url: value } };
  }
  const mediaType = mediaTypeForPath(value);
  if (!mediaType) {
    throw new Error(`Cannot infer image type for reference ${value}; use png, jpg, webp, gif, or svg.`);
  }
  const bytes = await readFileBytes(value);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Error(`Reference image ${value} is empty or exceeds ${MAX_REFERENCE_IMAGE_BYTES} bytes.`);
  }
  return {
    type: "image_url",
    image_url: { url: `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}` },
  };
}

async function normalizeImageReferences(
  requestReferences: unknown,
  cliReferences: string[],
): Promise<ImageReference[]> {
  const references: ImageReference[] = [];
  if (requestReferences !== undefined) {
    if (!Array.isArray(requestReferences)) {
      throw new Error("input_references in --request must be an array.");
    }
    for (const entry of requestReferences) {
      if (
        !isRecord(entry) ||
        entry.type !== "image_url" ||
        !isRecord(entry.image_url) ||
        typeof entry.image_url.url !== "string"
      ) {
        throw new Error("Each input_references entry must be an image_url with a string url.");
      }
      references.push({ type: "image_url", image_url: { url: entry.image_url.url } });
    }
  }
  for (const value of cliReferences) references.push(await toImageReference(value));
  if (references.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`At most ${MAX_REFERENCE_IMAGES} reference images are allowed per command.`);
  }

  let totalBytes = 0;
  for (const reference of references) {
    const url = reference.image_url.url;
    const data = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
    if (data) {
      totalBytes += decodeBase64(
        data[2] ?? "",
        MAX_REFERENCE_IMAGE_BYTES,
        "Reference image",
      ).byteLength;
      continue;
    }
    if (!/^https?:\/\//i.test(url)) {
      throw new Error("Reference image URLs must use http(s) or a base64 image data URL.");
    }
  }
  if (totalBytes > MAX_REFERENCE_TOTAL_BYTES) {
    throw new Error(`Reference images exceed the ${MAX_REFERENCE_TOTAL_BYTES} byte aggregate limit.`);
  }
  return references;
}

function decodeBase64(value: string, maxBytes: number, label: string): Uint8Array {
  if (value.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw new Error(`${label} exceeds the ${maxBytes} byte safety limit.`);
  }
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error(`${label} contains malformed base64 data.`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error(`${label} is empty or exceeds the ${maxBytes} byte safety limit.`);
  }
  return bytes;
}

function mediaTypeForPath(path: string): string | undefined {
  const clean = path.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  return undefined;
}

async function runChat(client: OpenRouterClient, opts: ChatOptions, format: Format): Promise<void> {
  const request = opts.request ? await readRequest(opts.request) : ({} as ChatRequest);
  if (opts.prompt && opts.request) throw new Error("Use either --prompt or --request, not both.");
  if (opts.prompt) {
    request.messages = [
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      { role: "user", content: opts.prompt },
    ];
  }
  if (opts.model) request.model = opts.model;
  if (!request.model && (!Array.isArray(request.models) || request.models.length === 0)) {
    throw new Error("A model is required. Pass --model <author/slug> or include model/models in --request.");
  }
  if (!Array.isArray(request.messages) && typeof request.prompt !== "string") {
    throw new Error("A prompt is required. Pass --prompt or include messages/prompt in --request.");
  }
  request.max_completion_tokens =
    numberOpt(opts.maxCompletionTokens) ?? request.max_completion_tokens ?? 2048;
  if (opts.temperature !== undefined) request.temperature = requiredNumber(opts.temperature, "temperature");
  if (opts.sessionId) request.session_id = opts.sessionId;
  if (opts.user) request.user = opts.user;
  const provider = isRecord(request.provider) ? { ...request.provider } : {};
  if (opts.provider.length > 0) provider.order = opts.provider;
  if (opts.requireParameters) provider.require_parameters = true;
  if (opts.zdr) provider.zdr = true;
  if (Object.keys(provider).length > 0) request.provider = provider;

  const wantsStream = opts.stream || request.stream === true;
  if (!wantsStream) {
    const response = await client.chat(request);
    assertCompletionSucceeded(response);
    console.log(format === "text" ? responseText(response) : renderObject(response, format));
    return;
  }

  let wroteText = false;
  const result = await client.streamChat(request, (chunk) => {
    if (format === "jsonl") console.log(JSON.stringify(chunk));
    if (format === "text") {
      const text = chunk.choices?.map((choice) => choice.delta?.content ?? "").join("") ?? "";
      if (text) {
        wroteText = true;
        process.stdout.write(text);
      }
    }
  });
  if (format === "text") {
    if (wroteText) process.stdout.write("\n");
    return;
  }
  if (format === "jsonl") return;
  console.log(renderObject(result, format));
}

async function runDecisions(
  client: OpenRouterClient,
  opts: DecisionsOptions,
  format: Format,
): Promise<void> {
  const fromStdin = [opts.request, opts.questions].filter((p) => p === "-").length;
  if (fromStdin > 1) throw new Error("Only one of --request and --questions can read stdin.");
  if (opts.state !== undefined && opts.stateFile) {
    throw new Error("Use either --state or --state-file, not both.");
  }
  const request = (opts.request ? await readJsonRequest(opts.request) : {}) as Partial<DecisionsRequest> &
    JsonRecord;
  if (opts.model) request.model = opts.model;
  if (opts.questions) request.questions = await readJsonRequest(opts.questions);
  if (opts.state !== undefined) request.state = opts.state;
  if (opts.stateFile) request.state = parseStateFile(await readFile(opts.stateFile));
  if (opts.image.length > 0) {
    const images: ImageReference[] = [];
    for (const value of opts.image) images.push(await toImageReference(value));
    const base = request.state === undefined ? [] : Array.isArray(request.state) ? request.state : [request.state];
    request.state = [...base, ...images];
  }
  if (opts.sessionId) request.session_id = opts.sessionId;
  if (opts.user) request.user = opts.user;

  if (typeof request.model !== "string" || request.model === "") {
    throw new Error("A decision model is required. Pass --model <author/slug>, such as typesafe/jev-1.14.");
  }
  if (request.state === undefined || request.state === "") {
    throw new Error("State is required. Pass --state, --state-file, --image, or include state in --request.");
  }
  if (!isRecord(request.questions) || Object.keys(request.questions).length === 0) {
    throw new Error("Questions are required. Pass --questions <path> or include questions in --request.");
  }

  const response = await client.decisions(request as DecisionsRequest);
  console.log(format === "text" ? decisionsText(response) : renderObject(response, format));
}

/** A JSON object or array is sent as structured state; anything else as text. */
function parseStateFile(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

/** One line per answer: name, type, and the value code would branch on. */
function decisionsText(response: DecisionsResponse): string {
  const answers = isRecord(response.answers) ? response.answers : {};
  const lines = Object.entries(answers).map(([name, answer]) => {
    const a = isRecord(answer) ? answer : {};
    switch (a.type) {
      case "noul":
        return `${name}\tnoul\t${String(a.noul)}`;
      case "choice":
        return `${name}\tchoice\t${String(a.choice)}\tconfidence=${String(a.confidence)}`;
      case "score": {
        const legend = isRecord(a.legend) ? a.legend : {};
        const nearest = typeof a.score === "number" ? legend[String(Math.round(a.score))] : undefined;
        return `${name}\tscore\t${String(a.score)}${nearest === undefined ? "" : `\t${String(nearest)}`}\tconfidence=${String(a.confidence)}`;
      }
      case "box":
        return `${name}\tbox\t${JSON.stringify(a.box)}\tconfidence=${String(a.confidence)}`;
      default:
        return `${name}\t${JSON.stringify(a)}`;
    }
  });
  return lines.length > 0 ? lines.join("\n") : JSON.stringify(response, null, 2);
}

function assertCompletionSucceeded(response: ChatResponse): void {
  if (response.error) {
    throw new ApiError(
      typeof response.error.code === "number" ? response.error.code : 200,
      response.error.message ?? "OpenRouter completion failed",
      response.error.metadata,
    );
  }
  const failed = response.choices?.find((choice) => choice.finish_reason === "error" || choice.error);
  if (failed) {
    throw new ApiError(
      typeof failed.error?.code === "number" ? failed.error.code : 200,
      failed.error?.message ?? "OpenRouter completion ended with finish_reason=error",
      failed.error?.metadata,
    );
  }
}

function responseText(response: ChatResponse): string {
  const text = response.choices?.map((choice) => choice.message?.content ?? "").join("\n") ?? "";
  return text || JSON.stringify(response, null, 2);
}

async function readRequest(path: string): Promise<ChatRequest> {
  return await readJsonRequest(path) as ChatRequest;
}

async function readJsonRequest(path: string): Promise<JsonRecord> {
  const raw = path === "-" ? await readStdin() : await readFile(path);
  const value = JSON.parse(raw) as unknown;
  if (!isRecord(value)) throw new Error("OpenRouter request JSON must be an object.");
  return value;
}

async function readJsonOrArray(path: string): Promise<JsonRecord | unknown[]> {
  const raw = path === "-" ? await readStdin() : await readFile(path);
  const value = JSON.parse(raw) as unknown;
  if (!isRecord(value) && !Array.isArray(value)) {
    throw new Error("Batch request JSON must be an object or an array of requests.");
  }
  return value;
}

async function readInputLines(path: string): Promise<string[]>;
async function readInputLines(path: string, withLines: true): Promise<{ line: number; text: string }[]>;
async function readInputLines(
  path: string,
  withLines = false,
): Promise<string[] | { line: number; text: string }[]> {
  const raw = path === "-" ? await readStdin() : await readFile(path);
  const entries = raw
    .split("\n")
    .map((text, index) => ({ line: index + 1, text: text.replace(/\r$/, "") }))
    .filter((entry) => entry.text.trim() !== "");
  return withLines ? entries : entries.map((entry) => entry.text);
}

function fileIoBridge(): MirageFileIoBridge | undefined {
  return (
    globalThis as typeof globalThis & { __MIRAGE_CLI_FILE_IO__?: MirageFileIoBridge }
  ).__MIRAGE_CLI_FILE_IO__;
}

async function readFile(path: string): Promise<string> {
  const bridge = fileIoBridge();
  if (bridge?.canHandle(path)) {
    const value = bridge.readFileSync(path, "utf8");
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
    throw new Error(`Mirage VFS request file not found: ${path}`);
  }
  const { readFileSync } = await import("node:fs");
  return readFileSync(path, "utf8");
}

async function readFileBytes(path: string): Promise<Uint8Array> {
  const bridge = fileIoBridge();
  if (bridge?.canHandle(path)) {
    const value = bridge.readFileSync(path);
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string") return new TextEncoder().encode(value);
    throw new Error(`Mirage VFS file not found: ${path}`);
  }
  const { readFileSync } = await import("node:fs");
  return readFileSync(path);
}

async function writeFile(path: string, bytes: Uint8Array): Promise<void> {
  const bridge = fileIoBridge();
  if (bridge?.canHandle(path)) {
    if (bridge.writeFileSync?.(path, bytes)) return;
    throw new Error(`Mirage VFS refused to write: ${path}`);
  }
  const [{ dirname }, { mkdirSync, writeFileSync }] = await Promise.all([
    import("node:path"),
    import("node:fs"),
  ]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

async function readStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of process.stdin as unknown as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
  }
  let size = 0;
  for (const chunk of chunks) size += chunk.byteLength;
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

function collect(value: string, values: string[]): string[] {
  return [...values, value];
}

function stringOpt(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numberOpt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function requiredNumber(value: unknown, name: string): number {
  const number = numberOpt(value);
  if (number === undefined) throw new Error(`${name} must be a finite number.`);
  return number;
}

function requiredInteger(value: unknown, name: string): number {
  const number = requiredNumber(value, name);
  if (!Number.isInteger(number)) throw new Error(`${name} must be an integer.`);
  return number;
}

function positiveInteger(value: unknown, name: string): number {
  const number = requiredInteger(value, name);
  if (number < 1) throw new Error(`${name} must be a positive integer.`);
  return number;
}

function boundedInteger(value: unknown, name: string, min: number, max: number): number {
  const number = requiredInteger(value, name);
  if (number < min || number > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return number;
}

function positiveNumber(value: unknown, name: string): number {
  const number = requiredNumber(value, name);
  if (number <= 0) throw new Error(`${name} must be greater than 0.`);
  return number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
