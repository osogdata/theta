import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notificationsRepo, uploadsRepo } from "../src/data/index.ts";
import { setJobQueue } from "../src/modules/notifications/queue.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  wireGroup,
  type SeededUser,
} from "./factories.ts";
import { as, createSignedInUser, PASSWORD, signIn, type Session } from "./auth-helpers.ts";
import {
  createUpload,
  seedDocument,
  seedEvent,
  seedEventComment,
  seedRsvp,
} from "./events-fixtures.ts";
import { signIn as sessionCookie } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";
import { insertSealedMessages, openStoredMessage } from "./dm-crypto-helpers.ts";

/**
 * SLET KONTO — OSO-692.
 *
 * `DELETE /me` is immediate and final, so the tests are about the edges of
 * "final": what goes (the account, its sessions, its events and documents, the
 * WORDS of everything it wrote — including in a group it has left), what
 * survives (other people's replies, other people's documents), and the three
 * refusals that must leave everything exactly as it was.
 */

let app: FastifyInstance;
let outbox: MailOutbox;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

beforeEach(() => outbox.clear());

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

const deleteMe = (session: Session, currentPassword = PASSWORD, deleteGroupIds?: number[]) =>
  as(app, session, {
    method: "DELETE",
    url: "/api/v1/me",
    payload: { currentPassword, ...(deleteGroupIds && { deleteGroupIds }) },
  });

async function groupExists(id: number): Promise<boolean> {
  const rows = await admin`SELECT 1 FROM groups WHERE id = ${id}`;
  return rows.length > 0;
}

async function userExists(id: number): Promise<boolean> {
  const rows = await admin`SELECT 1 FROM users WHERE id = ${id}`;
  return rows.length > 0;
}

async function post(id: number) {
  const [row] = await admin<
    { body_raw: string; author_id: number | null; deleted_at: Date | null; reply_count: number }[]
  >`SELECT body_raw, author_id, deleted_at, reply_count FROM posts WHERE id = ${id}`;
  return row!;
}

async function adminOf(userId: number, name = uniq("gruppe")) {
  const group = await createGroup({ name, slug: uniq("g") });
  await createMembership(userId, group.id, { role: "admin" });
  return group;
}

describe("DELETE /api/v1/me", () => {
  it("deletes the account, scrubs its words everywhere, and keeps other people's", async () => {
    const leaver = await createSignedInUser({ name: "Afgående Bruger" });
    const other = await createUser({ name: "Anden" });
    const session = await signIn(app, leaver.email);

    const group = await createGroup({ privacyLevel: "private_group", slug: uniq("g") });
    await createMembership(leaver.id, group.id);
    await createMembership(other.id, group.id);

    // A root of theirs with somebody else's reply under it, and a comment of
    // theirs under somebody else's root.
    const ownRoot = await createPost({ groupId: group.id, authorId: leaver.id, bodyRaw: "mit opslag" });
    const reply = await createPost({
      groupId: group.id, authorId: other.id, bodyRaw: "et svar", parentId: ownRoot,
    });
    const othersRoot = await createPost({ groupId: group.id, authorId: other.id, bodyRaw: "andens" });
    const ownComment = await createPost({
      groupId: group.id, authorId: leaver.id, bodyRaw: "min kommentar", parentId: othersRoot,
    });
    await admin`UPDATE posts SET reply_count = 1 WHERE id = ${othersRoot}`;

    // A post a MODERATOR removed: the body is still stored (0053 keeps it).
    const removed = await createPost({ groupId: group.id, authorId: leaver.id, bodyRaw: "fjernet" });
    await admin`UPDATE posts SET deleted_at = now(), deleted_by_id = ${other.id} WHERE id = ${removed}`;

    // A post in a SECRET group they have since left: invisible to them under
    // RLS, and deleted anyway.
    const left = await createGroup({ privacyLevel: "secret_group", slug: uniq("g") });
    await createMembership(other.id, left.id, { role: "admin" });
    const leftBehind = await createPost({ groupId: left.id, authorId: leaver.id, bodyRaw: "glemt" });

    // A DM each way.
    const [conv] = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${leaver.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conv!.id}, ${leaver.id}, 'accepted'), (${conv!.id}, ${other.id}, 'accepted')`;
    const [mineId, theirsId] = await insertSealedMessages(Number(conv!.id), [
      { seq: 1, authorId: leaver.id, bodyRaw: "hemmelig besked", bodyHtml: "<p>hemmelig besked</p>" },
      { seq: 2, authorId: other.id, bodyRaw: "svar", bodyHtml: "<p>svar</p>" },
    ]);
    const mine = { id: mineId! };
    const theirs = { id: theirsId! };

    // Documents: theirs goes, somebody else's stays.
    const upload = await createUpload(leaver.id);
    const ownDoc = await seedDocument({
      groupId: group.id, uploadId: upload, uploadedById: leaver.id, title: "min fil",
    });
    const othersDoc = await seedDocument({
      groupId: group.id, uploadId: await createUpload(other.id), uploadedById: other.id, title: "andens fil",
    });
    // Their file, filed in the documents by somebody else (OSO-1143): it goes
    // too, or the document would keep their upload from the purge.
    const theirFile = await createUpload(leaver.id);
    const filedByOther = await seedDocument({
      groupId: group.id, uploadId: theirFile, uploadedById: other.id, title: "deres fil",
    });

    // Their event goes with everybody's RSVPs and its discussion.
    const event = await seedEvent({ authorId: leaver.id, groupIds: [group.id] });
    await seedRsvp(event.id, other.id);
    const eventComment = await seedEventComment({
      eventId: event.id, groupId: group.id, authorId: other.id, body: "jeg kommer",
    });

    // Their profile, links and all (OSO-1290).
    await admin`
      INSERT INTO user_profiles (user_id, bio_text, links)
      VALUES (${leaver.id}, 'om mig', '[{"url": "https://eksempel.dk/", "label": null}]')
      ON CONFLICT (user_id) DO UPDATE SET bio_text = EXCLUDED.bio_text, links = EXCLUDED.links`;

    const res = await deleteMe(session);
    expect(res.statusCode, res.body).toBe(204);
    expect(res.cookies.find((c) => c.name === "_t")?.value).toBe("");

    expect(await userExists(leaver.id)).toBe(false);
    expect(await admin`SELECT 1 FROM user_profiles WHERE user_id = ${leaver.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM sessions WHERE user_id = ${leaver.id}`).toHaveLength(0);
    const me = await as(app, session, { method: "GET", url: "/api/v1/me" });
    expect(me.json<{ data: unknown }>().data).toBeNull();

    for (const id of [ownRoot, ownComment, removed, leftBehind]) {
      const row = await post(id);
      expect(row.body_raw).toBe("");
      expect(row.deleted_at).not.toBeNull();
      expect(row.author_id).toBeNull();
    }
    expect((await post(reply)).body_raw).toBe("et svar");
    expect((await post(othersRoot)).reply_count).toBe(0);

    const messages = await admin<{ id: number; body_raw: string; deleted_at: Date | null }[]>`
      SELECT id, body_raw, deleted_at FROM messages WHERE id IN (${mine!.id}, ${theirs!.id}) ORDER BY seq`;
    expect(messages[0]!.body_raw).toBe(""); // scrubbed
    expect((await openStoredMessage(theirs.id)).bodyRaw).toBe("svar"); // sealed, untouched
    expect(messages[0]!.deleted_at).not.toBeNull();

    expect(await admin`SELECT 1 FROM documents WHERE id = ${ownDoc}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM documents WHERE id = ${othersDoc}`).toHaveLength(1);
    expect(await admin`SELECT 1 FROM documents WHERE id = ${filedByOther}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM events WHERE id = ${event.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM event_rsvps WHERE event_id = ${event.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM posts WHERE id = ${eventComment}`).toHaveLength(0);

    const [file] = await admin<{ user_id: number | null; reap_after: Date | null }[]>`
      SELECT user_id, reap_after FROM uploads WHERE id = ${upload}`;
    expect(file!.user_id).toBeNull();
    expect(file!.reap_after).not.toBeNull();

    expect(outbox.ofKind("account_deleted").map((m) => m.to)).toEqual([leaver.email]);
  });

  it("deletes their feedback and frees its files for the reaper, and keeps other people's (OSO-2334)", async () => {
    const leaver = await createSignedInUser({ name: "Feedbackgiver" });
    const other = await createUser({ name: "Anden" });
    const session = await signIn(app, leaver.email);

    const seedFeedback = async (userId: number, message: string) => {
      const voice = await createUpload(userId);
      const picture = await createUpload(userId);
      const [row] = await admin<{ id: number }[]>`
        INSERT INTO feedbacks (user_id, message, voice_upload_id, transcript)
        VALUES (${userId}, ${message}, ${voice}, 'udskrift')
        RETURNING id`;
      const id = Number(row!.id);
      await admin`INSERT INTO feedback_uploads (feedback_id, upload_id) VALUES (${id}, ${picture})`;
      await admin`
        INSERT INTO feedback_replies (feedback_id, subject, body)
        VALUES (${id}, 'Tak', 'Vi kigger på det')`;
      return { id, uploads: [voice, picture] };
    };
    const theirs = await seedFeedback(leaver.id, "min feedback");
    const kept = await seedFeedback(other.id, "andens feedback");

    expect((await deleteMe(session)).statusCode).toBe(204);

    expect(await admin`SELECT 1 FROM feedbacks WHERE id = ${theirs.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM feedback_uploads WHERE feedback_id = ${theirs.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM feedback_replies WHERE feedback_id = ${theirs.id}`).toHaveLength(0);

    // The reaper's own statement takes their files the next night, and only theirs.
    const reap = (id: number) =>
      notificationsRepo.withSystemData((ctx) => uploadsRepo.deleteIfUnreferencedForJob(ctx, id));
    for (const id of theirs.uploads) {
      const [file] = await admin<{ reap_after: Date | null }[]>`
        SELECT reap_after FROM uploads WHERE id = ${id}`;
      expect(file!.reap_after).not.toBeNull();
      expect(await reap(id)).toBe(true);
    }

    const [othersFeedback] = await admin<{ message: string; voice_upload_id: string }[]>`
      SELECT message, voice_upload_id FROM feedbacks WHERE id = ${kept.id}`;
    expect(othersFeedback).toEqual({ message: "andens feedback", voice_upload_id: String(kept.uploads[0]) });
    expect(await admin`SELECT 1 FROM feedback_uploads WHERE feedback_id = ${kept.id}`).toHaveLength(1);
    expect(await admin`SELECT 1 FROM feedback_replies WHERE feedback_id = ${kept.id}`).toHaveLength(1);
    // Due as far as the reaper's clock goes, yet still referenced: kept.
    await admin`UPDATE uploads SET reap_after = now() WHERE id IN ${admin(kept.uploads)}`;
    for (const id of kept.uploads) expect(await reap(id)).toBe(false);
  });

  it("leaves an event a group organizes to the group, creatorless (OSO-1228)", async () => {
    const leaver = await createSignedInUser({ name: "Arrangoer" });
    const other = await createUser({ name: "Deltager" });
    const session = await signIn(app, leaver.email);
    const group = await createGroup({ privacyLevel: "private_group", slug: uniq("g") });
    await createMembership(leaver.id, group.id);
    await createMembership(other.id, group.id, { role: "admin" });

    const hosted = await seedEvent({ authorId: leaver.id, groupIds: [group.id] });
    await admin`UPDATE events SET host_group_id = ${group.id} WHERE id = ${hosted.id}`;
    await seedRsvp(hosted.id, other.id);
    // Its feed card is the event's, written under the creator's name (0119).
    const [card] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, event_id, published_at)
      VALUES ('group', ${group.id}, ${group.id}, ${leaver.id}, 'Ny begivenhed', '<p>Ny begivenhed</p>',
              ${hosted.id}, now())
      RETURNING id`;
    const theirComment = await seedEventComment({
      eventId: hosted.id, groupId: group.id, authorId: leaver.id, body: "husk kaffe",
    });
    const othersComment = await seedEventComment({
      eventId: hosted.id, groupId: group.id, authorId: other.id, body: "jeg kommer",
    });
    // A group that no longer exists organizes nothing: that event is theirs, and goes.
    const gone = await createGroup({ privacyLevel: "private_group", slug: uniq("g") });
    const orphan = await seedEvent({ authorId: leaver.id, groupIds: [group.id, gone.id] });
    await admin`UPDATE events SET host_group_id = ${gone.id} WHERE id = ${orphan.id}`;
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;

    const preview = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(preview.json<{ data: { events: number; posts: number } }>().data).toMatchObject({ events: 1, posts: 1 });

    expect((await deleteMe(session)).statusCode).toBe(204);

    const [event] = await admin<{ author_id: number | null; deleted_at: Date | null }[]>`
      SELECT author_id, deleted_at FROM events WHERE id = ${hosted.id}`;
    expect(event).toEqual({ author_id: null, deleted_at: null });
    expect(await admin`SELECT 1 FROM event_rsvps WHERE event_id = ${hosted.id}`).toHaveLength(1);
    expect(await admin`SELECT 1 FROM events WHERE id = ${orphan.id}`).toHaveLength(0);
    // The card stays up; their own comment goes the way all their posts go.
    expect(await post(card!.id)).toMatchObject({ author_id: null, deleted_at: null, body_raw: "Ny begivenhed" });
    expect(await post(theirComment)).toMatchObject({ author_id: null, body_raw: "" });
    expect((await post(theirComment)).deleted_at).not.toBeNull();
    expect(await post(othersComment)).toMatchObject({ body_raw: "jeg kommer", deleted_at: null });
  });

  it("refuses a wrong password as a field failure and deletes nothing", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);

    const res = await deleteMe(session, "forkert-adgangskode");
    expect(res.statusCode).toBe(422);
    const error = res.json<{ error: { fields: { path: string }[] } }>().error;
    expect(error.fields.map((f) => f.path)).toContain("currentPassword");
    expect(await userExists(user.id)).toBe(true);
    expect(outbox.all).toHaveLength(0);
  });

  it("refuses the only admin of a group who has not confirmed it, naming it — and the preview says so first", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const name = uniq("Havelauget");
    const group = await adminOf(user.id, name);

    const preview = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(preview.statusCode).toBe(200);
    expect(
      preview.json<{ data: { soleAdminGroups: { id: number }[] } }>().data.soleAdminGroups,
    ).toEqual([wireGroup({ id: group.id, name })]);

    const res = await deleteMe(session);
    expect(res.statusCode).toBe(409);
    const error = res.json<{ error: { code: string; message: string } }>().error;
    expect(error.code).toBe("lastAdmin");
    expect(error.message).toContain(name);
    expect(await userExists(user.id)).toBe(true);
    expect(await admin`SELECT 1 FROM memberships WHERE user_id = ${user.id}`).toHaveLength(1);
  });

  it("deletes the sole-admin groups the member confirmed, with everything in them", async () => {
    const user = await createSignedInUser();
    const member = await createUser();
    const session = await signIn(app, user.email);
    const group = await adminOf(user.id);
    await createMembership(member.id, group.id);
    const theirPost = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "hej" });

    const res = await deleteMe(session, PASSWORD, [group.id]);
    expect(res.statusCode, res.body).toBe(204);
    expect(await userExists(user.id)).toBe(false);
    expect(await groupExists(group.id)).toBe(false);
    expect(await admin`SELECT 1 FROM posts WHERE id = ${theirPost}`).toHaveLength(0);
    expect(await userExists(member.id)).toBe(true);
  });

  it("refuses when a sole-admin group is left out, deleting none of them", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const confirmed = await adminOf(user.id);
    const name = uniq("Glemt");
    const forgotten = await adminOf(user.id, name);

    const res = await deleteMe(session, PASSWORD, [confirmed.id]);
    expect(res.statusCode).toBe(409);
    const error = res.json<{ error: { code: string; message: string } }>().error;
    expect(error.code).toBe("lastAdmin");
    expect(error.message).toContain(name);
    expect(error.message).not.toContain(confirmed.name);
    expect(await userExists(user.id)).toBe(true);
    expect(await groupExists(confirmed.id)).toBe(true);
    expect(await groupExists(forgotten.id)).toBe(true);
  });

  it("deletes only the caller's sole-admin groups, whatever ids are sent", async () => {
    const user = await createSignedInUser();
    const coAdmin = await createUser();
    const session = await signIn(app, user.email);
    // Named, but another admin joined since the dialog was drawn: it stays.
    const handedOn = await adminOf(user.id);
    await createMembership(coAdmin.id, handedOn.id, { role: "admin" });
    // Somebody else's group, and one the caller is only a member of.
    const foreign = await adminOf(coAdmin.id);
    const joined = await adminOf(coAdmin.id);
    await createMembership(user.id, joined.id);

    const res = await deleteMe(session, PASSWORD, [handedOn.id, foreign.id, joined.id]);
    expect(res.statusCode, res.body).toBe(204);
    expect(await userExists(user.id)).toBe(false);
    expect(await groupExists(handedOn.id)).toBe(true);
    expect(await groupExists(foreign.id)).toBe(true);
    expect(await groupExists(joined.id)).toBe(true);
  });

  it("deletes a confirmed group with its sub-group when both are the caller's alone", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const parent = await adminOf(user.id);
    const sub = await createGroup({ slug: uniq("g"), parentId: parent.id });
    await createMembership(user.id, sub.id, { role: "admin" });

    const preview = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    const ids = preview
      .json<{ data: { soleAdminGroups: { id: number }[] } }>()
      .data.soleAdminGroups.map((g) => g.id);
    expect(ids.sort()).toEqual([parent.id, sub.id].sort());

    const res = await deleteMe(session, PASSWORD, ids);
    expect(res.statusCode, res.body).toBe(204);
    expect(await groupExists(parent.id)).toBe(false);
    expect(await groupExists(sub.id)).toBe(false);
  });

  it("refuses to delete a group whose sub-group would outlive it, and deletes nothing", async () => {
    const user = await createSignedInUser();
    const subAdmin = await createUser();
    const session = await signIn(app, user.email);
    const name = uniq("Forælder");
    const parent = await adminOf(user.id, name);
    const sub = await createGroup({ slug: uniq("g"), parentId: parent.id });
    await createMembership(subAdmin.id, sub.id, { role: "admin" });

    const res = await deleteMe(session, PASSWORD, [parent.id]);
    expect(res.statusCode).toBe(409);
    const error = res.json<{ error: { code: string; message: string } }>().error;
    expect(error.code).toBe("conflict");
    expect(error.message).toContain(name);
    expect(await userExists(user.id)).toBe(true);
    expect(await groupExists(parent.id)).toBe(true);
    const [row] = await admin<{ parent_id: number | null }[]>`
      SELECT parent_id FROM groups WHERE id = ${sub.id}`;
    expect(Number(row!.parent_id)).toBe(parent.id);
  });

  it("refuses too when the surviving sub-group is one Theta's staff closed (OSO-1722)", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const parent = await adminOf(user.id);
    const sub = await createGroup({ slug: uniq("g"), parentId: parent.id });
    await createMembership((await createUser()).id, sub.id, { role: "admin" });
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${sub.id}`;

    const res = await deleteMe(session, PASSWORD, [parent.id]);
    expect(res.statusCode, res.body).toBe(409);
    expect(await userExists(user.id)).toBe(true);
    const [row] = await admin<{ parent_id: number | null }[]>`
      SELECT parent_id FROM groups WHERE id = ${sub.id}`;
    expect(Number(row!.parent_id)).toBe(parent.id);
  });

  it("lets an admin go when another admin — of the group or of its parent — remains", async () => {
    const user = await createSignedInUser();
    const coAdmin = await createUser();
    const session = await signIn(app, user.email);

    const shared = await adminOf(user.id);
    await createMembership(coAdmin.id, shared.id, { role: "admin" });

    const parent = await adminOf(coAdmin.id);
    const sub = await createGroup({ slug: uniq("g"), parentId: parent.id });
    await createMembership(user.id, sub.id, { role: "admin" });

    const res = await deleteMe(session);
    expect(res.statusCode, res.body).toBe(204);
    expect(await userExists(user.id)).toBe(false);
  });

  it("does not count a sub-group as the caller's alone when a private parent they are not in has an admin", async () => {
    const user = await createSignedInUser();
    const parentAdmin = await createUser();
    const session = await signIn(app, user.email);
    const parent = await createGroup({ slug: uniq("g"), privacyLevel: "secret_group" });
    await createMembership(parentAdmin.id, parent.id, { role: "admin" });
    const sub = await createGroup({ slug: uniq("g"), parentId: parent.id, privacyLevel: "secret_group" });
    await createMembership(user.id, sub.id, { role: "admin" });

    const preview = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(preview.statusCode).toBe(200);
    expect(
      preview.json<{ data: { soleAdminGroups: { id: number }[] } }>().data.soleAdminGroups,
    ).toEqual([]);

    // Even named, it is not the caller's to delete: the parent's admin keeps it.
    const res = await deleteMe(session, PASSWORD, [sub.id]);
    expect(res.statusCode, res.body).toBe(204);
    expect(await groupExists(sub.id)).toBe(true);
  });

  it("refuses the last site admin", async () => {
    await admin`UPDATE users SET admin = false WHERE admin`;
    const user = await createSignedInUser({ admin: true });
    const session = await signIn(app, user.email);

    const res = await deleteMe(session);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("conflict");
    expect(await userExists(user.id)).toBe(true);

    await createUser({ admin: true });
    expect((await deleteMe(session)).statusCode).toBe(204);
  });

  /**
   * The account is gone once the transaction commits. A failure after that —
   * here the mail queue — must not turn into a 500 that tells the member it
   * is not.
   */
  it("still answers 204 when the receipt mail cannot be queued", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    setJobQueue({
      send: async () => {
        throw new Error("queue down");
      },
      sendMany: async () => {
        throw new Error("queue down");
      },
    });
    try {
      const res = await deleteMe(session);
      expect(res.statusCode, res.body).toBe(204);
    } finally {
      setJobQueue(outbox.queue);
    }
    expect(await userExists(user.id)).toBe(false);
  });

  it("401s without a session", async () => {
    const res = await as(app, null, {
      method: "DELETE",
      url: "/api/v1/me",
      payload: { currentPassword: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });
});

/**
 * NO PASSWORD, A CODE BY MAIL (OSO-1081). An event sign-up's account has no
 * password, so it confirms with a code mailed to its own address. What these
 * pin: the code goes to the account's own address; it is spent by the delete
 * and nothing else confirms it; wrong, expired, superseded and somebody
 * else's codes all fail on `emailCode`; an account WITH a password cannot
 * take this door.
 */
describe("DELETE /api/v1/me with a code by mail", () => {
  const passwordless = async (): Promise<{ user: SeededUser; session: Session }> => {
    const user = await createUser({ active: true, name: "Uden Kode" });
    return { user, session: { cookie: await sessionCookie(user.id) } };
  };
  const askCode = (session: Session) =>
    as(app, session, { method: "POST", url: "/api/v1/me/account-code" });
  const codeFor = (address: string): string => /^(\d{6})$/m.exec(outbox.to(address).at(-1)!.text)![1]!;
  const deleteWithCode = (session: Session, emailCode: string) =>
    as(app, session, { method: "DELETE", url: "/api/v1/me", payload: { emailCode } });
  const fieldOf = (res: { json: <T>() => T }) =>
    res.json<{ error: { fields: { path: string }[] } }>().error.fields.map((f) => f.path);
  const wrong = (code: string, n = 1) => ((Number(code) + n) % 1_000_000).toString().padStart(6, "0");

  it("mails a code to the account's own address and deletes on it", async () => {
    const { user, session } = await passwordless();
    const me = await as(app, session, { method: "GET", url: "/api/v1/me" });
    expect(me.json<{ data: { hasPassword: boolean } }>().data.hasPassword).toBe(false);

    expect((await askCode(session)).statusCode).toBe(202);
    expect(outbox.all.map((m) => m.to)).toEqual([user.email]);
    const res = await deleteWithCode(session, codeFor(user.email).replace(/(\d{3})/, "$1 "));
    expect(res.statusCode, res.body).toBe(204);
    expect(await userExists(user.id)).toBe(false);
    expect(outbox.ofKind("account_deleted").map((m) => m.to)).toEqual([user.email]);
  });

  it("a wrong code is a 422 on emailCode, counted, and deletes nothing", async () => {
    const { user, session } = await passwordless();
    await askCode(session);
    const res = await deleteWithCode(session, wrong(codeFor(user.email)));
    expect(res.statusCode).toBe(422);
    expect(fieldOf(res)).toEqual(["emailCode"]);
    expect(await userExists(user.id)).toBe(true);
    const [row] = await admin<{ failed_attempts: number }[]>`
      SELECT failed_attempts FROM email_tokens WHERE user_id = ${user.id} AND scope = 'account_proof'`;
    expect(row!.failed_attempts).toBe(1);
  });

  it("refuses an expired code", async () => {
    const { user, session } = await passwordless();
    await askCode(session);
    await admin`UPDATE email_tokens SET expires_at = now() - interval '1 second'
                 WHERE user_id = ${user.id} AND scope = 'account_proof'`;
    expect(fieldOf(await deleteWithCode(session, codeFor(user.email)))).toEqual(["emailCode"]);
    expect(await userExists(user.id)).toBe(true);
  });

  it("five wrong guesses spend the code, and asking again expires the previous one", async () => {
    const { user, session } = await passwordless();
    await askCode(session);
    const spent = codeFor(user.email);
    for (let i = 1; i <= 5; i++) expect((await deleteWithCode(session, wrong(spent, i))).statusCode).toBe(422);
    expect((await deleteWithCode(session, spent)).statusCode).toBe(422);

    await askCode(session);
    const first = codeFor(user.email);
    await askCode(session);
    expect((await deleteWithCode(session, first)).statusCode).toBe(422);
    expect((await deleteWithCode(session, codeFor(user.email))).statusCode).toBe(204);
  });

  it("a refused deletion (only admin) leaves the code usable once the group is handed on", async () => {
    const { user, session } = await passwordless();
    const group = await adminOf(user.id);
    await askCode(session);
    const code = codeFor(user.email);
    expect((await deleteWithCode(session, code)).statusCode).toBe(409);
    const other = await createUser();
    await createMembership(other.id, group.id, { role: "admin" });
    expect((await deleteWithCode(session, code)).statusCode).toBe(204);
  });

  it("somebody else's code does not delete this account", async () => {
    const a = await passwordless();
    const b = await passwordless();
    await askCode(a.session);
    const res = await deleteWithCode(b.session, codeFor(a.user.email));
    expect(res.statusCode).toBe(422);
    expect(await userExists(b.user.id)).toBe(true);
    expect(await userExists(a.user.id)).toBe(true);
  });

  it("an account WITH a password gets no code and cannot use one", async () => {
    const user = await createSignedInUser();
    const session = await signIn(app, user.email);
    const ask = await askCode(session);
    expect(ask.statusCode).toBe(409);
    expect(outbox.all).toHaveLength(0);

    const res = await deleteWithCode(session, "123456");
    expect(res.statusCode).toBe(422);
    expect(fieldOf(res)).toEqual(["currentPassword"]);
    expect(await userExists(user.id)).toBe(true);
  });

  /**
   * THE CHAIN THE REVIEW FOUND: a stolen cookie chose a first password with
   * the session alone, then deleted the account with it. Neither half works
   * now without a code from the owner's mailbox.
   */
  it("a stolen session can neither choose a password nor delete with one", async () => {
    const { user, session } = await passwordless();
    const chosen = await as(app, session, {
      method: "POST",
      url: "/api/v1/me/password",
      payload: { newPassword: "valgt-af-en-tyv-123" },
    });
    expect(chosen.statusCode).toBe(422);
    expect(fieldOf(chosen)).toEqual(["emailCode"]);
    const res = await as(app, session, {
      method: "DELETE",
      url: "/api/v1/me",
      payload: { currentPassword: "valgt-af-en-tyv-123" },
    });
    expect(res.statusCode).toBe(422);
    expect(await userExists(user.id)).toBe(true);
  });

  it("one code buys one act: spent on choosing a password, or on an email change, it cannot delete", async () => {
    const a = await passwordless();
    await askCode(a.session);
    const code = codeFor(a.user.email);
    const chosen = await as(app, a.session, {
      method: "POST",
      url: "/api/v1/me/password",
      payload: { newPassword: "et-nyt-kodeord-123", emailCode: code },
    });
    expect(chosen.statusCode, chosen.body).toBe(204);
    expect(fieldOf(await deleteWithCode(a.session, code))).toEqual(["currentPassword"]);
    expect(await userExists(a.user.id)).toBe(true);

    const b = await passwordless();
    await askCode(b.session);
    const proof = codeFor(b.user.email);
    const moved = await as(app, b.session, {
      method: "POST",
      url: "/api/v1/me/email-change",
      payload: { email: `${uniq("ny")}@example.test`, emailCode: proof },
    });
    expect(moved.statusCode, moved.body).toBe(202);
    expect(fieldOf(await deleteWithCode(b.session, proof))).toEqual(["emailCode"]);
    expect(await userExists(b.user.id)).toBe(true);
  });

  it("401s a signed-out ask", async () => {
    expect((await as(app, null, { method: "POST", url: "/api/v1/me/account-code" })).statusCode).toBe(401);
  });
});

describe("app_delete_account", () => {
  it("deletes only the transaction's own viewer", async () => {
    const victim: SeededUser = await createUser();
    await expect(
      admin.begin(async (tx) => {
        await tx`SELECT set_config('app.user_id', '999999', true)`;
        await tx`SELECT app_delete_account(${victim.id})`;
      }),
    ).rejects.toThrow(/may only delete itself/);
    expect(await userExists(victim.id)).toBe(true);
  });
});
