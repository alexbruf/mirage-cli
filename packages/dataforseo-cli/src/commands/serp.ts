import {
  command,
  CommandSpec,
  group,
  Option,
  OperandKind,
  type CommandDef,
  type CommandOpts,
} from "../framework/index.ts";
import {
  applyOutput,
  applyTaskPost,
  flagBool,
  flagNum,
  flagStr,
  keywordsArg,
  KEYWORDS_FILE_OPTION,
  LIVE_OPTION,
  LOC_LANG_OPTIONS,
  oneKeyword,
  OUTPUT_OPTIONS,
  resolveLocLang,
  textOp,
} from "../framework/output.ts";
import {
  serpGoogleImages,
  serpGoogleImagesTasks,
  serpGoogleMaps,
  serpGoogleMapsTasks,
  serpGoogleNews,
  serpGoogleNewsTasks,
  serpGoogleOrganic,
  serpGoogleOrganicTasks,
  serpYoutubeOrganic,
  serpYoutubeOrganicTasks,
} from "../api/serp.ts";

const RESOURCE = "ram";

const COMMON_OPTIONS = [
  ...LOC_LANG_OPTIONS,
  new Option({ long: "device", valueKind: OperandKind.TEXT, description: "desktop | mobile.", defaultValue: "desktop" }),
  new Option({ long: "depth", valueKind: OperandKind.TEXT, description: "Result depth.", defaultValue: "100" }),
];

/** Every SERP command: one or more keywords, queued by default, `--live` for one now. */
const MODE_OPTIONS = [LIVE_OPTION, KEYWORDS_FILE_OPTION];
const KEYWORDS = textOp("keywords", { variadic: true, required: false });
const QUEUED =
  " Queues one task per keyword (standard queue, up to 100 per request) and prints task ids;" +
  " fetch with `dfs tasks get`. --live returns results now for one keyword.";

// Takes a value because the framework does not map commander's `--no-*` flags.
const RESOLVE_GOTO_URLS = new Option({
  long: "resolve-goto-urls",
  valueKind: OperandKind.TEXT,
  description: "true | false. Replace Google redirect links with the real URLs; a live call can take up to 260 seconds.",
  defaultValue: "true",
});

function device(opts: CommandOpts): "desktop" | "mobile" {
  return flagStr(opts, "device", "desktop") as "desktop" | "mobile";
}

export const serpGoogleOrganicCmd: CommandDef = command({
  name: "organic",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "Google organic SERP." + QUEUED,
    positional: [KEYWORDS],
    options: [
      ...COMMON_OPTIONS,
      new Option({
        long: "advanced",
        valueKind: OperandKind.NONE,
        description: "Use the advanced endpoint with featured snippet detail.",
      }),
      RESOLVE_GOTO_URLS,
      new Option({
        long: "resolve-poisoned-results",
        valueKind: OperandKind.TEXT,
        description: "true | false. Detect and repair poisoned SERPs; adds the price of one SERP page per task.",
        defaultValue: "true",
      }),
      ...MODE_OPTIONS,
      ...OUTPUT_OPTIONS,
    ],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const keywords = await keywordsArg(texts, opts);
    const shared = {
      ...resolveLocLang(opts),
      device: device(opts),
      depth: flagNum(opts, "depth", 100),
      advanced: flagBool(opts, "advanced"),
      resolveGotoUrls: flagStr(opts, "resolve-goto-urls", "true") !== "false",
      resolvePoisonedResults: flagStr(opts, "resolve-poisoned-results", "true") !== "false",
    };
    if (flagBool(opts, "live")) {
      return applyOutput(await serpGoogleOrganic({ ...shared, keyword: oneKeyword(keywords) }), opts);
    }
    return applyTaskPost(await serpGoogleOrganicTasks({ ...shared, keywords }), opts);
  },
});

export const serpGoogleMapsCmd: CommandDef = command({
  name: "maps",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "Google Maps / local pack results." + QUEUED,
    positional: [KEYWORDS],
    options: [...COMMON_OPTIONS, ...MODE_OPTIONS, ...OUTPUT_OPTIONS],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const keywords = await keywordsArg(texts, opts);
    const shared = { ...resolveLocLang(opts), device: device(opts), depth: flagNum(opts, "depth", 100) };
    if (flagBool(opts, "live")) {
      return applyOutput(await serpGoogleMaps({ ...shared, keyword: oneKeyword(keywords) }), opts);
    }
    return applyTaskPost(await serpGoogleMapsTasks({ ...shared, keywords }), opts);
  },
});

export const serpGoogleNewsCmd: CommandDef = command({
  name: "news",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "Google News results." + QUEUED,
    positional: [KEYWORDS],
    options: [...COMMON_OPTIONS, RESOLVE_GOTO_URLS, ...MODE_OPTIONS, ...OUTPUT_OPTIONS],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const keywords = await keywordsArg(texts, opts);
    const shared = {
      ...resolveLocLang(opts),
      resolveGotoUrls: flagStr(opts, "resolve-goto-urls", "true") !== "false",
      device: device(opts),
      depth: flagNum(opts, "depth", 100),
    };
    if (flagBool(opts, "live")) {
      return applyOutput(await serpGoogleNews({ ...shared, keyword: oneKeyword(keywords) }), opts);
    }
    return applyTaskPost(await serpGoogleNewsTasks({ ...shared, keywords }), opts);
  },
});

export const serpGoogleImagesCmd: CommandDef = command({
  name: "images",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "Google Images results." + QUEUED,
    positional: [KEYWORDS],
    options: [...COMMON_OPTIONS, ...MODE_OPTIONS, ...OUTPUT_OPTIONS],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const keywords = await keywordsArg(texts, opts);
    const shared = { ...resolveLocLang(opts), device: device(opts), depth: flagNum(opts, "depth", 100) };
    if (flagBool(opts, "live")) {
      return applyOutput(await serpGoogleImages({ ...shared, keyword: oneKeyword(keywords) }), opts);
    }
    return applyTaskPost(await serpGoogleImagesTasks({ ...shared, keywords }), opts);
  },
});

export const serpYoutubeOrganicCmd: CommandDef = command({
  name: "organic",
  resource: RESOURCE,
  spec: new CommandSpec({
    description: "YouTube organic search results." + QUEUED,
    positional: [KEYWORDS],
    options: [
      ...LOC_LANG_OPTIONS,
      new Option({
        long: "depth",
        valueKind: OperandKind.TEXT,
        description: "Blocks of results (sent as block_depth; billed per 20).",
        defaultValue: "20",
      }),
      ...MODE_OPTIONS,
      ...OUTPUT_OPTIONS,
    ],
  }),
  fn: async (_acc, _paths, texts, opts) => {
    const keywords = await keywordsArg(texts, opts);
    const shared = { ...resolveLocLang(opts), depth: flagNum(opts, "depth", 20) };
    if (flagBool(opts, "live")) {
      return applyOutput(await serpYoutubeOrganic({ ...shared, keyword: oneKeyword(keywords) }), opts);
    }
    return applyTaskPost(await serpYoutubeOrganicTasks({ ...shared, keywords }), opts);
  },
});

export const serpGroup = group({
  name: "serp",
  description: "SERP queries against Google / YouTube. Queued by default; --live for results now.",
  groups: [
    group({
      name: "google",
      description: "Google SERPs.",
      commands: [serpGoogleOrganicCmd, serpGoogleMapsCmd, serpGoogleNewsCmd, serpGoogleImagesCmd],
    }),
    group({
      name: "youtube",
      description: "YouTube SERPs.",
      commands: [serpYoutubeOrganicCmd],
    }),
  ],
});
