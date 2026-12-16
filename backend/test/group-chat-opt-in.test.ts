import type postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  joinAs,
  type SeededUser,
} from "./factories.ts";

/**
 * OPT-IN GROUP CHATS (drizzle/0193). Being in a group no longer puts you in
 * its chat: creating the chat seats its creator only, a membership never seats
 * anyone, and a member joins with `app_join_group_chat`. Ending a membership
 * still takes the seat.
 */

afterAll(async () => {
  await closeFactories();
});

/** A group with its admin and `n` members, and its chat, created by the admin. */
async function chatOf(n: number) {
  const owner = await createUser({ name: "Gry Gruppechat" });
  const group = await createGroup({ privacyLevel: "private_group" });
  await createMembership(owner.id, group.id, { role: "admin" });
  const members: SeededUser[] = [];
  for (let i = 0; i < n; i++) {
    const m = await createUser();
    await createMembership(m.id, group.id);
    members.push(m);
  }
  const [chat] = await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(owner.id)}, true)`;
    return tx<{ id: string }[]>`SELECT app_create_group_chat(${group.id}) AS id`;
  });
  return { owner, group, members, conversationId: Number(chat!.id) };
}

async function seats(conversationId: number): Promise<number[]> {
  const rows = await admin<{ user_id: string }[]>`
    SELECT user_id FROM conversation_participants WHERE conversation_id = ${conversationId} ORDER BY user_id`;
  return rows.map((r) => Number(r.user_id));
}

/** Run `run` in a transaction signed in as `userId`. */
async function asUser<T>(userId: number, run: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(userId)}, true)`;
    return run(tx);
  })) as T;
}

async function sqlState(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

async function writeIn(conversationId: number, authorId: number): Promise<number> {
  const [row] = await admin<{ id: string }[]>`
    INSERT INTO messages (conversation_id, seq, author_id, kind, body_raw, body_html)
    VALUES (${conversationId},
            (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE conversation_id = ${conversationId}),
            ${authorId}, 'regular', '', '')
    RETURNING id`;
  return Number(row!.id);
}

describe("seating a group's chat", () => {
  it("creating a chat seats only its creator", async () => {
    const { owner, conversationId } = await chatOf(3);
    expect(await seats(conversationId)).toEqual([owner.id]);
  });

  it("a new membership seats nobody", async () => {
    const { owner, group, conversationId } = await chatOf(1);
    const late = await createUser();
    await createMembership(late.id, group.id);
    expect(await seats(conversationId)).toEqual([owner.id]);
  });

  it("a membership update never reseats", async () => {
    const { owner, group, conversationId } = await chatOf(1);
    await admin`DELETE FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${owner.id}`;
    await admin`UPDATE memberships SET role = 'moderator' WHERE user_id = ${owner.id} AND group_id = ${group.id}`;
    await admin`UPDATE memberships SET status = 'active' WHERE user_id = ${owner.id} AND group_id = ${group.id}`;
    expect(await seats(conversationId)).toEqual([]);
  });

  it("ending a membership deletes the seat", async () => {
    const { owner, group, members, conversationId } = await chatOf(2);
    const [expelled, deleted] = members as [SeededUser, SeededUser];
    await joinAs(expelled, conversationId);
    await joinAs(deleted, conversationId);
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${expelled.id} AND group_id = ${group.id}`;
    await admin`DELETE FROM memberships WHERE user_id = ${deleted.id} AND group_id = ${group.id}`;
    expect(await seats(conversationId)).toEqual([owner.id]);
  });
});

describe("a group's bot is seated without joining", () => {
  it("creating a chat seats the group's active bot members", async () => {
    const owner = await createUser({ name: "Gry Gruppechat" });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const bot = await createUser({ isBot: true });
    await createMembership(bot.id, group.id);
    const pausedBot = await createUser({ isBot: true });
    await createMembership(pausedBot.id, group.id, { status: "pending" });
    const person = await createUser();
    await createMembership(person.id, group.id);
    const [chat] = await asUser(owner.id, (tx) => tx<{ id: string }[]>`SELECT app_create_group_chat(${group.id}) AS id`);
    expect(await seats(Number(chat!.id))).toEqual([owner.id, bot.id].sort((a, b) => a - b));
  });

  it("a bot made a member of a group with a chat is seated, and unseated when it ends", async () => {
    const { owner, group, conversationId } = await chatOf(1);
    const bot = await createUser({ isBot: true });
    await createMembership(bot.id, group.id);
    expect(await seats(conversationId)).toEqual([owner.id, bot.id].sort((a, b) => a - b));

    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${bot.id} AND group_id = ${group.id}`;
    expect(await seats(conversationId)).toEqual([owner.id]);

    // Reactivated: seated again, as 0098 did for everybody.
    await admin`UPDATE memberships SET status = 'active' WHERE user_id = ${bot.id} AND group_id = ${group.id}`;
    expect(await seats(conversationId)).toEqual([owner.id, bot.id].sort((a, b) => a - b));

    await admin`DELETE FROM memberships WHERE user_id = ${bot.id} AND group_id = ${group.id}`;
    expect(await seats(conversationId)).toEqual([owner.id]);
  });
});

describe("app_join_group_chat", () => {
  it("joining seats accepted, unmuted, caught up", async () => {
    const { owner, members, conversationId } = await chatOf(1);
    await writeIn(conversationId, owner.id);
    const latest = await writeIn(conversationId, owner.id);
    const [m] = members as [SeededUser];
    await joinAs(m, conversationId);
    const [row] = await admin<
      { state: string; muted: boolean; muted_until: Date | null; last_read_message_id: string | null }[]
    >`
      SELECT state, muted, muted_until, last_read_message_id FROM conversation_participants
       WHERE conversation_id = ${conversationId} AND user_id = ${m.id}`;
    expect(row).toMatchObject({ state: "accepted", muted: false, muted_until: null });
    expect(Number(row!.last_read_message_id)).toBe(latest);
  });

  it("joining twice changes nothing", async () => {
    const { members, conversationId } = await chatOf(1);
    const [m] = members as [SeededUser];
    const first = await asUser(m.id, (tx) => tx<{ id: string }[]>`SELECT app_join_group_chat(${conversationId}) AS id`);
    const before = await admin`
      SELECT * FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${m.id}`;
    const second = await asUser(m.id, (tx) => tx<{ id: string }[]>`SELECT app_join_group_chat(${conversationId}) AS id`);
    const after = await admin`
      SELECT * FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${m.id}`;
    expect(second[0]!.id).toBe(first[0]!.id);
    expect(after).toEqual(before);
  });

  it("joining over a legacy left seat makes it a fresh seat", async () => {
    const { owner, members, conversationId } = await chatOf(1);
    const [m] = members as [SeededUser];
    await writeIn(conversationId, owner.id);
    await admin`
      INSERT INTO conversation_participants
        (conversation_id, user_id, state, state_changed_at, left_at, muted)
      VALUES (${conversationId}, ${m.id}, 'left', now(), now(), true)`;
    const latest = await writeIn(conversationId, owner.id);

    await joinAs(m, conversationId);

    const [row] = await admin<
      { state: string; muted: boolean; left_at: Date | null; last_read_message_id: string | null }[]
    >`
      SELECT state, muted, left_at, last_read_message_id FROM conversation_participants
       WHERE conversation_id = ${conversationId} AND user_id = ${m.id}`;
    expect(row).toMatchObject({ state: "accepted", muted: false, left_at: null });
    expect(Number(row!.last_read_message_id)).toBe(latest);
  });

  it("a non-member cannot join", async () => {
    const { group, conversationId } = await chatOf(0);
    const stranger = await createUser();
    expect(await sqlState(joinAs(stranger, conversationId))).toBe("42501");
    const applicant = await createUser();
    await createMembership(applicant.id, group.id, { status: "pending" });
    expect(await sqlState(joinAs(applicant, conversationId))).toBe("42501");
  });

  it("a plain DM cannot be joined", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const [conv] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${a.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
      VALUES (${conv!.id}, ${a.id}, 'accepted', now())`;
    expect(await sqlState(joinAs(b, Number(conv!.id)))).toBe("P0002");
  });
});

describe("app_can_preview_group_chat", () => {
  it("preview is for active members only", async () => {
    const { group, members, conversationId } = await chatOf(1);
    const preview = (userId: number) =>
      asUser(userId, (tx) => tx<{ ok: boolean }[]>`SELECT app_can_preview_group_chat(${conversationId}) AS ok`).then(
        (r) => r[0]!.ok,
      );
    const [m] = members as [SeededUser];
    expect(await preview(m.id)).toBe(true);
    const applicant = await createUser();
    await createMembership(applicant.id, group.id, { status: "pending" });
    expect(await preview(applicant.id)).toBe(false);
    const stranger = await createUser();
    expect(await preview(stranger.id)).toBe(false);
  });

  it("an expelled member does not preview", async () => {
    const { group, members, conversationId } = await chatOf(1);
    const [m] = members as [SeededUser];
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${m.id} AND group_id = ${group.id}`;
    expect(await previewAs(m.id, conversationId)).toBe(false);
  });

  it("a plain DM is never previewed, not even by its own participant", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const [conv] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${a.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
      VALUES (${conv!.id}, ${a.id}, 'accepted', now())`;
    expect(await previewAs(a.id, Number(conv!.id))).toBe(false);
    expect(await previewAs(b.id, Number(conv!.id))).toBe(false);
  });
});

describe("a soft-deleted group's chat", () => {
  it("is neither previewed nor joined", async () => {
    const { group, members, conversationId } = await chatOf(1);
    const [m] = members as [SeededUser];
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${group.id}`;
    expect(await previewAs(m.id, conversationId)).toBe(false);
    expect(await sqlState(joinAs(m, conversationId))).toBe("42501");
    expect(await seats(conversationId)).not.toContain(m.id);
  });
});

async function previewAs(userId: number, conversationId: number): Promise<boolean> {
  const [row] = await asUser(userId, (tx) =>
    tx<{ ok: boolean }[]>`SELECT app_can_preview_group_chat(${conversationId}) AS ok`,
  );
  return row!.ok;
}

describe("deleting the account of a group chat's last seated person (drizzle/0193)", () => {
  /** Key and system-line text as the chat holds them now. */
  async function sealed(conversationId: number) {
    const [conv] = await admin<{ dek_wrapped: string | null; group_id: string | null }[]>`
      SELECT dek_wrapped, group_id FROM conversations WHERE id = ${conversationId}`;
    const lines = await admin<{ action_text: string | null }[]>`
      SELECT action_text FROM messages WHERE conversation_id = ${conversationId} AND kind = 'system'`;
    return { key: conv!.dek_wrapped, groupId: conv!.group_id, lines: lines.map((r) => r.action_text) };
  }

  it("keeps the chat's key and system lines, so a member who joins later reads its history", async () => {
    const { owner, members, conversationId } = await chatOf(2);
    const [writer, later] = members as [SeededUser, SeededUser];
    // The creator leaves (the seat is deleted, as `leaveGroupChat` does); the writer is then its only person.
    await admin`DELETE FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${owner.id}`;
    await joinAs(writer, conversationId);
    await writeIn(conversationId, writer.id);
    await admin`UPDATE conversations SET dek_wrapped = 'wrapped-key-for-test' WHERE id = ${conversationId}`;
    await admin`
      INSERT INTO messages (conversation_id, seq, author_id, kind, action_code, action_text)
      VALUES (${conversationId},
              (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE conversation_id = ${conversationId}),
              ${writer.id}, 'system', 'user_left', 'dm1.sealed-line')`;
    expect(await seats(conversationId)).toEqual([writer.id]);

    await asUser(writer.id, (tx) => tx`SELECT app_delete_account(${writer.id})`);

    expect(await seats(conversationId)).toEqual([]);
    expect(await sealed(conversationId)).toEqual({
      key: "wrapped-key-for-test",
      groupId: expect.anything(),
      lines: ["dm1.sealed-line"],
    });
    // The chat is still the group's: a member previews it and joins into the same key.
    expect(await previewAs(later.id, conversationId)).toBe(true);
    await joinAs(later, conversationId);
    expect(await seats(conversationId)).toEqual([later.id]);
    expect((await sealed(conversationId)).key).toBe("wrapped-key-for-test");
  });

  it("still forgets a plain conversation's key once nobody is left in it", async () => {
    const a = await createUser();
    const b = await createUser();
    const [conv] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id, dek_wrapped, is_group)
      VALUES (${a.id}, 'wrapped-key-for-test', true) RETURNING id`;
    const id = Number(conv!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
      VALUES (${id}, ${a.id}, 'accepted', now()), (${id}, ${b.id}, 'left', now())`;
    await admin`DELETE FROM conversation_participants WHERE conversation_id = ${id} AND user_id = ${b.id}`;

    await asUser(a.id, (tx) => tx`SELECT app_delete_account(${a.id})`);

    expect((await sealed(id)).key).toBeNull();
  });
});
