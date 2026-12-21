import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import type { WhoCanMessage } from "../src/lib/who-can-message.ts";
import { messagingVerdict, type UserRelationship } from "../src/modules/users/capabilities.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createUser, uniq, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * "HVEM KAN SKRIVE TIL DIG" IN THREE LEVELS (Kontakter R13, drizzle/0228).
 *
 *  1. THE VERDICT: Alle as before; the middle level lets contacts and group
 *     members start a conversation; Kun kontakter lets only contacts.
 *  2. A CONVERSATION THAT EXISTS STAYS OPEN at every level.
 *  3. SEARCH: at both restricted levels contacts and group members find you.
 *  4. INSTALLED APPS keep `dmSharedGroupsOnly`, which never downgrades Kun
 *     kontakter; the old boolean and the level stay in step (the trigger).
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let subject: SeededUser;
let subjectName: string;
let contact: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
const cookies: Record<string, string> = {};

const call = (method: "GET" | "POST" | "PATCH", url: string, user: SeededUser, payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url,
    headers: { ...CLIENT, cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload }),
  });

const setLevel = async (level: WhoCanMessage) => {
  const res = await call("PATCH", "/api/v1/me", subject, { whoCanMessage: level });
  expect(res.statusCode).toBe(200);
  expect(res.json().data.whoCanMessage).toBe(level);
  expect(res.json().data.dmSharedGroupsOnly).toBe(level !== "everyone");
};

const verdict = async (viewer: SeededUser) =>
  (await call("GET", `/api/v1/users/${subject.id}/messaging`, viewer)).json().data as {
    canMessage: boolean;
    reason: string | null;
    recipientSetting: string | null;
  };

const stored = async (userId: number) =>
  (await admin<{ who_can_message: string; dm_shared_groups_only: boolean }[]>`
    SELECT who_can_message, dm_shared_groups_only FROM user_profiles WHERE user_id = ${userId}`)[0];

beforeAll(async () => {
  delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  resetConfig();
  app = await buildServer();
  await app.ready();
  const tag = uniq("Hks");
  subjectName = `${tag} Subjekt`;
  subject = await createUser({ name: subjectName });
  contact = await createUser({ name: `${tag} Kontakt` });
  member = await createUser({ name: `${tag} Medlem` });
  stranger = await createUser({ name: `${tag} Fremmed` });
  const group = await createGroup({ privacyLevel: "public_group", slug: uniq("hks") });
  await createMembership(subject.id, group.id);
  await createMembership(member.id, group.id);
  const [a, b] = subject.id < contact.id ? [subject.id, contact.id] : [contact.id, subject.id];
  await admin`INSERT INTO contacts (user_a_id, user_b_id) VALUES (${a}, ${b})`;
  for (const user of [subject, contact, member, stranger]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  await app?.close();
  await closeFactories();
});

describe("messagingVerdict, level by level", () => {
  const rel = (over: Partial<UserRelationship>): UserRelationship => ({
    subjectId: 2,
    viewerId: 1,
    sharesGroup: false,
    subjectWritable: true,
    subjectWhoCanMessage: "everyone",
    isContact: false,
    viewerIsReviewAccount: false,
    subjectIsReviewAccount: false,
    isBlockedByViewer: false,
    viewerStrangersRevoked: false,
    eitherIsOrganisation: false,
    vouchedApart: false,
    eitherVouchedOnly: false,
    ...over,
  });
  const yes = { canMessage: true, reason: null };
  const setting = { canMessage: false, reason: "recipient_setting" };

  it.each([
    ["everyone", yes, yes, yes],
    ["contacts_and_groups", yes, yes, setting],
    ["contacts", yes, setting, setting],
  ] as const)("%s: contact without a group, group member, stranger", (level, ofContact, ofMember, ofStranger) => {
    expect(messagingVerdict(rel({ subjectWhoCanMessage: level, isContact: true }))).toEqual(ofContact);
    expect(messagingVerdict(rel({ subjectWhoCanMessage: level, sharesGroup: true }))).toEqual(ofMember);
    expect(messagingVerdict(rel({ subjectWhoCanMessage: level }))).toEqual(ofStranger);
  });

  it("keeps every other rule: staff revocation and organisations still refuse a contact", () => {
    const revoked = rel({ subjectWhoCanMessage: "contacts_and_groups", isContact: true, viewerStrangersRevoked: true });
    expect(messagingVerdict(revoked)).toEqual({ canMessage: false, reason: "no_shared_group" });
    expect(messagingVerdict(rel({ isContact: true, eitherIsOrganisation: true }))).toEqual({
      canMessage: false,
      reason: "no_shared_group",
    });
  });
});

describe("GET /users/{id}/messaging and POST /conversations", () => {
  it("lets a contact through without a shared group at the middle level, and names the level when refusing", async () => {
    await setLevel("contacts_and_groups");
    expect(await verdict(contact)).toMatchObject({ canMessage: true, reason: null, recipientSetting: null });
    expect(await verdict(member)).toMatchObject({ canMessage: true, reason: null });
    expect(await verdict(stranger)).toMatchObject({
      canMessage: false,
      reason: "recipient_setting",
      recipientSetting: "contacts_and_groups",
    });
    expect((await call("GET", `/api/v1/users/${subject.id}`, contact)).json().data.can.message).toBe(true);
  });

  it("at Kun kontakter refuses a group member, and says so on POST /conversations", async () => {
    await setLevel("contacts");
    expect(await verdict(contact)).toMatchObject({ canMessage: true, reason: null });
    expect(await verdict(member)).toMatchObject({
      canMessage: false,
      reason: "recipient_setting",
      recipientSetting: "contacts",
    });
    expect((await call("GET", `/api/v1/users/${subject.id}`, member)).json().data.can.message).toBe(false);
    const res = await call("POST", "/api/v1/conversations", member, {
      recipientUserIds: [subject.id],
      bodyMarkdown: "Hej",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("Personen modtager kun beskeder fra sine kontakter");
    const many = await call("POST", "/api/v1/conversations", member, {
      recipientUserIds: [subject.id, contact.id],
      bodyMarkdown: "Hej begge",
    });
    expect(many.statusCode).toBe(403);
    expect(many.json().error.message).toBe(`${subjectName} modtager kun beskeder fra sine kontakter`);
    const ok = await call("POST", "/api/v1/conversations", contact, { recipientUserIds: [subject.id], bodyMarkdown: "Hej" });
    expect(ok.statusCode).toBe(201);
  });

  it("names every refuser at once: one at the middle level, one at Kun kontakter", async () => {
    await setLevel("contacts");
    const memberLevel = await call("PATCH", "/api/v1/me", member, { whoCanMessage: "contacts_and_groups" });
    expect(memberLevel.statusCode).toBe(200);
    try {
      const res = await call("POST", "/api/v1/conversations", stranger, {
        recipientUserIds: [subject.id, member.id],
        bodyMarkdown: "Hej jer",
      });
      expect(res.statusCode).toBe(403);
      const memberName = (await call("GET", `/api/v1/users/${member.id}`, stranger)).json().data.name as string;
      expect(res.json().error.message).toBe(
        `${memberName} modtager kun beskeder fra sine kontakter og folk i fælles grupper. ` +
          `${subjectName} modtager kun beskeder fra sine kontakter`,
      );
    } finally {
      await call("PATCH", "/api/v1/me", member, { whoCanMessage: "everyone" });
    }
  });

  it("keeps a conversation that exists open at Kun kontakter", async () => {
    await setLevel("everyone");
    const started = await call("POST", "/api/v1/conversations", member, {
      recipientUserIds: [subject.id],
      bodyMarkdown: "Før",
    });
    expect(started.statusCode).toBe(201);
    const id = started.json().data.id as number;
    await setLevel("contacts");
    const again = await call("POST", `/api/v1/conversations/${id}/messages`, member, { bodyMarkdown: "Efter" });
    expect(again.statusCode).toBe(201);
    expect((await call("GET", `/api/v1/users/${subject.id}/messaging`, member)).json().data.conversationId).toBe(id);
  });
});

describe("who finds you", () => {
  const picker = async (viewer: SeededUser) =>
    ((await call("GET", `/api/v1/users?q=${encodeURIComponent(subjectName)}&messageableBy=me`, viewer)).json()
      .data as { id: number }[]).map((u) => u.id);
  const search = async (viewer: SeededUser) =>
    ((await call("GET", `/api/v1/search?q=${encodeURIComponent(subjectName)}&types=users`, viewer)).json()
      .data as { resultType: string; id: number }[]).map((h) => `${h.resultType}:${h.id}`);

  it.each([
    ["everyone", true, true, true],
    ["contacts_and_groups", true, true, false],
    ["contacts", true, false, false],
  ] as const)("the people picker at %s: contact, group member, stranger", async (level, ofContact, ofMember, ofStranger) => {
    await setLevel(level);
    expect((await picker(contact)).includes(subject.id)).toBe(ofContact);
    expect((await picker(member)).includes(subject.id)).toBe(ofMember);
    expect((await picker(stranger)).includes(subject.id)).toBe(ofStranger);
  });

  it("the people picker without a term: a group member at Kun kontakter is left out, a contact is not", async () => {
    await setLevel("contacts");
    const empty = async (viewer: SeededUser) =>
      ((await call("GET", "/api/v1/users?messageableBy=me", viewer)).json().data as { id: number }[]).map((u) => u.id);
    expect(await empty(contact)).toContain(subject.id);
    expect(await empty(member)).not.toContain(subject.id);
    await setLevel("contacts_and_groups");
    expect(await empty(member)).toContain(subject.id);
  });

  it.each(["contacts_and_groups", "contacts"] as const)(
    "search at %s: contacts and group members find you, strangers do not",
    async (level) => {
      await setLevel(level);
      expect(await search(contact)).toEqual([`user:${subject.id}`]);
      expect(await search(member)).toEqual([`user:${subject.id}`]);
      expect(await search(stranger)).toEqual([]);
    },
  );
});

describe("installed apps: dmSharedGroupsOnly", () => {
  const patchOld = async (only: boolean) => {
    const res = await call("PATCH", "/api/v1/me", subject, { dmSharedGroupsOnly: only });
    expect(res.statusCode).toBe(200);
    return res.json().data as { dmSharedGroupsOnly: boolean; whoCanMessage: string };
  };

  it("true moves Alle to the middle level, never Kun kontakter down; false is Alle", async () => {
    await setLevel("everyone");
    expect(await patchOld(true)).toMatchObject({ dmSharedGroupsOnly: true, whoCanMessage: "contacts_and_groups" });
    await setLevel("contacts");
    expect(await patchOld(true)).toMatchObject({ dmSharedGroupsOnly: true, whoCanMessage: "contacts" });
    expect(await patchOld(false)).toMatchObject({ dmSharedGroupsOnly: false, whoCanMessage: "everyone" });
    expect(await stored(subject.id)).toEqual({ who_can_message: "everyone", dm_shared_groups_only: false });
  });

  it("whoCanMessage wins when both are sent", async () => {
    const res = await call("PATCH", "/api/v1/me", subject, { dmSharedGroupsOnly: false, whoCanMessage: "contacts" });
    expect(res.json().data.whoCanMessage).toBe("contacts");
    await setLevel("everyone");
  });

  it("keeps the old boolean and the level in step whichever the previous build writes (drizzle/0228)", async () => {
    const someone = await createUser({ name: uniq("Gammel") });
    await admin`INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${someone.id}, true)`;
    expect(await stored(someone.id)).toEqual({ who_can_message: "contacts_and_groups", dm_shared_groups_only: true });
    await admin`UPDATE user_profiles SET who_can_message = 'contacts' WHERE user_id = ${someone.id}`;
    // The previous build re-saving `true` leaves Kun kontakter alone.
    await admin`UPDATE user_profiles SET dm_shared_groups_only = true WHERE user_id = ${someone.id}`;
    expect(await stored(someone.id)).toEqual({ who_can_message: "contacts", dm_shared_groups_only: true });
    await admin`UPDATE user_profiles SET dm_shared_groups_only = false WHERE user_id = ${someone.id}`;
    expect(await stored(someone.id)).toEqual({ who_can_message: "everyone", dm_shared_groups_only: false });
    await admin`UPDATE user_profiles SET who_can_message = 'contacts_and_groups' WHERE user_id = ${someone.id}`;
    expect(await stored(someone.id)).toEqual({ who_can_message: "contacts_and_groups", dm_shared_groups_only: true });
  });

  it("moves everyone on the old `true` to the middle level (the backfill)", async () => {
    const someone = await createUser({ name: uniq("Fra før") });
    const migration = readFileSync(new URL("../drizzle/0228_who_can_message.sql", import.meta.url), "utf8");
    const backfill = migration.split("--> statement-breakpoint").find((s) => s.includes("UPDATE user_profiles"))!;
    await admin.begin(async (tx) => {
      // A row as 0130 left it: `true`, written before the level existed.
      await tx`ALTER TABLE user_profiles DISABLE TRIGGER user_profiles_sync_who_can_message`;
      await tx`INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${someone.id}, true)`;
      await tx`ALTER TABLE user_profiles ENABLE TRIGGER user_profiles_sync_who_can_message`;
      await tx.unsafe(backfill);
    });
    expect(await stored(someone.id)).toEqual({ who_can_message: "contacts_and_groups", dm_shared_groups_only: true });
  });

  it("refuses a level that does not exist", async () => {
    expect((await call("PATCH", "/api/v1/me", subject, { whoCanMessage: "friends" })).statusCode).toBe(422);
  });
});
