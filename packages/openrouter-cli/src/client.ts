/** Fetch-only OpenRouter API client. No SDK, persistence, or Node transport. */

import { reportCost } from "@mirage-cli/core";

export type QueryValue = string | number | boolean | string[] | undefined;
export type Query = Record<string, QueryValue>;
export type JsonRecord = Record<string, unknown>;

export interface ErrorPayload {
  error?: {
    code?: number | string;
    message?: string;
    metadata?: Record<string, unknown>;
  };
}

export interface ChatRequest extends JsonRecord {
  messages?: unknown[];
  prompt?: string;
  model?: string;
  models?: string[];
  stream?: boolean;
}

export interface ChatChoice extends JsonRecord {
  finish_reason?: string | null;
  native_finish_reason?: string | null;
  message?: {
    role?: string;
    content?: string | null;
    tool_calls?: unknown[];
  };
  delta?: {
    role?: string;
    content?: string | null;
    tool_calls?: unknown[];
  };
  error?: ErrorPayload["error"];
}

export interface ChatResponse extends JsonRecord {
  id?: string;
  model?: string;
  object?: string;
  choices?: ChatChoice[];
  usage?: Record<string, unknown>;
  error?: ErrorPayload["error"];
}

export type ImageCapabilityDescriptor =
  | { type: "enum"; values: string[] }
  | { type: "range"; min: number; max: number }
  | { type: "boolean" };

export interface ImageModel extends JsonRecord {
  id: string;
  name?: string;
  description?: string;
  created?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
  supported_parameters?: Record<string, ImageCapabilityDescriptor>;
  supports_streaming?: boolean;
  endpoints?: string;
}

export interface ImageModelsResponse extends JsonRecord {
  data?: ImageModel[];
}

export interface ImageEndpointPricing extends JsonRecord {
  billable?: string;
  unit?: string;
  cost_usd?: number;
  variant?: string;
}

export interface ImageModelEndpoint extends JsonRecord {
  provider_name?: string;
  provider_slug?: string;
  provider_tag?: string | null;
  supported_parameters?: Record<string, ImageCapabilityDescriptor>;
  allowed_passthrough_parameters?: string[];
  supports_streaming?: boolean;
  pricing?: ImageEndpointPricing[];
}

export interface ImageModelEndpointsResponse extends JsonRecord {
  id?: string;
  endpoints?: ImageModelEndpoint[];
}

export interface ImageReference extends JsonRecord {
  type: "image_url";
  image_url: { url: string };
}

export interface ImageProviderPreferences extends JsonRecord {
  only?: string[];
  order?: string[];
  ignore?: string[];
  sort?: string | JsonRecord;
  allow_fallbacks?: boolean;
  options?: Record<string, JsonRecord>;
}

export interface ImageGenerationRequest extends JsonRecord {
  model: string;
  prompt: string;
  n?: number;
  resolution?: string;
  aspect_ratio?: string;
  size?: string;
  quality?: string;
  output_format?: string;
  background?: string;
  output_compression?: number;
  seed?: number;
  stream?: false;
  input_references?: ImageReference[];
  provider?: ImageProviderPreferences;
}

export interface GeneratedImage extends JsonRecord {
  b64_json: string;
  media_type?: string;
}

export interface ImageGenerationUsage extends JsonRecord {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost?: number | null;
}

export interface ImageGenerationResponse extends JsonRecord {
  created: number;
  data: GeneratedImage[];
  usage?: ImageGenerationUsage;
}

export interface DecisionsRequest extends JsonRecord {
  model: string;
  state: unknown;
  questions: JsonRecord;
}

export interface DecisionsResponse extends JsonRecord {
  answers?: Record<string, JsonRecord>;
  model?: string;
  usage?: JsonRecord;
}

export type EmbeddingInput = string | string[] | string[][] | number[] | number[][] | JsonRecord[];

export interface EmbeddingRequest extends JsonRecord {
  model: string;
  input: EmbeddingInput;
  dimensions?: number;
  encoding_format?: "float" | "base64";
  input_type?: string;
  user?: string;
  provider?: JsonRecord;
}

export interface EmbeddingItem extends JsonRecord {
  object?: string;
  index?: number;
  document_index?: number;
  embedding: number[] | string;
}

export interface EmbeddingResponse extends JsonRecord {
  object?: string;
  model?: string;
  id?: string;
  data: EmbeddingItem[];
  usage?: Record<string, unknown>;
}

export const BATCH_ENDPOINTS = [
  "/v1/embeddings",
  "/v1/chat/completions",
  "/v1/responses",
  "/v1/messages",
] as const;
export type BatchEndpoint = (typeof BATCH_ENDPOINTS)[number];

export const FINAL_BATCH_STATUSES = ["completed", "failed", "expired", "cancelled"] as const;

export interface BatchRequestItem extends JsonRecord {
  custom_id: string;
  body: JsonRecord;
}

export interface BatchCreateRequest {
  endpoint: BatchEndpoint;
  model: string;
  provider?: { only?: string[]; allow_fallbacks?: boolean };
  completion_window?: "24h";
  callback_url?: string;
  requests: BatchRequestItem[];
}

export interface BatchResult extends JsonRecord {
  id?: string;
  custom_id: string;
  response: { status_code?: number; request_id?: string; body?: JsonRecord } | null;
  error: JsonRecord | null;
}

export interface Batch extends JsonRecord {
  id: string;
  object?: string;
  endpoint?: string;
  model?: string;
  status: string;
  created_at?: number;
  finalized_at?: number | null;
  expires_at?: number;
  provider?: string;
  request_counts?: { total?: number; completed?: number; failed?: number };
  usage?: Record<string, unknown> | null;
  results?: BatchResult[] | null;
  error?: { message?: string } | null;
}

export interface BatchList extends JsonRecord {
  object?: string;
  data: Batch[];
  first_id?: string | null;
  last_id?: string | null;
  has_more?: boolean;
}

export interface BatchResultsPage extends JsonRecord {
  data: BatchResult[];
  has_more?: boolean;
  next_cursor?: string | null;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  httpReferer?: string;
  appTitle?: string;
  appCategories?: string;
  fetch?: typeof fetch;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public metadata?: Record<string, unknown>,
    public retryAfter?: number,
  ) {
    super(`[${status}] ${message}`);
    this.name = "ApiError";
  }

  get errorType(): string | undefined {
    const value = this.metadata?.error_type;
    return typeof value === "string" ? value : undefined;
  }
}

export interface StreamResult {
  chunks: ChatResponse[];
  usage?: Record<string, unknown>;
  generationId?: string;
}

export class OpenRouterClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  // The Decisions API lives under /api/alpha, not the /api/v1 base the other
  // endpoints share, so it gets its own base derived from the configured one.
  private readonly alphaBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly attribution: Record<string, string>;

  constructor(opts: ClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/$/, "");
    this.alphaBaseUrl = this.baseUrl.replace(/\/v1$/, "/alpha");
    this.fetchFn = opts.fetch
      ?? ((input, init) => globalThis.fetch(input, init)) as typeof fetch;
    this.attribution = {};
    if (opts.httpReferer) this.attribution["HTTP-Referer"] = opts.httpReferer;
    if (opts.appTitle) this.attribution["X-OpenRouter-Title"] = opts.appTitle;
    if (opts.appCategories) this.attribution["X-OpenRouter-Categories"] = opts.appCategories;
  }

  models(query: Query = {}, eligible = false): Promise<{ data?: unknown[] } & JsonRecord> {
    return this.get(eligible ? "/models/user" : "/models", query);
  }

  model(model: string): Promise<JsonRecord> {
    const [author, ...slugParts] = model.split("/");
    const slug = slugParts.join("/");
    if (!author || !slug) throw new ApiError(400, `Bad model slug "${model}"; expected author/slug`);
    return this.get(`/model/${encodeURIComponent(author)}/${encodeURIComponent(slug)}`);
  }

  modelEndpoints(model: string): Promise<JsonRecord> {
    const [author, ...slugParts] = model.split("/");
    const slug = slugParts.join("/");
    if (!author || !slug) throw new ApiError(400, `Bad model slug "${model}"; expected author/slug`);
    return this.get(`/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`);
  }

  imageModels(): Promise<ImageModelsResponse> {
    return this.get("/images/models");
  }

  imageModelEndpoints(model: string): Promise<ImageModelEndpointsResponse> {
    const [author, ...slugParts] = model.split("/");
    const slug = slugParts.join("/");
    if (!author || !slug) throw new ApiError(400, `Bad model slug "${model}"; expected author/slug`);
    return this.get(`/images/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`);
  }

  providers(): Promise<{ data?: unknown[] } & JsonRecord> {
    return this.get("/providers");
  }

  key(): Promise<JsonRecord> {
    return this.get("/key");
  }

  generation(id: string): Promise<JsonRecord> {
    return this.get("/generation", { id });
  }

  embeddingModels(): Promise<{ data?: unknown[] } & JsonRecord> {
    return this.get("/embeddings/models");
  }

  /** Billable. Not retried. */
  createEmbeddings(request: EmbeddingRequest): Promise<EmbeddingResponse> {
    return this.requestJson("POST", "/embeddings", undefined, request);
  }

  /**
   * Billable once processed. Not retried. Keys are written in a fixed order
   * with `requests` last: OpenRouter streams the body and rejects a batch whose
   * `requests` array precedes the metadata fields.
   */
  createBatch(request: BatchCreateRequest): Promise<Batch> {
    const body: JsonRecord = { endpoint: request.endpoint, model: request.model };
    if (request.provider) body.provider = request.provider;
    if (request.completion_window) body.completion_window = request.completion_window;
    if (request.callback_url) body.callback_url = request.callback_url;
    body.requests = request.requests;
    // No cost report: usage is null at submit and only known once the batch finishes.
    return this.requestJson("POST", "/batches", undefined, body, this.baseUrl, false);
  }

  listBatches(query: Query = {}): Promise<BatchList> {
    return this.get("/batches", query);
  }

  batch(id: string): Promise<Batch> {
    return this.get(`/batches/${encodeURIComponent(requiredId(id))}`);
  }

  batchResults(id: string, query: { limit?: number; cursor?: string } = {}): Promise<BatchResultsPage> {
    return this.get(`/batches/${encodeURIComponent(requiredId(id))}/results`, query);
  }

  deleteBatch(id: string): Promise<JsonRecord> {
    return this.requestJson("DELETE", `/batches/${encodeURIComponent(requiredId(id))}`, undefined, undefined, this.baseUrl, false);
  }

  chat(request: ChatRequest): Promise<ChatResponse> {
    return this.requestJson("POST", "/chat/completions", undefined, {
      ...request,
      stream: false,
    });
  }

  generateImages(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    return this.requestJson("POST", "/images", undefined, {
      ...request,
      stream: false,
    });
  }

  decisions(request: DecisionsRequest): Promise<DecisionsResponse> {
    return this.requestJson("POST", "/decisions", undefined, request, this.alphaBaseUrl);
  }

  async streamChat(
    request: ChatRequest,
    onChunk?: (chunk: ChatResponse) => void,
  ): Promise<StreamResult> {
    const response = await this.fetchResponse("POST", "/chat/completions", undefined, {
      ...request,
      stream: true,
    });
    if (!response.ok) throw await errorFromResponse(response);
    if (!response.body) throw new ApiError(502, "OpenRouter returned an empty SSE response body");

    const chunks: ChatResponse[] = [];
    let usage: Record<string, unknown> | undefined;
    for await (const data of sseData(response.body)) {
      if (data === "[DONE]") break;
      let chunk: ChatResponse;
      try {
        chunk = JSON.parse(data) as ChatResponse;
      } catch {
        throw new ApiError(502, `OpenRouter returned malformed SSE data: ${data.slice(0, 160)}`);
      }
      if (chunk.error) throw errorFromPayload(chunk, 200);
      const choiceError = chunk.choices?.find((choice) => choice.error)?.error;
      if (choiceError) throw errorFromPayload({ error: choiceError }, 200);
      if (chunk.usage) usage = chunk.usage;
      chunks.push(chunk);
      onChunk?.(chunk);
    }
    // Streaming carries usage on a trailing chunk, so this can only be
    // reported once the stream has drained — not at the fetch, which is why a
    // response-level interceptor cannot price this call.
    reportOpenRouterUsage(
      usage,
      chunks.find((c) => (c as { model?: unknown }).model)?.model ?? requestedModel(request),
      response.status,
    );
    return {
      chunks,
      usage,
      generationId: response.headers.get("X-Generation-Id") ?? undefined,
    };
  }

  private async get<T extends JsonRecord>(path: string, query: Query = {}): Promise<T> {
    let response = await this.fetchResponse("GET", path, query);
    if (response.status === 429 || response.status === 503) {
      const retryAfter = numericRetryAfter(response);
      if (retryAfter !== undefined && retryAfter >= 0 && retryAfter <= 15) {
        if (retryAfter > 0) await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
        response = await this.fetchResponse("GET", path, query);
      }
    }
    if (!response.ok) throw await errorFromResponse(response);
    return (await response.json()) as T;
  }

  private async requestJson<T extends JsonRecord>(
    method: "POST" | "DELETE",
    path: string,
    query: Query | undefined,
    body?: JsonRecord,
    baseUrl: string = this.baseUrl,
    reportUsage = true,
  ): Promise<T> {
    const response = await this.fetchResponse(method, path, query, body, baseUrl);
    if (!reportUsage) {
      if (!response.ok) throw await errorFromResponse(response);
      const json = (await response.json()) as T & ErrorPayload;
      if (json.error) throw errorFromPayload(json, response.status);
      return json;
    }
    if (!response.ok) {
      // A rejected call is normally not billed, but record that it happened
      // with no amount rather than nothing: "attempted, cost unknown" and
      // "never called" must not look identical.
      reportOpenRouterUsage(undefined, requestedModel(body), response.status);
      throw await errorFromResponse(response);
    }
    const json = (await response.json()) as T & ErrorPayload;
    reportOpenRouterUsage(
      (json as { usage?: Record<string, unknown> }).usage,
      (json as { model?: unknown }).model ?? requestedModel(body),
      response.status,
    );
    if (json.error) throw errorFromPayload(json, response.status);
    return json;
  }

  private fetchResponse(
    method: "GET" | "POST" | "DELETE",
    path: string,
    query: Query = {},
    body?: JsonRecord,
    baseUrl: string = this.baseUrl,
  ): Promise<Response> {
    const url = new URL(`${baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query)) {
      if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, item);
      else if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return this.fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: body ? "text/event-stream, application/json" : "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...this.attribution,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
}

/** The model the caller asked for, used when the response does not echo one. */
function requestedModel(body: JsonRecord | undefined): unknown {
  return body && typeof body === "object" ? (body as { model?: unknown }).model : undefined;
}

const finiteNumber = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/**
 * Report what an OpenRouter call consumed.
 *
 * OpenRouter returns `usage.cost` in USD when the account has usage accounting
 * on, and always returns token counts. We pass through whatever is present and
 * never infer one from the other: pricing per model is ve-track's job, and it
 * already syncs a catalog for exactly this.
 *
 * Note the request is NOT modified to opt into usage accounting. Turning that
 * on silently would change what we send to a paid API as a side effect of
 * observability, which is a bad trade even when the field is useful.
 */
function reportOpenRouterUsage(
  usage: Record<string, unknown> | undefined,
  model: unknown,
  statusCode: number,
): void {
  reportCost({
    provider: "openrouter",
    usd: finiteNumber(usage?.cost),
    model: typeof model === "string" ? model : null,
    // Decisions responses name these input_tokens / output_tokens.
    promptTokens: finiteNumber(usage?.prompt_tokens) ?? finiteNumber(usage?.input_tokens),
    completionTokens: finiteNumber(usage?.completion_tokens) ?? finiteNumber(usage?.output_tokens),
    statusCode,
  });
}

function requiredId(id: string): string {
  if (!id || id.trim() === "") throw new ApiError(400, "A batch id is required");
  return id;
}

async function errorFromResponse(response: Response): Promise<ApiError> {
  const text = await response.text();
  let payload: ErrorPayload = {};
  try {
    payload = JSON.parse(text) as ErrorPayload;
  } catch {
    // Keep the raw body as the fallback message below.
  }
  const message = payload.error?.message || text || response.statusText;
  return new ApiError(
    response.status,
    message,
    payload.error?.metadata,
    numericRetryAfter(response),
  );
}

function errorFromPayload(payload: ErrorPayload, fallbackStatus: number): ApiError {
  const rawCode = payload.error?.code;
  const status = typeof rawCode === "number" ? rawCode : fallbackStatus;
  return new ApiError(status, payload.error?.message || "OpenRouter request failed", payload.error?.metadata);
}

function numericRetryAfter(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (raw === null) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/** Parse SSE frames, ignoring comment heartbeats and joining multi-line data fields. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
      }
      if (done) break;
    }
    const data = buffer
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data) yield data;
  } finally {
    reader.releaseLock();
  }
}
