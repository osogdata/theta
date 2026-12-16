import { describe, it, expect } from "vitest";
import { CALLS_KL_PENDING, nameList } from "../messages";
import m from "../messages";

describe("calls messages", () => {
  it("names(…) lists one, two, and many names", () => {
    expect(nameList(["Mette"])).toBe("Mette");
    expect(nameList(["Mette", "Jens"])).toBe("Mette og Jens");
    expect(nameList(["Mette", "Jens", "Ole"])).toBe("Mette, Jens og Ole");
    expect(nameList(["Mette", "Jens", "Ole", "Pia"])).toBe("Mette, Jens og 2 andre");
  });

  it("every key of da is on klPending, and nothing else is", () => {
    expect([...CALLS_KL_PENDING].sort()).toEqual(Object.keys(m.da).sort());
  });
});
