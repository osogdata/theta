import { describe, it, expect } from "vitest";
import { defaultTileColors, initialsOf } from "../tileColors";

describe("a group's picture when it has none", () => {
  it("takes the first letters of the first two words", () => {
    expect(initialsOf("Sønderlundskvarteret Grønne Gårdlaug")).toBe("SG");
    expect(initialsOf("forældre i 3.B")).toBe("FI");
  });

  it("skips punctuation at the start of a word", () => {
    expect(initialsOf("Menutest (Claude)")).toBe("MC");
    expect(initialsOf("«Kor» og venner")).toBe("KO");
  });

  it("takes the first two letters of a one-word name", () => {
    expect(initialsOf("Albumklubben")).toBe("Al");
  });

  it("keeps an emoji whole, and gives one letter when asked", () => {
    expect(initialsOf("🎸 Bandet")).toBe("🎸B");
    expect(initialsOf("Albumklubben", 1)).toBe("A");
    expect(initialsOf("  ")).toBe("");
  });

  it("gives a group the same colours every time, and its neighbour different ones", () => {
    expect(defaultTileColors(47734)).toEqual(defaultTileColors(47734));
    expect(defaultTileColors(47734)).not.toEqual(defaultTileColors(47735));
  });
});
