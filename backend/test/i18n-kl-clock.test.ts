import { describe, expect, it } from "vitest";
import { klCase, klClock } from "../src/lib/i18n.ts";

// A Greenlandic ending on a time follows the Danish reading of it.
describe("klClock", () => {
  it("reads a time on the hour by its hour", () => {
    expect(klClock("11.00", "-mut", "-imut")).toBe("11.00-mut"); // elleve
    expect(klClock("13.00", "-mut", "-imut")).toBe("13.00-imut"); // tretten
    expect(klClock("i morgen 7.00", "-p", "-ip")).toBe("i morgen 7.00-ip"); // syv
  });

  it("reads other times by their minutes, as klCase does", () => {
    expect(klClock("8.30", "-mut", "-imut")).toBe(klCase("8.30", "-mut", "-imut"));
  });
});
