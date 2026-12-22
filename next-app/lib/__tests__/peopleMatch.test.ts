import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contactsFirst,
  foldName,
  matchPeople,
  mentionClosesOnSpace,
  mentionQueryAt,
  queryWords,
} from "../peopleMatch";

/**
 * The cases the backend runs through `people_fold()` (backend/test/people-fold.test.ts):
 * the device and the server must fold every name alike (OSO-2363).
 */
const cases = JSON.parse(
  readFileSync(new URL("../../../backend/test/people-fold-cases.json", import.meta.url), "utf8"),
) as [string, string][];

const person = (id: number, name: string) => ({ id, name });

describe("foldName", () => {
  it.each(cases)("folds %j as people_fold() does", (input, folded) => {
    expect(foldName(input)).toBe(folded);
  });
});

describe("matchPeople", () => {
  const niels = person(1, "Niels Ørbæk Chemnitz");
  const lisa = person(2, "Lisa Jensen");
  const annalisa = person(3, "Annalisa Holm");
  const aase = person(4, "Åse Lisager");
  const people = [niels, lisa, annalisa, aase];

  it("matches the start of any word, in any order", () => {
    expect(matchPeople(people, "chem niels")).toEqual([niels]);
    expect(matchPeople(people, "@chem niels".slice(1))).toEqual([niels]);
    expect(matchPeople(people, "ni ch")).toEqual([niels]);
  });

  it("never matches inside a word, and has no typo tolerance", () => {
    expect(matchPeople(people, "isa")).toEqual([]);
    expect(matchPeople(people, "nils")).toEqual([]);
  });

  it("folds ø/o/oe, æ/ae and å/aa", () => {
    for (const q of ["orbaek", "oerbaek", "ørbæk", "ORBÆK"]) expect(matchPeople(people, q)).toEqual([niels]);
    expect(matchPeople(people, "aase")).toEqual([aase]);
    expect(matchPeople(people, "ase")).toEqual([]);
  });

  it("ranks the name's start, then its first word, then any word, each in the order given", () => {
    // "lisa": Lisa Jensen starts with it; Åse Lisager has it as a later word.
    expect(matchPeople(people, "lisa")).toEqual([lisa, aase]);
    expect(matchPeople([aase, lisa], "lisa jen")).toEqual([lisa]);
    const both = [person(5, "Lisa Marie Jensen"), person(6, "Jens Lisasen"), person(7, "Lisa Jensen")];
    expect(matchPeople(both, "lisa jen").map((p) => p.id)).toEqual([7, 5, 6]);
    expect(matchPeople([person(1, "Anna Holm"), person(2, "Anna Aa")], "anna").map((p) => p.id)).toEqual([1, 2]);
  });

  it("matches nobody for an empty term", () => {
    expect(matchPeople(people, "  ")).toEqual([]);
    expect(queryWords(" - ")).toEqual([]);
  });

  it("matches a few thousand names quickly", () => {
    const many = Array.from({ length: 5000 }, (_, i) => person(i, `Person ${i} Hansen`));
    matchPeople(many, "pe");
    const started = performance.now();
    for (let i = 0; i < 20; i += 1) matchPeople(many, `hansen ${i}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("contactsFirst", () => {
  type Row = { id: number; isContact: boolean; from: string };
  const local: Row[] = [
    { id: 1, isContact: true, from: "local" },
    { id: 2, isContact: true, from: "local" },
  ];
  const isContact = (r: Row) => r.isContact;
  const ids = (rows: Row[]) => rows.map((r) => r.id);

  it("shows the contacts alone before the answer, in a list that offers every contact", () => {
    expect(contactsFirst(local, undefined, { isContact })).toEqual(local);
  });

  it("puts the answer below, once each, the server's row in the contact's place", () => {
    const remote: Row[] = [
      { id: 3, isContact: false, from: "remote" },
      { id: 1, isContact: true, from: "remote" },
    ];
    expect(contactsFirst(local, remote, { current: true, hasMore: true, isContact }).map((r) => `${r.id}${r.from}`)).toEqual([
      "1remote",
      "3remote",
    ]);
  });

  it("drops a contact a certain answer to the term in the field left out, in every list", () => {
    const remote: Row[] = [{ id: 1, isContact: true, from: "remote" }];
    expect(ids(contactsFirst(local, remote, { current: true, isContact }))).toEqual([1]);
    // Cut off among the contacts: cannot tell, keeps them.
    expect(ids(contactsFirst(local, remote, { current: true, hasMore: true, isContact }))).toEqual([1, 2]);
    // An earlier term's answer drops nobody.
    expect(ids(contactsFirst(local, remote, { isContact }))).toEqual([1, 2]);
  });

  it("never shows a contact a list with rules of its own has not confirmed, not even before or without an answer", () => {
    const confirmed = new Set([2]);
    expect(ids(contactsFirst(local, undefined, { confirmed, isContact }))).toEqual([2]);
    // A cut-off answer of contacts alone keeps only the confirmed ones, and adds what it offered.
    const remote: Row[] = [{ id: 1, isContact: true, from: "remote" }];
    expect(ids(contactsFirst(local, remote, { current: true, hasMore: true, confirmed, isContact }))).toEqual([1, 2]);
    expect(ids(contactsFirst(local, [], { current: true, confirmed, isContact }))).toEqual([]);
  });
});

describe("@-tagging across spaces", () => {
  const at = (text: string, open: number | null = null) => mentionQueryAt(text, text.length, open);

  it("finds a one-word query from the text alone", () => {
    expect(at("Hej @chem")).toEqual({ start: 4, query: "chem" });
    expect(at("(@li")).toEqual({ start: 1, query: "li" });
    expect(at("mail@chem")).toBeNull();
  });

  it("continues past a space only a query already open at that @", () => {
    expect(at("Hej @chem ni")).toBeNull();
    expect(at("Hej @chem ni", 4)).toEqual({ start: 4, query: "chem ni" });
    expect(at("Hej @chem ni", 0)).toBeNull();
  });

  it("stops at three words and at a new line", () => {
    expect(at("@a b c", 0)).toEqual({ start: 0, query: "a b c" });
    expect(at("@a b c d", 0)).toBeNull();
    expect(at("@a\nb", 0)).toBeNull();
  });

  it("closes on a space typed when nobody matched, or after the third word", () => {
    expect(mentionClosesOnSpace("chem ", true)).toBe(false);
    expect(mentionClosesOnSpace("chem ", false)).toBe(true);
    expect(mentionClosesOnSpace("a b c ", true)).toBe(true);
    expect(mentionClosesOnSpace("chem", false)).toBe(false);
  });
});
