// Collaborator.pro API v2 client. Docs: https://collaborator.pro/api/v2/docs
// Spec: https://collaborator.pro/api/v2/schema (a copy lives in ../openapi/).

export type Row = Record<string, unknown>;

export const DEFAULT_BASE_URL = "https://collaborator.pro/api/v2/public";
export const KEY_URL = "https://collaborator.pro/user/api";

export type Method = "GET" | "POST" | "PUT" | "DELETE";
export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
export type Query = Record<string, QueryValue>;

export interface Money {
  amount: string;
  currency: string;
}

export interface Pagination {
  total_count: number;
  page_size: number;
  page: number;
  page_count: number;
}

export interface Page<T = Row> {
  items: T[];
  pagination?: Pagination;
  [k: string]: unknown;
}

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Sent on writes so a retry after 429/503/timeouts can't repeat the action. */
  idempotencyKey?: string;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  baseUrl?: string;
  /** Retries after 429/503. Default 3. */
  maxRetries?: number;
  /** Longest wait honoured from Retry-After, in seconds. Default 60. */
  maxRetryAfter?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  fetch?: FetchFn;
}

/** A 4xx/5xx answer, carrying the RFC 7807 Problem Details the API sends. */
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

const HINTS: Record<number, string> = {
  401: "Check COLLABORATOR_API_KEY (copy it from " + KEY_URL + ").",
  402: "Your balance is too low to complete the order.",
  403:
    "The account may have no API v2 access, may not perform this action, or (for writes) has no confirmed email.",
};

export class CollaboratorClient {
  readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly maxRetryAfter: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fetchFn: FetchFn;

  constructor(
    private readonly apiKey: string,
    opts: ClientOptions = {},
  ) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.maxRetries = opts.maxRetries ?? 3;
    this.maxRetryAfter = opts.maxRetryAfter ?? 60;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.fetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  }

  url(path: string, query?: Query): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
      throw new Error(`Pass a path relative to ${this.baseUrl}, not a full URL: ${path}`);
    }
    const url = new URL(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v)) {
        const name = k.endsWith("[]") ? k : `${k}[]`;
        for (const item of v) url.searchParams.append(name, String(item));
      } else if (typeof v === "boolean") {
        url.searchParams.append(k, v ? "1" : "0");
      } else {
        url.searchParams.append(k, String(v));
      }
    }
    return url.toString();
  }

  async request<T = unknown>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
    const url = this.url(path, opts.query);
    const headers: Record<string, string> = {
      "X-Api-Key": this.apiKey,
      Accept: "application/json",
      "User-Agent": "collaborator-cli/0.1",
    };
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    if (method !== "GET") {
      headers["Idempotency-Key"] = opts.idempotencyKey ?? crypto.randomUUID();
    }

    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url, { method, headers, body });
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        await res.body?.cancel().catch(() => {});
        await this.sleep(this.retryDelay(res, attempt));
        continue;
      }
      const text = await res.text();
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        if (!res.ok) throw new ApiError(res.status, text.slice(0, 300) || res.statusText);
        throw new Error(`Collaborator returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
      }
      if (!res.ok) throw toApiError(res.status, json);
      return json as T;
    }
  }

  /** Seconds from Retry-After (capped), else a short backoff: 2s, 4s, 8s. */
  private retryDelay(res: Response, attempt: number): number {
    const header = res.headers.get("retry-after");
    const secs = header !== null ? Number(header) : Number.NaN;
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, this.maxRetryAfter) * 1000;
    return Math.min(2 ** (attempt + 1), this.maxRetryAfter) * 1000;
  }

  get<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, { query });
  }

  /**
   * One page, or with `all` every page up to `maxPages`. The paginated lists
   * return `{items, pagination}`; extra top-level keys (the cart `summary`)
   * come from the first page.
   */
  async list(
    path: string,
    query: Query,
    opts: { all?: boolean; maxPages?: number } = {},
  ): Promise<Page & { truncated?: boolean }> {
    const first = await this.get<Page>(path, query);
    if (!opts.all) return first;
    const items = [...(first.items ?? [])];
    let pagination = first.pagination;
    let page = Number(query.page ?? pagination?.page ?? 1);
    let fetched = 1;
    const maxPages = opts.maxPages ?? 20;
    while (pagination && page < pagination.page_count && fetched < maxPages) {
      page += 1;
      const next = await this.get<Page>(path, { ...query, page });
      fetched += 1;
      if (!next.items?.length) break;
      items.push(...next.items);
      pagination = next.pagination ?? pagination;
    }
    const truncated = !!pagination && page < pagination.page_count;
    return { ...first, items, pagination, truncated };
  }
}

/** Map a Problem Details body to `[status] detail (field: msg; ...) hint`. */
export function toApiError(status: number, json: unknown): ApiError {
  const p = (json ?? {}) as { title?: unknown; detail?: unknown; errors?: unknown };
  let message =
    (typeof p.detail === "string" && p.detail) || (typeof p.title === "string" && p.title) || `HTTP ${status}`;
  if (p.errors && typeof p.errors === "object") {
    const parts = Object.entries(p.errors as Record<string, unknown>).map(([field, msgs]) => {
      const list = Array.isArray(msgs) ? msgs.map(String) : [String(msgs)];
      return `${field}: ${list.join(", ")}`;
    });
    if (parts.length) message += ` (${parts.join("; ")})`;
  }
  const hint = HINTS[status];
  if (hint) message += ` ${hint}`;
  return new ApiError(status, message, json);
}

export function formatMoney(m: unknown): string {
  if (!m || typeof m !== "object") return "";
  const { amount, currency } = m as Partial<Money>;
  return amount === undefined ? "" : `${amount} ${currency ?? ""}`.trim();
}
