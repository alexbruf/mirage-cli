/**
 * Guard rails for the SEO Gets tools that change data.
 *
 * These commands are reachable by LLM drivers through `@mirage-cli/seogets`,
 * so nothing here runs without an explicit `--allow-write`. The server also
 * reports many refused writes as successful results with an explanatory
 * `note`, so `writeFailure` checks that the change is visible in the response.
 */

type Json = Record<string, unknown>;

/** Every SEO Gets read tool is named `get_*` or `list_*`; anything else needs `--allow-write`. */
export function isReadTool(tool: string): boolean {
  return /^(get|list)_/.test(tool);
}

export function assertWriteAllowed(tool: string, globals: { allowWrite?: boolean }): void {
  if (isReadTool(tool) || globals.allowWrite === true) return;
  throw new Error(`${tool} changes data in SEO Gets; re-run with --allow-write to permit it`);
}

function asRecord(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function sameUrl(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown) => {
    try {
      return new URL(String(value)).href;
    } catch {
      return String(value);
    }
  };
  return normalize(left) === normalize(right);
}

/**
 * Wording the server uses when it refuses a write but returns a normal result.
 * Only consulted where the response cannot show the outcome by itself, e.g.
 * deleting something that never existed. Quoted names are ignored.
 */
function noteRefuses(response: Json): boolean {
  const note = String(response.note ?? "").replace(/"[^"]*"/g, "");
  return /\bnot found\b|^No .+ was found|^0 redirects\b|already exists/i.test(note);
}

function changeIsVisible(tool: string, args: Json, response: Json): boolean {
  switch (tool) {
    case "create_portfolio":
    case "add_portfolio_sites":
    case "remove_portfolio_sites":
    case "delete_portfolio":
      return response.changed === true;
    case "create_site_annotation":
    case "update_site_annotation":
      return Boolean(response.annotation);
    case "create_content_group":
    case "update_content_group":
    case "delete_content_group":
    case "create_topic_cluster":
    case "update_topic_cluster":
    case "delete_topic_cluster": {
      const name = args.new_name ?? args.group_name ?? args.cluster_name;
      const items = records(response.content_groups ?? response.topic_clusters);
      const expected = !tool.startsWith("delete_");
      return items.some((item) => item.name === name) === expected && !noteRefuses(response);
    }
    case "delete_site_annotation":
    case "delete_page_redirects":
      return !noteRefuses(response);
    case "create_page_redirects": {
      const tracked = records(response.redirects);
      return records(args.redirects).every((wanted) =>
        tracked.some((row) => sameUrl(row.from, wanted.from) && sameUrl(row.to, wanted.to)),
      );
    }
    case "update_page_redirect": {
      const from = args.new_from ?? args.from;
      return records(response.redirects).some(
        (row) =>
          (args.id === undefined || row.id === args.id) &&
          (from === undefined || sameUrl(row.from, from)) &&
          (args.new_to === undefined || sameUrl(row.to, args.new_to)) &&
          (args.new_start_date === undefined || row.start_date === args.new_start_date),
      );
    }
    case "setup_property":
      return response.status !== "error";
    case "prioritize_property_groups":
      return [response.priority_content_groups, response.priority_topic_clusters].some(
        (names) => Array.isArray(names) && names.length > 0,
      );
    default:
      return true;
  }
}

/** The reason a write did not take effect, or null when it did. */
export function writeFailure(tool: string, args: Json, envelope: unknown): string | null {
  const response = asRecord(envelope);
  if (changeIsVisible(tool, args, response)) return null;
  return typeof response.note === "string" && response.note
    ? response.note
    : `${tool} did not change anything`;
}
