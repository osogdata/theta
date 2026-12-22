import { describe, expect, it } from "vitest";
import { locationLabel, lookupLocation, searchLocations } from "../locations";

const tokens = (q: string) => searchLocations(q).map((l) => l.token);

describe("Greenland and the Faroes as places (OSO-1753)", () => {
  it.each(["Grønland", "grøn", "Greenland", "Kalaallit", "Nuuk"])("%s finds Greenland first", (q) => {
    expect(tokens(q)[0]).toBe("land:gl");
  });

  it.each(["Færøerne", "Føroyar", "faroe", "Tórshavn"])("%s finds the Faroes first", (q) => {
    expect(tokens(q)[0]).toBe("land:fo");
  });

  it("names each country, and keeps Hele Danmark to Denmark's own words", () => {
    expect(locationLabel(lookupLocation("land:gl")!, "da")).toBe("Grønland");
    expect(locationLabel(lookupLocation("land:fo")!, "en")).toBe("Faroe Islands");
    expect(locationLabel(lookupLocation("land:dk")!, "da")).toBe("Hele Danmark");
    expect(tokens("hele").filter((t) => t.startsWith("land:"))).toEqual(["land:dk"]);
  });
});
