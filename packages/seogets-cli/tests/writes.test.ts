import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import type { Command } from "commander";
import { buildProgram } from "../src/cli.ts";
import { McpClient } from "../src/mcp.ts";
import { isReadTool, writeFailure } from "../src/writes.ts";

const SITE = "sc-domain:example.com";
const FILTERS = '[{"operator":"contains","expression":"/blog/"}]';
const OLD = "https://example.com/old";
const NEW = "https://example.com/new";

let callTool: Mock<McpClient["callTool"]>;
let write: Mock<typeof process.stdout.write>;

beforeEach(() => {
  callTool = spyOn(McpClient.prototype, "callTool") as unknown as Mock<McpClient["callTool"]>;
  write = spyOn(process.stdout, "write").mockImplementation(() => true) as typeof write;
});

afterEach(() => {
  callTool.mockRestore();
  write.mockRestore();
});

function run(args: string[], program: Command = buildProgram()): Promise<unknown> {
  return program.parseAsync(["--token", "t", ...args], { from: "user" });
}

/** Each write command, the tool call it must produce, and a response that shows success. */
const WRITES: [string[], string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    ["portfolio", "create", "P", "--sites", "a.com,b.com", "--kind", "migration"],
    "create_portfolio",
    { name: "P", properties: ["a.com", "b.com"], kind: "migration" },
    { changed: true },
  ],
  [
    ["portfolio", "add-sites", "P", "a.com", "b.com", "--confirm-large"],
    "add_portfolio_sites",
    { portfolio: "P", properties: ["a.com", "b.com"], confirm_large_portfolio: true },
    { changed: true },
  ],
  [
    ["portfolio", "remove-sites", "P", "a.com"],
    "remove_portfolio_sites",
    { portfolio: "P", properties: ["a.com"] },
    { changed: true },
  ],
  [["portfolio", "delete", "P"], "delete_portfolio", { portfolio: "P" }, { changed: true }],
  [
    ["group", "create", SITE, "Blog", "--filters", FILTERS],
    "create_content_group",
    { property: SITE, group_name: "Blog", filters: JSON.parse(FILTERS) },
    { property: SITE, content_groups: [{ name: "Blog", filters: JSON.parse(FILTERS) }] },
  ],
  [
    ["group", "update", SITE, "Blog", "--new-name", "News", "--priority", "false"],
    "update_content_group",
    { property: SITE, group_name: "Blog", new_name: "News", is_priority: false },
    { property: SITE, content_groups: [{ name: "News", is_priority: false }] },
  ],
  [
    ["group", "delete", SITE, "Blog"],
    "delete_content_group",
    { property: SITE, group_name: "Blog" },
    { property: SITE, content_groups: [] },
  ],
  [
    ["cluster", "create", SITE, "Roof", "--filters", FILTERS, "--priority", "true"],
    "create_topic_cluster",
    { property: SITE, cluster_name: "Roof", filters: JSON.parse(FILTERS), is_priority: true },
    {
      property: SITE,
      topic_clusters: [{ name: "Roof", filters: JSON.parse(FILTERS), is_priority: true }],
    },
  ],
  [
    ["cluster", "update", SITE, "Roof", "--filters", FILTERS],
    "update_topic_cluster",
    { property: SITE, cluster_name: "Roof", filters: JSON.parse(FILTERS) },
    { property: SITE, topic_clusters: [{ name: "Roof", filters: JSON.parse(FILTERS) }] },
  ],
  [
    ["cluster", "delete", SITE, "Roof"],
    "delete_topic_cluster",
    { property: SITE, cluster_name: "Roof" },
    { property: SITE, topic_clusters: [] },
  ],
  [
    ["annotation", "create", SITE, "2026-11-01", "Launch", "--urls", `${OLD},${NEW}`],
    "create_site_annotation",
    { property: SITE, date: "2026-11-01", title: "Launch", target: "pages", target_urls: [OLD, NEW] },
    { property: SITE, annotation: { id: "1" } },
  ],
  [
    ["annotation", "update", SITE, "1", "--title", "Relaunch", "--all-pages"],
    "update_site_annotation",
    { property: SITE, annotation_id: "1", title: "Relaunch", target: "all" },
    { property: SITE, annotation: { id: "1" } },
  ],
  [
    ["annotation", "delete", SITE, "1"],
    "delete_site_annotation",
    { property: SITE, annotation_id: "1" },
    { property: SITE },
  ],
  [
    ["redirects", "create", SITE, OLD, NEW, "2026-11-01"],
    "create_page_redirects",
    { property: SITE, redirects: [{ from: OLD, to: NEW, start_date: "2026-11-01" }] },
    { property: SITE, redirects: [{ id: "r1", from: OLD, to: NEW, start_date: "2026-11-01" }] },
  ],
  [
    ["redirects", "update", SITE, OLD, "--to", NEW],
    "update_page_redirect",
    { property: SITE, from: OLD, new_to: NEW },
    { property: SITE, redirects: [{ id: "r1", from: OLD, to: NEW, start_date: "2026-11-01" }] },
  ],
  [
    ["redirects", "delete", SITE, "r1", OLD],
    "delete_page_redirects",
    { property: SITE, ids: ["r1"], from: [OLD] },
    { property: SITE, redirects: [], count: 0, note: "2 redirects deleted." },
  ],
  [["setup", "run", SITE], "setup_property", { property: SITE }, { property: SITE, status: "done" }],
  [
    ["setup", "prioritize", SITE],
    "prioritize_property_groups",
    { property: SITE },
    { property: SITE, priority_content_groups: ["Blog"] },
  ],
];

describe("write commands", () => {
  for (const [args, tool, sent, response] of WRITES) {
    test(`${args.slice(0, 2).join(" ")} needs --allow-write, then calls ${tool}`, async () => {
      callTool.mockResolvedValue(response);
      await expect(run(args)).rejects.toThrow("--allow-write");
      expect(callTool).not.toHaveBeenCalled();

      await run([...args, "--allow-write"]);
      expect(callTool.mock.calls).toEqual([[tool, sent]]);
    });
  }

  test("--allow-write does not carry over to the next run of the same program", async () => {
    callTool.mockResolvedValue({ changed: true });
    const program = buildProgram();
    await run(["--allow-write", "portfolio", "delete", "P"], program);
    await expect(run(["portfolio", "delete", "P"], program)).rejects.toThrow("--allow-write");
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  test("the raw call command is gated for anything that is not a read tool", async () => {
    callTool.mockResolvedValue({ changed: true });
    await expect(run(["call", "delete_portfolio", '{"portfolio":"P"}'])).rejects.toThrow(
      "--allow-write",
    );
    expect(callTool).not.toHaveBeenCalled();
    await run(["call", "list_portfolios"]);
    await run(["call", "delete_portfolio", '{"portfolio":"P"}', "--allow-write"]);
    expect(callTool).toHaveBeenCalledTimes(2);
  });

  test("call reports a refused write as an error", async () => {
    callTool.mockResolvedValue({ changed: false, note: "Portfolio was not found." });
    await expect(
      run(["--allow-write", "call", "delete_portfolio", '{"portfolio":"P"}']),
    ).rejects.toThrow("Portfolio was not found.");
  });

  test("an empty redirect list is not a success", () => {
    expect(writeFailure("create_page_redirects", { redirects: [] }, { redirects: [] })).not.toBeNull();
  });

  test("unknown tools count as writes", () => {
    expect(isReadTool("get_site_performance")).toBe(true);
    expect(isReadTool("list_sites")).toBe(true);
    expect(isReadTool("archive_site")).toBe(false);
  });
});

// Refusals below were captured from the live server on 2026-12-04.
describe("writes the server refuses inside a normal result", () => {
  const refusals: [string, Record<string, unknown>, Record<string, unknown>][] = [
    [
      "delete_topic_cluster",
      { property: SITE, cluster_name: "zz" },
      { property: SITE, topic_clusters: [], note: 'No topic cluster named "zz" was found. Use list_topic_clusters.' },
    ],
    [
      "delete_site_annotation",
      { property: SITE, annotation_id: "zz" },
      { property: SITE, note: 'Annotation "zz" not found for site x.' },
    ],
    [
      "delete_page_redirects",
      { property: SITE, ids: ["zz"] },
      { property: SITE, count: 0, redirects: [], note: "0 redirects deleted. 1 of the given ids match no tracked redirect." },
    ],
    [
      "update_page_redirect",
      { property: SITE, id: "zz", new_start_date: "2026-11-01" },
      { property: SITE, count: 0, redirects: [], note: "No tracked redirect matches." },
    ],
    [
      "remove_portfolio_sites",
      { portfolio: "zz", properties: ["a.com"] },
      { changed: false, note: "Portfolio was not found." },
    ],
  ];
  for (const [tool, args, response] of refusals) {
    test(tool, () => {
      expect(writeFailure(tool, args, response)).toBe(response.note as string);
    });
  }

  test("unfamiliar refusals are still failures", () => {
    const note = "Viewers cannot change this site.";
    const group = { name: "Blog", filters: [], is_priority: false };
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ["update_content_group", { group_name: "Blog", is_priority: true }, { content_groups: [group] }],
      ["update_content_group", { group_name: "Blog", filters: JSON.parse(FILTERS) }, { content_groups: [group] }],
      ["delete_content_group", { group_name: "Blog" }, { content_groups: [group] }],
      ["delete_site_annotation", { annotation_id: "1" }, {}],
      ["delete_page_redirects", { ids: ["r1"] }, { redirects: [{ id: "r1" }] }],
      ["setup_property", {}, {}],
    ];
    for (const [tool, args, response] of cases) {
      expect(writeFailure(tool, args, { property: SITE, note, ...response })).toBe(note);
    }
  });

  test("a name the server trimmed still counts as saved", () => {
    expect(
      writeFailure("create_content_group", { group_name: "Blog " }, { content_groups: [{ name: "Blog" }] }),
    ).toBeNull();
  });

  test("a partial success is not a failure", () => {
    expect(
      writeFailure(
        "add_portfolio_sites",
        { portfolio: "P", properties: ["a.com", "b.com"] },
        { changed: true, skipped_properties: ["b.com"], note: "b.com was not found." },
      ),
    ).toBeNull();
  });
});

describe("annotation scope", () => {
  const create = ["--allow-write", "annotation", "create", SITE, "2026-11-01", "T"];

  test("an empty --urls or --group is an error, not a site-wide annotation", async () => {
    await expect(run([...create, "--urls", ""])).rejects.toThrow("cannot be empty");
    await expect(run([...create, "--group", ""])).rejects.toThrow("cannot be empty");
    expect(callTool).not.toHaveBeenCalled();
  });

  test("--urls keeps commas inside a URL", async () => {
    callTool.mockResolvedValue({ property: SITE, annotation: { id: "1" } });
    await run([...create, "--urls", "https://e.com/a,b, https://e.com/c"]);
    expect(callTool.mock.calls[0]?.[1]).toMatchObject({
      target_urls: ["https://e.com/a,b", "https://e.com/c"],
    });
  });
});

describe("isError tool results", () => {
  test("throw the server's message", async () => {
    const rpc = spyOn(McpClient.prototype, "rpc").mockResolvedValue({
      content: [{ type: "text", text: "This site is not linked to Bing." }],
      isError: true,
    });
    callTool.mockRestore();
    try {
      await expect(
        new McpClient({ token: "t" }).callTool("get_site_performance", { property: SITE }),
      ).rejects.toThrow("This site is not linked to Bing.");
    } finally {
      rpc.mockRestore();
    }
  });
});

describe("new read options", () => {
  const WINDOW = ["2026-11-01", "2026-11-28"];

  test("perf passes --row-limit and --source", async () => {
    callTool.mockResolvedValue({ data: "", property: SITE });
    await run(["perf", SITE, ...WINDOW, "query", "--row-limit", "5000", "--source", "bing"]);
    expect(callTool.mock.calls[0]?.[1]).toMatchObject({ row_limit: 5000, source: "bing" });
  });

  test("--row-limit rejects values it would misread", async () => {
    for (const value of ["5,000", "5k", "0"]) {
      await expect(run(["perf", SITE, ...WINDOW, "query", "--row-limit", value])).rejects.toThrow(
        "digits only",
      );
    }
  });

  test("discover works without --allow-write", async () => {
    callTool.mockResolvedValue({ property: SITE, note: "" });
    await run(["discover", SITE, ...WINDOW, "page", "--row-limit", "10"]);
    expect(callTool.mock.calls).toEqual([
      [
        "get_discover_performance",
        { property: SITE, start_date: WINDOW[0], end_date: WINDOW[1], dimensions: ["page"], row_limit: 10 },
      ],
    ]);
  });

  test("generative-ai works without --allow-write", async () => {
    callTool.mockResolvedValue({ property: SITE, note: "" });
    await run(["generative-ai", SITE, ...WINDOW, "page,device", "--metrics", "clicks,ctr", "--row-limit", "10"]);
    expect(callTool.mock.calls).toEqual([
      [
        "get_generative_ai_performance",
        {
          property: SITE,
          start_date: WINDOW[0],
          end_date: WINDOW[1],
          dimensions: ["page", "device"],
          metrics: ["clicks", "ctr"],
          row_limit: 10,
        },
      ],
    ]);
  });

  test("redirects list and setup status are reads", async () => {
    callTool.mockResolvedValue({ property: SITE, redirects: [] });
    await run(["redirects", "list", SITE]);
    await run(["setup", "status", SITE]);
    expect(callTool.mock.calls.map(([tool]) => tool)).toEqual([
      "list_page_redirects",
      "get_property_setup",
    ]);
  });
});
