import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn, updateGroupRow } from "./groups-factories.ts";

/**
 * DELETING A GROUP'S CHAT — OSO-1693. An admin who is a member may delete it,
 * messages and all, and turn it on again as a new one; not during a call. A
 * report from it outlives it, with the key its snapshot is sealed under.
 */

let app: FastifyInstance;
let boss: SeededUser;
let member: SeededUser;
const cookies: Record<string, string> = {};

const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, user: SeededUser, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { "x-theta-client": "theta-test/1.0", cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload }),
  });

async function groupWithChat(): Promise<{ group: SeededGroup; chatId: number }> {
  const group = await createGroup({ privacyLevel: "private_group", name: uniq("chat") });
  await createMembership(boss.id, group.id, { role: "admin" });
  await createMembership(member.id, group.id);
  const res = await send("PUT", `/api/v1/groups/${group.id}/chat`, boss);
  expect(res.statusCode).toBe(200);
  const chatId = res.json().data.conversationId as number;
  // Seats are opt-in (drizzle/0193): the member joins to write.
  expect((await send("POST", `/api/v1/conversations/${chatId}/join`, member)).statusCode).toBe(200);
  return { group, chatId };
}

async function say(chatId: number, user: SeededUser, text: string): Promise<number> {
  const res = await send("POST", `/api/v1/conversations/${chatId}/messages`, user, { bodyMarkdown: text });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

const chatExists = async (chatId: number) =>
  (await admin`SELECT 1 FROM conversations WHERE id = ${chatId}`).length > 0;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  boss = await createUser({ name: "Bodil Bestyrer" });
  member = await createUser({ name: "Mads Medlem" });
  for (const user of [boss, member]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("DELETE /groups/{ref}/chat", () => {
  it("counts the live messages for the admin, deletes them all, and lets the chat be turned on again", async () => {
    const { group, chatId } = await groupWithChat();
    await say(chatId, member, "Hej alle");
    const gone = await say(chatId, boss, "Velkommen");
    await admin`UPDATE messages SET deleted_at = now() WHERE id = ${gone}`;
    // A post's card too: its BEFORE DELETE trigger (0156) runs in the cascade.
    await updateGroupRow(group.id, { share_posts_in_chat: true });
    const post = await send("POST", `/api/v1/groups/${group.id}/posts`, member, { bodyMarkdown: "Arbejdsdag lørdag" });
    expect(post.statusCode).toBe(201);
    await send("POST", `/api/v1/conversations/${chatId}/read`, member, {});

    const seen = await send("GET", `/api/v1/groups/${group.id}/chat?count=true`, boss);
    expect(seen.json().data).toMatchObject({ conversationId: chatId, messageCount: 2, can: { create: false } });
    // Only when asked (the Chat tab's read), and never for a member.
    expect((await send("GET", `/api/v1/groups/${group.id}/chat`, boss)).json().data.messageCount).toBeNull();
    expect((await send("GET", `/api/v1/groups/${group.id}/chat?count=true`, member)).json().data.messageCount).toBeNull();

    const res = await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ conversationId: null, joined: false, messageCount: null, can: { create: true } });
    expect(await chatExists(chatId)).toBe(false);
    expect(await admin`SELECT 1 FROM messages WHERE conversation_id = ${chatId}`).toHaveLength(0);
    // The post stays: only its card in the chat went.
    expect(await admin`SELECT 1 FROM posts WHERE id = ${post.json().data.id as number}`).toHaveLength(1);
    expect((await send("GET", `/api/v1/groups/${group.id}/chat`, member)).json().data.conversationId).toBeNull();

    // Again: nothing there, the same answer.
    expect((await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss)).statusCode).toBe(200);

    const again = await send("PUT", `/api/v1/groups/${group.id}/chat`, boss);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.conversationId).not.toBe(chatId);
    const fresh = await send("GET", `/api/v1/groups/${group.id}/chat?count=true`, boss);
    expect(fresh.json().data.messageCount).toBe(0);
    // The new chat seats only the admin who turned it on (drizzle/0193): the
    // member who had joined the old one previews the new one until they join.
    const newId = again.json().data.conversationId as number;
    const seats = await admin<{ user_id: string }[]>`
      SELECT user_id FROM conversation_participants WHERE conversation_id = ${newId}`;
    expect(seats.map((r) => Number(r.user_id))).toEqual([boss.id]);
    expect((await send("GET", `/api/v1/groups/${group.id}/chat`, member)).json().data).toMatchObject({
      conversationId: newId,
      joined: false,
    });
  });

  it("leaves nothing to preview, join or leave once deleted (drizzle/0193)", async () => {
    const { group, chatId } = await groupWithChat();
    const outsider = await createUser({ name: uniq("Olga") });
    await createMembership(outsider.id, group.id);
    cookies[outsider.id] = await signIn(outsider.id);
    // A member who never joined previews it, until it is gone.
    expect((await send("GET", `/api/v1/conversations/${chatId}`, outsider)).json().data.preview).toBe(true);

    expect((await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss)).statusCode).toBe(200);

    expect((await send("GET", `/api/v1/conversations/${chatId}`, outsider)).statusCode).toBe(404);
    expect((await send("GET", `/api/v1/conversations/${chatId}/messages`, outsider)).statusCode).toBe(404);
    expect((await send("POST", `/api/v1/conversations/${chatId}/join`, outsider)).statusCode).toBe(404);
    // The member who had joined has no seat to leave.
    expect((await send("POST", `/api/v1/conversations/${chatId}/leave`, member)).statusCode).toBe(404);
  });

  it("keeps a deleted chat kept for its report out of every preview (drizzle/0193)", async () => {
    const { group, chatId } = await groupWithChat();
    await say(chatId, member, "Køb billige solbriller");
    await admin`
      INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, group_id, reason, messages_snapshot, status)
      VALUES (${chatId}, ${member.id}, ${boss.id}, ${group.id}, 'spam', '[]'::jsonb, 'pending')`;
    expect((await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss)).statusCode).toBe(200);
    // The row stays, detached from the group: no member may look in, or join.
    expect(await chatExists(chatId)).toBe(true);
    for (const user of [boss, member]) {
      expect((await send("GET", `/api/v1/conversations/${chatId}`, user)).statusCode).toBe(404);
      expect((await send("POST", `/api/v1/conversations/${chatId}/join`, user)).statusCode).toBe(404);
    }
  });

  it("is refused to a member who is not an admin", async () => {
    const { group, chatId } = await groupWithChat();
    const res = await send("DELETE", `/api/v1/groups/${group.id}/chat`, member);
    expect(res.statusCode).toBe(403);
    expect(await chatExists(chatId)).toBe(true);
  });

  it("keeps a report from the chat, pending or not, and the key it is sealed under, without a word to the admin", async () => {
    const { group, chatId } = await groupWithChat();
    await say(chatId, member, "Køb billige solbriller");
    const [report] = await admin<{ id: string }[]>`
      INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, group_id, reason, messages_snapshot, status)
      VALUES (${chatId}, ${member.id}, ${boss.id}, ${group.id}, 'spam', '[]'::jsonb, 'pending')
      RETURNING id`;

    await updateGroupRow(group.id, { share_posts_in_chat: true });
    // A pending report does not stop it: refusing would tell the admin it exists.
    expect((await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss)).statusCode).toBe(200);

    // The report stays, still pending, and so does the row its snapshot's key
    // is on: out of the group, with no messages and no seats.
    const [kept] = await admin<{ status: string }[]>`SELECT status FROM dm_reports WHERE id = ${report!.id}`;
    expect(kept).toEqual({ status: "pending" });
    const [husk] = await admin<{ group_id: string | null }[]>`SELECT group_id FROM conversations WHERE id = ${chatId}`;
    expect(husk).toEqual({ group_id: null });
    expect(await admin`SELECT 1 FROM messages WHERE conversation_id = ${chatId}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM conversation_participants WHERE conversation_id = ${chatId}`).toHaveLength(0);
    // The share switches went back off with the chat.
    const [g] = await admin<{ share_posts_in_chat: boolean }[]>`SELECT share_posts_in_chat FROM groups WHERE id = ${group.id}`;
    expect(g!.share_posts_in_chat).toBe(false);

    // A new chat can be turned on: the old one no longer holds the group's place.
    const again = await send("PUT", `/api/v1/groups/${group.id}/chat`, boss);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.conversationId).not.toBe(chatId);
  });

  it("waits for a call in the chat to end", async () => {
    const { group, chatId } = await groupWithChat();
    const [call] = await admin<{ id: string }[]>`
      INSERT INTO calls (conversation_id, created_by, media, kind, ring_mode, state)
      VALUES (${chatId}, ${boss.id}, 'audio', 'group', 'notify', 'active')
      RETURNING id`;
    const refused = await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toMatch(/opkald/);
    expect(await chatExists(chatId)).toBe(true);

    await admin`UPDATE calls SET state = 'ended', ended_at = now() WHERE id = ${call!.id}`;
    expect((await send("DELETE", `/api/v1/groups/${group.id}/chat`, boss)).statusCode).toBe(200);
  });
});
