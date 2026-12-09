import { afterAll, describe, expect, it } from "vitest";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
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
 * THE ONE-TIME TRIM OF GROUP CHAT SEATS (drizzle/0194). Under the old rule
 * (0097) every active member was seated in their group's chat; from 0193 a
 * member joins it themselves. `app_group_chat_keep_writers()` keeps the seats
 * of those who ever wrote a message there and takes the rest, telling each
 * person whose seat it took with one bell row. 0194 runs it once; the test
 * runs it again on seeded data through the admin connection (the function is
 * not granted to the app role).
 */

afterAll(async () => {
  await closeFactories();
});

/**
 * A group, its chat, and its members seated the old way: everybody in. The
 * seats are written directly, as 0097's trigger did, since 0193's chat no
 * longer seats anyone on its own.
 */
async function oldStyleChat(people: SeededUser[], admins: SeededUser[] = []) {
  const creator = admins[0] ?? (await createUser({ name: "Gry Gruppechat" }));
  const group = await createGroup({ privacyLevel: "private_group" });
  for (const a of admins.length ? admins : [creator]) await createMembership(a.id, group.id, { role: "admin" });
  for (const p of people) await createMembership(p.id, group.id);
  const [chat] = await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(creator.id)}, true)`;
    return tx<{ id: string }[]>`SELECT app_create_group_chat(${group.id}) AS id`;
  });
  const conversationId = Number(chat!.id);
  for (const p of [...admins, ...people]) {
    if (p.id === creator.id) continue;
    await joinAs(p, conversationId);
  }
  return { creator, group, conversationId };
}

async function seats(conversationId: number): Promise<number[]> {
  const rows = await admin<{ user_id: string }[]>`
    SELECT user_id FROM conversation_participants WHERE conversation_id = ${conversationId} ORDER BY user_id`;
  return rows.map((r) => Number(r.user_id));
}

async function write(
  conversationId: number,
  authorId: number,
  opts: { kind?: "regular" | "system"; actionCode?: string; deleted?: boolean } = {},
): Promise<void> {
  await admin`
    INSERT INTO messages (conversation_id, seq, author_id, kind, action_code, body_raw, body_html, deleted_at)
    VALUES (${conversationId},
            (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE conversation_id = ${conversationId}),
            ${authorId}, ${opts.kind ?? "regular"}, ${opts.actionCode ?? null}, '', '',
            ${opts.deleted ? new Date() : null})`;
}

async function keepWriters(): Promise<void> {
  await admin`SELECT app_group_chat_keep_writers()`;
}

interface NoticeRow {
  user_id: string;
  group_id: string | null;
  actor_id: string | null;
  conversation_id: string | null;
  in_bell: boolean;
  pushed_at: Date | null;
}

async function notices(userIds: number[]): Promise<NoticeRow[]> {
  return admin<NoticeRow[]>`
    SELECT user_id, group_id, actor_id, data->>'conversation_id' AS conversation_id, in_bell, pushed_at
      FROM notifications
     WHERE notification_type = ${NOTIFICATION_TYPES.groupChatOptIn}
       AND user_id IN ${admin(userIds)}
     ORDER BY user_id`;
}

const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);

describe("app_group_chat_keep_writers", () => {
  it("marks a removed member's message notifications for that chat read, and no one else's", async () => {
    const [silent, writer] = [await createUser(), await createUser()];
    const { conversationId } = await oldStyleChat([silent, writer]);
    await write(conversationId, writer.id);
    const other = await oldStyleChat([silent]);
    await write(other.conversationId, silent.id);
    const pending = async (userId: number, chat: number) => {
      await admin`
        INSERT INTO notifications (user_id, notification_type, data)
        VALUES (${userId}, ${NOTIFICATION_TYPES.directMessage},
                ${admin.json({ conversation_id: chat, message_id: 1 })})`;
    };
    await pending(silent.id, conversationId);
    await pending(writer.id, conversationId);
    // A chat whose seat `silent` keeps: its notification still owes its e-mail.
    await pending(silent.id, other.conversationId);

    await keepWriters();

    const unread = async (userId: number, chat: number) => {
      const [row] = await admin<{ n: string }[]>`
        SELECT count(*) AS n FROM notifications
         WHERE user_id = ${userId} AND notification_type = ${NOTIFICATION_TYPES.directMessage}
           AND read = false AND data->>'conversation_id' = ${String(chat)}`;
      return Number(row!.n);
    };
    expect(await seats(conversationId)).toEqual([writer.id]);
    expect(await unread(silent.id, conversationId)).toBe(0);
    expect(await unread(writer.id, conversationId)).toBe(1);
    expect(await unread(silent.id, other.conversationId)).toBe(1);
  });

  it("keeps a seat whose member wrote a regular message", async () => {
    const [writer, deletedWriter] = [await createUser(), await createUser()];
    const { creator, conversationId } = await oldStyleChat([writer, deletedWriter]);
    await write(conversationId, writer.id);
    // "Ever wrote": a message later deleted still counts.
    await write(conversationId, deletedWriter.id, { deleted: true });

    await keepWriters();

    expect(await seats(conversationId)).toEqual(sorted([writer.id, deletedWriter.id]));
    expect(await notices([writer.id, deletedWriter.id])).toEqual([]);
    expect((await notices([creator.id])).map((n) => Number(n.user_id))).toEqual([creator.id]);
  });

  it("removes a seat with only system lines, and one with nothing", async () => {
    const [systemOnly, silent, writer] = [await createUser(), await createUser(), await createUser()];
    const { conversationId } = await oldStyleChat([systemOnly, silent, writer]);
    await write(conversationId, writer.id);
    await write(conversationId, systemOnly.id, { kind: "system", actionCode: "user_left" });
    await write(conversationId, systemOnly.id, { kind: "system", actionCode: "user_rejoined" });

    await keepWriters();

    expect(await seats(conversationId)).toEqual([writer.id]);
    const told = await notices([systemOnly.id, silent.id, writer.id]);
    expect(told.map((n) => Number(n.user_id))).toEqual(sorted([systemOnly.id, silent.id]));
    for (const n of told) expect(Number(n.conversation_id)).toBe(conversationId);
  });

  it("removes admins and the creator too when they never wrote", async () => {
    const [creator, coAdmin, writer] = [await createUser(), await createUser(), await createUser()];
    const { conversationId } = await oldStyleChat([writer], [creator, coAdmin]);
    await write(conversationId, writer.id);

    await keepWriters();

    expect(await seats(conversationId)).toEqual([writer.id]);
    const told = await notices([creator.id, coAdmin.id, writer.id]);
    expect(told.map((n) => Number(n.user_id))).toEqual(sorted([creator.id, coAdmin.id]));
    for (const n of told) expect(Number(n.conversation_id)).toBe(conversationId);
  });

  it("one bell notification per removed seat", async () => {
    const [a, b, writer] = [await createUser(), await createUser(), await createUser()];
    const { creator, group, conversationId } = await oldStyleChat([a, b, writer]);
    await write(conversationId, writer.id);
    // A second chat that `a` is also in: one notice per chat.
    const other = await oldStyleChat([a]);

    await keepWriters();

    const rows = await notices([creator.id, a.id, b.id, writer.id]);
    const here = rows.filter((r) => Number(r.conversation_id) === conversationId);
    expect(here.map((r) => Number(r.user_id))).toEqual(sorted([creator.id, a.id, b.id]));
    for (const r of here) {
      expect(Number(r.group_id)).toBe(group.id);
      expect(r.actor_id).toBeNull();
      expect(r.in_bell).toBe(true);
      expect(r.pushed_at).toBeNull();
    }
    const elsewhere = rows.filter((r) => Number(r.conversation_id) === other.conversationId);
    expect(elsewhere.map((r) => Number(r.user_id))).toEqual([a.id]);
    expect(Number(elsewhere[0]!.group_id)).toBe(other.group.id);

    // Run again: nothing left to take, nobody told twice.
    await keepWriters();
    expect(await notices([creator.id, a.id, b.id, writer.id])).toHaveLength(rows.length);

    // No push job is asserted here: pushes are enqueued only by `notify()`
    // (modules/notifications/service.ts), which this SQL function never calls,
    // and pg-boss's job table exists in the test database only once some file
    // has booted the queue, so a check here would depend on file order.
    // `pushed_at IS NULL` above is the row-level half.
  });

  it("keeps a bot's seat and never notifies a bot", async () => {
    const bot = await createUser({ name: "Hjælperen", isBot: true });
    const { conversationId } = await oldStyleChat([bot]);

    await keepWriters();

    expect(await seats(conversationId)).toEqual([bot.id]);
    expect(await notices([bot.id])).toEqual([]);
  });

  it("removes a deleted account's seat without notifying it", async () => {
    const gone = await createUser();
    const { conversationId } = await oldStyleChat([gone]);
    await admin`UPDATE users SET deleted_at = now() WHERE id = ${gone.id}`;

    await keepWriters();

    expect(await seats(conversationId)).not.toContain(gone.id);
    expect(await notices([gone.id])).toEqual([]);
  });

  it("removes a left seat, even a writer's, without notifying it", async () => {
    const leaver = await createUser();
    const { conversationId } = await oldStyleChat([leaver]);
    await write(conversationId, leaver.id);
    await admin`
      UPDATE conversation_participants SET state = 'left', left_at = now()
       WHERE conversation_id = ${conversationId} AND user_id = ${leaver.id}`;

    await keepWriters();

    expect(await seats(conversationId)).not.toContain(leaver.id);
    expect(await notices([leaver.id])).toEqual([]);
  });

  it("removes the seats in a soft-deleted group's chat without notifying anyone", async () => {
    const member = await createUser();
    const { creator, group, conversationId } = await oldStyleChat([member]);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${group.id}`;

    await keepWriters();

    expect(await seats(conversationId)).toEqual([]);
    expect(await notices([member.id, creator.id])).toEqual([]);
  });

  it("plain DMs are untouched", async () => {
    const [ada, bo] = [await createUser(), await createUser()];
    const [conv] = await admin<{ id: string }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${ada.id}) RETURNING id`;
    const conversationId = Number(conv!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conversationId}, ${ada.id}, 'accepted'), (${conversationId}, ${bo.id}, 'pending')`;

    await keepWriters();

    expect(await seats(conversationId)).toEqual(sorted([ada.id, bo.id]));
    expect(await notices([ada.id, bo.id])).toEqual([]);
  });

  it("is not callable by the app role", async () => {
    const [row] = await admin<{ may: boolean }[]>`
      SELECT has_function_privilege('theta_app', 'app_group_chat_keep_writers()', 'EXECUTE') AS may`;
    expect(row!.may).toBe(false);
  });
});
