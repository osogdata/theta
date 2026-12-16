import { describe, expect, it } from "vitest";
import { dimsFor } from "../engine";

describe("Bob's squash and stretch", () => {
  it("is 20 by 15 grid pixels at rest", () => {
    expect(dimsFor(1)).toEqual({ w: 20, h: 15 });
  });

  it("gets wider as he squashes and narrower as he stretches", () => {
    const squashed = dimsFor(0.7);
    const stretched = dimsFor(1.2);
    expect(squashed.w).toBeGreaterThan(20);
    expect(squashed.h).toBeLessThan(15);
    expect(stretched.w).toBeLessThan(20);
    expect(stretched.h).toBeGreaterThan(15);
  });
});
