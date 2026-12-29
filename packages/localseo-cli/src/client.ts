/**
 * Fetch-only client for LocalSEO.to's MCP server (JSON-RPC 2.0, stateless).
 *
 * The endpoint is fixed: nothing on the command line or in the environment can
 * send the API key to another host. `ToolName` lists every tool this client
 * may call. Three MCP tools are left out on purpose:
 *
 * - `remove_grid_keyword` permanently deletes a keyword's scan history.
 * - `citation_build_start` returns the sign-up password for a citation run,
 *   and `citation_log_result` only makes sense during one. That workflow needs
 *   a browser, so it stays in LocalSEO.to.
 */

import { reportCost } from "@mirage-cli/core";

export const MCP_URL = "https://localseo.to/api/mcp";

export type FreeTool =
  | "get_account_status"
  | "list_businesses"
  | "get_business"
  | "add_business"
  | "list_clients"
  | "get_client_dashboard"
  | "list_grids"
  | "get_business_grid_summary"
  | "estimate_grid_scan"
  | "add_grid_keywords"
  | "update_grid"
  | "get_grid_run"
  | "get_grid_scan"
  | "list_audits"
  | "get_audit"
  | "get_citation_report"
  | "get_citation_audit"
  | "citation_next_sites"
  | "citation_progress"
  | "list_report_links"
  | "create_report_link"
  | "get_local_seo_tips"
  | "get_local_seo_playbook"
  | "wait_for";

/** Tools that spend the account's DataForSEO balance once `confirm` is true. */
export type PaidTool =
  | "search_businesses"
  | "create_grid"
  | "run_grid_scan"
  | "run_audit"
  | "scan_citations"
  | "run_citation_audit"
  | "run_citation_gap";

export type ToolName = FreeTool | PaidTool;

export type ApiErrorKind =
  | "authentication"
  | "forbidden"
  | "rate_limited"
  | "bad_request"
  | "server"
  | "tool_error"
  | "insufficient_balance"
  | "api";

export class LocalSeoApiError extends Error {
  override readonly name = "LocalSeoApiError";

  constructor(
    public readonly status: number,
    message: string,
    public readonly kind: ApiErrorKind,
    public readonly code?: string,
    public readonly hint?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(status ? `[${status}] ${message}` : message);
  }
}

export interface LocalSeoClientOptions {
  apiKey: string;
  /** Injectable for tests and runtimes that provide their own fetch. */
  fetch?: typeof globalThis.fetch;
}

export class LocalSeoClient {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private rpcId = 0;

  constructor(options: LocalSeoClientOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new Error("LocalSEO.to API key cannot be empty.");
    this.apiKey = apiKey;
    this.fetchImpl = options.fetch
      ?? ((input, init) => globalThis.fetch(input, init)) as typeof globalThis.fetch;
  }

  /** Call a tool that never spends money. */
  free<T = unknown>(name: FreeTool, args: Record<string, unknown> = {}): Promise<T> {
    return this.call<T>(name, args);
  }

  /**
   * Call a tool that spends money. It always asks for the price first, which
   * is free. Only with `confirm`, and only when the server answered with a
   * price the balance covers, does it send the call that spends. That call is
   * never retried.
   */
  async paid(name: PaidTool, args: Record<string, unknown>, confirm: boolean): Promise<unknown> {
    const quote = await this.call(name, args);
    if (!confirm || field(quote, "status") !== "confirmation_required") return quote;

    const estimate = field(quote, "estimate");
    const usd = usdFromMicros(field(estimate, "estimatedMicros"));
    if (field(estimate, "enoughBalance") === false) {
      throw new LocalSeoApiError(
        0,
        `not run: the DataForSEO balance does not cover the estimated $${usd ?? "?"}`,
        "insufficient_balance",
      );
    }
    // Spend only on a complete quote: a stated price and a balance that covers it.
    if (usd === null || field(estimate, "enoughBalance") !== true) {
      throw new LocalSeoApiError(0, "not run: LocalSEO.to did not return a price and a balance check", "api");
    }
    let result: unknown;
    try {
      result = await this.call(name, { ...args, confirm: true });
    } catch (error) {
      // An answer from the server means it refused. No answer means unknown.
      if (error instanceof LocalSeoApiError && error.status < 500) throw error;
      reportCost({ provider: "localseo", usd: null });
      const message = error instanceof Error ? error.message : String(error);
      throw new LocalSeoApiError(
        error instanceof LocalSeoApiError ? error.status : 0,
        message.replace(/^\[\d+\] /, ""),
        "server",
        undefined,
        "the run may have started and been billed; check `localseo account` and the matching list command before running it again",
      );
    }
    if (field(result, "status") !== "confirmation_required") {
      reportCost({
        provider: "localseo",
        usd: usdFromMicros(field(result, "costMicros")) ?? usd,
      });
    }
    return result;
  }

  private async call<T = unknown>(name: ToolName, args: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(MCP_URL, {
      method: "POST",
      // A redirect must not carry the key anywhere; treat one as an error.
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++this.rpcId,
        method: "tools/call",
        params: { name, arguments: stripUndefined(args) },
      }),
    });
    if (!response.ok) throw await errorFromResponse(response);

    const envelope = await readRpcEnvelope(response);
    if (envelope.error) {
      throw new LocalSeoApiError(0, envelope.error.message ?? "MCP error", "api", String(envelope.error.code ?? ""));
    }
    const result = envelope.result;
    if (!result) throw new LocalSeoApiError(0, "MCP answered without a result", "api");
    const texts = (result.content ?? [])
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string);
    if (result.isError) {
      const text = texts.join("\n");
      const body = parseJson(text);
      const code = field(body, "code");
      throw new LocalSeoApiError(
        0,
        String(field(body, "error") ?? text.replace(/^Error:\s*/, "")) || `${name} failed`,
        "tool_error",
        typeof code === "string" ? code : undefined,
      );
    }
    return pickPayload(texts) as T;
  }
}

/**
 * A result can hold several text parts: a grid scan sends a drawn heatmap and
 * then the JSON, which repeats it. Return the JSON; fall back to plain text.
 */
function pickPayload(texts: string[]): unknown {
  for (let i = texts.length - 1; i >= 0; i--) {
    const parsed = parseJson(texts[i]!);
    if (parsed !== null && typeof parsed === "object") return parsed;
  }
  return texts.join("\n");
}

interface RpcEnvelope {
  result?: { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean };
  error?: { code?: number; message?: string };
}

async function readRpcEnvelope(response: Response): Promise<RpcEnvelope> {
  let text = await response.text();
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    // Streamable HTTP may answer as SSE; the reply is the last data event.
    const last = text.split(/\r?\n/).filter((line) => line.startsWith("data:")).pop();
    if (!last) throw new LocalSeoApiError(response.status, "empty MCP event stream", "api");
    text = last.slice(5).trim();
  }
  const envelope = parseJson(text);
  if (!envelope || typeof envelope !== "object") {
    throw new LocalSeoApiError(response.status, "MCP returned a non-JSON response", "api");
  }
  return envelope as RpcEnvelope;
}

async function errorFromResponse(response: Response): Promise<LocalSeoApiError> {
  const text = await response.text();
  const body = parseJson(text);
  const error = field(body, "error");
  const message = typeof error === "string"
    ? error
    : String(field(error, "message") ?? (response.statusText || "LocalSEO.to API error"));
  const code = field(body, "code");
  const { status } = response;

  let kind: ApiErrorKind = "api";
  let hint: string | undefined;
  let retryAfter: number | undefined;
  if (status === 401) {
    kind = "authentication";
    hint = "check LOCALSEO_API_KEY (keys look like lss_live_…)";
  } else if (status === 403) {
    kind = "forbidden";
  } else if (status === 429) {
    kind = "rate_limited";
    const seconds = Number(response.headers.get("retry-after") ?? NaN);
    if (Number.isFinite(seconds) && seconds >= 0) retryAfter = seconds;
  } else if (status >= 500) {
    kind = "server";
  } else if (status >= 400) {
    kind = "bad_request";
  }
  return new LocalSeoApiError(status, message, kind, typeof code === "string" ? code : undefined, hint, retryAfter);
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

function usdFromMicros(micros: unknown): number | null {
  return typeof micros === "number" && Number.isFinite(micros) ? micros / 1_000_000 : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function stripUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}
