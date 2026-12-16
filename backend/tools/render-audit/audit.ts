/**
 * M2 — measure our markdown pipeline against the real Discourse corpus.
 *
 *   node --experimental-strip-types tools/render-audit/audit.ts \
 *        --corpus /path/corpus.jsonl --out /path/outdir [--limit N]
 *
 * The corpus is one JSON object per line: {id, raw, cooked}, extracted
 * read-only from the live database. Nothing here touches a database.
 *
 * Mentions are supplied to our renderer from the mention links Discourse
 * already resolved in `cooked`. That is not cheating: in the new model the
 * resolved set comes from a `post_mentions` write-time lookup, so the audit
 * must isolate *rendering* differences from *resolution* differences. Posts
 * where the two disagree are counted separately.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { renderMarkdown, extractMentions } from "../../src/lib/markdown.ts";
import { deliveredHtml } from "./delivered.ts";
import { equalAt, stream, type Level } from "./html.ts";
import { diffTokens } from "./diff.ts";
import { classify, CAUSES, type Cause } from "./causes.ts";

interface Row {
  id: number;
  raw: string;
  cooked: string;
}

const args = process.argv.slice(2);
const arg = (name: string, fallback?: string): string => {
  const i = args.indexOf(`--${name}`);
  const value = i === -1 ? fallback : args[i + 1];
  if (value === undefined) throw new Error(`missing --${name}`);
  return value;
};

const corpusPath = arg("corpus");
const outDir = arg("out");
/**
 * Optional corpus partition: a file of comma/newline-separated post ids to
 * restrict to (or, with `--invert`, to exclude).
 *
 * This exists because the corpus is not one population. 50,109 of the 55,049
 * posts are the first post of their topic and the site has 47,515 groups —
 * i.e. the bulk of the corpus is imported group descriptions, text
 * that no Theta composer ever produced and that no Theta composer will ever
 * produce again. The 4,940 replies are the closest thing to native output. A
 * single blended parity number hides the difference, so the audit can be run
 * over either half.
 */
const idsFile = args.includes("--ids") ? arg("ids") : null;
const invert = args.includes("--invert");
const idFilter = idsFile
  ? new Set(
      readFileSync(idsFile, "utf8")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number),
    )
  : null;
const limit = Number(arg("limit", "0")) || Infinity;
const sampleCap = Number(arg("samples", "12"));

mkdirSync(outDir, { recursive: true });

/** `<a class="mention" href="/u/name">@name</a>` — what Discourse resolved. */
const MENTION_LINK = /<a\b[^>]*class="[^"]*\bmention\b[^"]*"[^>]*href="\/u\/([^"]+)"/gi;

function resolvedMentions(cooked: string): Array<{ id: number; username: string }> {
  const names = new Set<string>();
  MENTION_LINK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_LINK.exec(cooked)) !== null) names.add(decodeURIComponent(m[1] as string));
  // The id is only used to fill `data-user-id`; the audit never asserts on it.
  return [...names].map((username, i) => ({ id: i + 1, username }));
}

const LEVELS: Level[] = [0, 1, 2, 3];

const matched = { cooked: [0, 0, 0, 0], delivered: [0, 0, 0, 0] };
const causeAffected = new Map<Cause, number>();
const causeOnly = new Map<Cause, number>();
const causeHunks = new Map<Cause, number>();
const otherDetails = new Map<string, number>();
const samples = new Map<Cause, Array<Record<string, unknown>>>();

let total = 0;
let mentionResolutionGap = 0;
let renderErrors = 0;
let typographyOnly = 0;
let benignOnly = 0;

/**
 * Links are tracked separately from the token diff because "did we turn the
 * same things into links" is a yes/no product question — a link Discourse left
 * as text and we made clickable is a behaviour change, not a markup wobble.
 */
const links = { weAdded: 0, weMissed: 0, postsWeAdded: 0, postsWeMissed: 0 };
const addedSchemes = new Map<string, number>();
const missedSchemes = new Map<string, number>();

const HREF = /<a\b[^>]*href="([^"]*)"/gi;
function hrefs(html: string): Set<string> {
  const out = new Set<string>();
  HREF.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HREF.exec(html)) !== null) {
    const href = m[1] as string;
    // In-page fragments are Discourse's heading permalinks, not links anyone
    // followed. L3 drops the element; drop it from the link census too.
    if (!href.startsWith("#")) out.add(href);
  }
  return out;
}

const record = (map: Map<string, number>, key: string) =>
  map.set(key, (map.get(key) ?? 0) + 1);

const lines = readFileSync(corpusPath, "utf8").split("\n");

for (const line of lines) {
  if (!line) continue;
  if (total >= limit) break;
  const row = JSON.parse(line) as Row;
  if (idFilter && idFilter.has(row.id) === invert) continue;
  total++;

  const mentions = resolvedMentions(row.cooked);
  let ours: string;
  try {
    ours = renderMarkdown(row.raw, { mentions });
  } catch (error) {
    renderErrors++;
    continue;
  }

  // Did our parser find the same @names Discourse's did? A gap here is a
  // resolution problem, not a rendering one, and is reported on its own.
  if (mentions.length > 0) {
    const found = new Set(extractMentions(row.raw));
    if (mentions.some((m) => !found.has(m.username.toLowerCase()))) mentionResolutionGap++;
  }

  const oursDelivered = deliveredHtml(ours);
  const theirsDelivered = deliveredHtml(row.cooked);

  const theirHrefs = hrefs(theirsDelivered);
  const ourHrefs = hrefs(oursDelivered);
  const added = [...ourHrefs].filter((h) => !theirHrefs.has(h));
  const missed = [...theirHrefs].filter((h) => !ourHrefs.has(h));
  links.weAdded += added.length;
  links.weMissed += missed.length;
  if (added.length) links.postsWeAdded++;
  if (missed.length) links.postsWeMissed++;
  const scheme = (href: string) => href.match(/^([a-z]+:|\/)/i)?.[1]?.toLowerCase() ?? "other";
  for (const href of added) record(addedSchemes, scheme(href));
  for (const href of missed) record(missedSchemes, scheme(href));

  for (const level of LEVELS) {
    if (equalAt(ours, row.cooked, level)) matched.cooked[level]++;
    if (equalAt(oursDelivered, theirsDelivered, level)) matched.delivered[level]++;
  }

  // Residual analysis runs at the strictest useful comparison: L3 over the
  // delivered HTML. Anything still different there is something the product
  // can actually see.
  if (equalAt(oursDelivered, theirsDelivered, 3)) continue;

  const hunks = diffTokens(stream(theirsDelivered, 3), stream(oursDelivered, 3));
  const causes = new Set<Cause>();
  let allTypography = true;
  let allBenign = true;
  for (const hunk of hunks) {
    const tag = classify(hunk);
    causes.add(tag.cause);
    record(causeHunks as Map<string, number>, tag.cause);
    if (tag.detail) record(otherDetails, tag.detail.split(":")[0] as string);
    const typography = tag.detail?.startsWith("typography") ?? false;
    if (!typography) allTypography = false;
    // `link-attrs` is a hunk of anchors with identical hrefs and classes that
    // differ only in `rel`/`target`. Discourse's own values for those are
    // inconsistent across the corpus (7,185 external anchors carry no `rel`,
    // 3,275 carry `noopener`, 1 carries the live setting's value), so they
    // record a bake date rather than anything about the link.
    if (!typography && tag.cause !== "link-attrs") allBenign = false;
  }
  // Smart quotes and ellipses are invisible to the API contract and to every
  // frontend call site. A post that differs ONLY in those is, for the purpose
  // of "can this pipeline replace the cooker", a match.
  if (allTypography) typographyOnly++;
  if (allBenign) benignOnly++;
  for (const cause of causes) record(causeAffected as Map<string, number>, cause);
  if (causes.size === 1) record(causeOnly as Map<string, number>, [...causes][0] as Cause);

  for (const cause of causes) {
    const bucket = samples.get(cause) ?? [];
    if (bucket.length < sampleCap) {
      bucket.push({
        id: row.id,
        raw: row.raw.slice(0, 400),
        theirs: theirsDelivered.slice(0, 600),
        ours: oursDelivered.slice(0, 600),
        hunks: hunks.slice(0, 4),
      });
      samples.set(cause, bucket);
    }
  }
}

const pct = (n: number) => `${((n / total) * 100).toFixed(2)}%`;

const summary = {
  total,
  renderErrors,
  mentionResolutionGap,
  links: {
    ...links,
    addedSchemes: [...addedSchemes.entries()].sort((a, b) => b[1] - a[1]),
    missedSchemes: [...missedSchemes.entries()].sort((a, b) => b[1] - a[1]),
  },
  parity: {
    vsCooked: Object.fromEntries(LEVELS.map((l) => [`L${l}`, { n: matched.cooked[l], pct: pct(matched.cooked[l] as number) }])),
    vsDelivered: Object.fromEntries(LEVELS.map((l) => [`L${l}`, { n: matched.delivered[l], pct: pct(matched.delivered[l] as number) }])),
    /** L3 delivered, counting typography-only differences as matches. */
    vsDeliveredIgnoringTypography: {
      n: (matched.delivered[3] as number) + typographyOnly,
      pct: pct((matched.delivered[3] as number) + typographyOnly),
    },
    /**
     * L3 delivered, additionally counting posts whose ONLY other difference is
     * anchor `rel`/`target` decoration. Reported separately from L3 itself so
     * the fold is visible rather than baked into a level.
     */
    vsDeliveredIgnoringTypographyAndAnchorDecoration: {
      n: (matched.delivered[3] as number) + benignOnly,
      pct: pct((matched.delivered[3] as number) + benignOnly),
    },
  },
  typographyOnlyPosts: typographyOnly,
  benignOnlyPosts: benignOnly,
  causes: CAUSES.map((cause) => ({
    cause,
    postsAffected: causeAffected.get(cause) ?? 0,
    postsSoleCause: causeOnly.get(cause) ?? 0,
    hunks: causeHunks.get(cause) ?? 0,
    pctOfCorpus: pct(causeAffected.get(cause) ?? 0),
  })).sort((a, b) => b.postsAffected - a.postsAffected),
  otherDetails: [...otherDetails.entries()].sort((a, b) => b[1] - a[1]),
};

writeFileSync(`${outDir}/summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
writeFileSync(
  `${outDir}/samples.json`,
  `${JSON.stringify(Object.fromEntries(samples), null, 2)}\n`,
);

console.log(JSON.stringify(summary, null, 2));
