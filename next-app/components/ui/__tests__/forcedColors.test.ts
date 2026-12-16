import { describe, expect, it } from "vitest";
import { CHOSEN_FILL, SELECTION_FILL } from "../forcedColors";

/** The classes after `prefix`, which every one of them must carry. */
const under = (classes: string, prefix: string) =>
  classes.split(" ").map((c) => {
    expect(c.startsWith(prefix)).toBe(true);
    return c.slice(prefix.length);
  });

describe("SELECTION_FILL", () => {
  const list = under(SELECTION_FILL.chosen, "forced-colors:");

  it.each([
    ["hover", "forced-colors:enabled:hover:"],
    ["active", "forced-colors:enabled:active:"],
    ["focusVisible", "forced-colors:focus-visible:"],
  ] as const)("%s is the chosen list under its own prefix", (state, prefix) => {
    expect(under(SELECTION_FILL[state], prefix)).toEqual(list);
  });

  it("is all of CHOSEN_FILL's fill and inside rules", () => {
    const chosen = CHOSEN_FILL.split(" ");
    for (const c of SELECTION_FILL.chosen.split(" ")) expect(chosen).toContain(c);
  });
});
