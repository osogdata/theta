# render-audit

Measures `src/lib/markdown.ts` against Discourse's cooker over the **whole**
live corpus — 55,049 posts, no sampling — and attributes every remaining
difference to a named cause.

This is the harness behind milestone M2 ("how much of Discourse's cooking
pipeline do we actually depend on?"). It is not a one-off: it re-runs in ~18
seconds against any fresh extract, and it has already caught a bug in our own
sanitizer (`<ol start>` was being stripped, silently renumbering four live
posts' lists from 1).

## Run it

```sh
# 1. the corpus: a JSONL dump of every post (raw + cooked) from the old
#    Discourse. That Discourse is gone (2026-08 cutover) and so is its Ruby
#    extractor; an existing /tmp/corpus.jsonl is the only input.
# 2. audit
node --experimental-strip-types tools/render-audit/audit.ts \
  --corpus /tmp/corpus.jsonl --out /tmp/audit-out

# only the native replies (see "two populations" below)
node --experimental-strip-types tools/render-audit/audit.ts \
  --corpus /tmp/corpus.jsonl --out /tmp/audit-replies --ids /tmp/reply-ids.txt

# what does one deliberate divergence cost?
THETA_AUDIT_NO_DK=1 node --experimental-strip-types tools/render-audit/audit.ts \
  --corpus /tmp/corpus.jsonl --out /tmp/audit-nodk
node --experimental-strip-types tools/render-audit/tld-probe.ts /tmp/corpus.jsonl

# what does the cooker emit at all?
node --experimental-strip-types tools/render-audit/construct-census.ts /tmp/corpus.jsonl
```

The corpus is ~63MB and is **not** committed.

## The files

| file | what it is |
|---|---|
| `audit.ts` | the run: renders every post, compares at four levels, tags causes |
| `html.ts` | tolerant tokeniser + the four normalisation levels (L0–L3) |
| `diff.ts` | token-stream diff (trimmed LCS) producing two-sided hunks |
| `causes.ts` | cause classifier over a FIXED vocabulary |
| `delivered.ts` | the HTML the frontend actually receives (see below) |
| `tld-probe.ts` | isolates the one deliberate linkify divergence |
| `construct-census.ts` | every element+class the cooker emits, cooked vs delivered |

## Two things worth knowing before reading the numbers

**`posts.cooked` is not the contract.** Two lossy passes sit between the cooker
and the pixels: the feed serializer deletes upload images, polls and empty
paragraphs, and the frontend's `processCooked` deletes onebox cards, rewrites
onebox link text and strips images/audio/files into separate props. A
difference either pass erases is not one the product can see. `delivered.ts`
reimplements pass 1 (it is Ruby) and **imports pass 2 from the real frontend
module** rather than copying it, so the measurement cannot drift from the code
it claims to measure. That import is also why `tools/` is not in the backend's
`tsconfig.json` include list — the frontend compiles under its own, looser
config. The tools run under `node --experimental-strip-types`.

**The corpus is two populations.** 50,109 of the 55,049 posts are the first
post of their topic and the site has 47,515 groups: the bulk of the corpus is
imported group descriptions, text no Theta composer produced and none
will produce again. The 4,940 replies are the closest thing to native output.
`--ids` / `--invert` partition them, and the difference is large — 89.4% parity
on replies against 65.8% on imported descriptions. Quote the blended number
only with that caveat attached.

## The cause vocabulary is fixed on purpose

`mention, emoji, upload-image, lightbox, onebox, poll, quote, bbcode,
link-attrs, code-block, list-structure, paragraph, entity, other`.

The point of the audit is to decide which of Discourse's cooking we must
reproduce, and that decision is only usable if every residual difference lands
in one of a small number of buckets you can rule in or out. A grab-bag of
one-off labels would let the long tail hide. `other` carries a free-form
`detail` so the tail can be *reported* without widening the vocabulary — the
detail is diagnostic output, never a bucket anything is decided on.

## The rule this harness serves

Never write a workaround to reproduce old-backend behaviour whose purpose you
cannot explain. Differences this harness surfaces get closed only when the
reason is understood; when they do not, the divergence is recorded with its
evidence at the decision in `src/lib/markdown.ts` rather than matched with a
special case. That file contains no per-diff hacks, and the audit's job is to
keep it that way.
