import { describe, expect, it } from "vitest";
import { blocksToHtml, renderBody, type RenderOptions } from "../src/lib/markdown.ts";
import type { Block } from "../src/lib/body-blocks.ts";
import { relocateEmojiBlocks } from "../src/modules/media/relocate.ts";
import {
  classify,
  normalize,
  parseArgs,
  writeTimeOptions,
} from "../tools/body-blocks/backfill.ts";

/**
 * OSO-777 — bodies as blocks, emitted from the SAME token stream as
 * `body_html` (src/lib/body-blocks.ts). The last describe is the property the
 * audit measures over a whole database: blocks rendered back to HTML say what
 * `body_html` says.
 */

const blocks = (raw: string, options: RenderOptions = {}): Block[] =>
  renderBody(raw, options).bodyBlocks;
const para = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (t: string) => ({ type: "text", text: t });

describe("block emission", () => {
  it("paragraphs, line breaks and inline styles", () => {
    expect(blocks("**fed** *kursiv* ~~slet~~ <ins>under</ins> `kode`\nny linje\n\nto")).toEqual([
      para(
        { type: "strong", content: [text("fed")] },
        text(" "),
        { type: "em", content: [text("kursiv")] },
        text(" "),
        { type: "strike", content: [text("slet")] },
        text(" "),
        { type: "underline", content: [text("under")] },
        text(" "),
        { type: "code", text: "kode" },
        { type: "break" },
        text("ny linje"),
      ),
      para(text("to")),
    ]);
  });

  it("nests styles the way the composer stacks them", () => {
    expect(blocks("***<ins>alt</ins>***")).toEqual([
      para({
        type: "em",
        content: [{ type: "strong", content: [{ type: "underline", content: [text("alt")] }] }],
      }),
    ]);
  });

  it("headings, rules, quotes and code", () => {
    expect(blocks("## Overskrift\n\n---\n\n> citat\n\n```js\nlet x;\n```\n\n    indrykket")).toEqual([
      { type: "heading", level: 2, content: [text("Overskrift")] },
      { type: "rule" },
      { type: "blockquote", blocks: [para(text("citat"))] },
      { type: "code", lang: "js", text: "let x;" },
      { type: "code", lang: null, text: "indrykket" },
    ]);
  });

  it("nested lists, with the start of an ordered one", () => {
    expect(blocks("3. a\n   - b\n   - c\n4. d")).toEqual([
      {
        type: "list",
        ordered: true,
        start: 3,
        items: [
          [
            para(text("a")),
            { type: "list", ordered: false, items: [[para(text("b"))], [para(text("c"))]] },
          ],
          [para(text("d"))],
        ],
      },
    ]);
    // `start` is absent, not 1, on a list that starts where lists start.
    expect(blocks("1. a")[0]).not.toHaveProperty("start");
  });

  it("links: markdown, bare URLs, and a bare URL line stays a paragraph", () => {
    expect(blocks("se [her](https://theta.dk)\n\nhttps://youtu.be/abc")).toEqual([
      para(text("se "), { type: "link", href: "https://theta.dk", content: [text("her")] }),
      para({ type: "link", href: "https://youtu.be/abc", content: [text("https://youtu.be/abc")] }),
    ]);
  });

  it("a link the contract refuses is its text, never an href", () => {
    expect(blocks("[ring](tel:12345678) [x](javascript:alert(1))")).toEqual([
      para(text("ring [x](javascript:alert(1))")),
    ]);
    // The sanitizer passes these as relative hrefs; a client has no page to
    // resolve them against. Site-relative means ONE leading slash.
    expect(blocks("[a](www.x.dk) [b](#top) [c](?q=1) [d](/grupper/x) [e](//evil.dk)")).toEqual([
      para(
        text("a b c "),
        { type: "link", href: "/grupper/x", content: [text("d")] },
        text(" e"),
      ),
    ]);
  });

  it("mentions: resolved ids, and nothing else", () => {
    expect(blocks("Hej @[42] og @[43] og @niels", { mentions: [{ id: 42, name: "Anna Holm" }] })).toEqual([
      para(
        text("Hej "),
        { type: "mention", userId: 42, name: "Anna Holm" },
        // Unresolved and handle forms stay the literal text, as in `body_html`.
        text(" og @[43] og @niels"),
      ),
    ]);
    // A nameless account reads as the rest of the product names it.
    expect(blocks("@[7]", { mentions: [{ id: 7, name: null }] })).toEqual([
      para({ type: "mention", userId: 7, name: "Bruger 7" }),
    ]);
  });

  it("@alle is a mention with no user — only when the author was allowed it", () => {
    expect(blocks("@[alle] møde", { mentionsEveryone: true })).toEqual([
      para({ type: "mention", userId: null, name: "alle" }, text(" møde")),
    ]);
    expect(blocks("@[alle] møde")).toEqual([para(text("@[alle] møde"))]);
  });

  it("custom emoji become emoji nodes; Unicode emoji and unknown shortcodes stay text", () => {
    const customEmoji = new Map([["sol", "/theta/media/9"]]);
    expect(blocks("God :sol: dag 🌞 :ukendt: kl. 10:00", { customEmoji })).toEqual([
      para(
        text("God "),
        { type: "emoji", shortcode: "sol", url: "/theta/media/9" },
        text(" dag 🌞 :ukendt: kl. 10:00"),
      ),
    ]);
  });

  it("an image is lifted out of its paragraph — a linked one keeps the link", () => {
    // In the MIDDLE of a wrapper, the wrapper splits around it: order kept,
    // styling kept, and the words on either side never merge.
    expect(blocks("[![i](/billeder/i.png) Klik her](https://x.dk)")).toEqual([
      { type: "image", src: "/billeder/i.png", alt: "i", href: "https://x.dk" },
      para({ type: "link", href: "https://x.dk", content: [text("Klik her")] }),
    ]);
    expect(blocks("*a ![b](/billeder/b.png) c*")).toEqual([
      para({ type: "em", content: [text("a")] }),
      { type: "image", src: "/billeder/b.png", alt: "b" },
      para({ type: "em", content: [text("c")] }),
    ]);
    expect(blocks("før\n![foto](/billeder/a.png)\nefter\n\n[![alt](/billeder/b.png)](https://x.dk)")).toEqual([
      para(text("før")),
      { type: "image", src: "/billeder/a.png", alt: "foto" },
      para(text("efter")),
      // The emptied link is dropped, and so is the empty paragraph it leaves.
      { type: "image", src: "/billeder/b.png", alt: "alt", href: "https://x.dk" },
    ]);
    expect(blocks("*se ![b](/billeder/b.png)*")).toEqual([
      para({ type: "em", content: [text("se")] }),
      { type: "image", src: "/billeder/b.png", alt: "b" },
    ]);
  });

  it("an image the rule refuses is its alt text, and nothing leaves an empty paragraph", () => {
    // `upload://` is dropped by the parser (attachments are rows); a data:
    // image passes markdown-it and fails the contract's URL rule.
    expect(blocks("![a](upload://abc.png) ![b](data:image/png;base64,AAAA)")).toEqual([para(text(" b"))]);
    expect(blocks("![a](upload://abc.png)")).toEqual([]);
  });

  it("an image from another host is a link, or inside a link its words (OSO-2213)", () => {
    expect(blocks("se ![kortet](https://andet.example/k.png)")).toEqual([
      para(text("se "), { type: "link", href: "https://andet.example/k.png", content: [text("kortet")] }),
    ]);
    expect(blocks("[![kortet](https://andet.example/k.png)](https://x.dk)")).toEqual([
      para({ type: "link", href: "https://x.dk", content: [text("kortet")] }),
    ]);
  });

  it("alt text and code language read as body_html renders them", () => {
    // The rendered alt, not the markdown source — what `alt=` says.
    expect(blocks("![*kursiv* tekst](/billeder/c.png)")).toEqual([
      { type: "image", src: "/billeder/c.png", alt: "kursiv tekst" },
    ]);
    expect(blocks("```c\\+\\+\nx\n```")).toEqual([{ type: "code", lang: "c++", text: "x" }]);
  });

  it("legacy raw HTML is text, never markup — and a pipe table is its lines", () => {
    const legacy = blocks('<div class="lazyYT" data-youtube-id="x">video</div>\n<aside class="onebox">kort</aside>');
    expect(JSON.stringify(legacy)).not.toMatch(/"type":"(html|html_block|html_inline)"/);
    expect(legacy).toEqual([
      para(
        text("<div class=“lazyYT” data-youtube-id=“x”>video</div>"),
        { type: "break" },
        text("<aside class=“onebox”>kort</aside>"),
      ),
    ]);
    expect(blocks("| a | b |\n|---|---|\n| 1 | 2 |")).toEqual([
      para(text("| a | b |"), { type: "break" }, text("|---|---|"), { type: "break" }, text("| 1 | 2 |")),
    ]);
  });

  it("an empty body is no blocks", () => {
    expect(blocks("")).toEqual([]);
  });
});

describe("relocateEmojiBlocks", () => {
  it("signs an emoji node's stored address, and leaves a block image alone", () => {
    const out = relocateEmojiBlocks([
      para({ type: "strong", content: [{ type: "emoji", shortcode: "sol", url: "/theta/media/9" }] }),
      { type: "image", src: "/theta/media/10", alt: "" },
    ] as Block[]);
    const json = JSON.stringify(out);
    expect(json).toContain("/api/v1/media/9/");
    expect(json).toContain('"src":"/theta/media/10"');
    expect(relocateEmojiBlocks(null)).toBeNull();
    // No emoji, no copy: the serializer runs this on every body it sends.
    const plain = [para(text("x"))] as Block[];
    expect(relocateEmojiBlocks(plain)).toBe(plain);
  });
});

describe("blocks rendered back say what body_html says", () => {
  const cases: [string, RenderOptions][] = [
    ["**fed** og *kursiv* og ~~slet~~ og <ins>under</ins>\nlinje to", {}],
    ["# Et\n## To\n\n> citat\n> linje\n\n---\n\n`kode` [link](https://theta.dk) mailto:a@b.dk", {}],
    ["- a\n- b\n\n  løs\n- c\n\n5. fem\n6. seks\n   1. indre", {}],
    ["```sh\n$ echo \"<x>\" && ls\n```", {}],
    ["Hej @[42], @[alle] og :sol: 'citat' \"x\" & <b>ikke html</b>", {
      mentions: [{ id: 42, name: "Anna & Bo" }],
      mentionsEveryone: true,
      customEmoji: new Map([["sol", "/theta/media/9"]]),
    }],
    ["![foto](/billeder/a.png)\n\n[ring](tel:1234)", {}],
    ["[![foto](/billeder/a.png)](https://theta.dk)\n\n[a](www.x.dk) [b](#top) [c](/grupper/x)", {}],
    ["Kære Robot, hvad *mener* du?", { botAddressLength: 10 }],
    ["![foto](https://andet.example/a.png) [![b](https://andet.example/b.png)](https://theta.dk)", {}],
  ];

  it.each(cases)("%s", (raw, options) => {
    const { bodyHtml, bodyBlocks } = renderBody(raw, options);
    expect(normalize(blocksToHtml(bodyBlocks))).toBe(normalize(bodyHtml));
    // …and the backfill recovers the write-time resolutions from the HTML
    // alone, so it rebuilds the same blocks the write path stored.
    expect(renderBody(raw, writeTimeOptions(bodyHtml)).bodyBlocks).toEqual(bodyBlocks);
  });
});

describe("the audit's verdict", () => {
  const verdict = (raw: string) => {
    const { bodyHtml, bodyBlocks } = renderBody(raw);
    return classify(raw, bodyHtml, bodyBlocks);
  };

  it.each([
    ["an image lifted out of a link, text after it", "[![i](/billeder/i.png) Klik her](https://x.dk)"],
    ["an image lifted out of emphasis", "*a ![b](/billeder/b.png) c*"],
    ["an image lifted with line breaks around it", "*a\n![b](/billeder/b.png)\nc*"],
    ["an image between words", "før ![b](/billeder/b.png) efter"],
    ["a refused image src is its alt text", "se ![kortet](kort.png) her"],
    ["a refused link href is its text", "[a](www.x.dk) og [b](#top)"],
    ["an empty heading is no block", "#\n\ntekst"],
    ["a whitespace-only paragraph is no block", "&nbsp;\n\ntekst"],
    // Blocks carry no `title`, for a link or an image alike.
    ["a link's title is dropped", '[x](https://x.dk "En titel")'],
    ["an image's title is dropped", '![a](/billeder/a.png "En titel")'],
    ["a split link keeps no stray space at the cut", "[y ![i](/billeder/i.png) z](https://x.dk)"],
  ])("%s is not lossy", (_what, raw) => {
    expect(["match", "reshaped"]).toContain(verdict(raw));
  });

  /**
   * Each of these is blocks that LOSE or MOVE something the HTML shows, set
   * against the real HTML of `raw`. None of them may pass as "reshaped" —
   * which, before this was strict, every one of them did.
   */
  const alle = { mentionsEveryone: true };
  it.each<[string, string, Block[], RenderOptions?]>([
    ["lost bold", "**fed** og mere", [para(text("fed og mere"))]],
    ["lost italic", "*kursiv*", [para(text("kursiv"))]],
    ["lost inline code", "`kode`", [para(text("kode"))]],
    ["a heading turned paragraph", "## Titel", [para(text("Titel"))]],
    ["a lost blockquote", "> citat", [para(text("citat"))]],
    ["a list flattened", "- et\n- to", [para(text("et"), { type: "break" }, text("to"))]],
    ["a lost @alle chip", "@[alle] møde", [para(text("@alle møde"))], alle],
    ["two words run together", "a b", [para(text("ab"))]],
    [
      "an image moved to the end",
      "før ![b](/billeder/b.png) efter",
      [para(text("før efter")), { type: "image", src: "/billeder/b.png", alt: "b" }],
    ],
    [
      // The order bug the wrapper split fixed: the em closed AFTER the image.
      "em(a c) then the image",
      "*a ![b](/billeder/b.png) c*",
      [para({ type: "em", content: [text("a  c")] }), { type: "image", src: "/billeder/b.png", alt: "b" }],
    ],
    ["a lost link", "[her](https://x.dk)", [para(text("her"))]],
    [
      "a list renumbered",
      "3. tre\n4. fire",
      [{ type: "list", ordered: true, items: [[para(text("tre"))], [para(text("fire"))]] }],
    ],
    ["a code block's line breaks lost", "```\na\nb\n```", [{ type: "code", lang: null, text: "a b" }]],
    ["a code block's indentation lost", "```\n  a\n```", [{ type: "code", lang: null, text: "a" }]],
  ] as [string, string, Block[], RenderOptions?][])("%s is lossy", (_what, raw, lost, options) => {
    const { bodyHtml } = renderBody(raw, options);
    expect(classify(raw, bodyHtml, lost as Block[])).toBe("lossy");
  });

  /**
   * A body that does not reproduce is judged by what it STORES, never by
   * when it was written.
   */
  const handle = ["Hej @terjak", '<p>Hej <a href="/profil/terjak">@terjak</a></p>'] as const;
  it("no blocks on a body this renderer did not write is legacy", () => {
    expect(classify(...handle, null)).toBe("legacy");
  });

  it("blocks that no longer describe such a body are stale", () => {
    expect(classify(...handle, [para(text("Hej @terjak"))] as Block[])).toBe("stale");
  });

  it("blocks that still describe it after the renderer changed are drift", () => {
    // Straight quotes the typographer now curls: the source no longer
    // reproduces the HTML, but the stored blocks say exactly what it shows.
    expect(classify('"x"', '<p>"x"</p>', [para(text('"x"'))] as Block[])).toBe("drift");
  });
});

describe("a wrapper split around a lifted image", () => {
  it("keeps no line break at the cut", () => {
    expect(blocks("*a\n![b](/billeder/b.png)\nc*")).toEqual([
      para({ type: "em", content: [text("a")] }),
      { type: "image", src: "/billeder/b.png", alt: "b" },
      para({ type: "em", content: [text("c")] }),
    ]);
  });

  it("trims only at the cut: the wrapper's outer edges are the author's", () => {
    expect(blocks("[![i](/billeder/i.png) b ](https://u.dk)c")).toEqual([
      { type: "image", src: "/billeder/i.png", alt: "i", href: "https://u.dk" },
      para({ type: "link", href: "https://u.dk", content: [text("b ")] }, text("c")),
    ]);
  });

  it("drops a half that holds only whitespace — no empty clickable paragraph", () => {
    expect(blocks("[![i](/billeder/i.png) ](https://x.dk)")).toEqual([
      { type: "image", src: "/billeder/i.png", alt: "i", href: "https://x.dk" },
    ]);
  });
});

describe("the backfill's command line", () => {
  it.each([
    [[], { audit: false, dryRun: false, missingOnly: false, batch: 500 }],
    [["--all"], { audit: false, missingOnly: false }],
    [["--dry-run", "--batch", "50"], { dryRun: true, batch: 50 }],
    [["--audit", "--verbose"], { audit: true, verbose: true }],
  ])("%j", (args, expected) => {
    expect(parseArgs(args)).toMatchObject(expected);
  });

  it.each([["--dryrun"], ["--missing"], ["--batch"], ["--batch", "0"], ["--audit", "--dry-run"], ["--verbose"]])(
    "refuses %j instead of running the full rewrite",
    (...args) => {
      expect(parseArgs(args)).toBeNull();
    },
  );
});
