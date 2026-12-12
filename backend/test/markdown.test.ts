import { describe, expect, it } from "vitest";
import {
  extractMentionRefs,
  extractMentions,
  extractMentionUserIds,
  htmlMentionsEveryone,
  renderMarkdown,
} from "../src/lib/markdown.ts";
import { config } from "../src/config.ts";
import { renderOption } from "../src/modules/reactions/polls.ts";
import {
  applyMentionLabels,
  mentionIdsInText,
} from "../src/modules/content/mention-text.ts";

describe("markdown rendering", () => {
  it("renders the constructs the composer produces", () => {
    const html = renderMarkdown(
      [
        "**fed** og *kursiv*",
        "",
        "- et",
        "- to",
        "",
        "> citat",
        "",
        "`kode` og [link](https://theta.dk)",
      ].join("\n"),
    );

    expect(html).toContain("<strong>fed</strong>");
    expect(html).toContain("<em>kursiv</em>");
    expect(html).toContain("<li>et</li>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<code>kode</code>");
    expect(html).toContain('href="https://theta.dk"');
  });

  it("treats a single newline as a line break", () => {
    // The composer's users type as if it does; without `breaks` every
    // soft-wrapped post reflows into one paragraph.
    expect(renderMarkdown("linje et\nlinje to")).toContain("<br");
  });

  it("escapes raw HTML instead of parsing it", () => {
    const html = renderMarkdown('<script>alert(1)</script><img src=x onerror=alert(1)>');
    // markdown-it runs with `html: false`, so the angle brackets are ENTITIES
    // and there is no element for the sanitizer to have to strip. Assert the
    // absence of a tag, not the absence of the characters.
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("never emits a javascript: or data: URL", () => {
    const html = renderMarkdown(
      "[klik](javascript:alert(1)) og ![x](data:image/svg+xml,<svg/>)",
    );
    // markdown-it's own link validator refuses both schemes, so neither
    // becomes a link at all — the source stays literal text. What matters is
    // that no ATTRIBUTE carries the scheme.
    expect(html).not.toMatch(/(?:href|src)="javascript:/);
    expect(html).not.toMatch(/(?:href|src)="data:/);
    expect(html).not.toContain("<a ");
  });

  it("strips an attribute the allowlist does not name", () => {
    // The sanitizer is the second line of defence. Prove it independently of
    // markdown-it's escaping by feeding it a construct markdown DOES produce.
    const html = renderMarkdown("[x](https://theta.dk)");
    expect(html).toContain('href="https://theta.dk"');
    expect(html).not.toMatch(/on\w+=/);
  });

  it("marks outbound links and leaves internal ones alone", () => {
    expect(renderMarkdown("[ud](https://example.com)")).toContain('rel="nofollow ugc noopener"');
    expect(renderMarkdown("[ind](/grupper/min-gruppe)")).not.toContain("nofollow");
    // A mailto has no tab to hand an opener to and no PageRank to withhold.
    expect(renderMarkdown("[mail](mailto:a@theta.dk)")).not.toContain("nofollow");
    expect(renderMarkdown("[mail](mailto:a@theta.dk)")).not.toContain("target=");
  });

  it("keeps the number an author started an ordered list on", () => {
    // `<ol start>` is content: without it a list written "15. …" renumbers
    // itself from 1. Four posts in the live corpus were doing exactly that.
    const html = renderMarkdown("15. Februar\n16. Marts");
    expect(html).toContain('<ol start="15"');
  });

  it("auto-links Danish domains and addresses", () => {
    // Discourse shipped the stock `markdown_linkify_tlds` list, which has no
    // `dk`; on a Danish-only platform that left 4,599 bare .dk links and
    // addresses across 3,349 live posts as dead text. See LINKIFY_TLDS.
    expect(renderMarkdown("skriv til kontakt@theta.dk")).toContain('href="mailto:kontakt@theta.dk"');
    expect(renderMarkdown("se dofbasen.dk for mere")).toContain("dofbasen.dk</a>");
  });

  it("does not linkify a word that merely has a dot in it", () => {
    // The whole reason linkify needs a TLD allowlist at all.
    expect(renderMarkdown("filen hedder rapport.pdf")).not.toContain("<a ");
    expect(renderMarkdown("kl. 10 osv. og sådan")).not.toContain("<a ");
  });

  it("curls quotes but does not rewrite the author's punctuation", () => {
    // smartquotes ON: the whole existing corpus was cooked with it.
    expect(renderMarkdown('han sagde "hej"')).toContain("“hej”");
    // replacements OFF: it turns pasted ASCII tables into `±---+` and a
    // "-- Navn" sign-off into an en-dash. See the note on md.disable.
    expect(renderMarkdown("+---+---+")).toContain("+---+---+");
    expect(renderMarkdown("-- Carsten")).toContain("-- Carsten");
    expect(renderMarkdown("vent...")).toContain("vent...");
  });

  it("does not render an attachment reference into the body", () => {
    // Attachments are `post_attachments` rows. A body that still carries the
    // Discourse-era markdown must not leave a link with a stripped href.
    const html = renderMarkdown("se her\n![foto.jpg|800x600](upload://abc123.jpeg)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
    expect(html).toContain("se her");
  });
});

describe("pictures only from Theta's own media, at write time (OSO-2213)", () => {
  const own = config().frontendUrl;

  it("keeps a picture on Theta's own media paths, relative or absolute", () => {
    expect(renderMarkdown("![kort](/uploads/kort.png)")).toContain('<img src="/uploads/kort.png" alt="kort"');
    expect(renderMarkdown(`![kort](${own}/api/v1/media/9/full)`)).toContain(`<img src="${own}/api/v1/media/9/full"`);
  });

  it("turns any other picture into a link reading its alt text, or its address", () => {
    const html = renderMarkdown("se ![kortet](https://andet.example/k.png) og ![](https://andet.example/l.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="https://andet.example/k.png" rel="nofollow ugc noopener" target="_blank">kortet</a>');
    expect(html).toContain(">https://andet.example/l.png</a>");
    // Our own origin, but not a media path.
    expect(renderMarkdown("![x](/api/v1/me/verifications/1/start)")).toBe(
      '<p><a href="/api/v1/me/verifications/1/start">x</a></p>',
    );
  });

  it("a picture inside a link is its words, inside that link; a data: picture its words", () => {
    expect(renderMarkdown("[![kortet](https://andet.example/k.png)](https://theta.dk)")).toBe(
      '<p><a href="https://theta.dk" rel="nofollow ugc noopener" target="_blank">kortet</a></p>',
    );
    expect(renderMarkdown("![kortet](data:image/png;base64,AAAA)")).toBe("<p>kortet</p>");
  });

  it("a poll option keeps only the words: it is drawn inside a button", () => {
    expect(renderOption("Ja ![kortet](https://andet.example/k.png)")).toBe("Ja kortet");
  });

  it("keeps a custom emoji", () => {
    const html = renderMarkdown("god :sol:", { customEmoji: new Map([["sol", "/theta/media/9"]]) });
    expect(html).toContain('<img src="/theta/media/9" class="theta-emoji"');
  });
});

describe("custom emoji", () => {
  const emoji = new Map([["brosten", "https://theta.dk/uploads/brosten.png"]]);

  it("renders a group's own shortcode and leaves every other colon alone", () => {
    const html = renderMarkdown("god :brosten: — vi åbner 10:00-21:00 :ukendt:", {
      customEmoji: emoji,
    });
    expect(html).toContain('class="theta-emoji"');
    expect(html).toContain('alt=":brosten:"');
    // Opening hours are the reason this is an allowlist and not a pattern.
    expect(html).toContain("10:00-21:00");
    expect(html).toContain(":ukendt:");
  });

  it("does not expand a shortcode inside code", () => {
    // The old read-time regex over cooked HTML did, because it only skipped
    // tags, not code content.
    const html = renderMarkdown("```\n:brosten:\n```", { customEmoji: emoji });
    expect(html).not.toContain("theta-emoji");
    expect(html).toContain(":brosten:");
  });

  it("does nothing when the group has no custom emoji", () => {
    expect(renderMarkdown(":brosten:")).toContain(":brosten:");
  });
});

/**
 * THE HANDLE PARSER SURVIVES ITS RENDERER — ruling O-22
 *
 * Three tests stood here asserting that `@niels` LINKED: that the renderer
 * linkified a resolved handle, left an unresolved one as text, and skipped
 * code spans. That behaviour is deleted, not moved. `users.username` is
 * dropped (drizzle/0023), `contentRepo.lookupUsernames` and
 * `dmsRepo.findUsersByUsernames` are deleted with it, and `resolveMentions` is
 * id-only — so no caller can hand `renderMarkdown` a resolved handle, and the
 * renderer no longer reads one.
 *
 * WHAT THAT COSTS, stated rather than hidden: a `@niels` in a body the ETL has
 * not rewritten to `@[id]` renders as literal text and notifies nobody. That
 * is O-22's own answer to the same question about search — "a handle search
 * now matches NOTHING, which is the honest answer".
 *
 * `extractMentions` is NOT deleted, and the tests below are why it still has to
 * be exactly right. The ETL parsed `@handle` out of migrated Discourse bodies
 * to rewrite them into the id form, and a parser that mistook `mig@niels.dk` or
 * a fenced `@kode` for a mention would have rewritten the wrong substring of
 * somebody's post. The ETL is now deleted (the cutover ran), and the surviving
 * caller is `tools/render-audit/audit.ts`, which reconciles a body's rendered
 * mentions against the ones the parser finds — same precision requirement, same
 * near-misses. Nothing on a runtime path may call it either way.
 */
describe("the handle parser, which no runtime path may call", () => {
  it("extracts the handles a body really names, and none of the near-misses", () => {
    const raw = "hej @niels og @Anna, ikke `@kode` og ikke mig@niels.dk";
    expect(extractMentions(raw).sort()).toEqual(["anna", "niels"]);
  });

  it("does not swallow the sentence's punctuation", () => {
    expect(extractMentions("tak, @niels.")).toEqual(["niels"]);
  });

  it("does not find a handle inside a fenced block", () => {
    expect(extractMentions("```\n@niels\n```")).toEqual([]);
  });

  it("renders a handle as PROSE: there is nothing left to resolve it against", () => {
    // The mention set is keyed by id, so the handle cannot be resolved even by
    // a caller who wanted to — and an unlinked `@niels` is the whole point.
    const html = renderMarkdown("hej @niels", { mentions: [{ id: 7, name: "Niels" }] });
    expect(html).toContain("@niels");
    expect(html).not.toContain("data-user-id");
    expect(html).not.toContain("/profil/");
  });
});

/**
 * The id form — `@[42]` — which is the only form the composer can write.
 *
 * Rulings O-21/O-22 deleted `username` from the wire and from the system, so
 * people are ID-ADDRESSED: `MentionDropdown` hands the editor a user id and a
 * display name and never sees a handle, and `serializeEditorToRaw` therefore
 * writes `@[42]` (spec §1.2). The parser only knew `@` + `/[\w.-]/`, so
 * `extractMentions("Hej @[42]")` was `[]` and `renderMarkdown` left the
 * literal string `@[42]` in the body — no link, no `post_mentions` row, no
 * notification, in every migrated composer.
 *
 * WHY `@[42]` AND NOT ANOTHER SPELLING. It is what §1.2 specifies and what
 * ships in the editor today, and three properties make it the right choice to
 * keep rather than re-cut:
 *
 *  - it starts with `@`, so it hooks the SAME inline rule at the same position
 *    and inherits the "must start a word" guard that keeps `mail@[42]` out;
 *  - `[42]` is inert markdown. An UNRESOLVED id has no reference definition,
 *    so it degrades to the visible literal `@[42]` — never a broken link and
 *    never a link to somebody else;
 *  - it needs no new sanitizer surface: the same `<a class="mention"
 *    data-user-id>` the handle form already emits.
 *
 * AND IT IS NOW THE ONLY FORM THAT LINKS. O-22 dropped `users.username`, so
 * the handle half of the renderer had nothing left to resolve against and is
 * gone; see the parser describe above for what that costs and why the parser
 * itself stays.
 */
describe("mentions by id (`@[42]`)", () => {
  const anna = { id: 42, name: "Anna Nielsen" };

  it("is a mention: it links, and it names the person rather than the id", () => {
    const html = renderMarkdown("Hej @[42]!", { mentions: [anna] });
    expect(html).toContain('data-user-id="42"');
    expect(html).toContain('href="/profil/42"');
    // The reader sees a person, not `@[42]` and not an id.
    expect(html).toContain("@Anna Nielsen</a>");
    expect(html).not.toContain("@[42]");
  });

  it("is extracted as a user id, and never as a handle candidate", () => {
    expect(extractMentionUserIds("Hej @[42] og @[7]!")).toEqual([42, 7]);
    // The two lists stay in their own lanes: migrated accounts carried numeric
    // handles that collide with OTHER people's ids, so an id reaching the ETL
    // as a handle would rewrite a body to mention the wrong person.
    expect(extractMentions("Hej @[42]!")).toEqual([]);
  });

  it("carries both forms out of one parse", () => {
    const refs = extractMentionRefs("hej @niels og @[42]");
    expect(refs.usernames).toEqual(["niels"]);
    expect(refs.userIds).toEqual([42]);
  });

  it("stays literal when the caller did not resolve the id", () => {
    // Same rule as an unknown handle: no dead link and no notification.
    const html = renderMarkdown("Hej @[999]!", { mentions: [anna] });
    expect(html).not.toContain("data-user-id");
    expect(html).toContain("@[999]");
  });

  it("is invisible inside code, exactly as the handle form is", () => {
    expect(renderMarkdown("`@[42]`", { mentions: [anna] })).not.toContain("data-user-id");
    expect(renderMarkdown("```\n@[42]\n```", { mentions: [anna] })).not.toContain("data-user-id");
    expect(extractMentionUserIds("`@[42]`")).toEqual([]);
    expect(extractMentionUserIds("```\n@[42]\n```")).toEqual([]);
  });

  it("is not a mention when it does not start a word", () => {
    expect(extractMentionUserIds("mail@[42]")).toEqual([]);
    expect(renderMarkdown("mail@[42]", { mentions: [anna] })).not.toContain("data-user-id");
  });

  /**
   * THE THREE PARSERS AGREE ON THE BOUNDARY — OSO-680's real lesson.
   *
   * The word-start rule lives in three independently-editable places: the
   * render rule and the scan rule here, and `MENTION_IN_TEXT`'s lookbehind in
   * mention-text.ts. Until this test it lived only in comments, and a PR that
   * relaxed one of them was caught in review minting `post_mentions` rows —
   * and notifications — for pasted URLs (`ogtal.dk/sag@[42]` autolinks tear at
   * the token) and for `@@[42]`, the one prose spelling of a literal token.
   * The composer half of the fix is `editorDom.ts#serializeNode`, which
   * inserts the boundary space a flush chip is missing; the parsers stay
   * strict, and this pins that they stay strict TOGETHER.
   *
   * The one KNOWN divergence is code: `` `@[42]` `` is literal on the page
   * (the parser sees code) but resolvable in a flattened excerpt (the
   * backticks are gone by then) — documented at length in mention-text.ts and
   * asserted here as the exception, so a future edit cannot widen it quietly.
   */
  it("keeps render, scan and excerpt agreeing on where a mention starts", () => {
    const agreeing = ["Hej@[42]", "mail@[42]", "@@[42]", "hej @[42]", "@[7]@[42]"];
    for (const raw of agreeing) {
      const scanned = extractMentionUserIds(raw).includes(42);
      const rendered = renderMarkdown(raw, { mentions: [anna] }).includes('data-user-id="42"');
      const excerpted = mentionIdsInText([raw]).includes(42);
      expect(rendered, `render vs scan: ${raw}`).toBe(scanned);
      expect(excerpted, `excerpt vs scan: ${raw}`).toBe(scanned);
    }
    // The documented exception, pinned as such: code is invisible to the
    // excerpt regex, never the other way around.
    expect(extractMentionUserIds("`@[42]`")).toEqual([]);
    expect(renderMarkdown("`@[42]`", { mentions: [anna] })).not.toContain("data-user-id");
    expect(mentionIdsInText(["`@[42]`"])).toEqual([42]);
  });

  it("rejects anything that is not a plain positive id", () => {
    expect(extractMentionUserIds("@[] @[abc] @[-1] @[4 2] @[42")).toEqual([]);
    expect(extractMentionUserIds("@[0]")).toEqual([]);
    // Beyond Number.MAX_SAFE_INTEGER there is no id to resolve.
    expect(extractMentionUserIds("@[99999999999999999999]")).toEqual([]);
  });

  it("labels a nameless account the way the rest of the product does", () => {
    // It used to fall back to the handle. `displayName()` is the one label
    // rule (O-21), so a mention of a nameless account reads `@Bruger 42` here
    // and `Bruger 42` everywhere else — never a blank, never a handle.
    const html = renderMarkdown("@[42]", { mentions: [{ id: 42, name: null }] });
    expect(html).toContain("@Bruger 42</a>");
    expect(html).toContain('href="/profil/42"');
  });
});

/**
 * `@[alle]` — the group-wide mention (OSO-681).
 *
 * Same bracket family as the id form and the same honesty rule: it becomes a
 * chip ONLY when the caller authorized it (`mentionsEveryone`, which
 * `composePost` sets for a group admin/moderator via `canModerate` — the same
 * boolean the composer's dropdown gates the suggestion on), and stays the
 * literal `@[alle]` for everybody else. The chip is a SPAN, not an anchor:
 * there is no profile to link, and the hover card triggers on `a.mention`
 * only. The `data-mention-all` attribute is the write-time record the
 * notification fan-out reads back (`htmlMentionsEveryone`), because
 * `publishPost` can run minutes later from the transcode job.
 */
/**
 * A trimmed mention, `@[42|Anna]` (OSO-1127): the author dropped the surname
 * in the composer. It still links and notifies the person; it reads as the
 * label only while that label is the first word(s) of their name.
 */
describe("trimmed mentions (`@[42|Anna]`)", () => {
  const anna = { id: 42, name: "Anna Marie Nielsen" };

  it("links the person and reads as the label", () => {
    const html = renderMarkdown("Hej @[42|Anna]!", { mentions: [anna] });
    expect(html).toContain('data-user-id="42"');
    expect(html).toContain(">@Anna</a>!");
    expect(renderMarkdown("@[42|Anna Marie]", { mentions: [anna] })).toContain(">@Anna Marie</a>");
    expect(extractMentionUserIds("Hej @[42|Anna] og @[7]")).toEqual([42, 7]);
  });

  it("shows the full name for a label that is not a word-prefix of it", () => {
    for (const raw of ["@[42|Statsministeren]", "@[42|Ann]", "@[42|Nielsen]", "@[42|Anna Nielsen]"]) {
      expect(renderMarkdown(raw, { mentions: [anna] })).toContain(">@Anna Marie Nielsen</a>");
    }
  });

  it("is not a mention with an empty or overlong label, and not inside a pipe table", () => {
    expect(extractMentionUserIds("@[42|] @[42|a|b]")).toEqual([]);
    expect(extractMentionUserIds(`@[42|${"a".repeat(81)}]`)).toEqual([]);
    expect(extractMentionUserIds("| a | b |\n|---|---|\n| @[42|Anna] | x |")).toEqual([42]);
  });

  it("reads the same in a flattened excerpt", () => {
    const labels = new Map([[42, "Anna Marie Nielsen"]]);
    expect(mentionIdsInText(["hej @[42|Anna]"])).toEqual([42]);
    expect(applyMentionLabels("Hej @[42|Anna]@[42|Bo] @[alle]", labels)).toBe(
      "Hej @Anna@Anna Marie Nielsen @alle",
    );
    expect(applyMentionLabels("@[99|Anna]", labels)).toBe("@[99|Anna]");
  });
});

describe("the group-wide mention (`@[alle]`)", () => {
  it("becomes a mention-styled chip when the caller authorized it", () => {
    const html = renderMarkdown("Kære @[alle], husk mødet!", { mentionsEveryone: true });
    expect(html).toContain('class="mention mention-all"');
    expect(html).toContain("@alle</span>");
    expect(html).not.toContain("@[alle]");
    // The chip is not a person: no profile link, no hover-card trigger.
    expect(html).not.toContain("data-user-id");
    expect(html).not.toContain("/profil/");
    // The write-time record the fan-out reads back.
    expect(htmlMentionsEveryone(html)).toBe(true);
  });

  it("stays literal when the caller did not authorize it", () => {
    // A regular member's hand-typed token: no chip, no marker, no fan-out.
    const html = renderMarkdown("Kære @[alle], husk mødet!");
    expect(html).toContain("@[alle]");
    expect(html).not.toContain("mention-all");
    expect(htmlMentionsEveryone(html)).toBe(false);
  });

  it("is reported by the scan, from the same parse as the other forms", () => {
    const refs = extractMentionRefs("hej @[alle] og @[42] og @niels");
    expect(refs.mentionsEveryone).toBe(true);
    expect(refs.userIds).toEqual([42]);
    expect(refs.usernames).toEqual(["niels"]);
    expect(extractMentionRefs("ingen her").mentionsEveryone).toBe(false);
  });

  it("is invisible inside code, exactly as the other forms are", () => {
    expect(extractMentionRefs("`@[alle]`").mentionsEveryone).toBe(false);
    expect(extractMentionRefs("```\n@[alle]\n```").mentionsEveryone).toBe(false);
    expect(
      renderMarkdown("`@[alle]`", { mentionsEveryone: true }),
    ).not.toContain("mention-all");
  });

  it("takes the same word-start boundary as the id form", () => {
    // The composer inserts the missing space before a flush chip
    // (editorDom.ts, OSO-680), so the parsers stay strict — and agree.
    const html = renderMarkdown("Hej@[alle]!", { mentionsEveryone: true });
    expect(html).toContain("@[alle]");
    expect(html).not.toContain("mention-all");
    expect(extractMentionRefs("Hej@[alle]!").mentionsEveryone).toBe(false);
    // The excerpt regex agrees — mails must not say "@alle" where the page
    // shows the literal token.
    expect(applyMentionLabels("Hej@[alle]!", new Map())).toBe("Hej@[alle]!");
  });

  it("cannot be forged: the marker typed as text arrives escaped", () => {
    // The literal attribute string in a body is TEXT; its quotes render as
    // `&quot;`, so the substring the fan-out looks for never appears.
    const html = renderMarkdown('data-mention-all="true"');
    expect(htmlMentionsEveryone(html)).toBe(false);
  });
});

/**
 * The same mention, in plain text — OSO-445.
 *
 * `renderMarkdown` resolves `@[42]` for everything that reads `body_html`. A
 * notification does not: its excerpt is flattened from `body_raw`, so the id
 * survived into every email, push and bell row until this helper existed.
 */
describe("mentions in a flattened excerpt", () => {
  const labels = new Map([
    [42, "Anna Nielsen"],
    [7, "Bo"],
  ]);

  it("finds every id a batch of texts mentions, once", () => {
    expect(mentionIdsInText(["hej @[42]", null, "@[7] og @[42] igen", undefined])).toEqual([42, 7]);
  });

  it("names them, and keeps everything around them", () => {
    expect(applyMentionLabels("Enig, @[42] — og @[7]?", labels)).toBe(
      "Enig, @Anna Nielsen — og @Bo?",
    );
  });

  it("does not read an id that does not start a word", () => {
    expect(mentionIdsInText(["mail@[42]"])).toEqual([]);
    expect(applyMentionLabels("mail@[42]", labels)).toBe("mail@[42]");
  });

  it("reads two adjacent mentions as two", () => {
    expect(mentionIdsInText(["@[42] @[7]"])).toEqual([42, 7]);
    expect(applyMentionLabels("@[42] @[7]", labels)).toBe("@Anna Nielsen @Bo");
  });

  /**
   * BACK-TO-BACK, WITH NOTHING BETWEEN THEM — the case a consuming guard gets
   * wrong. `/(^|[^\w@])@\[(\d+)\]/g` eats the character before each match, and
   * that character is the only word boundary the NEXT match has: it resolved
   * the first and left the second, and on three it resolved the first and the
   * third. `renderMarkdown` linkifies both, so the page showed two names while
   * the mail showed a name and a raw id — this bug, one character along.
   */
  it("reads back-to-back mentions with no separator, all of them", () => {
    expect(mentionIdsInText(["@[42]@[7]"])).toEqual([42, 7]);
    expect(applyMentionLabels("@[42]@[7]", labels)).toBe("@Anna Nielsen@Bo");
    expect(applyMentionLabels("@[42]@[7]@[42]", labels)).toBe(
      "@Anna Nielsen@Bo@Anna Nielsen",
    );
  });

  /**
   * Left literal ON PURPOSE: `renderMarkdown` linkifies only a mention it was
   * handed a user for, so a mention of a deleted account reads `@[99]` on the
   * page. A helper that invented a label here would make the email say
   * something the post does not.
   */
  it("leaves an id it was given no label for exactly as it found it", () => {
    expect(applyMentionLabels("@[99]", labels)).toBe("@[99]");
    expect(applyMentionLabels("@[42]", new Map())).toBe("@[42]");
  });

  it("rejects the same non-ids the parser does", () => {
    expect(mentionIdsInText(["@[] @[abc] @[-1] @[4 2] @[42"])).toEqual([]);
    expect(mentionIdsInText(["@[99999999999999999999]"])).toEqual([]);
  });

  it("names the group-wide mention, with or without other labels (OSO-681)", () => {
    expect(applyMentionLabels("Kære @[alle], se @[42]", labels)).toBe(
      "Kære @alle, se @Anna Nielsen",
    );
    // Unconditional — see MENTION_TOKEN_IN_TEXT for the divergence this accepts.
    expect(applyMentionLabels("Kære @[alle]!", new Map())).toBe("Kære @alle!");
    // `alle` is not an id, so it never reaches the id lookup.
    expect(mentionIdsInText(["@[alle]"])).toEqual([]);
  });

  /**
   * BACK-TO-BACK ACROSS THE TWO FORMS — the sequential-replace trap. Two
   * passes re-evaluate the second pattern's lookbehind against the FIRST
   * pass's OUTPUT: `@[alle]@[42]` became `@alle@[42]`, `e` is a word char,
   * and the id stayed a raw token in every excerpt — the same regression the
   * id-only header above describes, one rewrite further along. One
   * alternation, one pass, every boundary judged against the original text.
   */
  it("reads back-to-back everyone and id mentions, in both orders", () => {
    expect(applyMentionLabels("@[alle]@[42]", labels)).toBe("@alle@Anna Nielsen");
    expect(applyMentionLabels("@[42]@[alle]", labels)).toBe("@Anna Nielsen@alle");
    expect(mentionIdsInText(["@[alle]@[42]"])).toEqual([42]);
  });
});

/**
 * "KÆRE <NAVN>" IN THE SENT MESSAGE. The DM write path has already matched
 * the greeting (modules/llm-bot/address.ts) and hands the renderer only its
 * length; the renderer wraps exactly that in the span the composer styles.
 */
describe("the bot-address span", () => {
  const SPAN = '<span class="theta-bot-address">';

  it("wraps exactly the greeting and leaves the rest of the paragraph alone", () => {
    expect(
      renderMarkdown("Kære Hjælperen, hvornår er der møde?", { botAddressLength: 14 }),
    ).toBe(`<p>${SPAN}Kære Hjælperen</span>, hvornår er der møde?</p>`);
  });

  it("is not there without the option — the renderer never matches on its own", () => {
    expect(renderMarkdown("Kære Hjælperen, hej")).toBe("<p>Kære Hjælperen, hej</p>");
  });

  it("skips the leading whitespace the block parser drops, like the matcher did", () => {
    expect(renderMarkdown("  \nKære Hjælperen", { botAddressLength: 14 })).toBe(
      `<p>${SPAN}Kære Hjælperen</span></p>`,
    );
  });

  it("keeps markdown characters inside a bot's name literal", () => {
    expect(renderMarkdown("Kære *Stjerne* her", { botAddressLength: 14 })).toBe(
      `<p>${SPAN}Kære *Stjerne*</span> her</p>`,
    );
  });

  it("fires once — a second paragraph opening the same way is prose", () => {
    expect(renderMarkdown("Kære Hjælperen\n\nKære Hjælperen", { botAddressLength: 14 })).toBe(
      `<p>${SPAN}Kære Hjælperen</span></p>\n<p>Kære Hjælperen</p>`,
    );
  });

  it("still lets nobody write the span by hand", () => {
    expect(renderMarkdown('<span class="theta-bot-address">x</span>')).not.toContain("<span");
  });
});

/**
 * OSO-649 — `<ins>…</ins>` IS THE COMPOSER'S UNDERLINE, AND IT MUST RENDER.
 *
 * The editor has serialized underline as a literal `<ins>` pair since
 * OSO-313, but this pipeline runs `html: false`, so the pair arrived as
 * escaped text: a comment showed `<ins>SYGT</ins>` verbatim. `insPlugin`
 * parses exactly this one pair; everything else HTML-shaped stays escaped.
 */
describe("underline (<ins>)", () => {
  it("renders the composer's underline pair as a real element", () => {
    expect(renderMarkdown("<ins>understreget</ins>")).toContain(
      "<ins>understreget</ins>",
    );
  });

  it("nests with stacked bold+italic — the reported comment's shape", () => {
    const html = renderMarkdown("***<ins>SYGT</ins>***");
    expect(html).toContain("<ins>SYGT</ins>");
    expect(html).toContain("<em>");
    expect(html).toContain("<strong>");
    expect(html).not.toContain("&lt;ins&gt;");
  });

  it("markdown inside the pair still renders", () => {
    expect(renderMarkdown("<ins>**fed** streg</ins>")).toContain(
      "<ins><strong>fed</strong> streg</ins>",
    );
  });

  it("an unpaired tag stays escaped text, either half", () => {
    expect(renderMarkdown("<ins>aldrig lukket")).toContain("&lt;ins&gt;");
    expect(renderMarkdown("aldrig åbnet</ins>")).toContain("&lt;/ins&gt;");
  });

  it("stays literal inside a code span, like every other construct", () => {
    const html = renderMarkdown("`<ins>x</ins>`");
    expect(html).toContain("<code>");
    expect(html).not.toContain("<ins>");
  });
});
