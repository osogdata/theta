import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { installSurrogateRepair, repairLoneSurrogates, wellFormed } from "../src/http/surrogates.ts";

/**
 * THETA-APP-8V (2026-12-11): a post whose text ended in half an emoji failed
 * with "invalid input syntax for type json", because `body_blocks` is jsonb.
 * Lone surrogates become U+FFFD before a handler sees them.
 */
describe("lone surrogates", () => {
  const smile = "😀";

  it("replaces a lone high or low surrogate and keeps a pair", () => {
    expect(wellFormed(`hej ${smile}`)).toBe(`hej ${smile}`);
    expect(wellFormed("hej \uD83D")).toBe("hej �");
    expect(wellFormed("\uDE00 hej")).toBe("� hej");
    expect(wellFormed(`\uD83D${smile}\uDE00`)).toBe(`�${smile}�`);
    expect(wellFormed("almindelig tekst")).toBe("almindelig tekst");
  });

  it("repairs nested values and keys", () => {
    const body = { blocks: [{ type: "p", text: "slut \uD83D" }], ["n\uDE00"]: 1, n: 2 };
    expect(repairLoneSurrogates(body)).toEqual({
      blocks: [{ type: "p", text: "slut �" }],
      ["n�"]: 1,
      n: 2,
    });
  });

  it("serialises to JSON Postgres accepts", () => {
    const repaired = repairLoneSurrogates({ text: "a\uD83D" });
    expect(JSON.stringify(repaired)).not.toMatch(/\\ud[89ab]/i);
  });

  it("repairs the parsed body before the handler runs", async () => {
    const app = Fastify();
    installSurrogateRepair(app);
    app.post("/echo", async (request) => request.body);
    const res = await app.inject({
      method: "POST",
      url: "/echo?q=%22",
      headers: { "content-type": "application/json" },
      // A raw JSON escape, as a browser would send half an emoji.
      payload: '{"raw":"tekst \\ud83d","ok":"\\ud83d\\ude00"}',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ raw: "tekst �", ok: smile });
    await app.close();
  });
});
