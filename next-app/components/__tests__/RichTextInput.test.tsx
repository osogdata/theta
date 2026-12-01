import { describe, it, expect, afterEach } from "vitest";
import { useRef, useState, type ComponentProps, type ReactElement } from "react";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RichTextInput, type RichTextInputHandle } from "../RichTextInput";
import { extractMentionQuery } from "../MentionDropdown";
import {
  serializeEditorToRaw,
  parseInlineMarkdown,
  isRangeFullyWrapped,
  toggleInlineTag,
  mentionFragment,
  renderTextIntoEditor,
  replaceTextRangeWithFragment,
  trimMentionBeforeCaret,
} from "@/lib/richText/editorDom";
import { mentionLabelsFromHtml } from "@/lib/richText/editorDom";
import { getTextRepresentation } from "@/lib/contentEditable";

/** Build an editor element from an HTML string, as the contenteditable would hold it. */
function editor(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

/** Like editor(), but attached to document.body — needed for Range/Selection APIs used by toggleInlineTag. */
function mount(html: string): HTMLElement {
  const el = editor(html);
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

const ZWSP = "​";

describe("serializeEditorToRaw", () => {
  it("turns a <br> into a newline", () => {
    expect(serializeEditorToRaw(editor("A<br>B"))).toBe("A\nB");
  });

  it("drops the zero-width spaces the caret helper leaves behind", () => {
    // What the DOM looks like after typing "A", Enter, "B".
    expect(serializeEditorToRaw(editor(`A<br>${ZWSP}B`))).toBe("A\nB");
  });

  it("keeps a blank line between paragraphs so markdown starts a new one", () => {
    // Two Enters in a row: each leaves its own <br> + ZWSP. With the ZWSPs in
    // the raw, markdown sees no blank line and runs the paragraphs together.
    const raw = serializeEditorToRaw(editor(`Para A<br>${ZWSP}<br>${ZWSP}Para B`));
    expect(raw).toBe("Para A\n\nPara B");
  });

  it("serializes custom emoji images back to their shortcode", () => {
    const html = '<img data-shortcode="tada" src="/x.png">!';
    expect(serializeEditorToRaw(editor(html))).toBe(":tada:!");
  });

  /**
   * `@[id]`, NOT `@handle` (spec §1.2, rulings O-21/O-22). A username is not a
   * way to name somebody any more — ten real accounts carry a numeric username
   * equal to a DIFFERENT user's id — and it is not on the wire at all, so the
   * composer has no handle to write even if it wanted one.
   */
  it("serializes mention chips back to @[id]", () => {
    const html = 'hej <span data-user-id="181">@Jakob Ørum</span>';
    expect(serializeEditorToRaw(editor(html))).toBe("hej @[181]");
  });

  /**
   * THE MISSING BOUNDARY SPACE — OSO-680, the reported bug.
   *
   * The reply prefill (OSO-596) puts the chip FIRST, so "Hej" typed in front
   * of it puts the chip flush against a word — and the renderer's word-start
   * guard then (rightly) leaves `Hej@[292]` as the raw token on the page: no
   * link, no `post_mentions` row, no notification. The serializer inserts the
   * space the author's intent implies, using the renderer's own guard class
   * (`[\w@]`, src/lib/markdown.ts) so it fires exactly when the parser would
   * otherwise refuse — and never rewrites a chip that already sits after a
   * space, a newline, or punctuation.
   */
  it("inserts a boundary space before a chip flush against a word (OSO-680)", () => {
    const flush = 'Hej<span data-user-id="292">@Lotte The Bot</span> , kan du?';
    expect(serializeEditorToRaw(editor(flush))).toBe("Hej @[292] , kan du?");
    // `@` is a refused predecessor too — `@@[42]` is the literal-token escape.
    const afterAt = '@<span data-user-id="42">@Anna</span>';
    expect(serializeEditorToRaw(editor(afterAt))).toBe("@ @[42]");
  });

  /**
   * THE BOUNDARY SURVIVES A WRAPPER (review of PR #384). The wrapper branches
   * used to reset `accSoFar` to "", so a chip that was the FIRST CHILD of a
   * wrapper never saw the word before it: a browser-minted plain <span>
   * re-minted the dead mention verbatim, and "Hej<strong><chip>" serialized
   * to "Hej**@[292]**" — an opening `**` that is not left-flanking (followed
   * by the punctuation `@`, preceded by a letter) and renders as literal
   * asterisks. The chip's space is prepended INSIDE the wrapper and
   * `wrapTrimmed` hoists it outside the markers — both outputs verified
   * against the backend renderer: the mention resolves, the bold holds.
   */
  it("keeps the boundary when the chip opens a wrapper", () => {
    const inStrong =
      'Hej<strong><span data-user-id="292">@Lotte The Bot</span></strong>';
    expect(serializeEditorToRaw(editor(inStrong))).toBe("Hej **@[292]**");
    const inPlainSpan =
      'Hej<span><span data-user-id="292">@Lotte The Bot</span></span>';
    expect(serializeEditorToRaw(editor(inPlainSpan))).toBe("Hej @[292]");
  });

  /**
   * A URL TAIL GETS THE SPACE TOO (review of PR #384): linkify runs before
   * the mention rule and swallows a glued token into the href for scheme-ful
   * and `www.` URLs — `https://ogtal.dk/sag-@[42]` renders as ONE corrupted
   * link, no mention row, no notification (verified against the renderer;
   * a bare-domain tail ending `/` or `-` happens to parse, but the space is
   * safe there and the rule stays one rule). Danish letters count as word
   * tails even though the parser's ASCII guard would accept them — "må@Anna"
   * glued together is not what anybody meant.
   */
  it("inserts the boundary after URL-ish and Danish tails", () => {
    expect(
      serializeEditorToRaw(editor('se https://ogtal.dk/sag-<span data-user-id="42">@Anna</span>')),
    ).toBe("se https://ogtal.dk/sag- @[42]");
    expect(
      serializeEditorToRaw(editor('tjek ogtal.dk/<span data-user-id="42">@Anna</span>')),
    ).toBe("tjek ogtal.dk/ @[42]");
    expect(serializeEditorToRaw(editor('må<span data-user-id="42">@Anna</span>'))).toBe(
      "må @[42]",
    );
    // Plain punctuation the parser accepts stays untouched.
    expect(serializeEditorToRaw(editor('(<span data-user-id="42">@Anna</span>'))).toBe(
      "(@[42]",
    );
  });

  it("leaves a chip alone after a space, punctuation, a newline or at the start", () => {
    expect(serializeEditorToRaw(editor('hej <span data-user-id="181">@Niels</span>'))).toBe(
      "hej @[181]",
    );
    expect(serializeEditorToRaw(editor('hej,<span data-user-id="181">@Niels</span>'))).toBe(
      "hej,@[181]",
    );
    expect(serializeEditorToRaw(editor('A<br><span data-user-id="181">@Niels</span>'))).toBe(
      "A\n@[181]",
    );
    expect(serializeEditorToRaw(editor('<span data-user-id="181">@Niels</span> hej'))).toBe(
      "@[181] hej",
    );
  });

  /**
   * SEVERAL PEOPLE IN ONE BODY — OSO-681's first half. Each chip is its own
   * `span[data-user-id]` and `serializeNode` visits every one, so nothing
   * about the pipeline is single-shot. Asserted against the report "man kan
   * kun tagge én person per kommentar": the serializer, at least, has no such
   * limit.
   */
  it("serializes every mention chip in a body, not just the first", () => {
    const html =
      'hej <span data-user-id="181">@Jakob Ørum</span> og ' +
      '<span data-user-id="42">@Anna Nielsen</span> — ses vi?';
    expect(serializeEditorToRaw(editor(html))).toBe("hej @[181] og @[42] — ses vi?");
  });

  /**
   * The group-wide chip (OSO-681): `data-mention-all`, no user id — and the
   * same OSO-680 boundary insertion when it sits flush against a word.
   */
  it("serializes the @alle chip back to @[alle]", () => {
    const html = 'Kære <span data-mention-all="true">@alle</span>, mød op!';
    expect(serializeEditorToRaw(editor(html))).toBe("Kære @[alle], mød op!");
    expect(
      serializeEditorToRaw(editor('Hej<span data-mention-all="true">@alle</span>')),
    ).toBe("Hej @[alle]");
  });

  it("treats browser-inserted block elements as line breaks", () => {
    expect(serializeEditorToRaw(editor("<div>A</div><div>B</div>"))).toBe("A\nB");
  });

  it("keeps the blank line an empty block stands for", () => {
    expect(serializeEditorToRaw(editor("<div>A</div><div><br></div><div>B</div>"))).toBe(
      "A\n\nB"
    );
  });

  it("passes literal markdown characters straight through unchanged", () => {
    // Typing the raw characters by hand isn't formatting — the WYSIWYG
    // toggle is what produces real strong/em/u elements (see below); the
    // serializer never scans plain text nodes for markdown syntax.
    expect(serializeEditorToRaw(editor("**bold** and *italic*"))).toBe(
      "**bold** and *italic*"
    );
  });

  it("serializes STRONG (and legacy B) to **", () => {
    expect(serializeEditorToRaw(editor("<strong>bold</strong>"))).toBe("**bold**");
    expect(serializeEditorToRaw(editor("<b>bold</b>"))).toBe("**bold**");
  });

  it("serializes EM (and legacy I) to *", () => {
    expect(serializeEditorToRaw(editor("<em>italic</em>"))).toBe("*italic*");
    expect(serializeEditorToRaw(editor("<i>italic</i>"))).toBe("*italic*");
  });

  it("serializes U to <ins> — not <u>, which this instance's sanitizer strips", () => {
    expect(serializeEditorToRaw(editor("<u>underline</u>"))).toBe("<ins>underline</ins>");
  });

  it("nests strong and em", () => {
    expect(serializeEditorToRaw(editor("<strong><em>both</em></strong>"))).toBe("***both***");
  });

  it("emits nothing for an empty wrapper left by an abandoned collapsed toggle", () => {
    expect(serializeEditorToRaw(editor(`<strong>${ZWSP}</strong>`))).toBe("");
    expect(serializeEditorToRaw(editor(`x<strong>${ZWSP}</strong>y`))).toBe("xy");
  });

  it("separates adjacent same-marker sibling spans with a ZWSP so they don't merge into one ambiguous run (OSO-313 regression)", () => {
    // Confirmed against this instance's PrettyText.cook: "**foo****bar**"
    // (no separator) cooks as ONE bold run "foo****bar", not two —
    // markdown can't tell where the first span's close and the second's
    // open are meant to split. A ZWSP between them fixes it without any
    // visible artifact once cooked.
    expect(serializeEditorToRaw(editor("<strong>foo</strong><strong>bar</strong>"))).toBe(
      `**foo**${ZWSP}**bar**`
    );
    // Bold span immediately followed by a bold+italic span — same collision
    // (the boundary is "**" + "***").
    expect(
      serializeEditorToRaw(editor("<strong>foo</strong><em><strong>bar</strong></em>"))
    ).toBe(`**foo**${ZWSP}***bar***`);
    // A plain-text or non-* boundary needs no separator.
    expect(serializeEditorToRaw(editor("<strong>foo</strong> <em>bar</em>"))).toBe(
      "**foo** *bar*"
    );
    expect(serializeEditorToRaw(editor("<strong>foo</strong><u>bar</u>"))).toBe(
      "**foo**<ins>bar</ins>"
    );
  });

  it("closes and reopens formatting around a blank line instead of spanning it (OSO-313 regression)", () => {
    // A blank line is TWO consecutive <br>s inside the same formatting
    // element — e.g. from pressing Enter twice while bold is still on.
    // Markdown emphasis can never validly cross a blank-line paragraph
    // break (confirmed against this instance's PrettyText: "**Para1**\n\n
    // **Para2**" cooks as two bold paragraphs; "**Para1\n\nPara2**" cooks
    // as neither — both render as literal, unpaired asterisks).
    const html = `<strong>Para1<br>${ZWSP}<br>${ZWSP}Para2</strong>`;
    expect(serializeEditorToRaw(editor(html))).toBe("**Para1**\n\n**Para2**");
  });

  it("closes and reopens across a blank line even for underline (<ins>) and nested formatting", () => {
    const html = `<u>Para1<br>${ZWSP}<br>${ZWSP}Para2</u>`;
    expect(serializeEditorToRaw(editor(html))).toBe("<ins>Para1</ins>\n\n<ins>Para2</ins>");

    const nested = `<strong><em>Para1<br>${ZWSP}<br>${ZWSP}Para2</em></strong>`;
    expect(serializeEditorToRaw(editor(nested))).toBe("***Para1***\n\n***Para2***");
  });

  it("keeps a leading/trailing line break outside the markers instead of right next to them (OSO-313 regression)", () => {
    // A <strong> whose content starts with a <br> — e.g. from opening bold
    // at a collapsed caret and pressing Enter before typing anything —
    // must NOT serialize to "**\ntext**": a marker immediately next to a
    // line break isn't valid emphasis at all per CommonMark and renders as
    // two literal asterisks, confirmed against this instance's PrettyText.
    expect(serializeEditorToRaw(editor(`<strong><br>${ZWSP}HEJ</strong>`))).toBe("\n**HEJ**");
    expect(serializeEditorToRaw(editor(`<strong>HEJ<br>${ZWSP}</strong>`))).toBe("**HEJ**\n");
    // Same reasoning for a plain leading/trailing space.
    expect(serializeEditorToRaw(editor("<strong> HEJ</strong>"))).toBe(" **HEJ**");
    expect(serializeEditorToRaw(editor("<strong>HEJ </strong>"))).toBe("**HEJ** ");
    // Content that's only whitespace has nothing to wrap — left untouched.
    expect(serializeEditorToRaw(editor(`<strong>${ZWSP}<br>${ZWSP}</strong>`))).toBe("\n");
  });
});

/**
 * THE SECOND MENTION — OSO-681's report was "man kan kun tagge én person per
 * kommentar". These pin the whole re-arm path: after one chip is in the DOM,
 * a fresh `@` still triggers, and picking a candidate replaces only the typed
 * query, leaving the first chip alone.
 */
describe("the @-trigger after an existing chip", () => {
  it("arms again for a second mention in the same body", () => {
    // The DOM after picking one mention and typing on: chip, its trailing
    // space, "og ", then a fresh "@b".
    const el = editor('<span data-user-id="42">@Anna Nielsen</span> og @b');
    const text = getTextRepresentation(el);
    const m = extractMentionQuery(text, text.length);
    expect(m).not.toBeNull();
    expect(m!.query).toBe("b");
  });

  it("inserts the second chip without touching the first", () => {
    const el = mount('<span data-user-id="42">@Anna Nielsen</span> og @bo');
    const text = getTextRepresentation(el);
    const m = extractMentionQuery(text, text.length)!;
    const chip = mentionFragment(7, "Bo Bendtsen");
    replaceTextRangeWithFragment(el, m.startIndex, text.length, chip.fragment);
    expect(serializeEditorToRaw(el)).toBe("@[42] og @[7] ");
  });
});

/**
 * OSO-702: opening a stored body in the edit composer. `serializeEditorToRaw`
 * above is the chip -> token half; this is the token -> chip half that was
 * missing, so an author editing a post with mentions in it saw `@[292]`.
 */
describe("renderTextIntoEditor, on a stored body with mentions", () => {
  const noEmoji = new Map();

  /** As a post's cooked body arrives: the renderer's own mention markup. */
  const cooked =
    'Hej <a class="mention" data-user-id="292">@Lotte Hansen</a>, ses vi?';

  it("draws a chip with the person's name where the markdown holds an id", () => {
    const el = editor("");
    renderTextIntoEditor(el, "Hej @[292], ses vi?", noEmoji, mentionLabelsFromHtml(cooked));

    const chip = el.querySelector("span[data-user-id]") as HTMLElement;
    expect(chip.textContent).toBe("@Lotte Hansen");
    expect(chip.dataset.userId).toBe("292");
    expect(el.textContent).toBe("Hej @Lotte Hansen, ses vi?");
  });

  it("round-trips the body byte for byte when nothing is edited", () => {
    const el = editor("");
    const raw = "Hej @[292], ses vi?";
    renderTextIntoEditor(el, raw, noEmoji, mentionLabelsFromHtml(cooked));

    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  it("chips @[alle] when the body was rendered with it, and round-trips that too", () => {
    const html = '<span class="mention mention-all" data-mention-all="true">@alle</span> mød op!';
    const el = editor("");
    renderTextIntoEditor(el, "@[alle] mød op!", noEmoji, mentionLabelsFromHtml(html));

    expect(el.querySelector("span[data-mention-all]")?.textContent).toBe("@alle");
    expect(serializeEditorToRaw(el)).toBe("@[alle] mød op!");
  });

  it("keeps a token literal when no label was rendered for it", () => {
    // What a code fence, or a mention the writer was not allowed to make,
    // looks like on the way back in: the page shows the raw token, so the
    // editor must show it too rather than invent a chip the page has not got.
    const el = editor("");
    renderTextIntoEditor(el, "skriv `@[292]` for at nævne nogen", noEmoji, new Map());

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(serializeEditorToRaw(el)).toBe("skriv `@[292]` for at nævne nogen");
  });

  it("leaves a clumped `Hej@[292]` alone, because the renderer does (OSO-703)", () => {
    // The OSO-680 damage. Chipping it here would make the serializer's
    // boundary space promote it to a real mention on save — a notification
    // nobody asked for. Repairing the stored text is OSO-703's job.
    const el = editor("");
    renderTextIntoEditor(el, "Hej@[292]", noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(serializeEditorToRaw(el)).toBe("Hej@[292]");
  });

  /**
   * Review of this change. The renderer's guard stops at `[\w@]`; the
   * serializer's boundary rule also fires after `/`, `,` and a URL tail. A
   * token in either gap would be chipped here and then MUTATED on the way
   * out — so the render side asks the serializer's question first.
   */
  it("leaves a token inside a URL alone, so saving cannot break the link", () => {
    const el = editor("");
    const raw = "se https://ogtal.dk/@[292] og hils @[292]";
    renderTextIntoEditor(el, raw, noEmoji, mentionLabelsFromHtml(cooked));

    // One chip, and it is the real mention at the end — not the one the URL
    // swallowed, which the page shows as part of the link.
    expect(el.querySelectorAll("span[data-user-id]")).toHaveLength(1);
    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  it("leaves a token after a filename alone, so an untouched body saves unchanged", () => {
    const el = editor("");
    const raw = "rapport.pdf,@[292]";
    renderTextIntoEditor(el, raw, noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  it("still chips after ordinary punctuation the author placed themselves", () => {
    // `(` needs no boundary, so the round trip is exact and the chip is safe.
    const el = editor("");
    renderTextIntoEditor(el, "(@[292])", noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).not.toBeNull();
    expect(serializeEditorToRaw(el)).toBe("(@[292])");
  });

  it("sees the text an earlier segment wrote, not just its own", () => {
    // The URL is inside the bold, so `parseInlineMarkdown` hands the token out
    // in a SECOND segment with NOTHING before it. A check scoped to one
    // segment sees "" there and chips — and the serializer, which threads the
    // whole prefix, would then insert its boundary space and break the link.
    const el = editor("");
    const raw = "**https://ogtal.dk/**@[292]";
    renderTextIntoEditor(el, raw, noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  /**
   * Second review round. The guard runs over the text the SERIALIZER will
   * hold, markers included, so a token straight after a formatting run is
   * chipped — the serializer sees `**Vigtigt**` there, whose last character is
   * `*` and needs no boundary. Read off the stripped text it saw `Vigtigt`,
   * refused, and left a mention the page does render as a raw token.
   */
  it.each([
    ["**Vigtigt**@[292]"],
    ["*a*@[292]"],
    ["<ins>a</ins>@[292]"],
    ["a**b**@[292]"],
  ])("chips a token straight after formatting, and round-trips %s", (raw) => {
    const el = editor("");
    renderTextIntoEditor(el, raw, noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).not.toBeNull();
    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  /**
   * Looks like the group above and is not. The renderer's guard is ASCII
   * `\w`, so it linkifies `må@[292]`; `needsMentionBoundary` fires on
   * `\p{L}` and would insert a space. Chipping it would mutate the body, so
   * it stays refused — the false negative is the cheap direction.
   */
  it("still refuses a token after a non-ASCII letter, which would gain a space on save", () => {
    const el = editor("");
    renderTextIntoEditor(el, "må@[292]", noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(serializeEditorToRaw(el)).toBe("må@[292]");
  });

  it("keeps the chip inside the bold it was written in", () => {
    const el = editor("");
    renderTextIntoEditor(el, "**Hej @[292]**", noEmoji, mentionLabelsFromHtml(cooked));

    expect(el.querySelector("strong span[data-user-id]")).not.toBeNull();
    expect(serializeEditorToRaw(el)).toBe("**Hej @[292]**");
  });

  it("chips nothing when no labels are passed, so an empty composer is unchanged", () => {
    const el = editor("");
    renderTextIntoEditor(el, "Hej @[292]", noEmoji);

    expect(el.querySelector("span[data-user-id]")).toBeNull();
    expect(el.textContent).toBe("Hej @[292]");
  });
});

describe("mentionLabelsFromHtml", () => {
  it("reads the id and the name off the renderer's own anchor", () => {
    const labels = mentionLabelsFromHtml(
      'hej <a href="/profil/292" class="mention" data-user-id="292">@Lotte Hansen</a>',
    );

    // Without the `@` — the chip prepends its own, and keeping both would
    // read "@@Lotte Hansen".
    expect(labels.get("292")).toBe("Lotte Hansen");
  });

  it("names every mention in the body, not just the first", () => {
    const labels = mentionLabelsFromHtml(
      '<a class="mention" data-user-id="292">@Lotte</a> og ' +
        '<a class="mention" data-user-id="42">@Anna Nielsen</a>',
    );

    expect([...labels.entries()]).toEqual([
      ["292", "Lotte"],
      ["42", "Anna Nielsen"],
    ]);
  });

  it("records @alle under its own token, since it has no id", () => {
    const labels = mentionLabelsFromHtml(
      '<span class="mention mention-all" data-mention-all="true">@alle</span>',
    );

    expect(labels.get("alle")).toBe("alle");
  });

  it("ignores an ordinary link, which is not a mention", () => {
    const labels = mentionLabelsFromHtml('<a href="/profil/292">Lotte Hansen</a>');

    expect(labels.size).toBe(0);
  });

  it("answers empty for a body with no mentions, and for no body at all", () => {
    expect(mentionLabelsFromHtml("bare tekst").size).toBe(0);
    expect(mentionLabelsFromHtml(null).size).toBe(0);
  });
});

describe("parseInlineMarkdown", () => {
  it("returns plain text as a single unstyled segment", () => {
    expect(parseInlineMarkdown("Hello world")).toEqual([{ text: "Hello world", tags: [] }]);
  });

  it("parses bold", () => {
    expect(parseInlineMarkdown("**bold**")).toEqual([{ text: "bold", tags: ["strong"] }]);
  });

  it("parses italic", () => {
    expect(parseInlineMarkdown("*italic*")).toEqual([{ text: "italic", tags: ["em"] }]);
  });

  it("parses underline (<ins>, the wire format — <u> would have been sanitized away)", () => {
    expect(parseInlineMarkdown("<ins>underline</ins>")).toEqual([{ text: "underline", tags: ["u"] }]);
  });

  it("parses a mix of formatted and plain runs", () => {
    expect(parseInlineMarkdown("Hej **fed** og *kursiv* tekst")).toEqual([
      { text: "Hej ", tags: [] },
      { text: "fed", tags: ["strong"] },
      { text: " og ", tags: [] },
      { text: "kursiv", tags: ["em"] },
      { text: " tekst", tags: [] },
    ]);
  });

  it("handles simple nesting (italic inside bold)", () => {
    expect(parseInlineMarkdown("**bold *and* italic**")).toEqual([
      { text: "bold ", tags: ["strong"] },
      { text: "and", tags: ["strong", "em"] },
      { text: " italic", tags: ["strong"] },
    ]);
  });

  it("doesn't misread spaced asterisks (e.g. multiplication) as emphasis", () => {
    expect(parseInlineMarkdown("3 * 4 * 5")).toEqual([{ text: "3 * 4 * 5", tags: [] }]);
  });

  // OSO-730: `***x***` was read as `**` around "*x" plus a stray "*", and
  // saving it wrote a ZWSP into the post.
  it("reads ***x*** as bold italic", () => {
    expect(parseInlineMarkdown("***b***")).toEqual([{ text: "b", tags: ["strong", "em"] }]);
  });

  const roundTrips = ["***b***", "***hej verden***", "a ***b*** c", "***b*** hej"];
  const stillRoundTrip = ["**b**", "*b*", "<ins>*b*</ins>"];
  it.each([...roundTrips, ...stillRoundTrip])("round-trips %j through the editor unchanged", (raw) => {
    const el = editor("");
    renderTextIntoEditor(el, raw, new Map());
    expect(serializeEditorToRaw(el)).toBe(raw);
  });
});

describe("isRangeFullyWrapped / toggleInlineTag", () => {
  it("un-bolds only the selected substring of an already-bold run", () => {
    const root = mount("<strong>bold text</strong>");
    const textNode = root.querySelector("strong")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 5); // "text" starts here
    range.setEnd(textNode, 9);
    expect(isRangeFullyWrapped(range, "strong")).toBe(true);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe("<strong>bold </strong>text");
  });

  it("bolds a selection spanning plain text and an already-bold run without nesting", () => {
    const root = mount("plain <strong>bold</strong> plain");
    const range = document.createRange();
    range.selectNodeContents(root);
    expect(isRangeFullyWrapped(range, "strong")).toBe(false);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe("<strong>plain bold plain</strong>");
  });

  it("un-bolds a fully-selected bold run", () => {
    const root = mount("<strong>all bold</strong>");
    const range = document.createRange();
    range.selectNodeContents(root);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe("all bold");
  });

  it("bolds a selection spanning a mention chip without touching it", () => {
    const root = mount(
      'Hello <span data-user-id="42" contenteditable="false">@Alice</span> world'
    );
    const range = document.createRange();
    range.selectNodeContents(root);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe(
      '<strong>Hello <span data-user-id="42" contenteditable="false">@Alice</span> world</strong>'
    );
  });

  it("toggling one of two nested tags preserves the other", () => {
    const root = mount("<strong><em>both</em></strong>");
    const range = document.createRange();
    range.selectNodeContents(root);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe("<em>both</em>");
  });

  it("bolds a plain-text selection", () => {
    const root = mount("Hello world");
    const range = document.createRange();
    range.setStart(root.firstChild!, 0);
    range.setEnd(root.firstChild!, 5);
    toggleInlineTag(root, range, "strong");
    expect(root.innerHTML).toBe("<strong>Hello</strong> world");
  });

  it("opens an empty tag to type into at a collapsed caret", () => {
    const root = mount("");
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(true);
    toggleInlineTag(root, range, "em");
    expect(root.querySelector("em")).not.toBeNull();
  });

  it("exits an enclosing tag at a collapsed caret, without nesting a new one (OSO-313 regression)", () => {
    const root = mount("<strong>Fd</strong>");
    const textNode = root.querySelector("strong")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 2); // caret after "Fd", still inside <strong>
    range.collapse(true);

    toggleInlineTag(root, range, "strong");

    // Exactly one <strong>, not a nested pile of empty ones.
    expect(root.querySelectorAll("strong").length).toBe(1);
    expect(root.textContent?.replace(ZWSP, "")).toBe("Fd");
    // The caret must have left the tag, so it doesn't re-nest on the next press.
    const sel = window.getSelection()!;
    const after = sel.getRangeAt(0);
    const anchorEl =
      after.startContainer.nodeType === Node.ELEMENT_NODE
        ? (after.startContainer as HTMLElement)
        : after.startContainer.parentElement;
    expect(anchorEl?.closest("strong")).toBeNull();
  });

  it("pressing the same collapsed toggle twice in a row is idempotent, not cumulative", () => {
    const root = mount("Fd");
    const range = document.createRange();
    range.setStart(root.firstChild!, 2);
    range.collapse(true);

    toggleInlineTag(root, range, "strong"); // open
    const sel = window.getSelection()!;
    toggleInlineTag(root, sel.getRangeAt(0), "strong"); // exit — should NOT nest

    expect(root.querySelectorAll("strong").length).toBeLessThanOrEqual(1);
  });

  it("splits a formatted run around a mid-text collapsed caret, keeping both sides bold", () => {
    const root = mount("<strong>Det sdffds</strong>");
    const textNode = root.querySelector("strong")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 4); // caret between "Det " and "sdffds"
    range.collapse(true);

    toggleInlineTag(root, range, "strong");

    const strongs = root.querySelectorAll("strong");
    expect(strongs.length).toBe(2);
    expect(strongs[0].textContent).toBe("Det ");
    expect(strongs[1].textContent).toBe("sdffds");
    // A ZWSP caret marker sits between the two (stripped again on submit by
    // serializeEditorToRaw) — the visible/submitted text is unaffected.
    expect(root.textContent?.replace(ZWSP, "")).toBe("Det sdffds");
  });

  it("doesn't leave a spurious empty wrapper when the tail is only a boundary artifact (nested tag)", () => {
    // <strong>Det <u>sdffds</u></strong>, caret at the very end (inside <u>).
    const root = mount("<strong>Det <u>sdffds</u></strong>");
    const textNode = root.querySelector("u")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 6); // end of "sdffds"
    range.collapse(true);

    toggleInlineTag(root, range, "strong");

    expect(root.innerHTML).toBe("<strong>Det <u>sdffds</u></strong>​");
  });

  it("repeated toggling at the same collapsed caret with nothing typed stays bounded, not cumulative (OSO-313 regression)", () => {
    const root = mount("<strong>Det <u>sdffds</u></strong>");
    const getCaretRange = () => window.getSelection()!.getRangeAt(0);

    const initial = document.createRange();
    initial.setStart(root.querySelector("u")!.firstChild!, 6);
    initial.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(initial);

    for (let i = 0; i < 8; i++) {
      toggleInlineTag(root, getCaretRange(), "strong");
      // Never more than one extra (empty, scaffold) <strong> beyond the
      // original real one — no unbounded growth from repeated presses.
      expect(root.querySelectorAll("strong").length).toBeLessThanOrEqual(2);
      expect(root.querySelectorAll("u").length).toBe(1);
      expect(root.textContent?.replace(new RegExp(ZWSP, "g"), "")).toBe("Det sdffds");
    }
  });
});

/**
 * OSO-623 — USING A SHORTCUT REVEALS THE FORMATTING ROW
 *
 * Ctrl/Cmd+B/I/U have worked since OSO-313, but silently: with the B/I/U row
 * closed there was no feedback that the toggle took — least of all at a
 * collapsed caret, where nothing visible changes until you type. A shortcut
 * now opens the row, with the pressed state computed on that same keystroke.
 */
describe("RichTextInput formatting shortcuts (component)", () => {
  /** Stateful wrapper, so onChange keeps `value` equal to what the editor
   *  emitted and the external-reset effect never rewrites the DOM mid-test. */
  function Harness(props: Partial<ComponentProps<typeof RichTextInput>>) {
    const [value, setValue] = useState("");
    return <RichTextInput {...props} value={value} onChange={setValue} />;
  }

  /** PostComposer's wiring: row driven from parent state, own trigger button. */
  function ControlledHarness() {
    const [value, setValue] = useState("");
    const [open, setOpen] = useState(false);
    return (
      <RichTextInput
        value={value}
        onChange={setValue}
        hideFormattingIcon
        formattingOpen={open}
        onFormattingOpenChange={setOpen}
      />
    );
  }

  function renderInput(ui: ReactElement) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
  }

  const editorEl = () => document.querySelector(".theta-rich-text-input") as HTMLElement;

  function typeAndSelectAll(text: string) {
    const editor = editorEl();
    editor.textContent = text;
    fireEvent.input(editor);
    const range = document.createRange();
    range.selectNodeContents(editor);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return editor;
  }

  it("handles Ctrl+B itself (preventDefault, so the browser shortcut never fires) and bolds the selection", () => {
    renderInput(<Harness />);
    const editor = typeAndSelectAll("fed tekst");
    // fireEvent returns false iff a handler called preventDefault.
    expect(fireEvent.keyDown(editor, { key: "b", ctrlKey: true })).toBe(false);
    expect(editor.querySelector("strong")?.textContent).toBe("fed tekst");
  });

  it("leaves Ctrl+Shift+B to the browser", () => {
    renderInput(<Harness />);
    const editor = typeAndSelectAll("tekst");
    expect(fireEvent.keyDown(editor, { key: "B", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(editor.querySelector("strong")).toBeNull();
  });

  it("reveals the closed B/I/U row, pressed state included, on the keystroke that used a shortcut (OSO-623)", () => {
    renderInput(<Harness />);
    // Closed: only the "Aa" trigger is rendered, none of the format buttons.
    expect(screen.queryByRole("button", { name: "Fed" })).toBeNull();

    const editor = typeAndSelectAll("fed tekst");
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });

    // The row is open, and the button for the format just applied is already
    // pressed — not waiting for the next selection change to catch up.
    expect(screen.getByRole("button", { name: "Fed" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Kursiv" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("reveals the row in icon-less composers too — B/I/U only, no Aa trigger (OSO-647)", () => {
    // The pill-shaped composers (inline comments, DMs, in-place edits) hide
    // the Aa icon and drive nothing themselves: there the shortcut IS the
    // only way the row ever shows, and it comes up without the Aa toggle.
    renderInput(<Harness hideFormattingIcon />);
    expect(screen.queryByRole("button", { name: "Fed" })).toBeNull();
    const editor = typeAndSelectAll("fed tekst");
    expect(fireEvent.keyDown(editor, { key: "b", ctrlKey: true })).toBe(false);
    expect(editor.querySelector("strong")?.textContent).toBe("fed tekst");
    expect(screen.getByRole("button", { name: "Fed" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Formatering" })).toBeNull();
  });

  it("closes a shortcut-revealed row again when the parent clears the field, e.g. after submit (OSO-647)", () => {
    // The icon-less composers have no other close control, so the post-submit
    // reset is what keeps them from carrying the row into the next message.
    function ClearableHarness() {
      const [value, setValue] = useState("");
      return (
        <>
          <RichTextInput value={value} onChange={setValue} hideFormattingIcon />
          <button type="button" onClick={() => setValue("")}>
            nulstil
          </button>
        </>
      );
    }
    renderInput(<ClearableHarness />);
    const editor = typeAndSelectAll("fed tekst");
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });
    expect(screen.getByRole("button", { name: "Fed" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "nulstil" }));
    expect(editor.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Fed" })).toBeNull();
  });

  it("computes the pressed state when the row opens via the Aa button too, not only via a shortcut", () => {
    renderInput(<Harness />);
    const editor = editorEl();
    editor.innerHTML = "<strong>fed</strong>";
    fireEvent.input(editor);
    // Collapsed caret inside the bold run, placed while the row is closed —
    // exactly the state the pressed-state cache goes stale in.
    const textNode = editor.querySelector("strong")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 1);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    fireEvent.click(screen.getByRole("button", { name: "Formatering" }));
    expect(screen.getByRole("button", { name: "Fed" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("ignores auto-repeated keydowns from a held shortcut", () => {
    renderInput(<Harness />);
    const editor = typeAndSelectAll("fed tekst");
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });
    expect(editor.querySelector("strong")).not.toBeNull();
    // The held key repeats: still swallowed (no native bold), but no
    // re-toggle — the result must not depend on how long the key was down.
    expect(fireEvent.keyDown(editor, { key: "b", ctrlKey: true, repeat: true })).toBe(false);
    expect(editor.querySelector("strong")).not.toBeNull();
  });

  it("tells a parent driving the row from its own state (formattingOpen) to open it", () => {
    renderInput(<ControlledHarness />);
    // hideFormattingIcon + formattingOpen=false: nothing above the editor.
    expect(screen.queryByRole("button", { name: "Formatering" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Kursiv" })).toBeNull();

    const editor = typeAndSelectAll("kursiv tekst");
    fireEvent.keyDown(editor, { key: "i", ctrlKey: true });

    // onFormattingOpenChange(true) reached the parent, whose state re-opened
    // the row through the formattingOpen prop.
    expect(screen.getByRole("button", { name: "Kursiv" }).getAttribute("aria-pressed")).toBe("true");
    expect(editor.querySelector("em")?.textContent).toBe("kursiv tekst");
  });

  /**
   * OSO-671 — the row's box ends exactly where the editor's begins, and it is
   * opaque and above it, so anything the editor draws OUTSIDE its border box
   * is drawn under the row. A `focus:ring-2` is exactly that.
   */
  it("keeps the focus ring inside the editor, where the formatting row cannot cover it", () => {
    renderInput(<Harness />);
    const editor = editorEl();
    const row = editor.previousElementSibling as HTMLElement;

    expect(row.className).toContain("sticky");
    expect(row.className).toContain("bg-surface");
    expect(row.className).toContain("z-10");
    expect(editor.className).toContain("ring-inset");
  });

  /** …and nowhere else: an inset ring costs 2px of a small box for nothing. */
  it("leaves the ring outside while no row is there to clip it", () => {
    renderInput(<Harness hideFormattingIcon />);
    const editor = editorEl();
    expect(editor.previousElementSibling).toBeNull();
    expect(editor.className).not.toContain("ring-inset");

    // The shortcut brings the row up (OSO-647) — and the ring in with it.
    typeAndSelectAll("fed tekst");
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });
    expect(editorEl().className).toContain("ring-inset");
  });

  /**
   * OSO-670 — Svar prefills a chip without emitting, so `value` stays "". The
   * placeholder is drawn on `[data-empty="true"]` and is a block, so it took a
   * line of its own above the chip rather than giving way to it.
   */
  it("drops the placeholder the moment Svar prefills a mention chip", () => {
    function PrefillHarness() {
      const ref = useRef<RichTextInputHandle>(null);
      return (
        <>
          <RichTextInput
            ref={ref}
            value=""
            onChange={() => {}}
            placeholder="Skriv et svar..."
          />
          <button
            type="button"
            onClick={() => ref.current?.prefillMention({ userId: 181, displayName: "Niels" })}
          >
            svar
          </button>
        </>
      );
    }
    renderInput(<PrefillHarness />);
    const editor = editorEl();
    expect(editor.dataset.empty).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "svar" }));

    // The chip is really there — and `value` is still "", which is the whole
    // reason `data-empty` cannot be read off it.
    expect(editor.querySelector("[data-user-id]")?.textContent).toBe("@Niels");
    expect(editor.dataset.empty).toBe("false");

    /**
     * AND BRINGS IT BACK. Backspacing the chip away without typing anything
     * leaves `value` at the "" it has held all along, so there is no prop
     * change for React to correct the flag with — and an editor stuck at
     * `data-empty="false"` is an empty box with no placeholder, for good.
     */
    editor.innerHTML = "";
    fireEvent.input(editor);

    expect(editor.dataset.empty).toBe("true");
  });

  /**
   * Backspacing every character out of a contenteditable div does not
   * generally leave `innerHTML` at `""` — Chrome (and others) leave a lone
   * `<br>` behind as somewhere for the caret to sit. `getTextRepresentation`
   * reads that `<br>` as `"\n"`, so a naive `text === ""` check would call the
   * box non-empty forever: the placeholder never returns, even though the box
   * is visually empty and the caret is still there, active, ready to type.
   */
  it("brings the placeholder back after backspacing to a lone trailing <br>", () => {
    renderInput(<Harness placeholder="Skriv en kommentar..." />);
    const editor = typeAndSelectAll("noget tekst");
    fireEvent.input(editor);
    expect(editor.dataset.empty).toBe("false");

    // What Chrome actually leaves behind after backspacing everything.
    editor.innerHTML = "<br>";
    fireEvent.input(editor);

    expect(editor.dataset.empty).toBe("true");
    /**
     * AND THE BOX SHRINKS BACK. The lone `<br>` is a real line, stacked under
     * the now-visible `::before` placeholder — leaving it in place doubles
     * the box's height instead of collapsing it back to the one-line box it
     * started as.
     */
    expect(editor.innerHTML).toBe("");
  });
});

/**
 * `insertEmoji` (OSO-805) — the picker's emoji as an edit. The zero-width space
 * the caret helpers leave is not text: after a bold toggle "hej" still wants a
 * gap before the emoji, and a fresh line after Enter still does not.
 */
describe("RichTextInput insertEmoji", () => {
  function EmojiHarness({ html }: { html: string }) {
    const ref = useRef<RichTextInputHandle>(null);
    const [value, setValue] = useState("");
    return (
      <>
        <RichTextInput ref={ref} value={value} onChange={setValue} />
        <button
          type="button"
          onClick={() => {
            const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
            el.innerHTML = html;
            ref.current?.insertEmoji("😄");
          }}
        >
          emoji
        </button>
      </>
    );
  }

  const rawAfter = (html: string) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <EmojiHarness html={html} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "emoji" }));
    return serializeEditorToRaw(document.querySelector(".theta-rich-text-input") as HTMLElement);
  };

  it("leaves a gap after text, even behind the bold toggle's zero-width space", () => {
    expect(rawAfter(`<strong>hej</strong>${ZWSP}`)).toBe("**hej** 😄 ");
  });

  it("leaves no gap on a fresh line or after a typed space", () => {
    expect(rawAfter(`hej<br>${ZWSP}`)).toBe("hej\n😄 ");
    document.body.innerHTML = "";
    expect(rawAfter("hej&nbsp;")).toBe("hej 😄 ");
  });
});

/**
 * OSO-1127 — Backspace into a mention drops its last word:
 * "@Lisa Marie Hansen" -> "@Lisa Marie" -> "@Lisa", stored as `@[42|Lisa]`.
 */
describe("trimming a mention", () => {
  function caretAt(node: Node, offset: number) {
    const range = document.createRange();
    range.setStart(node, offset);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  }

  it("drops one word per Backspace, and leaves a one-word chip to the browser", () => {
    const el = mount('hej <span class="theta-mention" data-user-id="42">@Lisa Marie Hansen</span>');
    caretAt(el, 2);
    expect(trimMentionBeforeCaret(el)).toBe("Lisa Marie");
    expect(serializeEditorToRaw(el)).toBe("hej @[42|Lisa Marie]");
    expect(trimMentionBeforeCaret(el)).toBe("Lisa");
    expect(el.textContent).toBe("hej @Lisa");
    expect(trimMentionBeforeCaret(el)).toBeNull();
  });

  it("only when the chip is right before the caret (caret scaffolding aside)", () => {
    const el = mount(`<span class="theta-mention" data-user-id="42">@Lisa Hansen</span>${ZWSP} x`);
    caretAt(el.childNodes[1]!, 1);
    expect(trimMentionBeforeCaret(el)).toBe("Lisa");
    caretAt(el.childNodes[1]!, 3);
    expect(trimMentionBeforeCaret(el)).toBeNull();
  });

  it("opens a stored trimmed mention as its trimmed chip, and round-trips it", () => {
    const cooked =
      '<a class="mention" data-user-id="42">@Lisa</a> og <a class="mention" data-user-id="42">@Lisa Hansen</a>';
    const labels = mentionLabelsFromHtml(cooked);
    expect(labels.get("42")).toBe("Lisa Hansen"); // the longest, not the trim
    const el = editor("");
    const raw = "@[42|Lisa] og @[42]";
    renderTextIntoEditor(el, raw, new Map(), labels);
    expect(el.textContent).toBe("@Lisa og @Lisa Hansen");
    expect(serializeEditorToRaw(el)).toBe(raw);
  });

  it("shows a label the page ignored as the page does, and drops it", () => {
    const el = editor("");
    const labels = mentionLabelsFromHtml('<a class="mention" data-user-id="42">@Lisa Hansen</a>');
    renderTextIntoEditor(el, "@[42|Chefen]", new Map(), labels);
    expect(el.textContent).toBe("@Lisa Hansen");
    expect(serializeEditorToRaw(el)).toBe("@[42]");
  });

  it("does not make a label the server would refuse (over 80 characters, or a `]`/`|`)", () => {
    for (const name of [`${"a".repeat(81)} b`, "Ann]a B", "An|na B"]) {
      const el = mount(`<span class="theta-mention" data-user-id="42">@${name}</span>`);
      caretAt(el, 1);
      expect(trimMentionBeforeCaret(el)).toBeNull();
      document.body.innerHTML = "";
    }
  });

  function renderTrimHarness() {
    function Harness() {
      const [value, setValue] = useState("");
      return <RichTextInput value={value} onChange={setValue} />;
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    );
  }

  it("does it on the editor's Backspace, and says so to a screen reader", () => {
    renderTrimHarness();
    const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
    el.append(mentionFragment(42, "Lisa Hansen").fragment);
    caretAt(el, 1);
    const backspace = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true });
    let handled = true;
    act(() => {
      handled = el.dispatchEvent(backspace);
    });
    expect(handled).toBe(false);
    expect(serializeEditorToRaw(el)).toBe("@[42|Lisa] ");
    expect(screen.getByText("Omtale forkortet til Lisa")).toBeTruthy();
  });

  /** A trim the browser will not let us cancel (Android composition) is not one. */
  it("leaves an uncancelable or composing Backspace to the browser", () => {
    renderTrimHarness();
    const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
    el.append(mentionFragment(42, "Lisa Hansen").fragment);
    for (const init of [{ cancelable: false }, { cancelable: true, isComposing: true }]) {
      caretAt(el, 1);
      act(() => {
        el.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", ...init }));
      });
    }
    expect(el.textContent).toBe("@Lisa Hansen ");
    expect(screen.queryByText(/Omtale forkortet/)).toBeNull();
  });

  it("announces a second identical trim again", () => {
    renderTrimHarness();
    const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
    el.append(mentionFragment(42, "Lisa Hansen").fragment, mentionFragment(43, "Lisa Holm").fragment);
    const trimAfter = (chip: number) => {
      caretAt(el, chip);
      act(() => {
        el.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true }));
      });
      return screen.getByText("Omtale forkortet til Lisa");
    };
    const first = trimAfter(1);
    expect(trimAfter(3)).not.toBe(first); // a new node is a new announcement
  });
});
