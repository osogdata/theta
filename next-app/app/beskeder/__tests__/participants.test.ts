import { describe, expect, it } from "vitest";
import type { Conversation, UserSummary } from "@/lib/api/messages";
import {
  conversationTitle,
  otherParticipants,
  participantNames,
  personName,
  titleParticipants,
} from "../participants";

function user(id: number, name: string | null): UserSummary {
  return {
    id: id as UserSummary["id"],
    name,
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    isBot: false,
    nameVerified: false,
  };
}

function roster(...people: [UserSummary, boolean][]): Conversation["participants"] {
  return people.map(([u, isSelf]) => ({ user: u, isSelf }));
}

describe("otherParticipants", () => {
  it("drops the viewer's own seat — the v1 roster includes them", () => {
    const people = roster([user(1, "Anna"), true], [user(2, "Bo"), false]);
    expect(otherParticipants(people).map((u) => u.id)).toEqual([2]);
  });
});

describe("personName", () => {
  it("labels a nameless row rather than rendering an empty string", () => {
    expect(personName(user(3, null), "da")).toBe("Ukendt");
    expect(personName(user(3, "   "), "da")).toBe("Ukendt");
    expect(personName(undefined, "da")).toBe("Ukendt");
  });
});

describe("participantNames", () => {
  it("joins full names, and first names only when asked", () => {
    const people = [user(2, "Bo Bendtsen"), user(3, "Carla Carlsen")];
    expect(participantNames(people, { locale: "da" })).toBe("Bo Bendtsen, Carla Carlsen");
    expect(participantNames(people, { firstNameOnly: true, locale: "da" })).toBe("Bo, Carla");
  });

  it("says so when there is nobody left", () => {
    expect(participantNames([], { locale: "da" })).toBe("Ingen deltagere");
  });
});

describe("conversationTitle", () => {
  const participants = roster(
    [user(1, "Anna Andersen"), true],
    [user(2, "Bo Bendtsen"), false],
    [user(3, "Carla Carlsen"), false],
  );

  it("falls back to the participants when the conversation has no name", () => {
    expect(conversationTitle({ name: null, participants }, { locale: "da" })).toBe(
      "Bo Bendtsen, Carla Carlsen",
    );
  });

  it("uses the name when one was given, and never the viewer's own seat", () => {
    expect(conversationTitle({ name: "Fredagsholdet", participants }, { locale: "da" })).toBe(
      "Fredagsholdet",
    );
  });

  /**
   * The server trims and stores a blank name as `null`, so this only guards an
   * optimistic client-side value — but an empty conversation header is a worse
   * failure than a redundant check.
   */
  it("treats a whitespace-only name as no name at all", () => {
    expect(conversationTitle({ name: "   ", participants }, { locale: "da" })).toBe(
      "Bo Bendtsen, Carla Carlsen",
    );
  });

  it("passes firstNameOnly through to the fallback, and ignores it for a name", () => {
    expect(
      conversationTitle({ name: null, participants }, { firstNameOnly: true, locale: "da" }),
    ).toBe("Bo, Carla");
    expect(
      conversationTitle({ name: "Fredagsholdet" , participants }, { firstNameOnly: true, locale: "da" }),
    ).toBe("Fredagsholdet");
  });
});

describe("conversationTitle — a note to yourself", () => {
  const participants = roster([user(1, "Anna Andersen"), true]);

  it("is you, marked as you, in each language", () => {
    const c = { name: null, participants, isSelfConversation: true };
    expect(conversationTitle(c, { locale: "da" })).toBe("Anna Andersen (dig)");
    expect(conversationTitle(c, { locale: "en" })).toBe("Anna Andersen (you)");
    expect(conversationTitle(c, { firstNameOnly: true, locale: "da" })).toBe("Anna (dig)");
  });

  it("is still nobody when the flag is off — a room everybody else left without a trace", () => {
    expect(conversationTitle({ name: null, participants }, { locale: "da" })).toBe("Ingen deltagere");
  });

  // OSO-1713: started for its link, nobody has come yet.
  it("is a new group chat until an unnamed group has had two others in it, then its people", () => {
    const empty = { name: null, participants, isGroup: true, formerParticipants: [], deletedParticipantCount: 0 };
    const bo = { user: user(2, "Bo Bendtsen"), isSelf: false };
    const carla = { user: user(3, "Carla Carlsen"), isSelf: false };
    expect(conversationTitle(empty, { locale: "da" })).toBe("Ny gruppesamtale");
    expect(conversationTitle(empty, { locale: "en" })).toBe("New group chat");
    expect(conversationTitle({ ...empty, name: "Fredagsholdet" }, { locale: "da" })).toBe("Fredagsholdet");
    // One other: still not "Bo Bendtsen", which is what the 1:1 with Bo is called.
    const withBo = { ...empty, participants: [...participants, bo] };
    expect(conversationTitle(withBo, { locale: "da" })).toBe("Ny gruppesamtale");
    expect(conversationTitle({ ...empty, formerParticipants: [bo] }, { locale: "da" })).toBe("Ny gruppesamtale");
    // Two: the people, as any unnamed group.
    expect(conversationTitle({ ...empty, participants: [...participants, bo, carla] }, { locale: "da" })).toBe(
      "Bo Bendtsen, Carla Carlsen",
    );
    // Two have been here, one has left: a group that had its people keeps their names.
    expect(conversationTitle({ ...withBo, formerParticipants: [carla] }, { locale: "da" })).toBe("Bo Bendtsen");
    expect(conversationTitle({ ...empty, formerParticipants: [bo, carla] }, { locale: "da" })).toBe("Bo Bendtsen, Carla Carlsen");
    // A 1:1 is its person, as always.
    expect(conversationTitle({ ...withBo, isGroup: false }, { locale: "da" })).toBe("Bo Bendtsen");
  });
});

describe("titleParticipants", () => {
  const me = user(1, "Anna Andersen");
  const bo = user(2, "Bo Bendtsen");

  it("names whoever LEFT once nobody else is here, and says so", () => {
    const conversation = {
      name: null,
      participants: roster([me, true]),
      formerParticipants: roster([bo, false]),
    };
    expect(titleParticipants(conversation)).toEqual({ users: [bo], allLeft: true, deleted: false });
    expect(conversationTitle(conversation, { locale: "da" })).toBe("Bo Bendtsen");
  });

  it("keeps to the people still here while there are any", () => {
    const carla = user(3, "Carla Carlsen");
    expect(
      titleParticipants({
        participants: roster([me, true], [carla, false]),
        formerParticipants: roster([bo, false]),
      }),
    ).toEqual({ users: [carla], allLeft: false, deleted: false });
  });

  it("is with “Slettet bruger”, who has left, once the one who left deleted their account", () => {
    const conversation = {
      name: null,
      participants: roster([me, true]),
      formerParticipants: [],
      deletedParticipantCount: 1,
    };
    expect(titleParticipants(conversation)).toEqual({ users: [], allLeft: true, deleted: true });
    expect(conversationTitle(conversation, { locale: "da" })).toBe("Slettet bruger");
    expect(conversationTitle(conversation, { locale: "en" })).toBe("Deleted user");
  });
});
