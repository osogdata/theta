import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { hashToken } from "../src/auth/tokens.ts";
import { resetConfig } from "../src/config.ts";
import { withData } from "../src/data/index.ts";
import { expandInviteToken } from "../src/modules/auth/tokens.ts";
import { joinThroughConversationLink } from "../src/routes/v1/conversation-invite-links.ts";
import { MAX_PARTICIPANTS, findUntouchedPairGroup } from "../src/data/dms.ts";
import { runCompleteHeldJob } from "../src/modules/notifications/held-sweep.ts";
import { completeHeld } from "../src/routes/v1/verification-completion.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, uniq, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * A group conversation's invite link, and removing somebody — OSO-1713.
 *
 * What this file pins, each of which the feature is wrong without:
 *
 *  1. "GROUP" IS A STORED FACT. A named conversation with nobody in it yet is
 *     a group and not a note to yourself; a group stays one when it shrinks.
 *  2. A 1:1 HAS NO LINK, and the link routes refuse on `can.inviteLink`.
 *  3. THE LINK CARRIES ITS CREATOR'S STANDING: revoked, its creator gone or
 *     sanctioned, it resolves nowhere.
 *  4. A DEAD LINK NEVER SAYS WHY. A removed joiner, a blocked joiner and a
 *     blocked creator get the unknown token's 404, byte for byte.
 *  5. JOINING is idempotent, seats `accepted` as an add by the link's
 *     creator, lets somebody who left back in and somebody removed not.
 *  6. AN UNVERIFIED JOIN IS KEPT and runs on verification; an account made
 *     through the link is seated nowhere until its address is proven.
 *  7. REMOVING is any accepted participant's, never silent, and final until
 *     somebody adds the person back by hand.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
const cookies = new Map<number, string>();
const CLIENT = { "x-theta-client": "theta-test/1.0" };
let keyCounter = 0;

type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;
type Conv = {
  id: number;
  name: string | null;
  isGroup: boolean;
  isSelfConversation: boolean;
  participantCount: number;
  hasUnseenActivity: boolean;
  lastMessage: unknown;
  participants: { user: { id: number } }[];
  formerParticipants: { user: { id: number } }[];
  can: Record<string, boolean>;
};
type Msg = { kind: string; actionCode: string | null; actionText: string | null; author: { id: number } | null };

const data = <T>(res: Res) => res.json<{ data: T }>().data;
const code = (res: Res) => res.json<{ error?: { code?: string } }>().error?.code;
/** Byte-identical but for the request id, which is per request by design. */
const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

async function person(name: string): Promise<SeededUser> {
  const user = await createUser({ name });
  cookies.set(user.id, await signIn(user.id));
  return user;
}

function req(
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
  url: string,
  who: SeededUser | null,
  body?: unknown,
): Promise<Res> {
  keyCounter += 1;
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...(method === "GET" ? {} : { ...CLIENT, "idempotency-key": `cil-${keyCounter}-${uniq("k")}` }),
      ...(who ? { cookie: cookies.get(who.id)! } : {}),
    },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

/** A named group conversation started by `creator`, the others added by hand and accepted. */
async function groupChat(creator: SeededUser, others: SeededUser[] = [], name = "Vennerne"): Promise<Conv> {
  const created = await req("POST", "/conversations", creator, { recipientUserIds: [], name });
  expect(created.statusCode, created.body).toBe(201);
  const conv = data<Conv>(created);
  if (others.length > 0) {
    const added = await req("POST", `/conversations/${conv.id}/participants`, creator, {
      userIds: others.map((u) => u.id),
    });
    expect(added.statusCode, added.body).toBe(200);
    for (const other of others) {
      expect((await req("POST", `/conversations/${conv.id}/accept`, other)).statusCode).toBe(200);
    }
  }
  return conv;
}

/** Make the conversation's link as `who` and answer its short token. */
async function linkToken(conversationId: number, who: SeededUser): Promise<string> {
  const made = await req("POST", `/conversations/${conversationId}/invite-link`, who);
  expect(made.statusCode, made.body).toBe(201);
  const minted = await req("POST", `/conversations/${conversationId}/invite-link/link`, who);
  expect(minted.statusCode, minted.body).toBe(200);
  const url = data<{ url: string }>(minted).url;
  expect(url).toContain("/invitationer/samtale/");
  return url.split("/invitationer/samtale/")[1]!;
}

const tokenRead = (token: string, who: SeededUser | null) =>
  req("GET", `/conversation-invite-links/token/${token}`, who);
const join = (token: string, who: SeededUser) =>
  req("POST", `/conversation-invite-links/token/${token}/join`, who);

const seat = async (conversationId: number, userId: number) =>
  (
    await admin<{ state: string; added_by_id: string | null; removed_at: Date | null }[]>`
      SELECT state, added_by_id, removed_at FROM conversation_participants
       WHERE conversation_id = ${conversationId} AND user_id = ${userId}`
  )[0] ?? null;

async function thread(conversationId: number, who: SeededUser): Promise<Msg[]> {
  const res = await req("GET", `/conversations/${conversationId}/messages`, who);
  expect(res.statusCode, res.body).toBe(200);
  return data<Msg[]>(res);
}

function requiredFrom(date: string | null): void {
  if (date == null) delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  else process.env.THETA_VERIFICATION_REQUIRED_FROM = date;
  resetConfig();
}

async function verify(userId: number): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  requiredFrom(null);
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

describe("a group conversation is a stored fact", () => {
  it("starts one with a name, nobody else and nothing said: a group, not a note to yourself", async () => {
    const anna = await person("Anna Andersen");
    const created = await req("POST", "/conversations", anna, { recipientUserIds: [], name: "  Vennerne  " });
    expect(created.statusCode, created.body).toBe(201);
    const conv = data<Conv>(created);
    expect(conv).toMatchObject({
      name: "Vennerne",
      isGroup: true,
      isSelfConversation: false,
      participantCount: 1,
      lastMessage: null,
    });
    expect(conv.can).toMatchObject({
      inviteLink: true,
      addParticipants: true,
      rename: true,
      leave: true,
      removeParticipants: true,
    });
    expect(await thread(conv.id, anna)).toEqual([]);

    // "Ny besked" to yourself does not land in it.
    const self = await req("GET", `/users/${anna.id}/messaging`, anna);
    expect(data<{ conversationId: number | null }>(self).conversationId).toBeNull();
  });

  it("starts one outright (startAsGroup): no name, nobody, nothing said, and never a note to yourself", async () => {
    const anna = await person("Anna Andersen");
    const created = await req("POST", "/conversations", anna, { recipientUserIds: [], startAsGroup: true });
    expect(created.statusCode, created.body).toBe(201);
    const conv = data<Conv>(created);
    expect(conv).toMatchObject({
      name: null,
      isGroup: true,
      isSelfConversation: false,
      participantCount: 1,
      lastMessage: null,
    });
    expect(conv.can).toMatchObject({ inviteLink: true, addParticipants: true, rename: true });
    expect(await thread(conv.id, anna)).toEqual([]);
    // Its link works right away.
    expect((await tokenRead(await linkToken(conv.id, anna), null)).statusCode).toBe(200);

    // "Ny besked" to yourself is not it: there is none yet, and the one made is another.
    const self = await req("GET", `/users/${anna.id}/messaging`, anna);
    expect(data<{ conversationId: number | null }>(self).conversationId).toBeNull();
    const note = data<Conv>(
      await req("POST", "/conversations", anna, { recipientUserIds: [anna.id], bodyMarkdown: "Husk" }),
    );
    expect(note.id).not.toBe(conv.id);
    expect(note).toMatchObject({ isSelfConversation: true, isGroup: false });
    expect(
      data<{ conversationId: number | null }>(await req("GET", `/users/${anna.id}/messaging`, anna)).conversationId,
    ).toBe(note.id);
  });

  it("starts a group beside a 1:1 (startAsGroup with one recipient), silent, seated by prior contact", async () => {
    const [anna, bo, eva] = await Promise.all([person("Anna A"), person("Bo B"), person("Eva E")]);
    // Anna and Bo have a 1:1, and Bo has answered: prior contact.
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej Bo" }),
    );
    expect((await req("POST", `/conversations/${one.id}/accept`, bo!)).statusCode).toBe(200);
    const before = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications`;

    const created = await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], startAsGroup: true });
    expect(created.statusCode, created.body).toBe(201);
    const group = data<Conv>(created);
    expect(group.id).not.toBe(one.id);
    expect(group).toMatchObject({ isGroup: true, name: null, participantCount: 2, lastMessage: null });
    expect(group.can.inviteLink).toBe(true);
    expect((await seat(group.id, bo!.id))!.state).toBe("accepted");
    // Nothing is written and nobody is told.
    expect(await thread(group.id, anna!)).toEqual([]);
    expect(await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications`).toEqual(before);

    // The pair's 1:1 is still the pair's 1:1: found from the profile, history where it was.
    for (const [me, other] of [[anna!, bo!], [bo!, anna!]] as const) {
      const found = await req("GET", `/users/${other.id}/messaging`, me);
      expect(data<{ conversationId: number | null }>(found).conversationId).toBe(one.id);
    }
    expect(data<Conv>(await req("GET", `/conversations/${one.id}`, anna!)).isGroup).toBe(false);
    expect((await thread(one.id, bo!)).length).toBe(1);

    // A stranger gets no silent request: refused, by name, and nothing is made.
    const made = async () =>
      (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM conversations`)[0]!.n;
    const count = await made();
    const silent = await req("POST", "/conversations", anna!, {
      recipientUserIds: [bo!.id, eva!.id],
      startAsGroup: true,
      name: "Kom og vær med",
    });
    expect(silent.statusCode).toBe(403);
    const sentence = silent.json<{ error: { message: string } }>().error.message;
    expect(sentence).toContain("Eva E");
    expect(sentence).not.toContain("Bo B");
    expect(sentence).not.toContain("—");
    expect(await made()).toBe(count);

    // A block is not what decides it, either way. A stranger who has blocked
    // Anna is refused exactly as one who has not...
    const fay = await person("Fay F");
    expect((await req("PUT", `/me/blocks/${anna!.id}`, fay)).statusCode).toBeLessThan(300);
    const refusal = async (who: SeededUser) => {
      const res = await req("POST", "/conversations", anna!, { recipientUserIds: [who.id], startAsGroup: true });
      return [res.statusCode, strip(res.body).replace(/Eva E|Fay F/g, "X")] as const;
    };
    expect(await refusal(fay)).toEqual(await refusal(eva!));
    expect((await refusal(fay))[0]).toBe(403);
    // ...and somebody Anna writes with is let in silently whether or not
    // they have blocked her, and the block shows nowhere: she gets the
    // untouched group from before it, his seat there as it was.
    expect((await req("PUT", `/me/blocks/${anna!.id}`, bo!)).statusCode).toBeLessThan(300);
    const blockedKnown = await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], startAsGroup: true });
    expect(blockedKnown.statusCode, blockedKnown.body).toBe(201);
    expect(data<Conv>(blockedKnown).id).toBe(group.id);
    expect((await seat(group.id, bo!.id))!.state).toBe("accepted");

    // With a first message a stranger is seated as a request, as in any group conversation.
    const withStranger = data<Conv>(
      await req("POST", "/conversations", anna!, {
        recipientUserIds: [eva!.id],
        startAsGroup: true,
        bodyMarkdown: "Hej Eva, vil du være med?",
      }),
    );
    expect((await seat(withStranger.id, eva!.id))!.state).toBe("pending");
    // And with no 1:1 between them there is still none: the group is not one.
    expect(
      data<{ conversationId: number | null }>(await req("GET", `/users/${eva!.id}/messaging`, anna!)).conversationId,
    ).toBeNull();
  });

  /** Two people with an answered 1:1 (prior contact), and "Del et link" pressed in it. */
  async function linkPair() {
    const [anna, bo] = await Promise.all([person("Anna A"), person("Bo B")]);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej Bo" }),
    );
    expect((await req("POST", `/conversations/${one.id}/accept`, bo!)).statusCode).toBe(200);
    const press = async (who = anna!, other = bo!) => {
      const res = await req("POST", "/conversations", who, { recipientUserIds: [other.id], startAsGroup: true });
      expect(res.statusCode, res.body).toBe(201);
      return data<Conv>(res);
    };
    return { anna: anna!, bo: bo!, one, press };
  }

  it("answers the same untouched group when the link is asked for again in a 1:1", async () => {
    const { anna, bo, one, press } = await linkPair();
    const first = await press();
    const again = await press();
    expect(again.id).toBe(first.id);
    expect(again.id).not.toBe(one.id);
    expect(again).toMatchObject({ isGroup: true, name: null, participantCount: 2, lastMessage: null });
    expect(await thread(first.id, anna)).toEqual([]);

    // Its link is the same link too: `replace: false` answers the live one.
    const link = await req("POST", `/conversations/${first.id}/invite-link`, anna, { replace: false });
    expect(link.statusCode, link.body).toBe(201);
    const relinked = await req("POST", `/conversations/${(await press()).id}/invite-link`, anna, { replace: false });
    expect(relinked.statusCode, relinked.body).toBe(201);
    expect(data<{ id: number }>(relinked).id).toBe(data<{ id: number }>(link).id);
    expect(
      await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM conversation_invite_links WHERE conversation_id = ${first.id}`,
    ).toEqual([{ n: 1 }]);

    // Bo's press finds it as well: his seat is accepted, and it is the same two people.
    expect((await press(bo, anna)).id).toBe(first.id);

    // Presses at once, from both of them, make one group...
    const fresh = await linkPair();
    const [a, ...rest] = await Promise.all([
      fresh.press(),
      fresh.press(fresh.bo, fresh.anna),
      fresh.press(),
      fresh.press(fresh.bo, fresh.anna),
    ]);
    expect(rest.map((c) => c.id)).toEqual([a!.id, a!.id, a!.id]);
    // ...because a press waits for the pair's lock: while Bo's lookup is
    // still inside its transaction, Anna's press does not get past it.
    const raced = await linkPair();
    let letGo = false;
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const holder = withData({ id: raced.bo.id, isStaff: false }, async (ctx) => {
      expect(await findUntouchedPairGroup(ctx, raced.anna.id)).toBeNull();
      holding();
      await new Promise((resolve) => setTimeout(resolve, 300));
      letGo = true;
    });
    await held;
    const waited = await raced.press();
    expect(letGo).toBe(true);
    await holder;
    expect((await raced.press(raced.bo, raced.anna)).id).toBe(waited.id);

    // The newest, when the pair has several: a second one made while the
    // first had a name, and the name then gone again.
    await admin`UPDATE conversations SET name = 'dm1.x' WHERE id = ${a!.id}`;
    const second = await fresh.press();
    expect(second.id).not.toBe(a!.id);
    await admin`UPDATE conversations SET name = NULL WHERE id = ${a!.id}`;
    expect((await fresh.press()).id).toBe(second.id);
  });

  it("makes a new group once the first is no longer just the two of them, untouched", async () => {
    const touches: [string, (c: { anna: SeededUser; bo: SeededUser; id: number }) => Promise<unknown>][] = [
      ["a message", ({ anna, id }) => req("POST", `/conversations/${id}/messages`, anna, { bodyMarkdown: "Hej" })],
      ["a name", ({ anna, id }) => req("PATCH", `/conversations/${id}`, anna, { name: "Vennerne" })],
      ["a name, nothing written", ({ id }) =>
        admin`UPDATE conversations SET name = 'dm1.x' WHERE id = ${id}`],
      ["a system line alone", ({ id }) =>
        admin`INSERT INTO messages (conversation_id, kind, action_code, seq, published_at)
              VALUES (${id}, 'system', 'user_left', 1, now())`],
      ["a third person", async ({ anna, id }) => {
        const cy = await person("Cy C");
        return req("POST", `/conversations/${id}/participants`, anna, { userIds: [cy.id] });
      }],
      ["a third person who left, nothing written", async ({ id }) => {
        const cy = await person("Cy C");
        return admin`INSERT INTO conversation_participants (conversation_id, user_id, state, left_at)
                     VALUES (${id}, ${cy.id}, 'left', now())`;
      }],
      ["the other leaving", ({ bo, id }) => req("POST", `/conversations/${id}/leave`, bo)],
      ["the other removed", ({ anna, bo, id }) => req("DELETE", `/conversations/${id}/participants/${bo.id}`, anna)],
      ["the other gone, nothing written", ({ bo, id }) =>
        admin`UPDATE conversation_participants SET state = 'left', left_at = now()
               WHERE conversation_id = ${id} AND user_id = ${bo.id}`],
      ["the caller's own seat not accepted", ({ anna, id }) =>
        admin`UPDATE conversation_participants SET state = 'left', left_at = now()
               WHERE conversation_id = ${id} AND user_id = ${anna.id}`],
    ];
    for (const [what, touch] of touches) {
      const { anna, bo, press } = await linkPair();
      const first = await press();
      expect((await press()).id, what).toBe(first.id);
      const res = await touch({ anna, bo, id: first.id });
      if (res && typeof res === "object" && "statusCode" in res) {
        expect((res as Res).statusCode, `${what}: ${(res as Res).body}`).toBeLessThan(300);
      }
      const next = await press();
      expect(next.id, what).not.toBe(first.id);
      // And the new one is what the press after that gets.
      expect((await press()).id, what).toBe(next.id);
    }
  });

  it("reuses nothing for a named, spoken or wider ask, and refuses as a fresh create does", async () => {
    const { anna, bo, press } = await linkPair();
    const first = await press();
    const made = async (body: object) => {
      const res = await req("POST", "/conversations", anna, body);
      expect(res.statusCode, res.body).toBe(201);
      return data<Conv>(res).id;
    };
    expect(await made({ recipientUserIds: [bo.id], startAsGroup: true, name: "Vennerne" })).not.toBe(first.id);
    expect(await made({ recipientUserIds: [bo.id], startAsGroup: true, bodyMarkdown: "Hej" })).not.toBe(first.id);
    expect(await made({ recipientUserIds: [bo.id], bodyMarkdown: "Hej" })).not.toBe(first.id);
    expect(await made({ recipientUserIds: [], startAsGroup: true })).not.toBe(first.id);
    expect((await press()).id).toBe(first.id);

    // Bo now takes messages from shared groups only, and they share none:
    // refused as a fresh create is, though the untouched group is there.
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${bo.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    const refused = await req("POST", "/conversations", anna, { recipientUserIds: [bo.id], startAsGroup: true });
    expect(refused.statusCode, refused.body).toBe(403);
    await admin`UPDATE user_profiles SET dm_shared_groups_only = false WHERE user_id = ${bo.id}`;
    expect((await press()).id).toBe(first.id);

  });

  it("tells the sender nothing of a decline or a block: the same group either way", async () => {
    // Bo declines the group, silently: Anna's next press is the same group, his seat untouched.
    const declined = await linkPair();
    const g1 = await declined.press();
    expect((await req("POST", `/conversations/${g1.id}/decline`, declined.bo)).statusCode).toBeLessThan(300);
    expect((await seat(g1.id, declined.bo.id))!.state).toBe("declined");
    expect((await declined.press()).id).toBe(g1.id);
    expect((await seat(g1.id, declined.bo.id))!.state).toBe("declined");

    // Bo blocks Anna after the group was made: the same group, his seat as it was.
    const after = await linkPair();
    const g2 = await after.press();
    expect((await req("PUT", `/me/blocks/${after.anna.id}`, after.bo)).statusCode).toBeLessThan(300);
    expect((await after.press()).id).toBe(g2.id);
    expect((await seat(g2.id, after.bo.id))!.state).toBe("accepted");

    // Bo blocked Anna before any press: the first makes the group with his
    // silent `declined` seat, and every later press is that one group, as
    // it is for somebody who is not blocked. The block declines his seat in
    // the 1:1, their only contact, and he had written in it: that still
    // counts, so the silent create is not refused now where it was not before.
    const before = await linkPair();
    expect(
      (await req("POST", `/conversations/${before.one.id}/messages`, before.bo, { bodyMarkdown: "Hej Anna" }))
        .statusCode,
    ).toBeLessThan(300);
    expect((await req("PUT", `/me/blocks/${before.anna.id}`, before.bo)).statusCode).toBeLessThan(300);
    const g3 = await before.press();
    expect((await seat(g3.id, before.bo.id))!.state).toBe("declined");
    expect((await before.press()).id).toBe(g3.id);
    expect((await before.press()).id).toBe(g3.id);
    expect((await seat(g3.id, before.bo.id))!.state).toBe("declined");
    const seats = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM conversation_participants WHERE conversation_id = ${g3.id}`;
    expect(seats).toEqual([{ n: 2 }]);
    expect((await seat(before.one.id, before.bo.id))!.state).toBe("declined");

    // And a block makes nobody known: a stranger who has blocked Anna is
    // refused word for word as a stranger who has not, a request sent and all.
    const [eva, fay] = await Promise.all([person("Eva E"), person("Fay F")]);
    for (const who of [eva!, fay!]) {
      const sent = await req("POST", "/conversations", before.anna, { recipientUserIds: [who.id], bodyMarkdown: "Hej" });
      expect(sent.statusCode, sent.body).toBe(201);
    }
    expect((await req("PUT", `/me/blocks/${before.anna.id}`, fay!)).statusCode).toBeLessThan(300);
    const refusal = async (who: SeededUser) => {
      const res = await req("POST", "/conversations", before.anna, { recipientUserIds: [who.id], startAsGroup: true });
      return [res.statusCode, strip(res.body).replace(/Eva E|Fay F/g, "X")] as const;
    };
    expect(await refusal(fay!)).toEqual(await refusal(eva!));
    expect((await refusal(fay!))[0]).toBe(403);
  });

  it("counts prior contact the same through a block, an unblock and a decline", async () => {
    /** A silent create that never reuses (it has a name): the refusal's own answer, and Bo's seat. */
    const silent = async (anna: SeededUser, bo: SeededUser) => {
      const res = await req("POST", "/conversations", anna, {
        recipientUserIds: [bo.id],
        startAsGroup: true,
        name: "Vennerne",
      });
      return [res.statusCode, res.statusCode === 201 ? (await seat(data<Conv>(res).id, bo.id))!.state : null];
    };
    /** Their only contact is the 1:1, and Bo has written in it. */
    const wrote = async () => {
      const pair = await linkPair();
      const sent = await req("POST", `/conversations/${pair.one.id}/messages`, pair.bo, { bodyMarkdown: "Hej Anna" });
      expect(sent.statusCode, sent.body).toBeLessThan(300);
      return pair;
    };
    const block = async (by: SeededUser, whom: SeededUser, method: "PUT" | "DELETE" = "PUT") =>
      expect((await req(method, `/me/blocks/${whom.id}`, by)).statusCode).toBeLessThan(300);

    // Blocked: let through, his seat the silent `declined`. Unblocked again,
    // his 1:1 seat stays declined and he is still somebody she writes with:
    // not refused, and seated as a contact, never as a request.
    const first = await wrote();
    await block(first.bo, first.anna);
    expect(await silent(first.anna, first.bo)).toEqual([201, "declined"]);
    await block(first.bo, first.anna, "DELETE");
    expect((await seat(first.one.id, first.bo.id))!.state).toBe("declined");
    expect(await silent(first.anna, first.bo)).toEqual([201, "accepted"]);

    // Blocked, unblocked and blocked again, with nothing made in between: as the first block.
    const second = await wrote();
    await block(second.bo, second.anna);
    await block(second.bo, second.anna, "DELETE");
    await block(second.bo, second.anna);
    expect(await silent(second.anna, second.bo)).toEqual([201, "declined"]);

    // No block at all: Bo answered Anna's 1:1 and then declined it. Still
    // contact, in the profile's answer too.
    const [anna, bo, cy] = await Promise.all([person("Anna A"), person("Bo B"), person("Cy C")]);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej Bo" }),
    );
    expect(
      (await req("POST", `/conversations/${one.id}/messages`, bo!, { bodyMarkdown: "Hej" })).statusCode,
    ).toBeLessThan(300);
    const asks = async (who: SeededUser) =>
      data<{ firstMessageIsRequest: boolean }>(await req("GET", `/users/${who.id}/messaging`, anna!))
        .firstMessageIsRequest;
    expect((await req("POST", `/conversations/${one.id}/decline`, bo!)).statusCode).toBeLessThan(300);
    expect((await seat(one.id, bo!.id))!.state).toBe("declined");
    expect(await silent(anna!, bo!)).toEqual([201, "accepted"]);

    // Declining without ever having written is no contact: Cy was only asked.
    const toCy = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [cy!.id], bodyMarkdown: "Hej Cy" }),
    );
    expect((await req("POST", `/conversations/${toCy.id}/decline`, cy!)).statusCode).toBeLessThan(300);
    const refusedCy = await req("POST", "/conversations", anna!, { recipientUserIds: [cy!.id], startAsGroup: true });
    expect(refusedCy.statusCode).toBe(403);
    expect(refusedCy.json<{ error: { message: string } }>().error.message).toContain("Cy C");
    expect(refusedCy.json<{ error: { message: string } }>().error.message).toMatch(/ikke skrevet med/);

    // A GROUP CONVERSATION IS NO CONTACT, accepted and written in or not:
    // only a 1:1 is. Dan and Eva share one with Anna and both answered it;
    // Anna's first message to either is still a request.
    const [dan, eva] = await Promise.all([person("Dan D"), person("Eva E")]);
    const room = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [dan!.id, eva!.id], bodyMarkdown: "Hej begge" }),
    );
    for (const who of [dan!, eva!]) {
      expect(
        (await req("POST", `/conversations/${room.id}/messages`, who, { bodyMarkdown: "Hej" })).statusCode,
      ).toBeLessThan(300);
      expect((await seat(room.id, who.id))!.state).toBe("accepted");
      expect(await asks(who)).toBe(true);
    }
    const toDan = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [dan!.id], bodyMarkdown: "Hej Dan" }),
    );
    expect((await seat(toDan.id, dan!.id))!.state).toBe("pending");
    // And between the two of them, in either direction.
    const evaToDan = data<Conv>(
      await req("POST", "/conversations", eva!, { recipientUserIds: [dan!.id], bodyMarkdown: "Hej Dan" }),
    );
    expect((await seat(evaToDan.id, dan!.id))!.state).toBe("pending");

    // WRITTEN IN AN EARLIER SEATING is no contact, in a 1:1 too. Bo wrote in
    // Anna's 1:1, left it, and Anna added him back: a request if he has not
    // blocked her, a silent `declined` seat if he has. Both answer alike.
    const readded = async (blocks: boolean) => {
      const pair = await wrote();
      expect((await req("POST", `/conversations/${pair.one.id}/leave`, pair.bo)).statusCode).toBe(200);
      if (blocks) await block(pair.bo, pair.anna);
      const back = await req("POST", `/conversations/${pair.one.id}/participants`, pair.anna, { userIds: [pair.bo.id] });
      expect(back.statusCode, back.body).toBe(200);
      expect((await seat(pair.one.id, pair.bo.id))!.state).toBe(blocks ? "declined" : "pending");
      const res = await req("POST", "/conversations", pair.anna, { recipientUserIds: [pair.bo.id], startAsGroup: true });
      return [res.statusCode, strip(res.body).replace(/Bo B\w*/g, "X")] as const;
    };
    const notBlocked = await readded(false);
    expect(notBlocked[0]).toBe(403);
    expect(await readded(true)).toEqual(notBlocked);
  });

  it("still needs somebody or a name, and a first message for the people it names", async () => {
    const anna = await person("Anna Andersen");
    const bo = await person("Bo Berg");
    expect((await req("POST", "/conversations", anna, { recipientUserIds: [] })).statusCode).toBe(422);
    expect((await req("POST", "/conversations", anna, { recipientUserIds: [], name: "   " })).statusCode).toBe(422);
    const noBody = await req("POST", "/conversations", anna, { recipientUserIds: [bo.id], name: "Vennerne" });
    expect(code(noBody)).toBe("bodyEmpty");
    // `startAsGroup: false` is the same as leaving it out.
    expect(
      (await req("POST", "/conversations", anna, { recipientUserIds: [], startAsGroup: false })).statusCode,
    ).toBe(422);
    expect(
      code(await req("POST", "/conversations", anna, { recipientUserIds: [bo.id], startAsGroup: false })),
    ).toBe("bodyEmpty");
    // And a plain message to one person is the 1:1 it always was.
    const plain = data<Conv>(
      await req("POST", "/conversations", anna, { recipientUserIds: [bo.id], bodyMarkdown: "Hej" }),
    );
    expect(plain).toMatchObject({ isGroup: false, participantCount: 2 });
    expect(plain.can.inviteLink).toBe(false);
  });

  it("stays a group when it shrinks and when its name is cleared", async () => {
    const [anna, bo, cy] = await Promise.all([person("Anna A"), person("Bo B"), person("Cy C")]);
    const started = await req("POST", "/conversations", anna, {
      recipientUserIds: [bo!.id, cy!.id],
      bodyMarkdown: "Hej begge",
    });
    const conv = data<Conv>(started);
    expect(conv.isGroup).toBe(true);
    expect((await req("POST", `/conversations/${conv.id}/leave`, cy!)).statusCode).toBe(200);

    const after = data<Conv>(await req("GET", `/conversations/${conv.id}`, anna!));
    expect(after).toMatchObject({ isGroup: true, participantCount: 2, name: null });
    // Renameable without a name and with two seats: it never became a 1:1.
    expect(after.can.rename).toBe(true);
    expect(after.can.inviteLink).toBe(true);
  });

  it("never grows a 1:1 into one: a third person is refused, and it starts a group instead", async () => {
    const [anna, bo, cy] = await Promise.all([person("Anna A"), person("Bo B"), person("Cy C")]);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej" }),
    );
    expect(one.isGroup).toBe(false);
    expect(one.can).toMatchObject({ addParticipants: false, startGroup: true, inviteLink: false });
    const grown = await req("POST", `/conversations/${one.id}/participants`, anna!, { userIds: [cy!.id] });
    expect(grown.statusCode).toBe(403);
    expect(data<Conv>(await req("GET", `/conversations/${one.id}`, anna!))).toMatchObject({
      isGroup: false,
      participantCount: 2,
    });
    // Bo has not answered yet: a request does not start groups either.
    expect(data<Conv>(await req("GET", `/conversations/${one.id}`, bo!)).can.startGroup).toBe(false);
    // And once Bo has left there is nobody to start one with.
    expect((await req("POST", `/conversations/${one.id}/leave`, bo!)).statusCode).toBe(200);
    expect(data<Conv>(await req("GET", `/conversations/${one.id}`, anna!)).can.startGroup).toBe(false);
    // A group conversation is never `startGroup`: it adds people itself.
    const group = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id, cy!.id], bodyMarkdown: "Hej" }),
    );
    expect(group.can).toMatchObject({ addParticipants: true, startGroup: false });
  });

  it("backfills every conversation that ever held more than two seats, or holds a name", async () => {
    const [anna, bo, cy] = await Promise.all([person("Anna A"), person("Bo B"), person("Cy C")]);
    const three = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id, cy!.id], bodyMarkdown: "Hej" }),
    );
    await req("POST", `/conversations/${three.id}/leave`, cy!);
    const named = await groupChat(anna!);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej" }),
    );
    // As they stood before the column existed.
    await admin`UPDATE conversations SET is_group = false WHERE id IN ${admin([three.id, named.id, one.id])}`;

    const migration = readFileSync(
      new URL("../drizzle/0179_group_dm_invite_links.sql", import.meta.url),
      "utf8",
    );
    const backfill = /UPDATE conversations c\n {3}SET is_group = true\n WHERE c\.group_id IS NULL[\s\S]*?;/.exec(migration);
    expect(backfill).not.toBeNull();
    await admin.unsafe(backfill![0]);

    const rows = await admin<{ id: string; is_group: boolean }[]>`
      SELECT id, is_group FROM conversations WHERE id IN ${admin([three.id, named.id, one.id])}`;
    const byId = new Map(rows.map((r) => [Number(r.id), r.is_group]));
    expect(byId.get(three.id)).toBe(true);
    expect(byId.get(named.id)).toBe(true);
    expect(byId.get(one.id)).toBe(false);
  });
});

describe("the link", () => {
  it("does not exist for a 1:1, nor for somebody outside the conversation", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan D")]);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej" }),
    );
    expect(one.can.inviteLink).toBe(false);
    expect((await req("GET", `/conversations/${one.id}/invite-link`, anna!)).statusCode).toBe(403);
    expect((await req("POST", `/conversations/${one.id}/invite-link`, anna!)).statusCode).toBe(403);
    expect((await req("POST", `/conversations/${one.id}/invite-link/link`, anna!)).statusCode).toBe(403);
    expect((await req("DELETE", `/conversations/${one.id}/invite-link`, anna!)).statusCode).toBe(403);
    // A non-participant gets the conversation's 404, never a 403.
    expect((await req("GET", `/conversations/${one.id}/invite-link`, dan!)).statusCode).toBe(404);
    expect((await req("POST", `/conversations/${one.id}/invite-link`, dan!)).statusCode).toBe(404);
  });

  it("is one per conversation, never rides on a read, and shows a stranger no room", async () => {
    const [anna, bo] = await Promise.all([person("Anna Andersen"), person("Bo Berg")]);
    const conv = await groupChat(anna!, [bo!]);

    expect(data(await req("GET", `/conversations/${conv.id}/invite-link`, anna!))).toBeNull();
    const made = await req("POST", `/conversations/${conv.id}/invite-link`, anna!);
    expect(made.statusCode).toBe(201);
    const link = data<{ id: number; createdBy: { id: number }; joinCount: number }>(made);
    expect(link).toMatchObject({ createdBy: { id: anna!.id }, joinCount: 0 });
    expect(made.body).not.toMatch(/invitationer|token|url/i);

    // A double tap, and another participant asking, get the same link.
    expect(data<{ id: number }>(await req("POST", `/conversations/${conv.id}/invite-link`, bo!)).id).toBe(link.id);
    const read = await req("GET", `/conversations/${conv.id}/invite-link`, bo!);
    expect(data<{ id: number }>(read).id).toBe(link.id);
    expect(read.body).not.toMatch(/invitationer|token|url/i);

    const token = await linkToken(conv.id, bo!);
    const seen = await tokenRead(token, null);
    expect(seen.statusCode).toBe(200);
    expect(data(seen)).toEqual({
      conversationName: "Vennerne",
      inviter: { name: "Anna Andersen", avatar: expect.any(Object) },
      participantCount: 2,
      alreadyParticipant: false,
      conversationId: null,
    });
    // Nobody in the room is named but the inviter.
    expect(seen.body).not.toContain("Bo Berg");

    // Somebody already in it is told so, and where to go.
    expect(data(await tokenRead(token, bo!))).toMatchObject({
      alreadyParticipant: true,
      conversationId: conv.id,
    });
  });

  it("is replaced by \"Lav nyt link\", and revoking closes it everywhere", async () => {
    const [anna, dan] = await Promise.all([person("Anna A"), person("Dan D")]);
    const conv = await groupChat(anna!);
    const first = await linkToken(conv.id, anna!);
    const firstId = data<{ id: number }>(await req("GET", `/conversations/${conv.id}/invite-link`, anna!)).id;

    const replaced = await req("POST", `/conversations/${conv.id}/invite-link`, anna!, { replace: true });
    expect(replaced.statusCode).toBe(201);
    expect(data<{ id: number }>(replaced).id).not.toBe(firstId);
    const second = await linkToken(conv.id, anna!);
    expect(second).not.toBe(first);
    expect((await tokenRead(first, null)).statusCode).toBe(404);
    expect((await join(first, dan!)).statusCode).toBe(404);
    expect((await tokenRead(second, null)).statusCode).toBe(200);

    expect((await req("DELETE", `/conversations/${conv.id}/invite-link`, anna!)).statusCode).toBe(204);
    expect((await tokenRead(second, null)).statusCode).toBe(404);
    expect((await join(second, dan!)).statusCode).toBe(404);
    expect(data(await req("GET", `/conversations/${conv.id}/invite-link`, anna!))).toBeNull();
    expect((await req("POST", `/conversations/${conv.id}/invite-link/link`, anna!)).statusCode).toBe(404);
    expect((await req("DELETE", `/conversations/${conv.id}/invite-link`, anna!)).statusCode).toBe(404);
    expect(await seat(conv.id, dan!.id)).toBeNull();
  });

  it("stops when its creator leaves, and anybody left can make a new one", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan D")]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);
    expect((await req("POST", `/conversations/${conv.id}/leave`, anna!)).statusCode).toBe(200);

    expect((await tokenRead(token, null)).statusCode).toBe(404);
    expect((await join(token, dan!)).statusCode).toBe(404);
    expect(data(await req("GET", `/conversations/${conv.id}/invite-link`, bo!))).toBeNull();

    const fresh = await linkToken(conv.id, bo!);
    expect((await join(fresh, dan!)).statusCode).toBe(200);
    expect(await seat(conv.id, dan!.id)).toMatchObject({ state: "accepted", added_by_id: String(bo!.id) });
  });

  it("dies with its creator's standing, inside the token lookup itself", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan D")]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);
    const hash = (
      await admin<{ token_hash: string }[]>`
        SELECT token_hash FROM conversation_invite_links WHERE conversation_id = ${conv.id}`
    )[0]!.token_hash;
    const resolves = async () =>
      (await admin`SELECT 1 FROM app_conversation_invite_link_resolve(${hash})`).length === 1;
    expect(await resolves()).toBe(true);

    // The creator's seat is no longer accepted, with the row left unrevoked:
    // the lookup is what refuses, not the leave route's stamp.
    await admin`UPDATE conversation_participants SET state = 'left'
                 WHERE conversation_id = ${conv.id} AND user_id = ${anna!.id}`;
    expect(await resolves()).toBe(false);
    await admin`UPDATE conversation_participants SET state = 'accepted'
                 WHERE conversation_id = ${conv.id} AND user_id = ${anna!.id}`;
    expect(await resolves()).toBe(true);

    // Staff took the creator's stranger messages away: dead from then on,
    // preview included, and they make no new one.
    await admin`UPDATE users SET dm_strangers_revoked = true WHERE id = ${anna!.id}`;
    expect(await resolves()).toBe(false);
    expect((await tokenRead(token, null)).statusCode).toBe(404);
    expect((await join(token, dan!)).statusCode).toBe(404);
    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, anna!)).can.inviteLink).toBe(false);
    expect((await req("POST", `/conversations/${conv.id}/invite-link`, anna!)).statusCode).toBe(403);
    // The others see no live link, and can make their own.
    expect(data(await req("GET", `/conversations/${conv.id}/invite-link`, bo!))).toBeNull();
    const fresh = await linkToken(conv.id, bo!);
    // Closing the door is wider than opening it: Anna may not make a link,
    // and may still switch Bo's off.
    expect((await req("DELETE", `/conversations/${conv.id}/invite-link`, anna!)).statusCode).toBe(204);
    expect((await join(fresh, dan!)).statusCode).toBe(404);
    expect((await join(await linkToken(conv.id, bo!), dan!)).statusCode).toBe(200);
  });

  it("is not declined away by a block in a group of two, and stays dead after a decline", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan D")]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);

    // Two seats and a name: a group, not the pair's 1:1. Blocking Bo declines nothing here.
    expect((await req("PUT", `/me/blocks/${bo!.id}`, anna!)).statusCode).toBeLessThan(300);
    expect((await seat(conv.id, anna!.id))!.state).toBe("accepted");
    expect((await tokenRead(token, null)).statusCode).toBe(200);

    // The report-and-block path declines THIS conversation by name: the
    // blocker's link stops there...
    const other = await groupChat(bo!, [dan!]);
    const bos = await linkToken(other.id, bo!);
    expect((await tokenRead(bos, null)).statusCode).toBe(200);
    expect((await req("POST", `/conversations/${other.id}/decline`, bo!)).statusCode).toBe(200);
    expect((await seat(other.id, bo!.id))!.state).toBe("declined");
    expect((await tokenRead(bos, null)).statusCode).toBe(404);
    // ...and does not come back when a reply accepts his seat again.
    await admin`UPDATE conversation_participants SET state = 'accepted'
                 WHERE conversation_id = ${other.id} AND user_id = ${bo!.id}`;
    expect((await tokenRead(bos, null)).statusCode).toBe(404);
    expect((await join(bos, anna!)).statusCode).toBe(404);
    expect(data(await req("GET", `/conversations/${other.id}/invite-link`, bo!))).toBeNull();
  });

  it("unfurls as an invitation card that names the chat and nothing else", async () => {
    const anna = await person("Anna A");
    const conv = await groupChat(anna, [], "Fredagsbar");
    const token = await linkToken(conv.id, anna);
    const url = encodeURIComponent(`https://theta.example/invitationer/samtale/${token}`);
    const card = await req("GET", `/link-previews?url=${url}`, anna);
    expect(card.statusCode, card.body).toBe(200);
    expect(data(card)).toMatchObject({
      kind: "invite",
      path: `/invitationer/samtale/${token}`,
      groupName: "Fredagsbar",
    });
    await req("DELETE", `/conversations/${conv.id}/invite-link`, anna);
    expect((await req("GET", `/link-previews?url=${url}`, anna)).statusCode).toBe(404);
  });
});

describe("joining", () => {
  it("seats the joiner accepted as an add by the link's creator, once, and tells the room", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan Dahl")]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);

    const joined = await join(token, dan!);
    expect(joined.statusCode, joined.body).toBe(200);
    expect(data(joined)).toEqual({ conversationId: conv.id });
    expect(await seat(conv.id, dan!.id)).toMatchObject({ state: "accepted", added_by_id: String(anna!.id) });

    // A double tap and a re-followed link: the same answer, one line.
    expect(data(await join(token, dan!))).toEqual({ conversationId: conv.id });
    const lines = (await thread(conv.id, bo!)).filter((m) => m.actionCode === "joined_via_link");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "system", author: { id: dan!.id } });

    // The newcomer reads the whole history, and the link counts them once.
    expect((await thread(conv.id, dan!)).length).toBeGreaterThan(0);
    expect(data<{ joinCount: number }>(await req("GET", `/conversations/${conv.id}/invite-link`, anna!)).joinCount).toBe(1);
    // Nobody is pushed or notified about it.
    const notified = await admin`
      SELECT 1 FROM notifications WHERE data->>'conversation_id' = ${String(conv.id)} AND actor_id = ${dan!.id}`;
    expect(notified).toHaveLength(0);
  });

  it("accepts a request the joiner had not answered, and lets somebody who left back in", async () => {
    const [anna, dan, eva] = await Promise.all([person("Anna A"), person("Dan D"), person("Eva E")]);
    const conv = await groupChat(anna!);
    const token = await linkToken(conv.id, anna!);

    // Added by hand, a stranger: pending until they answer. The link is an answer.
    await req("POST", `/conversations/${conv.id}/participants`, anna!, { userIds: [eva!.id] });
    expect((await seat(conv.id, eva!.id))!.state).toBe("pending");
    expect((await join(token, eva!)).statusCode).toBe(200);
    expect((await seat(conv.id, eva!.id))!.state).toBe("accepted");

    expect((await join(token, dan!)).statusCode).toBe(200);
    expect((await req("POST", `/conversations/${conv.id}/leave`, dan!)).statusCode).toBe(200);
    expect((await seat(conv.id, dan!.id))!.state).toBe("left");
    expect((await join(token, dan!)).statusCode).toBe(200);
    expect((await seat(conv.id, dan!.id))!.state).toBe("accepted");
  });

  it("refuses a blocked joiner and a blocked creator exactly as it refuses an unknown link", async () => {
    const [anna, bo, eva, fay, gus] = await Promise.all([
      person("Anna A"),
      person("Bo B"),
      person("Eva E"),
      person("Fay F"),
      person("Gus G"),
    ]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);
    const unknownRead = strip((await tokenRead("k1.ffff", eva!)).body);
    const unknownJoin = strip((await join("k1.ffff", eva!)).body);

    // Somebody in the room has blocked the joiner.
    expect((await req("PUT", `/me/blocks/${eva!.id}`, bo!)).statusCode).toBeLessThan(300);
    // The READ does not know them: signed in and in a private window it is
    // the same page, so it cannot tell them they were blocked.
    const blockedRead = await tokenRead(token, eva!);
    expect(blockedRead.statusCode).toBe(200);
    expect(strip(blockedRead.body)).toBe(strip((await tokenRead(token, null)).body));
    expect(strip(blockedRead.body)).not.toBe(unknownRead);
    // The JOIN refuses, in the unknown link's words.
    const blockedJoin = await join(token, eva!);
    expect(blockedJoin.statusCode).toBe(404);
    expect(strip(blockedJoin.body)).toBe(unknownJoin);
    expect(await seat(conv.id, eva!.id)).toBeNull();
    // Nobody else is affected by that block.
    expect((await tokenRead(token, fay!)).statusCode).toBe(200);

    // The joiner has blocked somebody in the room: their choice, they may join.
    expect((await req("PUT", `/me/blocks/${bo!.id}`, gus!)).statusCode).toBeLessThan(300);
    expect((await join(token, gus!)).statusCode).toBe(200);
    expect((await seat(conv.id, gus!.id))!.state).toBe("accepted");

    // Somebody in the room has blocked the link's creator: an add by them
    // reshapes nothing, so the link is dead for everybody outside...
    expect((await req("PUT", `/me/blocks/${anna!.id}`, bo!)).statusCode).toBeLessThan(300);
    const deadRead = await tokenRead(token, fay!);
    const deadJoin = await join(token, fay!);
    expect(strip(deadRead.body)).toBe(strip((await tokenRead("k1.ffff", fay!)).body));
    expect(strip(deadJoin.body)).toBe(strip((await join("k1.ffff", fay!)).body));
    expect(await seat(conv.id, fay!.id)).toBeNull();
    // ...and tells its creator nothing: for somebody seated it still opens the chat.
    expect(data(await tokenRead(token, anna!))).toMatchObject({ alreadyParticipant: true });
    expect((await join(token, gus!)).statusCode).toBe(200);
  });

  it("stops at the participant cap", async () => {
    const [anna, dan] = await Promise.all([person("Anna A"), person("Dan D")]);
    const conv = await groupChat(anna!);
    const token = await linkToken(conv.id, anna!);
    const fillers = await admin<{ id: string }[]>`
      INSERT INTO users (first_name, email, active)
      SELECT 'Fyld', ${uniq("fyld")} || n || '@example.test', true
        FROM generate_series(1, ${MAX_PARTICIPANTS - 1}) n
      RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      SELECT ${conv.id}, u.id, 'accepted' FROM users u WHERE u.id IN ${admin(fillers.map((f) => f.id))}`;

    const full = await join(token, dan!);
    expect(full.statusCode, full.body).toBe(422);
    expect(await seat(conv.id, dan!.id)).toBeNull();
    // And `can` says so to the people in it.
    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, anna!)).can.inviteLink).toBe(false);

    await admin`DELETE FROM conversation_participants
                 WHERE conversation_id = ${conv.id} AND user_id = ${fillers[0]!.id}`;
    expect((await join(token, dan!)).statusCode).toBe(200);
  });
});

describe("removing somebody", () => {
  it("is any accepted participant's, in a group conversation only", async () => {
    const [anna, bo, cy, dan] = await Promise.all([
      person("Anna A"),
      person("Bo B"),
      person("Cy C"),
      person("Dan D"),
    ]);
    const one = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id], bodyMarkdown: "Hej" }),
    );
    expect(one.can.removeParticipants).toBe(false);
    expect((await req("DELETE", `/conversations/${one.id}/participants/${bo!.id}`, anna!)).statusCode).toBe(403);

    const conv = await groupChat(anna!, [bo!]);
    // A request not yet answered is not taking part: it removes nobody.
    await req("POST", `/conversations/${conv.id}/participants`, anna!, { userIds: [cy!.id] });
    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, cy!)).can.removeParticipants).toBe(false);
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${bo!.id}`, cy!)).statusCode).toBe(403);

    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, bo!)).can.removeParticipants).toBe(true);
    // Not yourself (that is leaving), not somebody who is not here, not from outside.
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${bo!.id}`, bo!)).statusCode).toBe(422);
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${dan!.id}`, bo!)).statusCode).toBe(404);
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${bo!.id}`, dan!)).statusCode).toBe(404);
    // Not the creator's alone: Bo removes Anna, who started it.
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${anna!.id}`, bo!)).statusCode).toBe(200);
    expect((await seat(conv.id, anna!.id))!.state).toBe("left");
  });

  it("is never silent, ends the seat, and is not undone through the link", async () => {
    const [anna, bo, dan, eva] = await Promise.all([
      person("Anna Andersen"),
      person("Bo Berg"),
      person("Dan Dahl"),
      person("Eva Eg"),
    ]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, anna!);
    expect((await join(token, dan!)).statusCode).toBe(200);
    // Bo has seen everything so far.
    await req("POST", `/conversations/${conv.id}/read`, bo!, {});
    // Dan has an unread DM notification for this chat, and one for another.
    await admin`
      INSERT INTO notifications (user_id, notification_type, data)
      VALUES (${dan!.id}, 1016, ${admin.json({ conversation_id: conv.id })}),
             (${dan!.id}, 1016, ${admin.json({ conversation_id: conv.id + 100000 })})`;

    const removed = await req("DELETE", `/conversations/${conv.id}/participants/${dan!.id}`, anna!);
    expect(removed.statusCode, removed.body).toBe(200);
    const after = data<Conv>(removed);
    expect(after.participants.map((p) => p.user.id)).not.toContain(dan!.id);
    expect(after.formerParticipants.map((p) => p.user.id)).toContain(dan!.id);
    expect(await seat(conv.id, dan!.id)).toMatchObject({ state: "left", removed_at: expect.any(Date) });

    // The line: who removed whom, for everybody in the room.
    const line = (await thread(conv.id, bo!)).filter((m) => m.actionCode === "participant_removed");
    expect(line).toEqual([
      expect.objectContaining({ kind: "system", author: expect.objectContaining({ id: anna!.id }), actionText: "Dan Dahl" }),
    ]);
    // It lifts the chat for the others, and not for whoever did it.
    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, bo!)).hasUnseenActivity).toBe(true);
    expect(data<Conv>(await req("GET", `/conversations/${conv.id}`, anna!)).hasUnseenActivity).toBe(false);
    // Nobody is pushed.
    const notified = await admin`
      SELECT 1 FROM notifications
       WHERE data->>'conversation_id' = ${String(conv.id)} AND actor_id = ${anna!.id} AND user_id <> ${bo!.id}`;
    expect(notified).toHaveLength(0);

    // Their unread notifications for THIS chat are dealt with, as a leave's
    // are: no hourly mail about a chat they cannot open. Nothing else is.
    const left = await admin<{ read: boolean; conv: string }[]>`
      SELECT read, data->>'conversation_id' AS conv FROM notifications
       WHERE user_id = ${dan!.id} AND notification_type = 1016
       ORDER BY (data->>'conversation_id')::bigint`;
    expect(left.map((n) => [Number(n.conv) === conv.id, n.read])).toEqual([
      [true, true],
      [false, false],
    ]);
    // And the function is no way to mark anybody else's read: Eva is outside.
    await admin`UPDATE notifications SET read = false WHERE user_id = ${dan!.id}`;
    await withData({ id: eva!.id, isStaff: false }, (ctx) =>
      ctx.tx.execute(sql`SELECT app_mark_removed_participant_notifications_read(${conv.id}, ${dan!.id})`),
    );
    expect(await admin`SELECT 1 FROM notifications WHERE user_id = ${dan!.id} AND read`).toHaveLength(0);

    // What the removed person sees is what somebody who left sees: nothing.
    expect((await req("GET", `/conversations/${conv.id}`, dan!)).statusCode).toBe(404);
    expect((await req("GET", `/conversations/${conv.id}/messages`, dan!)).statusCode).toBe(404);
    // The link is dead for them, as an unknown one is, and `rejoin` too.
    const unknown = strip((await join("k1.ffff", dan!)).body);
    const refused = await join(token, dan!);
    expect(refused.statusCode).toBe(404);
    expect(strip(refused.body)).toBe(unknown);
    // The read does not say so (it is the page a stranger gets).
    expect((await tokenRead(token, dan!)).statusCode).toBe(200);
    expect((await req("POST", `/conversations/${conv.id}/rejoin`, dan!)).statusCode).not.toBe(200);
    expect((await seat(conv.id, dan!.id))!.state).toBe("left");

    // Somebody who joins later reads the line too.
    expect((await join(token, eva!)).statusCode).toBe(200);
    expect((await thread(conv.id, eva!)).some((m) => m.actionCode === "participant_removed")).toBe(true);
    // And it is nobody's to delete.
    const [row] = await admin<{ id: string }[]>`
      SELECT id FROM messages WHERE conversation_id = ${conv.id} AND action_code = 'participant_removed'`;
    expect((await req("DELETE", `/messages/${row!.id}`, anna!)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await thread(conv.id, bo!)).some((m) => m.actionCode === "participant_removed")).toBe(true);

    // Added back by hand, by anybody: the removal no longer stands.
    expect((await req("POST", `/conversations/${conv.id}/participants`, bo!, { userIds: [dan!.id] })).statusCode).toBe(200);
    expect(await seat(conv.id, dan!.id)).toMatchObject({ removed_at: null });
    expect((await seat(conv.id, dan!.id))!.state).not.toBe("left");
    expect((await tokenRead(token, dan!)).statusCode).toBe(200);
  });

  it("stops a link the removed person made", async () => {
    const [anna, bo, dan] = await Promise.all([person("Anna A"), person("Bo B"), person("Dan D")]);
    const conv = await groupChat(anna!, [bo!]);
    const token = await linkToken(conv.id, bo!);
    expect((await req("DELETE", `/conversations/${conv.id}/participants/${bo!.id}`, anna!)).statusCode).toBe(200);
    expect((await tokenRead(token, null)).statusCode).toBe(404);
    expect((await join(token, dan!)).statusCode).toBe(404);
    expect(data(await req("GET", `/conversations/${conv.id}/invite-link`, anna!))).toBeNull();
  });
});

describe("somebody not on Theta yet", () => {
  const signUp = (token: string, email: string) =>
    req("POST", `/conversation-invite-links/token/${token}/registrations`, null, {
      email,
      firstName: "Nyt",
      lastName: "Medlem",
    });

  it("is answered 202 either way, seated nowhere, and joins once the address is proven", async () => {
    const [anna, taken] = await Promise.all([person("Anna A"), person("Har Konto")]);
    const conv = await groupChat(anna!, [], "Fredagsbar");
    const token = await linkToken(conv.id, anna!);
    const email = `${uniq("ny")}@example.test`;
    outbox.clear();

    const fresh = await signUp(token, email);
    const existing = await signUp(token, taken!.email);
    expect(fresh.statusCode).toBe(202);
    expect(existing.statusCode).toBe(202);
    expect(strip(existing.body)).toBe(strip(fresh.body));
    expect((await signUp("k1.ffff", `${uniq("ny")}@example.test`)).statusCode).toBe(404);

    // Both mails name the chat; neither has an em-dash in it.
    const activation = outbox.to(email)[0]!;
    expect(activation.kind).toBe("group_link_activation");
    expect(activation.subject).toContain("Fredagsbar");
    const known = outbox.to(taken!.email)[0]!;
    expect(known.kind).toBe("group_link_existing_user");
    expect(known.text).toContain("Fredagsbar");
    expect(known.text).toContain(`/invitationer/samtale/${token}`);
    for (const mail of [activation, known]) expect(mail.subject + mail.text + mail.html).not.toContain("—");

    // An unproven address: an inactive account, no seat, and the taken
    // address's account untouched.
    const [account] = await admin<{ id: string; active: boolean }[]>`
      SELECT id, active FROM users WHERE email = ${email}`;
    expect(account!.active).toBe(false);
    const newId = Number(account!.id);
    expect(await seat(conv.id, newId)).toBeNull();
    expect(await seat(conv.id, taken!.id)).toBeNull();
    // The sweep runs kept joins when nobody is held back; never an inactive account's.
    await runCompleteHeldJob();
    expect(await seat(conv.id, newId)).toBeNull();

    const activationToken = activation.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];
    const activated = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token: activationToken, password: "et-langt-nok-kodeord" },
    });
    expect(activated.statusCode, activated.body).toBe(200);
    // Verification is not enforced here, so the proven address was all that was missing.
    expect(await seat(conv.id, newId)).toMatchObject({ state: "accepted", added_by_id: String(anna!.id) });
    expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${newId}`).toHaveLength(0);
  });

  it("names an unnamed chat \"en gruppesamtale\"", async () => {
    const [anna, bo, cy] = await Promise.all([person("Anna A"), person("Bo B"), person("Cy C")]);
    const conv = data<Conv>(
      await req("POST", "/conversations", anna!, { recipientUserIds: [bo!.id, cy!.id], bodyMarkdown: "Hej" }),
    );
    const token = await linkToken(conv.id, anna!);
    expect(data<{ conversationName: string | null }>(await tokenRead(token, null)).conversationName).toBeNull();
    const email = `${uniq("ny")}@example.test`;
    outbox.clear();
    await signUp(token, email);
    expect(outbox.to(email)[0]!.subject).toContain("en gruppesamtale");
  });
});

describe("an unverified joiner (OSO-1577)", () => {
  it("has the join kept, sees it waiting, and lands in the chat once verified", async () => {
    const [anna, hal, ida] = await Promise.all([person("Anna A"), person("Hal H"), person("Ida I")]);
    await verify(anna!.id);
    requiredFrom("2020-01-01");
    try {
      const conv = await groupChat(anna!, [], "Fredagsbar");
      const token = await linkToken(conv.id, anna!);

      const held = await join(token, hal!);
      expect(held.statusCode).toBe(403);
      expect(code(held)).toBe("joinHeld");
      expect(await seat(conv.id, hal!.id)).toBeNull();
      // Pressed twice: still one kept join.
      expect(code(await join(token, hal!))).toBe("joinHeld");
      expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${hal!.id}`).toHaveLength(1);

      const waiting = await req("GET", "/me/verification", hal!);
      expect(data<{ heldConversationJoins: unknown[] }>(waiting).heldConversationJoins).toEqual([
        { conversation: { id: conv.id, name: "Fredagsbar" }, createdAt: expect.any(String) },
      ]);
      // They read nothing of the chat while they wait.
      expect((await req("GET", `/conversations/${conv.id}`, hal!)).statusCode).toBe(404);

      // The join itself refuses an unverified person, whoever calls it.
      await expect(
        withData({ id: hal!.id, isStaff: false }, (ctx) =>
          joinThroughConversationLink(ctx, hashToken(expandInviteToken("conversation-invite-link", token)), hal!.id),
        ),
      ).rejects.toMatchObject({ code: "joinHeld" });
      expect(await seat(conv.id, hal!.id)).toBeNull();

      await verify(hal!.id);
      const done = await completeHeld(hal!.id, app.log);
      expect(done.conversationJoins).toEqual([{ conversation: { id: conv.id, name: "Fredagsbar" } }]);
      expect(await seat(conv.id, hal!.id)).toMatchObject({ state: "accepted", added_by_id: String(anna!.id) });
      expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${hal!.id}`).toHaveLength(0);
      expect((await thread(conv.id, anna!)).filter((m) => m.actionCode === "joined_via_link")).toHaveLength(1);

      // "Fortryd": a kept join withdrawn is not run. Theirs only.
      expect(code(await join(token, ida!))).toBe("joinHeld");
      const undo = `/me/verification/held-conversation-joins/${conv.id}`;
      expect((await req("DELETE", undo, hal!)).statusCode).toBe(404);
      expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${ida!.id}`).toHaveLength(1);
      expect((await req("DELETE", undo, ida!)).statusCode).toBe(204);
      expect((await req("DELETE", undo, ida!)).statusCode).toBe(404);
      expect(
        data<{ heldConversationJoins: unknown[] }>(await req("GET", "/me/verification", ida!)).heldConversationJoins,
      ).toEqual([]);

      // A link revoked while they waited takes the kept join with it: the
      // verification sheet stops naming the chat, and nobody is seated.
      expect(code(await join(token, ida!))).toBe("joinHeld");
      expect((await req("DELETE", `/conversations/${conv.id}/invite-link`, anna!)).statusCode).toBe(204);
      expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${ida!.id}`).toHaveLength(0);
      expect(
        data<{ heldConversationJoins: unknown[] }>(await req("GET", "/me/verification", ida!)).heldConversationJoins,
      ).toEqual([]);
      await verify(ida!.id);
      expect((await completeHeld(ida!.id, app.log)).conversationJoins).toEqual([]);
      expect(await seat(conv.id, ida!.id)).toBeNull();
      expect(await admin`SELECT 1 FROM held_conversation_joins WHERE user_id = ${ida!.id}`).toHaveLength(0);
    } finally {
      requiredFrom(null);
    }
  });
});
