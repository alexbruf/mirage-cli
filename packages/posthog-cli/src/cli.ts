import { Command } from "commander";
import { connect, type Tool } from "./client.ts";

const print = (value: unknown) => console.log(JSON.stringify(value));

function input(raw = "{}"): Record<string, unknown> {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("--input expects a JSON object");
  return value;
}

function find(tools: Tool[], name: string) {
  const tool = tools.find(t => t.name === name);
  if (!tool) throw Error("Unknown PostHog tool " + name + ". Try posthog api search.");
  return tool;
}

async function invoke(hosted: boolean, name: string, args: Record<string, unknown>, flags: string[] = []) {
  const client = await connect(hosted);
  const tool = find(client.tools, name);
  const schema = tool.inputSchema;
  if (flags.includes("--help") || flags.includes("-h")) {
    print(tool);
    return;
  }
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i]!;
    const key = flag.slice(2);
    if (!flag.startsWith("--") || !Object.hasOwn(schema?.properties ?? {}, key))
      throw Error("Unknown option " + flag + ". See posthog api info " + name);
    const raw = flags[i + 1];
    if (raw === undefined) throw Error("Missing value for " + flag);
    const type = schema?.properties?.[key]?.type;
    const value = type && type !== "string" ? JSON.parse(raw) : raw;
    if (type === "integer" ? !Number.isInteger(value) :
        type === "array" ? !Array.isArray(value) :
        type && typeof value !== type) throw Error(flag + " expects " + type);
    Object.defineProperty(args, key, { value, enumerable: true, configurable: true });
  }
  for (const key of schema?.required ?? []) {
    if (!Object.hasOwn(args, key)) throw Error("Missing required argument " + key);
  }
  print(await client.call(tool, args));
}

export function buildProgram({ hosted = false } = {}) {
  const root = new Command("posthog").version("0.1.0")
    .description("PostHog MCP. Run posthog <tool> --help for its schema or <tool> --field value.")
    .enablePositionalOptions().option("--json", "JSON output (default)");
  const api = root.command("api").description("Discover and call live PostHog tools");
  api.command("search [term...]").option("--json").action(async (words: string[]) => {
    const { tools } = await connect(hosted);
    print(tools.filter(t => words.every(w => (t.name + " " + t.description).toLowerCase()
      .includes(w.toLowerCase()))).map(t => ({ name: t.name, description: t.description?.split("\n")[0] })));
  });
  api.command("info <tool>").option("--json").action(async name => print(find((await connect(hosted)).tools, name)));
  api.command("call <tool>").option("--input <json>").option("--json")
    .action((name, opts) => invoke(hosted, name, input(opts.input)));
  root.command("query").description("Run HogQL with query run <sql>").command("run <sql>").option("--json")
    .action(sql => invoke(hosted, "execute-sql", { query: sql }));
  root.passThroughOptions().argument("[tool]").argument("[flags...]")
    .action((name, flags: string[]) => {
      if (!name) { root.outputHelp(); return; }
      const args = flags.filter(f => f !== "--json");
      const idx = args.indexOf("--input");
      if (idx >= 0 && !args[idx + 1]) throw Error("--input expects a JSON object");
      return invoke(hosted, name, idx < 0 ? {} : input(args.splice(idx, 2)[1]), args);
    });
  if (hosted) return root;
  root.command("login").description("Sign in locally with OAuth and PKCE")
    .option("--no-browser").option("--client-id <id>")
    .action(async opts => {
      const { login } = await import("./oauth.ts");
      await login({ clientId: opts.clientId, noBrowser: !opts.browser });
      console.log("Signed in to PostHog");
    });
  root.command("logout").description("Forget the local session")
    .action(async () => (await import("./oauth.ts")).logout());
  return root;
}
