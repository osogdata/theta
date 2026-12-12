import { describe, expect, it } from "vitest";
import { excerptFromHtml } from "../src/modules/content/excerpt.ts";
import {
  extractAnonymousMarker,
  extractPolls,
  joinAttachments,
  realTitle,
  shortUrlToSha1,
  splitAttachments,
} from "../src/modules/content/legacy.ts";
import { shortUrlFor } from "../src/lib/short-url.ts";

/**
 * The composer compatibility layer, on its own.
 *
 * These are the translations that let today's frontend keep working against
 * the new data model, so each one is pinned to the exact string the frontend
 * produces (`next-app/lib/postRaw.ts`, `components/PostComposer.tsx`,
 * `components/PollBuilder.tsx`). When the frontend stops sending them, these
 * tests are deleted together with the module.
 */

describe("attachment tokens", () => {
  it("splits the composer's body the same way postRaw.ts does", () => {
    const raw = [
      "Se vores nye bænk!",
      "![baenk.jpg|800x600](upload://abc123.jpg)",
      "[referat.pdf|attachment](upload://def456.pdf)",
    ].join("\n");

    const { text, attachments } = splitAttachments(raw);
    expect(text).toBe("Se vores nye bænk!");
    expect(attachments).toEqual([
      { kind: "image", url: "upload://abc123.jpg", name: "baenk.jpg" },
      { kind: "file", url: "upload://def456.pdf", name: "referat.pdf" },
    ]);
  });

  it("leaves an ordinary link in the author's text", () => {
    const raw = "Læs mere på [kommunens side](https://example.dk/side).";
    const { text, attachments } = splitAttachments(raw);
    expect(attachments).toEqual([]);
    expect(text).toBe(raw);
  });

  it("tells a video embed from an image", () => {
    const { attachments } = splitAttachments("![klip.mp4|video](upload://v.mp4)");
    expect(attachments[0]?.kind).toBe("video");
  });

  it("round-trips, so the editor does not drop what it did not touch", () => {
    const raw = "Tekst.\n![a.png](upload://a.png)";
    const { text, attachments } = splitAttachments(raw);
    expect(joinAttachments(text, attachments)).toBe(raw);
  });
});

describe("upload:// short urls", () => {
  /**
   * This block used to assert the wrong answer.
   *
   * It pinned the alphabet as `0-9A-Za-z` and then verified the round trip by
   * ENCODING with the same wrong table — so it passed while
   * `shortUrlToSha1("upload://f.png")` returned `…29` where Discourse means
   * `…0f`. Against a real token from a migrated body it produced a plausible
   * 40-character hex string that matches no upload, and the attachment
   * silently disappeared. Quirk U1.
   *
   * The vectors below are REAL — token as it appears in a live post body, sha1
   * as it appears in `uploads`. They were shared with the ETL's own suite while
   * that existed so the two decoders could not drift apart; the ETL is deleted
   * and `src/lib/short-url.ts` is the single implementation, so THIS is now the
   * only place the alphabet is pinned against the live corpus. Do not thin it.
   */
  const GOLDEN: [token: string, sha1: string][] = [
    ["nGh7XJExxq6sNYK6WFgMoVxxmAk.jpeg", "a5f9677314633ab9fe97c90f8dcf51ca796e000c"],
    ["l9JdJEIuqzOSSjuflYkvNov9dCH.jpeg", "944734786a75d7d820053187e2670dc5f406c2fb"],
    ["rxtNSmn6ZpgMc3ibExnbFRRtB9X.jpeg", "c10392653320a8a7c5185c5733fb2c211268de85"],
    ["aF9LBg5U2CH8igsuzEJSnGuNHVJ.jpeg", "4abcc4c5898ed5976ca897904a9717fa0ec10d7f"],
  ];

  it("decodes the live corpus's tokens to their real sha1", () => {
    for (const [token, sha1] of GOLDEN) {
      expect(shortUrlToSha1(`upload://${token}`), token).toBe(sha1);
    }
  });

  it("decodes to the sha1 the uploads table stores", () => {
    // Discourse's alphabet is DIGITS, LOWERCASE, THEN UPPERCASE, so "f" is
    // digit 15 — which happens to coincide with hex here, and is exactly why
    // the wrong table went unnoticed on short tokens.
    expect(shortUrlToSha1("upload://f.png")).toBe(
      "000000000000000000000000000000000000000f",
    );
  });

  it("round-trips a full-length hash", () => {
    const sha1 = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
    expect(shortUrlToSha1(shortUrlFor(sha1, "png"))).toBe(sha1);
  });

  it("refuses anything that is not a token", () => {
    expect(shortUrlToSha1("/uploads/default/original/1X/abc.png")).toBeNull();
    expect(shortUrlToSha1("upload://not-base62!.png")).toBeNull();
  });
});

describe("the anonymity marker", () => {
  it("is consumed, not stored", () => {
    const result = extractAnonymousMarker(
      "Jeg tør ikke sige det højt.\n<!-- theta:anonymous -->",
    );
    expect(result.anonymous).toBe(true);
    expect(result.raw).toBe("Jeg tør ikke sige det højt.");
  });

  it("only matches at the end, where the composer puts it", () => {
    const body = "<!-- theta:anonymous --> midt i teksten";
    expect(extractAnonymousMarker(body)).toEqual({ raw: body, anonymous: false });
  });
});

describe("titles", () => {
  it("drops the UUID the composer sends when there is no heading", () => {
    expect(realTitle("2f1a8e0c-4b7d-4e1a-9c3b-1a2b3c4d5e6f")).toBeNull();
    expect(realTitle("")).toBeNull();
    expect(realTitle(null)).toBeNull();
  });

  it("keeps a heading somebody actually typed", () => {
    expect(realTitle("  Sommerfest 2026 ")).toBe("Sommerfest 2026");
  });
});

describe("poll markdown", () => {
  it("parses exactly what PollBuilder.pollToMarkdown emits", () => {
    const raw = [
      "Hvornår mødes vi?",
      "",
      '[poll name="Hvornår mødes vi?" type="multiple" public="true"]',
      "* Lørdag",
      "* Søndag",
      "[/poll]",
    ].join("\n");

    const { raw: body, polls } = extractPolls(raw);
    expect(body).toBe("Hvornår mødes vi?");
    expect(polls).toEqual([
      {
        name: "Hvornår mødes vi?",
        type: "multiple",
        votersVisible: true,
        options: ["Lørdag", "Søndag"],
      },
    ]);
  });

  it("defaults a poll with no attributes to a secret, single-choice one", () => {
    const { polls } = extractPolls("[poll]\n* Ja\n* Nej\n[/poll]");
    expect(polls[0]).toMatchObject({ type: "regular", votersVisible: false });
  });
});

/**
 * OSO-2331: the parsers are scanners now, not the regexes they replaced, and
 * these pin both halves of that. They answer what the regexes answered in the
 * corners (each expectation below is the old regex's output), and they read a
 * body once, where the regexes restarted at every `[`, space or newline.
 */
describe("the parsers on unusual and very long input", () => {
  it("answers what the regexes did in the corners", () => {
    expect(splitAttachments("Se [x [y|attachment](upload://f.pdf) her")).toEqual({
      text: "Se  her",
      attachments: [{ kind: "file", url: "upload://f.pdf", name: "x [y" }],
    });
    expect(splitAttachments("!![a](upload://x.png) [b]( upload://y.png)")).toEqual({
      text: "! [b]( upload://y.png)",
      attachments: [{ kind: "image", url: "upload://x.png", name: "a" }],
    });
    expect(splitAttachments("Linje  \r\nto\t tre   ").text).toBe("Linje\r\nto tre");
    expect(extractPolls("[poll]  \n \n* a\n\n* b\n[/POLL] slut")).toEqual({
      raw: "slut",
      polls: [{ name: "poll", type: "regular", votersVisible: false, options: ["a", "b"] }],
    });
    expect(extractPolls('[poll] * a [/poll]\n[poll type="multiple"]\n* c\n[/poll]')).toEqual({
      raw: "[poll] * a [/poll]",
      polls: [{ name: "poll", type: "multiple", votersVisible: false, options: ["c"] }],
    });
    expect(extractAnonymousMarker("Hej\n\n<!-- a --><!--theta:anonymous-->\n \n")).toEqual({
      raw: "Hej\n\n<!-- a -->",
      anonymous: true,
    });
  });

  // Each took seconds to a minute at this size before; a generous bound, so a
  // slow CI runner does not make it flaky, that a quadratic parse cannot meet.
  const SIZE = 200_000;
  const bodies: Record<string, string> = {
    "spaces before a letter": " ".repeat(SIZE) + "x",
    "brackets with no close": "[".repeat(SIZE),
    "embeds with no close": "![".repeat(SIZE / 2),
    "links with no url": "[](".repeat(SIZE / 3),
    "newlines before a letter": "\n".repeat(SIZE) + "x",
    "poll tags with no close": "[poll".repeat(SIZE / 5),
    "poll blocks with no end": "[poll]\n".repeat(SIZE / 7),
    "comment openers": "<!--".repeat(SIZE / 4),
  };
  for (const [name, body] of Object.entries(bodies)) {
    it(`reads ${name} in linear time`, () => {
      const started = performance.now();
      extractAnonymousMarker(body);
      extractPolls(body);
      splitAttachments(body);
      expect(performance.now() - started).toBeLessThan(100);
    });
  }
});

describe("excerpts", () => {
  it("treats a block boundary as a word boundary", () => {
    expect(excerptFromHtml("<p>Første</p><p>Anden</p>")).toBe("Første Anden");
  });

  it("decodes entities and collapses whitespace", () => {
    expect(excerptFromHtml("<p>Bænk &amp;  bord</p>")).toBe("Bænk & bord");
  });

  it("truncates at 300 characters", () => {
    const excerpt = excerptFromHtml(`<p>${"a".repeat(400)}</p>`);
    expect(excerpt).toHaveLength(301); // 300 + the ellipsis
    expect(excerpt?.endsWith("…")).toBe(true);
  });

  it("is null for a body with no text at all", () => {
    expect(excerptFromHtml("")).toBeNull();
    expect(excerptFromHtml("<p> </p>")).toBeNull();
  });
});
