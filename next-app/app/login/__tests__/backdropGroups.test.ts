import { describe, expect, it } from "vitest";
import { BACKDROP_GROUPS, BACKDROP_VALUES, NAMES_PER_VALUE, REPEAT_GAP, groupStream, layoutLines, withoutEmoji } from "../backdropGroups";

/** A seeded PRNG (mulberry32), so a failure reproduces. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("groupStream", () => {
  it("never repeats a name within the next three names", () => {
    const next = groupStream(BACKDROP_GROUPS, REPEAT_GAP, seeded(1));
    const seq = Array.from({ length: 20_000 }, next);
    seq.forEach((name, i) => {
      for (let k = 1; k <= REPEAT_GAP && i + k < seq.length; k++) expect(seq[i + k]).not.toBe(name);
    });
  });

  it("uses every name", () => {
    const next = groupStream(BACKDROP_GROUPS, REPEAT_GAP, seeded(2));
    expect(new Set(Array.from({ length: 5_000 }, next))).toEqual(new Set(BACKDROP_GROUPS));
  });

  it("treats a name listed twice as one", () => {
    const next = groupStream(["a", "b", "a", "c", "d"], REPEAT_GAP, seeded(3));
    const seq = Array.from({ length: 400 }, next);
    seq.forEach((name, i) => expect(seq.slice(i + 1, i + 1 + REPEAT_GAP)).not.toContain(name));
  });

  it("keeps as far apart as a short list allows", () => {
    const next = groupStream(["a", "b"], REPEAT_GAP, seeded(4));
    expect(Array.from({ length: 6 }, next).join("")).toMatch(/^(ab){3}$|^(ba){3}$/);
    expect(groupStream(["solo"])()).toBe("solo");
    expect(groupStream([])()).toBe("");
  });
});

describe("layoutLines", () => {
  it("fills every line past the edge, each starting on a whole name", () => {
    const lines = layoutLines(BACKDROP_GROUPS, 120, 30, seeded(5));
    expect(lines).toHaveLength(30);
    for (const { text } of lines) {
      expect(text.length).toBeGreaterThanOrEqual(120);
      expect(BACKDROP_GROUPS).toContain(text.split(" · ")[0]);
    }
  });

  it("spreads the values among the names and marks where they are", () => {
    const lines = layoutLines(BACKDROP_GROUPS, 120, 30, seeded(6), BACKDROP_VALUES);
    const [lo, hi] = NAMES_PER_VALUE;
    for (const { text, values } of lines) {
      // Between two values on one line: NAMES_PER_VALUE names.
      let sinceValue: number | null = null;
      const marked = new Set(values.map(([a, b]) => text.slice(a, b)));
      for (const v of marked) expect(BACKDROP_VALUES).toContain(v);
      const entries = text.split(" · ");
      expect(BACKDROP_GROUPS).toContain(entries[0]);
      for (const e of entries) {
        if (BACKDROP_VALUES.includes(e)) {
          expect(marked).toContain(e);
          if (sinceValue !== null) {
            expect(sinceValue).toBeGreaterThanOrEqual(lo);
            expect(sinceValue).toBeLessThanOrEqual(hi);
          }
          sinceValue = 0;
        } else if (sinceValue !== null) sinceValue++;
      }
    }
    const shown = lines.flatMap((l) => l.values.map(([a, b]) => l.text.slice(a, b)));
    expect(shown.length).toBeGreaterThan(0);
    // All values in turn before any comes back.
    const first = shown.slice(0, BACKDROP_VALUES.length);
    expect(new Set(first).size).toBe(first.length);
  });

  it("gives empty lines for an empty list instead of looping", () => {
    const empty = { text: "", values: [] };
    expect(layoutLines([], 80, 3)).toEqual([empty, empty, empty]);
    expect(layoutLines([""], 80, 2)).toEqual([empty, empty]);
  });

  it("leaves out emoji, which would draw as broken halves", () => {
    expect(withoutEmoji("Os, der elsker katte 🐈 ")).toBe("Os, der elsker katte");
    expect(withoutEmoji("Be Yourself 🖕🏽💋💅🏽 #Girls")).toBe("Be Yourself #Girls");
    const [line] = layoutLines(["🐈"], 40, 1);
    expect(line.text).toBe("");
    for (const l of layoutLines(BACKDROP_GROUPS, 200, 20, Math.random, BACKDROP_VALUES)) expect(l.text).not.toMatch(/[\uD800-\uDFFF]/);
  });
});
