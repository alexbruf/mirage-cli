// Read-only client for the Vercel REST API.
// Docs: https://vercel.com/docs/rest-api  Spec: https://openapi.vercel.sh
//
// Vercel tokens can usually write too, so there is deliberately no generic
// request method: each public method calls one fixed read route. The only POST
// is the metrics query, which Vercel models as a POST because it takes a body.

export type Row = Record<string, unknown>;

export const BASE_URL = "https://api.vercel.com";
export const TOKEN_URL = "https://vercel.com/account/settings/tokens";
const METRICS = "/v1/observability/metrics";

export interface Team {
  id: string;
  slug: string;
  name?: string | null;
  billing?: { plan?: string } | null;
}

export interface Project {
  id: string;
  name: string;
  framework?: string | null;
}

export interface MetricDescriptor {
  id: string;
  kind: "system" | "custom";
  description: string;
  unit: string;
  aggregations: string[];
  dimensions: string[];
}

export interface MetricSpec {
  metric: string;
  aggregation: string;
  filter?: string;
  dimensions?: string[];
  [k: string]: unknown;
}

export interface MetricsQuery {
  scope: { ownerId: string; projectIds?: string[] };
  timeRange: { start: string; end: string };
  metrics: Record<string, MetricSpec>;
  formulas?: Record<string, string>;
  groupBy?: string[];
  filter?: string;
  bucketSeconds?: number;
  orderBy?: Array<{ metric: string; direction: "asc" | "desc" }>;
  rowLimit?: number;
  seriesSelection?: {
    limit: number;
    mode?: "exact" | "approximate";
    rankBy: Array<{ metric: string; direction: "asc" | "desc" }>;
  };
  [k: string]: unknown;
}

export interface ResultRow {
  timestamp?: string;
  dimensions: Record<string, string | null>;
  values: Record<string, number | null>;
  isRemainder?: boolean;
}

export interface MetricsResult {
  summary: ResultRow[];
  series?: ResultRow[];
  pagination?: { hasMore: boolean; nextCursor: string | null };
  meta?: {
    effectiveTimeRange?: { start: string; end: string };
    projects?: Array<{ id: string; name: string }>;
    sources?: Array<{ sampled?: boolean }>;
  };
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Retries after 429/503. Default 3. */
  maxRetries?: number;
  /** A longer Retry-After than this many seconds fails at once. Default 60. */
  maxRetryAfter?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  fetch?: FetchFn;
}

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
  401: `Check VERCEL_TOKEN (create one at ${TOKEN_URL}).`,
  402: "This data or time range needs a higher plan. Most metrics need Observability Plus.",
  403: `Check that VERCEL_TOKEN is valid, not expired, and scoped to this team (${TOKEN_URL}).`,
  429: "Rate limit or daily team query quota reached. Use a shorter --since, or try later.",
};

type Params = Record<string, string | number | undefined>;

/** One URL path segment. `.` and `..` survive encoding and would change the route. */
function segment(value: string): string {
  if (!value || value === "." || value === "..") throw new Error(`"${value}" is not a valid name or id.`);
  return encodeURIComponent(value);
}

export class VercelClient {
  private readonly maxRetries: number;
  private readonly maxRetryAfter: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fetchFn: FetchFn;

  constructor(
    private readonly token: string,
    opts: ClientOptions = {},
  ) {
    this.maxRetries = opts.maxRetries ?? 3;
    this.maxRetryAfter = opts.maxRetryAfter ?? 60;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.fetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  }

  async teams(): Promise<Team[]> {
    return this.paged<Team>("/v2/teams", {}, "teams");
  }

  team(idOrSlug: string): Promise<Team> {
    return this.send<Team>(`/v2/teams/${segment(idOrSlug)}`);
  }

  async projects(teamId: string, search?: string): Promise<Project[]> {
    return this.paged<Project>("/v9/projects", { teamId, search }, "projects");
  }

  project(teamId: string, idOrName: string): Promise<Project> {
    return this.send<Project>(`/v9/projects/${segment(idOrName)}`, { teamId });
  }

  async schema(
    teamId: string,
    opts: { search?: string; activeSince?: string } = {},
  ): Promise<MetricDescriptor[]> {
    const out: MetricDescriptor[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.send<{
        metrics: MetricDescriptor[];
        pagination: { hasMore: boolean; nextCursor: string | null };
      }>(`${METRICS}/schema`, { teamId, limit: 250, ...opts, cursor });
      out.push(...page.metrics);
      cursor = page.pagination.hasMore ? (page.pagination.nextCursor ?? undefined) : undefined;
    } while (cursor);
    return out;
  }

  /** Runs a metrics query. A POST, but it only reads. */
  query(body: MetricsQuery): Promise<MetricsResult> {
    return this.send<MetricsResult>(METRICS, { teamId: body.scope.ownerId }, body);
  }

  /** Follows Vercel's `pagination.next` timestamp cursor to the end. */
  private async paged<T>(path: string, params: Params, key: string): Promise<T[]> {
    const out: T[] = [];
    let until: number | undefined;
    do {
      const page = await this.send<Record<string, unknown>>(path, { ...params, limit: 100, until });
      out.push(...((page[key] as T[] | undefined) ?? []));
      until = (page.pagination as { next?: number | null } | undefined)?.next ?? undefined;
    } while (until !== undefined);
    return out;
  }

  private async send<T>(path: string, params: Params = {}, queryBody?: MetricsQuery): Promise<T> {
    const url = new URL(BASE_URL + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json",
      "User-Agent": "vercel-metrics-cli/0.1",
    };
    if (queryBody) headers["Content-Type"] = "application/json";
    const init: RequestInit = {
      method: queryBody ? "POST" : "GET",
      headers,
      body: queryBody ? JSON.stringify(queryBody) : undefined,
    };

    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url.toString(), init);
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        const wait = this.retryDelay(res, attempt);
        if (wait !== null) {
          await res.body?.cancel().catch(() => {});
          await this.sleep(wait);
          continue;
        }
      }
      const text = await res.text();
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        throw new ApiError(res.status, `Vercel returned non-JSON: ${text.slice(0, 200)}`);
      }
      if (!res.ok) throw toApiError(res.status, json);
      return json as T;
    }
  }

  /** Milliseconds to wait, or null when Vercel asks for longer than we will. */
  private retryDelay(res: Response, attempt: number): number | null {
    const header = res.headers.get("retry-after");
    const secs = header !== null ? Number(header) : Number.NaN;
    if (Number.isFinite(secs) && secs >= 0) return secs <= this.maxRetryAfter ? secs * 1000 : null;
    return Math.min(2 ** (attempt + 1), this.maxRetryAfter) * 1000;
  }
}

export function toApiError(status: number, json: unknown): ApiError {
  const e = (json as { error?: { message?: unknown; issues?: Array<{ message?: unknown }> } } | undefined)?.error;
  let message = typeof e?.message === "string" ? e.message : `HTTP ${status}`;
  for (const issue of e?.issues ?? []) {
    if (typeof issue?.message === "string" && !message.includes(issue.message)) message += `; ${issue.message}`;
  }
  const hint = HINTS[status];
  return new ApiError(status, hint ? `${message.replace(/\.$/, "")}. ${hint}` : message, json);
}
