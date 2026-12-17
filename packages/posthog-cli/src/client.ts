import { DEFAULT_MCP_URL, readConfig } from "./config.ts";

export interface Tool {
  name: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  inputSchema?: {
    properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>;
    required?: string[];
  };
}

async function credentials(hosted: boolean) {
  if (hosted && !process.env.POSTHOG_ACCESS_TOKEN) throw Error("Mount requires POSTHOG_ACCESS_TOKEN");
  const injected = process.env.POSTHOG_ACCESS_TOKEN || process.env.HOG_PERSONAL_API_KEY ||
    process.env.POSTHOG_PERSONAL_API_KEY;
  if (injected) return { token: injected, renew: undefined };
  const saved = readConfig().oauth;
  if (!saved) throw Error("Run posthog login or set POSTHOG_ACCESS_TOKEN or HOG_PERSONAL_API_KEY.");
  const { refresh } = await import("./oauth.ts");
  const renew = async () => {
    const current = readConfig().oauth;
    if (!current) throw Error("Run posthog login again.");
    return (await refresh(current)).accessToken;
  };
  return { token: saved.expiresAt <= Date.now() + 60000 ? await renew() : saved.accessToken, renew };
}

interface Reply {
  protocolVersion?: string;
  tools?: Tool[];
  nextCursor?: string;
  structuredContent?: unknown;
  content?: { text?: string }[];
  isError?: boolean;
}

// A command owns its credentials, session and catalog. Never reuse another mount's data.
export async function connect(hosted: boolean) {
  const auth = await credentials(hosted);
  const project = process.env.POSTHOG_PROJECT_ID || process.env.HOG_PROJECT_ID;
  const headers = new Headers({
    "x-posthog-mcp-mode": "tools",
    "x-posthog-read-only": "true",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  });
  if (project) headers.set("x-posthog-project-id", project);
  let seq = 0;
  async function rpc(method: string, params: unknown): Promise<Reply> {
    const id = method.startsWith("notifications/") ? undefined : ++seq;
    const send = () => {
      headers.set("Authorization", "Bearer " + auth.token);
      return fetch(DEFAULT_MCP_URL, {
        method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(90000),
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
    };
    let res = await send();
    if (res.status === 401 && auth.renew) {
      auth.token = await auth.renew();
      res = await send();
    }
    if (!res.ok) throw Error("PostHog HTTP " + res.status +
      (res.status === 401 ? ". Sign in again or reconnect the mount." : ""));
    const session = res.headers.get("mcp-session-id");
    if (session) headers.set("mcp-session-id", session);
    if (id === undefined) return {};
    const body = await res.text();
    const frames = body.trimStart().startsWith("{") ? [body] :
      body.split(/\r?\n\r?\n/).map(frame => frame.split(/\r?\n/)
        .filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n"));
    for (const frame of frames) {
      if (!frame.trim()) continue;
      const reply = JSON.parse(frame);
      if (reply.id !== id) continue;
      if (reply.error) throw Error(reply.error.message);
      if (reply.result) return reply.result;
    }
    throw Error("Missing PostHog MCP reply for " + method);
  }
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "mirage-posthog", version: "0.1.0" },
  });
  headers.set("MCP-Protocol-Version", init.protocolVersion ?? "2025-06-18");
  await rpc("notifications/initialized", {});
  const tools: Tool[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page: Reply = await rpc("tools/list", { cursor });
    tools.push(...(page.tools ?? []));
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw Error("Repeated PostHog catalog cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return {
    tools,
    async call(tool: Tool, args: Record<string, unknown>) {
      if (tool.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint) {
        throw Error(tool.name + " blocked. Only explicitly read-only PostHog tools are allowed.");
      }
      const result = await rpc("tools/call", { name: tool.name, arguments: args });
      const message = result.content?.map(c => c.text).join("\n");
      if (result.isError) throw Error(message || "PostHog tool failed");
      if (result.structuredContent != null) return result.structuredContent;
      if (message && result.content?.length === 1) {
        try { return JSON.parse(message); } catch { return message; }
      }
      return result.content ?? [];
    },
  };
}
