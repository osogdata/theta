import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STATE,
  FIRST_VISIT_STATE,
  __resetBegivenhederUrl,
  begivenhederUrlWasWritten,
  copenhagenMidnight,
  effectiveSort,
  hasFilterParams,
  noteBegivenhederUrlWritten,
  readBegivenhederUrl,
  rememberFilters,
  storedFilters,
  timeWindow,
  usableArea,
  writeBegivenhederUrl,
  type BegivenhederState,
} from "../begivenhederUrl";

const read = (qs: string) => readBegivenhederUrl(new URLSearchParams(qs));
const at = (iso: string) => Date.parse(iso);
const window = (state: Partial<BegivenhederState>, now: string) =>
  timeWindow({ time: "upcoming", from: null, to: null, ...state }, at(now));

describe("begivenhederUrl: the address", () => {
  beforeEach(() => __resetBegivenhederUrl());

  it("plain /begivenheder is the defaults, and the defaults write nothing", () => {
    expect(read("")).toEqual(DEFAULT_STATE);
    expect(writeBegivenhederUrl(DEFAULT_STATE)).toBe("");
    expect(hasFilterParams(new URLSearchParams(""))).toBe(false);
    // Opret's old address is not a filter.
    expect(hasFilterParams(new URLSearchParams("opret=1"))).toBe(false);
  });

  it("round-trips every filter", () => {
    const state: BegivenhederState = {
      view: "map",
      whose: "mine",
      place: { kind: "area", token: "postnummer:8000" },
      within: 25,
      time: "weekend",
      from: null,
      to: null,
      sort: "soonest",
    };
    const qs = writeBegivenhederUrl(state);
    expect(qs).toBe("?view=map&mine=1&sted=postnummer:8000&km=25&tid=weekend&sort=tidligst");
    expect(read(qs.slice(1))).toEqual(state);
  });

  it("an order is written only when chosen by hand; a place starts on Nærmest, Tidligere on time", () => {
    const area = { ...DEFAULT_STATE, place: { kind: "area", token: "postnummer:8000" } } as const;
    expect(writeBegivenhederUrl(area)).toBe("?sted=postnummer:8000");
    expect(effectiveSort(area)).toBe("nearest");
    expect(effectiveSort({ ...area, time: "past" })).toBe("soonest");
    expect(effectiveSort({ ...area, time: "past", sort: "nearest" })).toBe("nearest");
    expect(effectiveSort({ ...area, sort: "soonest" })).toBe("soonest");
    expect(effectiveSort(DEFAULT_STATE)).toBe("soonest");
    // An old link's Nærmest still reads; no order is no choice.
    expect(read("sted=postnummer:8000&sort=naermest").sort).toBe("nearest");
    expect(read("sted=postnummer:8000").sort).toBeNull();
    expect(writeBegivenhederUrl({ ...area, sort: "nearest" })).toBe("?sted=postnummer:8000&sort=naermest");
  });

  it("an address hit carries its point and its label", () => {
    const qs = writeBegivenhederUrl({ ...DEFAULT_STATE, place: { kind: "point", lat: 56.15674, lng: 10.21076, label: "Rådhuspladsen 2, 8000 Aarhus C" } });
    // To about 100 m, no closer.
    expect(qs).toContain("lat=56.157&lng=10.211");
    expect(read(qs.slice(1)).place).toEqual({ kind: "point", lat: 56.157, lng: 10.211, label: "Rådhuspladsen 2, 8000 Aarhus C" });
  });

  it("reads only real coordinates and dates", () => {
    expect(read("lat=&lng=").place).toBeNull();
    expect(read("lat=56.1&lng=abc").place).toBeNull();
    expect(read("lat=56.1&lng=1e3").place).toBeNull();
    expect(read("tid=datoer&fra=2026-02-31&til=2026-02-28")).toMatchObject({ from: null, to: "2026-02-28" });
  });

  it("profile and Nær mig are named, never a position", () => {
    expect(writeBegivenhederUrl({ ...DEFAULT_STATE, place: { kind: "profile" } })).toBe("?sted=profil");
    expect(writeBegivenhederUrl({ ...DEFAULT_STATE, place: { kind: "me" } })).toBe("?sted=mig");
    expect(read("sted=profil").place).toEqual({ kind: "profile" });
    expect(read("sted=mig").place).toEqual({ kind: "me" });
  });

  it("an area too coarse for a distance, or unknown, is no place", () => {
    expect(usableArea("kommune:0751")?.type).toBe("kommune");
    expect(usableArea("region:1082")).toBeNull();
    expect(usableArea("land:dk")).toBeNull();
    expect(read("sted=region:1082").place).toBeNull();
    expect(read("sted=nowhere").place).toBeNull();
  });

  it("an order and a distance need a place; dates need Vælg datoer", () => {
    expect(read("sort=naermest&km=50")).toEqual(DEFAULT_STATE);
    expect(read("sort=tidligst")).toEqual(DEFAULT_STATE);
    expect(read("km=7&sted=postnummer:8000").within).toBe(10);
    expect(read("fra=2026-12-20&til=2026-12-24")).toMatchObject({ from: null, to: null });
    expect(read("tid=datoer&fra=2026-12-20&til=nope")).toMatchObject({ time: "dates", from: "2026-12-20", to: null });
    expect(writeBegivenhederUrl({ ...DEFAULT_STATE, sort: "nearest", within: 50 })).toBe("");
  });

  it("Tidligere and Kalender are their own words", () => {
    expect(read("tid=tidligere").time).toBe("past");
    expect(read("view=calendar").view).toBe("calendar");
    expect(read("tid=junk&view=junk")).toMatchObject({ time: "upcoming", view: "list" });
  });

  it("tells its own writes from a link followed to the page", () => {
    expect(begivenhederUrlWasWritten("?mine=1")).toBe(false);
    noteBegivenhederUrlWritten("?mine=1");
    expect(begivenhederUrlWasWritten("?mine=1")).toBe(true);
    expect(begivenhederUrlWasWritten("")).toBe(false);
  });
});

describe("begivenhederUrl: remembered filters", () => {
  beforeEach(() => __resetBegivenhederUrl());

  it("nothing remembered is a first visit", () => {
    expect(storedFilters("")).toBeNull();
    expect(FIRST_VISIT_STATE.place).toEqual({ kind: "profile" });
  });

  it("the defaults, once chosen, are remembered as a choice", () => {
    rememberFilters(DEFAULT_STATE);
    // Node has no localStorage: the tab's memory holds it.
    expect(storedFilters("v=1")).toEqual(DEFAULT_STATE);
    expect(storedFilters("mine=1&tid=weekend&v=1")).toMatchObject({ whose: "mine", time: "weekend" });
  });
});

describe("begivenhederUrl: time windows in Copenhagen", () => {
  it("midnight is 23:00Z in winter and 22:00Z in summer", () => {
    expect(new Date(copenhagenMidnight(2026, 12, 17)).toISOString()).toBe("2026-12-16T23:00:00.000Z");
    expect(new Date(copenhagenMidnight(2026, 7, 1)).toISOString()).toBe("2026-06-30T22:00:00.000Z");
    // A day past the month's end rolls over.
    expect(new Date(copenhagenMidnight(2026, 12, 32)).toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("Kommende sends nothing and Tidligere is past", () => {
    expect(window({ time: "upcoming" }, "2026-12-16T13:00:00Z")).toEqual({});
    expect(window({ time: "past" }, "2026-12-16T13:00:00Z")).toEqual({ past: true });
  });

  it("I dag runs from now to the coming midnight, by Copenhagen's date", () => {
    expect(window({ time: "today" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-12-16T13:00:00.000Z",
      to: "2026-12-16T23:00:00.000Z",
    });
    // 00:30 on the 17th in Copenhagen, still the 16th in UTC.
    expect(window({ time: "today" }, "2026-12-16T23:30:00Z").to).toBe("2026-12-17T23:00:00.000Z");
  });

  it("I dag over the autumn clock change ends at the right midnight", () => {
    // Saturday 24 October 2026, 20:00 summer time; Sunday is 25 hours long.
    expect(window({ time: "today" }, "2026-10-24T18:00:00Z").to).toBe("2026-10-24T22:00:00.000Z");
    expect(window({ time: "today" }, "2026-10-25T11:00:00Z").to).toBe("2026-10-25T23:00:00.000Z");
  });

  it("I weekenden on a weekday is the coming Saturday and Sunday", () => {
    // Wednesday 16 December 2026.
    expect(window({ time: "weekend" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-12-18T23:00:00.000Z",
      to: "2026-12-20T23:00:00.000Z",
    });
    // Friday evening is still the weekday side.
    expect(window({ time: "weekend" }, "2026-12-18T20:00:00Z").from).toBe("2026-12-18T23:00:00.000Z");
  });

  it("I weekenden in the weekend runs from now to Monday", () => {
    expect(window({ time: "weekend" }, "2026-12-19T09:00:00Z")).toEqual({
      from: "2026-12-19T09:00:00.000Z",
      to: "2026-12-20T23:00:00.000Z",
    });
    // Sunday 23:30 in Copenhagen: half an hour of weekend left.
    expect(window({ time: "weekend" }, "2026-12-20T22:30:00Z").to).toBe("2026-12-20T23:00:00.000Z");
  });

  it("I weekenden over the spring clock change ends at Monday's summer-time midnight", () => {
    // Friday 26 March 2027; the clocks go forward on Sunday the 28th.
    expect(window({ time: "weekend" }, "2027-03-26T11:00:00Z")).toEqual({
      from: "2027-03-26T23:00:00.000Z",
      to: "2027-03-28T22:00:00.000Z",
    });
  });

  it("the next 7 and 30 days count from now", () => {
    expect(window({ time: "week" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-12-16T13:00:00.000Z",
      to: "2026-12-23T13:00:00.000Z",
    });
    expect(window({ time: "month" }, "2026-12-16T13:00:00Z").to).toBe("2027-01-15T13:00:00.000Z");
  });

  it("Vælg datoer runs midnight to the midnight after, from now without Fra, either order", () => {
    // 29 March 2026 is the spring clock change.
    expect(window({ time: "dates", from: "2026-03-29", to: "2026-03-29" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-03-28T23:00:00.000Z",
      to: "2026-03-29T22:00:00.000Z",
    });
    expect(window({ time: "dates", from: "2026-12-24", to: "2026-12-20" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-12-19T23:00:00.000Z",
      to: "2026-12-24T23:00:00.000Z",
    });
    expect(window({ time: "dates", from: "2026-12-20", to: null }, "2026-12-16T13:00:00Z")).toEqual({ from: "2026-12-19T23:00:00.000Z" });
    // No Fra is from now, not all of history.
    expect(window({ time: "dates", from: null, to: "2026-12-24" }, "2026-12-16T13:00:00Z")).toEqual({
      from: "2026-12-16T13:00:00.000Z",
      to: "2026-12-24T23:00:00.000Z",
    });
    expect(window({ time: "dates", from: null, to: null }, "2026-12-16T13:00:00Z")).toEqual({ from: "2026-12-16T13:00:00.000Z" });
    // A Til already over is the past back from it: never a window that ends before it begins.
    expect(window({ time: "dates", from: null, to: "2026-12-01" }, "2026-12-16T13:00:00Z")).toEqual({
      to: "2026-12-01T23:00:00.000Z",
      past: true,
    });
  });
});
