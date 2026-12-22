import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import PLACE_NAMES from "../src/modules/groups/place-names.json" with { type: "json" };
import { placeTokensMatching } from "../src/modules/groups/place-search.ts";

const LOCATIONS = JSON.parse(
  readFileSync(new URL("../../next-app/lib/data/locations.json", import.meta.url), "utf8"),
) as Record<string, { navn: string }>;

describe("placeTokensMatching", () => {
  it("names every place the clients pick from, by the same name", () => {
    expect(PLACE_NAMES).toEqual(
      Object.fromEntries(Object.entries(LOCATIONS).map(([token, e]) => [token, e.navn])),
    );
  });

  it("matches the start of a word in the name, in any case", () => {
    const aalborg = placeTokensMatching("AALBORG");
    expect(aalborg).toEqual(expect.arrayContaining(["kommune:0851", "postnummer:9000"]));
    expect(aalborg).not.toContain("region:1081");
    expect(placeTokensMatching("nordjyl")).toContain("region:1081");
    // Inside a word is not a match: "borg" is not Aalborg.
    expect(placeTokensMatching("borg")).not.toContain("kommune:0851");
  });

  it("finds the groups in Greenland and the Faroes by the country's name", () => {
    expect(placeTokensMatching("Grønland")).toEqual(["land:gl"]);
    expect(placeTokensMatching("færøerne")).toEqual(["land:fo"]);
  });

  it("reads digits as a postnummer prefix", () => {
    expect(placeTokensMatching("900")).toEqual(["postnummer:9000"]);
  });

  it("matches nothing for nothing", () => {
    expect(placeTokensMatching("  ")).toEqual([]);
    expect(placeTokensMatching("zzz")).toEqual([]);
  });

  it("matches nothing for separators alone — not every name with two in a row (\"St. Heddinge\")", () => {
    expect(placeTokensMatching(".")).toEqual([]);
    expect(placeTokensMatching(" - ")).toEqual([]);
  });

  it("finds a place by the label it is shown with: \"9000 Aalborg\", \"Aalborg Kommune\"", () => {
    expect(placeTokensMatching("9000 Aalborg")).toEqual(["postnummer:9000"]);
    expect(placeTokensMatching("Aalborg Kommune")).toEqual(["kommune:0851"]);
  });
});
