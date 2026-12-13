// Medialister Client API client (https://api.medialister.com).
// Reference: https://api.medialister.com/api/docs/client
//
// The API is API Platform / JSON-LD: bodies are `application/ld+json`
// (`application/merge-patch+json` for PATCH), lists come back as
// `hydra:member` with a `hydra:view` for paging, and related objects are
// named by IRI (`/api/orders/<id>`). Fetch-only, so it runs in workerd.

export type Row = Record<string, unknown>;
export type QueryValue = string | number | boolean | string[] | undefined;
export type Query = Record<string, QueryValue>;

export const DEFAULT_BASE_URL = "https://api.medialister.com";
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 60_000;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(`[${status}] ${message}`);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  query?: Query;
  /** JSON body; sent as ld+json, or merge-patch+json for PATCH. */
  body?: unknown;
  /** Multipart body instead of JSON. */
  form?: FormData;
  /** Return the raw Response (binary downloads). */
  raw?: boolean;
  /** Extra sentence appended to the error message per status code. */
  hints?: Record<number, string>;
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
}

export interface Page {
  items: Row[];
  total?: number;
  next?: string;
}

export class MedialisterClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: ClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Absolute URLs (e.g. a `hydra:next` link) are accepted only on the API's own
   * origin: every request carries the `apikey` header, so a foreign host must
   * never be reachable through here.
   */
  url(path: string, query?: Query): string {
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//");
    const url = new URL(absolute ? path : `${this.baseUrl}${path.startsWith("/") ? "" : "/"}${path}`, this.baseUrl);
    if (url.origin !== new URL(this.baseUrl).origin) {
      throw new Error(`Refusing to send the API key to ${url.origin}; only ${new URL(this.baseUrl).origin} is allowed.`);
    }
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, item);
      else url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const upper = method.toUpperCase();
    const headers: Record<string, string> = { apikey: this.apiKey, Accept: "application/ld+json" };
    let body: BodyInit | undefined;
    if (opts.form) {
      body = opts.form;
    } else if (opts.body !== undefined) {
      headers["Content-Type"] = upper === "PATCH" ? "application/merge-patch+json" : "application/ld+json";
      body = JSON.stringify(opts.body);
    }
    const url = this.url(path, opts.query);

    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(url, { method: upper, headers, body });
      if (res.status === 429 && attempt < MAX_RETRIES) {
        await res.body?.cancel().catch(() => {});
        await this.sleep(retryAfterMs(res.headers.get("retry-after")));
        continue;
      }
      if (!res.ok) throw await errorFromResponse(res, opts.hints);
      if (opts.raw) return res as unknown as T;
      if (res.status === 204) return null as T;
      const text = await res.text();
      if (!text) return null as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        return text as unknown as T;
      }
    }
  }

  get<T = unknown>(path: string, query?: Query, hints?: Record<number, string>): Promise<T> {
    return this.request<T>("GET", path, { query, hints });
  }

  /** One page of a hydra collection. */
  async page(path: string, query?: Query): Promise<Page> {
    return toPage(await this.get(path, query));
  }

  /** Follow `hydra:next` until it runs out or `maxPages` pages were read. */
  async all(path: string, query: Query | undefined, maxPages: number): Promise<Page> {
    let page = await this.page(path, query);
    const items = [...page.items];
    let read = 1;
    while (page.next && read < maxPages) {
      page = await this.page(page.next);
      items.push(...page.items);
      read++;
    }
    return { items, total: page.total, next: page.next };
  }
}

export function toPage(res: unknown): Page {
  if (Array.isArray(res)) return { items: res as Row[] };
  const r = (res ?? {}) as Row;
  const items = (r["hydra:member"] ?? r.member ?? []) as Row[];
  const total = (r["hydra:totalItems"] ?? r.totalItems) as number | undefined;
  const view = (r["hydra:view"] ?? r.view) as Row | undefined;
  const next = (view?.["hydra:next"] ?? view?.next) as string | undefined;
  return { items, total, next: next ?? undefined };
}

export function retryAfterMs(header: string | null): number {
  if (!header) return 2_000;
  const secs = Number(header);
  let ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - Date.now();
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  return Math.min(ms, MAX_RETRY_WAIT_MS);
}

async function errorFromResponse(res: Response, hints?: Record<number, string>): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  let body: unknown = text;
  let message = text.trim() || res.statusText || "request failed";
  try {
    body = JSON.parse(text);
    message = describe(body as Row) ?? message;
  } catch {
    // not JSON: keep the text
  }
  if (message.length > 600) message = `${message.slice(0, 600)}…`;
  const hint = hints?.[res.status] ?? defaultHint(res.status);
  return new ApiError(res.status, hint ? `${message} (${hint})` : message, body);
}

function describe(json: Row): string | null {
  const base =
    str(json["hydra:description"]) ??
    str(json.description) ??
    str(json.detail) ??
    str(json["hydra:title"]) ??
    str(json.title) ??
    str(json.message) ??
    str(json.error);
  const raw = Array.isArray(json.violations) ? (json.violations as Row[]) : [];
  if (!raw.length) return base;
  const joined = raw
    .map((v) => (v.propertyPath ? `${v.propertyPath}: ${v.message}` : String(v.message ?? "")))
    .join("; ");
  // API Platform usually repeats the violations inside the description; keep one copy.
  const first = String(raw[0]?.message ?? "");
  return !base || (first && base.includes(first)) ? joined : `${base}; ${joined}`;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function defaultHint(status: number): string | null {
  if (status === 401) return "check MEDIALISTER_API_KEY";
  if (status === 429) return "rate limited: offer search allows 20 requests a minute; wait and retry";
  return null;
}

/**
 * Accept a bare id, an IRI (`/api/orders/<id>`) or a full URL and return the
 * IRI for `collection`. Used wherever the API names an object by IRI.
 */
export function iri(collection: string, value: string): string {
  const v = value.trim();
  if (v.startsWith("http://") || v.startsWith("https://")) return new URL(v).pathname;
  if (v.startsWith("/api/")) return v;
  return `/api/${collection}/${encodeURIComponent(v)}`;
}

/** Accept a bare id, an IRI or a full URL and return the bare id (last path segment). */
export function idOf(value: string): string {
  const v = value.trim();
  if (v.includes("/")) {
    const path = v.startsWith("http") ? new URL(v).pathname : v;
    return decodeURIComponent(path.replace(/\/+$/, "").split("/").pop() ?? v);
  }
  return v;
}
