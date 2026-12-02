// src/database/models.ts
var USER_ROLES = ["admin", "normal"];
var ARTICLE_STATUSES = ["pending", "success", "failed"];
var ARTICLE_TYPES = ["listicle"];
var INTERACTIVE_TYPES = ["quiz", "game", "calculator", "chart"];
var GBP_POST_STATUSES = ["pending", "done", "failed"];
var GBP_IMAGE_MODES = ["none", "supplied", "article", "generate"];
var GBP_POST_SOURCES = ["article", "topic"];
var LANDING_DELIVERABLES = ["copy", "page"];
var LANDING_PAGE_STATUSES = ["pending", "success", "failed"];
var REVISION_PARTS = ["intro", "section", "image", "feat_image", "faq", "video", "interactive"];
var REVISION_STATUSES = ["pending", "ready", "failed"];
var REVISION_VERDICTS = ["better", "same", "worse"];
var REVISION_TARGETS = ["section", "heading", "passage", "question", "answer"];
var ICP_SECTIONS = [
  "business_overview",
  "customer_profile",
  "channel_analysis",
  "pain_points",
  "intent_funnel",
  "competitive_landscape"
];
// src/utils/py-regex.ts
var WORD = "\\p{L}\\p{N}_";
var PY_SPACE = "\\t\\n\\v\\f\\r\\u001c-\\u001f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
var BOUNDARY = `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`;
var NOT_BOUNDARY = `(?:(?<=[${WORD}])(?=[${WORD}])|(?<![${WORD}])(?![${WORD}]))`;
var SYNTAX = new Set(["^", "$", "\\", ".", "*", "+", "?", "(", ")", "[", "]", "{", "}", "|", "/"]);
var QUANTIFIER = /^\{\d+(?:,\d*)?\}/;
function translateEscape(next, inClass) {
  switch (next) {
    case "w":
      return inClass ? WORD : `[${WORD}]`;
    case "W":
      if (inClass)
        throw new Error("\\W inside a character class has no Unicode translation");
      return `[^${WORD}]`;
    case "s":
      return inClass ? PY_SPACE : `[${PY_SPACE}]`;
    case "S":
      if (inClass)
        throw new Error("\\S inside a character class has no Unicode translation");
      return `[^${PY_SPACE}]`;
    case "d":
      return "\\p{Nd}";
    case "D":
      return "\\P{Nd}";
    case "b":
      return inClass ? "\\x08" : BOUNDARY;
    case "B":
      return NOT_BOUNDARY;
    case "A":
      return "^";
    case "Z":
      return "$";
  }
  if (/[A-Za-z0-9]/.test(next) || SYNTAX.has(next) || inClass && next === "-")
    return `\\${next}`;
  return next;
}
function pyRegexSource(pattern, multiline = false) {
  let out = "";
  let inClass = false;
  for (let index = 0;index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "\\") {
      out += translateEscape(pattern[++index], inClass);
    } else if (inClass) {
      if (character === "]")
        inClass = false;
      out += character;
    } else if (character === "[") {
      inClass = true;
      out += character;
      if (pattern[index + 1] === "^")
        out += pattern[++index];
      if (pattern[index + 1] === "]") {
        out += "\\]";
        index++;
      }
    } else if (character === "(" && pattern.startsWith("(?P<", index)) {
      out += "(?<";
      index += 3;
    } else if (character === "{") {
      out += QUANTIFIER.test(pattern.slice(index)) ? character : "\\{";
    } else if (character === "}") {
      out += /\{\d+(?:,\d*)?$/.test(out) ? character : "\\}";
    } else if (character === "$" && !multiline) {
      out += "(?=\\n?$)";
    } else {
      out += character;
    }
  }
  return out;
}
function pyRegex(pattern, flags = "") {
  return new RegExp(pyRegexSource(pattern, flags.includes("m")), flags.includes("u") ? flags : `${flags}u`);
}
var PY_SPACE_RUN_RE = new RegExp(`[${PY_SPACE}]+`, "u");
var PY_STRIP_RE = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");
var pyStrip = (text) => text.replace(PY_STRIP_RE, "");
var PY_SPACE_RUNS_RE = new RegExp(`[${PY_SPACE}]+`, "gu");

// src/features/landing-page/landing-page.wire.ts
function wireLandingStatus(status) {
  if (status === null || status === undefined)
    return;
  let value = status.toLowerCase();
  if (value === "sucess")
    value = "success";
  if (!LANDING_PAGE_STATUSES.includes(value))
    throw new Error(`invalid status '${status}', valid values: ${LANDING_PAGE_STATUSES.join(", ")}`);
  return value;
}
function wireDeliverable(deliverable) {
  const value = pyStrip(deliverable.toLowerCase());
  if (!LANDING_DELIVERABLES.includes(value))
    throw new Error(`invalid deliverable '${deliverable}', valid values: ${LANDING_DELIVERABLES.join(", ")}`);
  return value;
}
// src/features/mcp/mcp.wire.ts
import { z as z5 } from "zod";

// src/features/content/content.dto.ts
import { z as z3 } from "zod";

// src/utils/interactive-embed.ts
var TAG_BY_TYPE = {
  quiz: "cg-quiz",
  game: "cg-game",
  calculator: "cg-calculator",
  chart: "cg-chart"
};
var EMBED_RE = new RegExp(String.raw`[ \t]*(?:<script\s+src="[^"]*"\s+defer\s*>\s*</script>\s*)?<(${Object.values(TAG_BY_TYPE).join("|")})\b[^>]*>[\s\S]*?</\1>[ \t]*`, "gi");

// src/utils/generic.dto.ts
import { z } from "zod";
var exportQuery = z.object({ format: z.enum(["docx", "md"]).default("docx") });
var PYTHON_TRUTHY = ["1", "on", "t", "true", "y", "yes"];
var PYTHON_FALSY = ["0", "off", "f", "false", "n", "no"];
var queryBool = z.stringbool({ truthy: PYTHON_TRUTHY, falsy: PYTHON_FALSY, error: "Input should be a valid boolean, unable to interpret input" });

// src/utils/validate.ts
function valueErrors(checks) {
  return (_, context) => {
    const failure = checks().find(([failed]) => failed);
    if (failure)
      context.addIssue({ code: "custom", message: `Value error, ${failure[1]}` });
  };
}
var blank = (value) => value != null && !value.trim();

// src/features/writing/client-brief.ts
import { z as z2 } from "zod";

// src/utils/keyword-forms.ts
var APOSTROPHE = "['‘’ʼ]";
var TRAILING = String.raw`(?:%|\s*percent|${APOSTROPHE}s|\.)?`;
var SEPARATOR = String.raw`(?:\s+|-|‑|\s*[/&+]\s*|\s*,\s*)`;
var UNIT_WORDS = new Set(("count ct pack packs piece pieces pc pcs box boxes mg ml oz lb lbs kg g inch inches " + "in ft foot feet cm mm day days week weeks month months year years hour hours minute " + "minutes star stars amp amps watt watts volt volts seat seats door doors bedroom " + "bedrooms bathroom bathrooms person people").split(" "));
var STATE_CODES = new Set("al ak az ar ca co ct fl ga il ia ks ky la md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh pa ri sc sd tn tx ut vt va wa wv wi wy dc".split(" "));
var NEAR_ME_RE = pyRegex(String.raw`\bnear\s+(?:me|you|my|us)\b`, "i");
var YEAR_RE = pyRegex(String.raw`\b(?:(?:in|for|of)\s+)?(?:19|20)\d{2}\b`, "g");
var NEAR_ME_ALL = new RegExp(NEAR_ME_RE.source, "giu");

// src/utils/text-sanitizer.ts
var OPENERS = "for in on at with without when if after before during because although though while since unless once as by from under over across among through until".split(" ");
var IMPERATIVES = "see read check call contact ask book schedule get try use start keep make take look visit compare plan expect skip consider choose avoid request confirm review learn browse find order remember note fix".split(" ");
var PARTICIPLE_NEXT = "it them you your the a an its their this that these those his her our my up down out off on in into to from with for at by over under through about around back away less more sure every each all both no".split(" ");
var MD_TABLE_PATTERN = pyRegex(String.raw`^\|.*\|[ \t]*$\n^\|[\s\-|:]+\|[ \t]*$(?:\n^\|.*\|[ \t]*$)*`, "gm");
var LINE_KINDS = [
  [/^\s*\|/, "a table row"],
  [/^\s{0,3}#{1,6}\s/, "a heading"],
  [pyRegex(String.raw`^\s*(?:[-*+]\s|\d+[.)]\s)`), "a bullet"],
  [/^\s*>/, "a block quote"],
  [/^\s*\*\*/, "a bolded label line"]
];

// src/utils/listicle-links.ts
var MAX_CLIENT_LINKS_IN_INTRO = 1;
var MAX_CLIENT_LINKS_IN_BODY = 5;
var MAX_CLIENT_LINKS_IN_FAQ = 2;
var MAX_CLIENT_LINKS_TOTAL = MAX_CLIENT_LINKS_IN_INTRO + MAX_CLIENT_LINKS_IN_BODY + MAX_CLIENT_LINKS_IN_FAQ;
var CELL_RETAILER_RE = pyRegex(String.raw`\bat\s+([A-Z][A-Za-z0-9'&. ]{2,24}?)\s*[),]`, "gm");
var NAME_NOISE = new Set([
  "the",
  "and",
  "for",
  "with",
  "inc",
  "llc",
  "ltd",
  "co",
  "company",
  "brand",
  "pad",
  "pads",
  "patch",
  "patches",
  "wrap",
  "wraps",
  "belt",
  "heating",
  "heat",
  "portable",
  "premium",
  "original",
  "menstrual",
  "pain",
  "relief",
  "therapy",
  "back",
  "belly",
  "king",
  "size",
  "extra",
  "coverage",
  "wireless",
  "cordless"
]);

// src/features/writing/client-brief.ts
var lines = z2.array(z2.number().int()).default([]).describe("The numbers of the brief lines this item comes from.");
var briefRuleSchema = z2.object({
  text: z2.string().describe("The rule. Word for word from the brief when verbatim is true."),
  verbatim: z2.boolean().default(true).describe("True when text is copied word for word from the brief."),
  lines
}).meta({ title: "BriefRule" });
var exactText = z2.object({ text: z2.string().describe("Word for word from the brief."), lines }).nullable().default(null);
var rules = z2.array(briefRuleSchema).default([]);
var layoutSwitch = (description) => z2.boolean().nullable().default(null).describe(`${description} Null when the brief says nothing about it.`);
var listicleLayoutSchema = z2.object({
  method_note: layoutSwitch("False when the brief drops the note that ends the method section."),
  method_bullets: layoutSwitch("False when the brief drops the list of criteria in the method section."),
  tier_column: layoutSwitch("False when the table has no tier or rank column."),
  rival_labels: layoutSwitch("False when only the client carries a label under its heading."),
  entry_bullets: layoutSwitch("False when the entries carry no line for each criterion."),
  absent_values: layoutSwitch("False when the brief bans a line that says a value is not published, not stated or not claimed."),
  entry_fields: z2.array(z2.string()).default([]).describe("The fields each entry lists as its own line, word for word and in order."),
  method_heading: exactText.describe("The heading of the method section, word for word."),
  method_opening: exactText.describe("The line the method section opens with, word for word."),
  table_heading: exactText.describe("The heading of the comparison table, word for word."),
  client_label: exactText.describe("The label under the client's heading, word for word."),
  caveat_label: exactText.describe("The label of the line on what to consider, word for word."),
  closing_heading: exactText.describe("The heading of the closing section, word for word."),
  lines
}).meta({ title: "ListicleLayout" });
function emptyLayout() {
  return {
    method_note: null,
    method_bullets: null,
    tier_column: null,
    rival_labels: null,
    entry_bullets: null,
    absent_values: null,
    entry_fields: [],
    method_heading: null,
    method_opening: null,
    table_heading: null,
    client_label: null,
    caveat_label: null,
    closing_heading: null,
    lines: []
  };
}
var EMPTY_LAYOUT = Object.freeze(emptyLayout());
var EDITOR_STEPS = ["draft", "intro", "links", "faq", "title", "all"];
var editorCheckSchema = briefRuleSchema.extend({
  step: z2.enum(EDITOR_STEPS).default("all").describe("The step whose output this check is about: draft (intro and body text), intro, links, faq, title (title tag, H1, meta, slug), or all.")
}).meta({ title: "EditorCheck" });
var clientBriefSchema = z2.object({
  common_b: z2.object({
    rules: rules.describe("Rules every writing step follows: voice and person, style, spelling, compliance and claims, disclaimers, prices, fact limits."),
    facts: rules.describe("The facts the article may state about the client, word for word: authority statements, verified facts, contact details.")
  }).default({ rules: [], facts: [] }),
  draft_b: z2.object({
    form: z2.string().nullable().default(null).describe("The article form the brief asks for (for example how-to, comparison, list, explainer), or null."),
    max_words: z2.number().int().nullable().default(null),
    min_words: z2.number().int().nullable().default(null),
    outline: z2.array(z2.object({
      heading: z2.string().describe("The section heading, word for word from the brief."),
      exact: z2.boolean().default(false).describe("True when the brief fixes the wording of this heading."),
      notes: rules.describe("What this section covers, and its facts, quotes, links and tables."),
      lines
    })).default([]).describe("The sections in the order the brief gives. No FAQ section: the FAQ always comes after them."),
    cta: z2.object({ text: z2.string().describe("The CTA text, word for word."), section: z2.string().nullable().default(null), lines }).nullable().default(null),
    rules: rules.describe("Angle, audience, heading style, the closing, sections to leave out, a key takeaways box, posts this article must differ from.")
  }).default({ form: null, max_words: null, min_words: null, outline: [], cta: null, rules: [] }),
  intro_b: z2.object({
    first_sentence: exactText.describe("The first sentence of the article, when the brief gives it word for word."),
    max_words: z2.number().int().nullable().default(null),
    rules: rules.describe("How the introduction opens, what it names, its link rule.")
  }).default({ first_sentence: null, max_words: null, rules: [] }),
  editor_b: z2.object({
    checks: z2.array(editorCheckSchema).default([]).describe("What the editors check: required points, the outline without the FAQ, exact text that must appear, names, claims and figures that must not appear, sections that are not allowed. Each check names its step."),
    overrides: rules.describe("Template or style rules this brief overrides, so the editor does not flag them."),
    counts: z2.object({
      min_words: z2.number().int().nullable().default(null),
      max_words: z2.number().int().nullable().default(null),
      links: z2.number().int().nullable().default(null),
      entries: z2.number().int().nullable().default(null)
    }).default({ min_words: null, max_words: null, links: null, entries: null })
  }).default({ checks: [], overrides: [], counts: { min_words: null, max_words: null, links: null, entries: null } }),
  faq_b: z2.object({
    questions: z2.array(z2.object({ question: z2.string().describe("Word for word from the brief."), note: z2.string().nullable().default(null), lines })).default([]),
    count: z2.number().int().nullable().default(null),
    links: z2.array(z2.object({
      url: z2.string(),
      anchor: z2.string().nullable().default(null).describe("The anchor text the brief gives, word for word."),
      question: z2.string().nullable().default(null).describe("The FAQ question, word for word, whose answer carries the link."),
      lines
    })).default([]).describe("The links the brief puts in FAQ answers."),
    rules: rules.describe("Answer length, answer first, an answer that must carry no link, questions that must not be FAQs, the FAQ heading. Never where the FAQ sits: it is always last.")
  }).default({ questions: [], count: null, links: [], rules: [] }),
  title_b: z2.object({
    title: exactText,
    h1: exactText,
    meta_title: exactText,
    meta_description: exactText,
    slug: exactText,
    rules: rules.describe("Other title rules: keyword placement, keywords not to target, and the angle and audience the title and H1 state.")
  }).default({ title: null, h1: null, meta_title: null, meta_description: null, slug: null, rules: [] }),
  links_b: z2.object({
    links: z2.array(z2.object({
      url: z2.string(),
      anchor: z2.string().nullable().default(null).describe("The anchor text the brief gives, word for word."),
      section: z2.string().nullable().default(null).describe("The heading of the section the link goes in."),
      lines
    })).default([]).describe("The links the body must carry: internal links, outbound sources the brief gives with a URL, and the CTA URL."),
    max_links: z2.number().int().nullable().default(null).describe("The most links the body may carry."),
    faq_max_links: z2.number().int().nullable().default(null).describe("The most links the FAQ may carry."),
    no_sources_list: z2.boolean().default(false).describe("True when the brief bans a sources list."),
    rules: rules.describe("Outbound link rules: allowed and banned sites.")
  }).default({ links: [], max_links: null, faq_max_links: null, no_sources_list: false, rules: [] }),
  listicle_b: z2.object({
    allowed_competitors: z2.array(z2.string()).default([]).describe("The only options besides the client, exact names, in order."),
    entry_count: z2.number().int().nullable().default(null),
    criteria: z2.array(z2.string()).default([]).describe("The criteria or table columns the brief names, word for word and in order."),
    rules: rules.describe("Top pick, labels, table columns and cell rules, what to say about each competitor, the bottom line."),
    layout: listicleLayoutSchema.default(emptyLayout)
  }).default(() => ({ allowed_competitors: [], entry_count: null, criteria: [], rules: [], layout: emptyLayout() })),
  image_b: z2.object({ rules }).default({ rules: [] }),
  keep_verbatim: z2.array(z2.object({ text: z2.string(), lines })).default([]),
  must_not_mention: z2.array(z2.object({ name: z2.string(), scope: z2.string().nullable().default(null), lines })).default([]),
  banned_words: z2.array(z2.object({ word: z2.string(), substitute: z2.string().nullable().default(null), scope: z2.string().nullable().default(null), lines })).default([]),
  human_notes: z2.array(z2.object({ note: z2.string(), lines })).default([])
}).meta({ title: "ClientBriefResponse" });
var BRIEFS_RULE = "When the message has a <briefs> block, the client wrote it for this step. Follow every item in it. " + "It has priority over the research data, the template, the rules in this system prompt and the other rules in the message. " + "If an item in <briefs> conflicts with another rule, follow <briefs>. " + "Use the facts that <briefs> gives, exactly as stated, and do not add to them. " + "A figure or claim that <briefs> forbids is not a fact: do not use it. " + "Do not write text that <briefs> forbids. " + "When <briefs> sets the person of the article, it replaces every rule about the person in this system prompt and in the template. " + 'A third-person article never says "you" or "your" and never tells the reader to do something: it writes about the reader ("family caregivers", "the homeowner"), and a callout the template asks to be a command becomes a plain statement. ' + "When there is no <briefs> block, this rule does not apply.";
var POST_FOLDERS = new Set(["blog", "blogs", "guides", "guide", "learn", "posts", "post", "articles", "article", "resources", "news", "insights", "journal"]);

// src/features/content/content.dto.ts
var optionalText = z3.string().nullable().optional();
var CLEARABLE_FIELDS = ["intro", "body", "faqs", "feat_image"];
var articleParam = z3.object({ article_id: z3.coerce.number().int() });
var batchParam = z3.object({ batch_id: z3.coerce.number().int() });
var articlesQuery = z3.object({
  page: z3.coerce.number().int().min(1).default(1),
  limit: z3.coerce.number().int().min(1).max(100).default(10),
  company_name: z3.string().optional(),
  status: z3.enum(ARTICLE_STATUSES).optional(),
  batch_id: z3.coerce.number().int().optional()
});
var listicleResearchQuery = z3.object({
  profile_id: z3.coerce.number().int(),
  keyword: z3.string(),
  title: z3.string().optional(),
  location: z3.string().optional(),
  item_count: z3.coerce.number().int().optional()
});
var updateArticleDto = z3.object({
  title: optionalText,
  slug: optionalText,
  intro: optionalText,
  body: optionalText,
  faqs: optionalText,
  feat_image: optionalText
}).superRefine((dto, context) => valueErrors(() => [
  [dto.title === null || blank(dto.title), "title must not be empty if provided"],
  [dto.slug === null || blank(dto.slug), "slug must not be empty if provided"],
  ...CLEARABLE_FIELDS.map((field) => [blank(dto[field]), `${field} must not be empty if provided`])
])(dto, context));
var optionalList = z3.array(z3.string()).nullable().default(null);
var articleJobItem = z3.object({
  company_profile_id: z3.number().int(),
  search_query: z3.string(),
  primary_keywords: z3.string(),
  secondary_keywords: z3.string().nullable().default(null),
  location_to_rank_for: z3.string().nullable().default(null),
  extra_guidelines: z3.string().nullable().default(null),
  image_guideline: z3.string().nullable().default(null),
  internal_links: optionalList,
  external_links: optionalList,
  competitor_links: optionalList,
  infographic_feat_image: z3.boolean().default(false),
  generate_video: z3.boolean().default(false),
  generate_interactive: z3.boolean().default(false),
  interactive_type: z3.enum(INTERACTIVE_TYPES).nullable().default(null),
  gbp_post: z3.boolean().default(false),
  dewatermark: z3.boolean().nullable().default(null),
  article_type: z3.enum(ARTICLE_TYPES).nullable().default(null),
  listicle_research: z3.string().nullable().default(null),
  item_count: z3.number().int().nullable().default(null),
  brand_facts: z3.string().nullable().default(null),
  allowed_competitors: optionalList,
  table_sources: z3.record(z3.string(), z3.string()).nullable().default(null)
});
var cleanList = (values) => values.filter((value) => value && value.trim()).map((value) => value.trim());
var isHttpUrl = (url) => /^https?:\/\//.test(url.toLowerCase());
var blankToNull = (value) => value !== null && !value.trim() ? null : value;
function cleanTableSources(sources) {
  const pairs = [];
  const seen = new Map;
  for (const [rawName, rawUrl] of Object.entries(sources)) {
    const name = (rawName ?? "").trim();
    const url = (rawUrl ?? "").trim();
    if (!name || !url)
      return `table_sources: '${name || url}' needs both an option name and a URL`;
    if (!isHttpUrl(url))
      return `table_sources: '${url}' is not an http(s) URL`;
    const key = name.toLowerCase();
    if (seen.has(key))
      return `table_sources: '${name}' and '${seen.get(key)}' name the same option`;
    seen.set(key, name);
    pairs.push([name, url]);
  }
  if (pairs.length > 10)
    return "table_sources: maximum 10 entries allowed";
  return pairs.length > 0 ? Object.fromEntries(pairs) : null;
}
function normaliseJobItem(item) {
  const out = { ...item, extra_guidelines: blankToNull(item.extra_guidelines), image_guideline: blankToNull(item.image_guideline) };
  if (out.internal_links !== null) {
    const cleaned = cleanList(out.internal_links);
    out.internal_links = cleaned.length > 0 ? cleaned : null;
  }
  if (out.external_links !== null) {
    const cleaned = cleanList(out.external_links);
    if (cleaned.length > 5)
      return "external_links: maximum 5 URLs allowed";
    const invalid = cleaned.find((url) => !isHttpUrl(url));
    if (invalid !== undefined)
      return `external_links: '${invalid}' is not an http(s) URL`;
    out.external_links = cleaned.length > 0 ? cleaned : null;
  }
  if (out.competitor_links !== null) {
    const cleaned = cleanList(out.competitor_links);
    if (cleaned.length > 3)
      return "competitor_links: maximum 3 URLs allowed";
    out.competitor_links = cleaned.length > 0 ? cleaned : null;
  }
  out.listicle_research = blankToNull(out.listicle_research);
  if (out.article_type === "listicle" && !out.listicle_research)
    return "listicle_research is required when article_type is 'listicle'";
  if (out.item_count !== null && !(out.item_count >= 3 && out.item_count <= 10))
    return "item_count must be between 3 and 10";
  out.brand_facts = blankToNull(out.brand_facts);
  if (out.allowed_competitors !== null) {
    const cleaned = cleanList(out.allowed_competitors);
    if (cleaned.length > 12)
      return "allowed_competitors: maximum 12 names allowed";
    out.allowed_competitors = cleaned.length > 0 ? cleaned : null;
  }
  if (out.table_sources !== null) {
    const sources = cleanTableSources(out.table_sources);
    if (typeof sources === "string")
      return sources;
    out.table_sources = sources;
  }
  return out;
}
var articleDto = articleJobItem.transform((item, context) => {
  const normalised = normaliseJobItem(item);
  if (typeof normalised !== "string")
    return normalised;
  context.addIssue({ code: "custom", message: `Value error, ${normalised}` });
  return z3.NEVER;
});
var batchWriteQuery = z3.object({
  batch_name: z3.string(),
  extra_guidelines: z3.string().optional(),
  image_guideline: z3.string().optional(),
  infographic_feat_image: queryBool.default(false),
  generate_video: queryBool.default(false),
  generate_interactive: queryBool.default(false),
  interactive_type: z3.enum(INTERACTIVE_TYPES).optional(),
  gbp_post: queryBool.default(false),
  dewatermark: queryBool.optional(),
  article_type: z3.enum(ARTICLE_TYPES).optional()
});
var batchFileForm = z3.object({ file: z3.file() });
var editFeatImageDto = z3.object({ image_url: z3.string(), instruction: z3.string() }).superRefine((dto, context) => valueErrors(() => [
  [!dto.image_url.trim(), "image_url must not be empty"],
  [!dto.instruction.trim(), "instruction must not be empty"]
])(dto, context));
var commitFeatImageDto = z3.object({ image_url: z3.string() }).superRefine((dto, context) => valueErrors(() => [[!dto.image_url.trim(), "image_url must not be empty"]])(dto, context));
var editJobParam = z3.object({ article_id: z3.coerce.number().int(), job_id: z3.string() });
var exportToDocsQuery = z3.object({ replace: queryBool.default(false) });
var auditPage = {
  page: z3.coerce.number().int().min(1).default(1),
  limit: z3.coerce.number().int().min(1).max(200).default(50)
};
var auditQuery = z3.object(auditPage);
var qaAuditQuery = z3.object({
  page: auditPage.page,
  limit: z3.coerce.number().int().min(1).max(200).optional(),
  company_name: z3.string().optional(),
  images: queryBool.default(true),
  model_checks: queryBool.default(false)
});
var articleQaQuery = z3.object({ model_checks: queryBool.default(false), store: queryBool.default(true) });
var cleanProvenanceQuery = z3.object({ rewrite: queryBool.default(false) });
var stripEmbedsBody = z3.array(z3.number().int()).nullable();

// src/features/gbp-post/gbp-post.dto.ts
import { z as z4 } from "zod";
var optionalText2 = z4.string().nullable().default(null);
var gbpPostJobItem = z4.object({
  company_profile_id: z4.number().int(),
  topic: optionalText2,
  article_id: z4.number().int().nullable().default(null),
  location: optionalText2,
  facts: optionalText2,
  guidelines: optionalText2,
  image_mode: z4.enum(GBP_IMAGE_MODES).nullable().default(null),
  image_url: optionalText2,
  image_guideline: optionalText2,
  regenerate: z4.boolean().default(false)
});
var TEXT_FIELDS = ["topic", "location", "facts", "guidelines", "image_url", "image_guideline"];
var isHttpUrl2 = (url) => /^https?:\/\//.test(url.toLowerCase());
function normaliseGbpJob(item) {
  const out = { ...item };
  for (const field of TEXT_FIELDS) {
    const value = out[field];
    if (value !== null)
      out[field] = value.trim() || null;
  }
  if (!out.topic && out.article_id === null)
    return "a post needs either a topic or an article_id to repurpose";
  const mode = out.image_mode ?? (out.image_url ? "supplied" : out.article_id !== null ? "article" : "generate");
  if (mode === "supplied" && !out.image_url)
    return "image_mode 'supplied' needs an image_url";
  if (mode === "article" && out.article_id === null)
    return "image_mode 'article' needs an article_id to take the image from";
  if (out.image_url && !isHttpUrl2(out.image_url))
    return `image_url: '${out.image_url}' is not an http(s) URL`;
  if (out.image_guideline && mode !== "generate")
    return "image_guideline only applies when image_mode is 'generate'";
  return { ...out, image_mode: mode };
}
var gbpPostDto = gbpPostJobItem.transform((item, context) => {
  const normalised = normaliseGbpJob(item);
  if (typeof normalised !== "string")
    return normalised;
  context.addIssue({ code: "custom", message: `Value error, ${normalised}` });
  return z4.NEVER;
});
var updateGbpPostDto = z4.object({
  content: z4.string().nullable().optional(),
  image_url: z4.string().nullable().optional(),
  topic: z4.string().nullable().optional(),
  status: z4.enum(GBP_POST_STATUSES).nullable().optional()
}).transform((dto, context) => {
  if (dto.content != null && !dto.content.trim())
    context.addIssue({ code: "custom", message: "Value error, content must not be empty if provided" });
  else if (dto.topic != null && !dto.topic.trim())
    context.addIssue({ code: "custom", message: "Value error, topic must not be empty if provided" });
  else if (dto.image_url != null && dto.image_url.trim() && !isHttpUrl2(dto.image_url.trim())) {
    context.addIssue({ code: "custom", message: `Value error, image_url: '${dto.image_url.trim()}' is not an http(s) URL` });
  } else {
    const out = {};
    if (dto.content != null)
      out.content = dto.content;
    if (dto.status != null)
      out.status = dto.status;
    if (dto.topic !== undefined)
      out.topic = dto.topic;
    if (dto.image_url !== undefined)
      out.image_url = dto.image_url?.trim() || null;
    return out;
  }
  return z4.NEVER;
});
var gbpPostParam = z4.object({ post_id: z4.coerce.number().int() });
var gbpPostsQuery = z4.object({
  page: z4.coerce.number().int().min(1).default(1),
  limit: z4.coerce.number().int().min(1).max(100).default(10),
  company_name: z4.string().optional(),
  status: z4.enum(GBP_POST_STATUSES).optional(),
  source: z4.enum(GBP_POST_SOURCES).optional()
});
var legacyGbpPostsQuery = gbpPostsQuery.pick({ page: true, limit: true, status: true });
var batchGbpQuery = z4.object({
  location: z4.string().optional(),
  facts: z4.string().optional(),
  guidelines: z4.string().optional(),
  image_mode: z4.enum(GBP_IMAGE_MODES).optional(),
  image_guideline: z4.string().optional()
});
var imageOptionsQuery = z4.object({ company_profile_id: z4.coerce.number().int() });

// src/features/mcp/mcp.wire.ts
var STATUS_ALIASES = { pending: "pending", success: "success", sucess: "success", failed: "failed" };
var BATCH_WIDE_ONLY_FIELDS = ["extra_guidelines", "image_guideline"];
function withoutDefaults(shape) {
  return Object.fromEntries(Object.entries(shape).map(([key, field]) => [key, field instanceof z5.ZodDefault ? field.unwrap().optional() : field]));
}
var batchArticleJob = z5.object(withoutDefaults(articleJobItem.shape));
var batchGbpJob = z5.object(withoutDefaults(gbpPostJobItem.shape));
function wireStatus(status) {
  if (status == null)
    return;
  const mapped = STATUS_ALIASES[status.toLowerCase()];
  if (!mapped)
    throw new Error(`invalid status '${status}', valid values: ${ARTICLE_STATUSES.join(", ")}`);
  return mapped;
}
function wireGbpStatus(status) {
  if (status == null)
    return;
  const value = status.toLowerCase() === "success" ? "done" : status.toLowerCase();
  if (!GBP_POST_STATUSES.includes(value))
    throw new Error(`invalid status '${status}', valid values: ${GBP_POST_STATUSES.join(", ")}`);
  return value;
}
function wireGbpSource(source) {
  if (source == null)
    return;
  const value = source.toLowerCase();
  if (!GBP_POST_SOURCES.includes(value))
    throw new Error(`invalid source '${source}', valid values: ${GBP_POST_SOURCES.join(", ")}`);
  return value;
}
function cell(value) {
  if (value == null)
    return "";
  if (Array.isArray(value))
    return value.join("|");
  if (typeof value === "boolean")
    return value ? "true" : "false";
  if (typeof value === "object")
    return Object.entries(value).map(([name, url]) => `${name}=${url}`).join("|");
  return String(value);
}
function quote(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
function toCsv(jobs, required, optional) {
  const columns = [...required, ...optional.filter((field) => jobs.some((job) => job[field] != null))];
  const lines2 = [columns, ...jobs.map((job) => columns.map((column) => cell(job[column])))];
  return lines2.map((line) => line.map(quote).join(",") + `
`).join("");
}
var ARTICLE_REQUIRED = ["company_profile_id", "search_query", "primary_keywords"];
var GBP_REQUIRED = ["company_profile_id"];
function articleJobsToCsv(jobs, guidelineHint) {
  jobs.forEach((job, index) => {
    if (BATCH_WIDE_ONLY_FIELDS.some((field) => job[field]))
      throw new Error(`job ${index}: per job guidelines are not supported by the API, use ${guidelineHint}`);
  });
  const optional = Object.keys(articleJobItem.shape).filter((field) => !ARTICLE_REQUIRED.includes(field) && !BATCH_WIDE_ONLY_FIELDS.includes(field));
  return new File([toCsv(jobs, ARTICLE_REQUIRED, optional)], "jobs.csv", { type: "text/csv" });
}
function gbpJobsToCsv(jobs) {
  const optional = Object.keys(gbpPostJobItem.shape).filter((field) => !GBP_REQUIRED.includes(field));
  return new File([toCsv(jobs, GBP_REQUIRED, optional)], "posts.csv", { type: "text/csv" });
}
// src/utils/csv.ts
var EOL = null;
function parseCsv(text) {
  const records = [];
  let fields = [];
  let field = "";
  let state = "start_record";
  const saveField = () => {
    fields.push(field);
    field = "";
  };
  const endRecord = () => {
    records.push(fields);
    fields = [];
    state = "start_record";
  };
  const endOfLine = (character) => {
    saveField();
    state = character === EOL ? "start_record" : "eat_crnl";
  };
  const process = (character) => {
    switch (state) {
      case "eat_crnl":
        if (character === `
` || character === "\r")
          return;
        if (character === EOL) {
          state = "start_record";
          return;
        }
        endRecord();
        process(character);
        return;
      case "start_record":
        if (character === EOL)
          return;
        if (character === `
` || character === "\r") {
          state = "eat_crnl";
          return;
        }
        state = "start_field";
        process(character);
        return;
      case "start_field":
        if (character === `
` || character === "\r" || character === EOL)
          endOfLine(character);
        else if (character === '"')
          state = "in_quoted_field";
        else if (character === ",")
          saveField();
        else {
          field += character;
          state = "in_field";
        }
        return;
      case "in_field":
        if (character === `
` || character === "\r" || character === EOL)
          endOfLine(character);
        else if (character === ",") {
          saveField();
          state = "start_field";
        } else
          field += character;
        return;
      case "in_quoted_field":
        if (character === EOL)
          return;
        if (character === '"')
          state = "quote_in_quoted_field";
        else
          field += character;
        return;
      case "quote_in_quoted_field":
        if (character === '"') {
          field += character;
          state = "in_quoted_field";
        } else if (character === ",") {
          saveField();
          state = "start_field";
        } else if (character === `
` || character === "\r" || character === EOL)
          endOfLine(character);
        else {
          field += character;
          state = "in_field";
        }
        return;
    }
  };
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    for (const character of line)
      process(character);
    process(EOL);
    if (state === "start_record")
      endRecord();
  }
  if (field || state === "in_quoted_field") {
    saveField();
    endRecord();
  }
  return records;
}
function readCsvTable(text) {
  const [header, ...records] = parseCsv(text);
  if (header === undefined)
    return { fieldnames: null, rows: [] };
  const rows = records.filter((record) => record.length > 0).map((record) => {
    const row = new Map;
    header.forEach((name, index) => row.set(name, record[index] ?? ""));
    return row;
  });
  return { fieldnames: header, rows };
}
export {
  wireStatus,
  wireLandingStatus,
  wireGbpStatus,
  wireGbpSource,
  wireDeliverable,
  readCsvTable,
  gbpJobsToCsv,
  batchGbpJob,
  batchArticleJob,
  articleJobsToCsv,
  USER_ROLES,
  REVISION_VERDICTS,
  REVISION_TARGETS,
  REVISION_STATUSES,
  REVISION_PARTS,
  INTERACTIVE_TYPES,
  ICP_SECTIONS
};
