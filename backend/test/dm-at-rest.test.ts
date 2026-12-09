import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dmMetrics } from "../src/crypto/dm/metrics.ts";
import { withData } from "../src/data/context.ts";
import { dmKeysRepo, dmsRepo, notificationsRepo, usersRepo } from "../src/data/index.ts";
import { setLlmClient } from "../src/modules/llm-bot/client.ts";
import { runBotReplyJob } from "../src/modules/llm-bot/job.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  dropDmChecks,
  openStoredExcerpt,
  openStoredMessage,
  openStoredName,
  openStoredSnapshotTexts,
} from "./dm-crypto-helpers.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  setGroupFeature,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * DM TEXT AT REST (theta-internal/plans/superpowers/specs/2026-09-25-dm-encryption-design.md).
 * What is STORED is ciphertext; what the API serves is unchanged. Each block
 * asserts both halves for one kind of DM text.
 */
let app: FastifyInstance;
let anna: SeededUser;
let bo: SeededUser;
let carla: SeededUser;
let group: SeededGroup;
const cookies = new Map<number, string>();
let keyCounter = 0;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  anna = await createUser({ name: "Anna Andersen" });
  bo = await createUser({ name: "Bo Bendtsen" });
  carla = await createUser({ name: "Carla Carlsen" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("dmrest") });
  for (const user of [anna, bo, carla]) {
    await createMembership(user.id, group.id);
    cookies.set(user.id, await signIn(user.id));
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// The 30-conversations-a-day cap (modules/dms/limits.ts) is real and this file
// is not a person — age everything out of the window, as api-v1-dms does.
beforeEach(async () => {
  await admin`UPDATE conversations SET created_at = now() - interval '2 days'`;
});

function call(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, who: SeededUser, payload?: object) {
  return app.inject({
    method,
    url,
    headers: {
      cookie: cookies.get(who.id)!,
      "x-theta-client": "theta-test/1.0",
      ...(method === "POST" ? { "idempotency-key": `dm-rest-${++keyCounter}-${uniq("k")}` } : {}),
    },
    ...(payload ? { payload } : {}),
  });
}

async function start(from: SeededUser, to: SeededUser[], text: string) {
  const res = await call("POST", "/api/v1/conversations", from, {
    recipientUserIds: to.map((u) => u.id),
    bodyMarkdown: text,
  });
  expect(res.statusCode, res.body).toBe(201);
  const data = res.json<{ data: { id: number; lastMessage: { id: number } } }>().data;
  return { conversationId: data.id, messageId: data.lastMessage.id };
}

async function send(from: SeededUser, conversationId: number, text: string, extra: object = {}) {
  const res = await call("POST", `/api/v1/conversations/${conversationId}/messages`, from, {
    bodyMarkdown: text,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ data: { id: number; replyTo: { excerpt: string } | null } }>().data;
}

async function thread(who: SeededUser, conversationId: number) {
  const res = await call("GET", `/api/v1/conversations/${conversationId}/messages`, who);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ data: { id: number; bodyHtml: string | null; actionText: string | null }[] }>().data;
}

describe("message bodies at rest", () => {
  it("stores every body field sealed and serves the thread unchanged", async () => {
    const { conversationId, messageId } = await start(anna, [bo], "Hemmeligt *loppemarked* på lørdag");
    const [row] = await admin<{ body_raw: string; body_html: string; body_blocks: unknown }[]>`
      SELECT body_raw, body_html, body_blocks FROM messages WHERE id = ${messageId}`;
    expect(row!.body_raw).toMatch(/^dm1\./);
    expect(row!.body_html).toMatch(/^dm1\./);
    expect(row!.body_blocks).toEqual({ enc: expect.stringMatching(/^dm1\./) });
    expect(JSON.stringify(row)).not.toContain("loppemarked");

    const [served] = await thread(anna, conversationId);
    expect(served!.bodyHtml).toContain("<em>loppemarked</em>");
    expect((await openStoredMessage(messageId)).bodyRaw).toBe("Hemmeligt *loppemarked* på lørdag");

    // The inbox excerpt is opened too.
    const inbox = await call("GET", `/api/v1/conversations/${conversationId}`, anna);
    expect(inbox.statusCode, inbox.body).toBe(200);
    expect(inbox.json<{ data: { lastMessage: { excerpt: string } } }>().data.lastMessage.excerpt).toContain(
      "loppemarked",
    );
  });

  it("seals an edit, and a reply quotes the edited words", async () => {
    const { conversationId, messageId } = await start(anna, [bo], "Første udgave");
    const edit = await call("PATCH", `/api/v1/messages/${messageId}`, anna, { bodyMarkdown: "Rettet udgave" });
    expect(edit.statusCode, edit.body).toBe(200);
    const [row] = await admin<{ body_raw: string }[]>`SELECT body_raw FROM messages WHERE id = ${messageId}`;
    expect(row!.body_raw).toMatch(/^dm1\./);
    expect((await openStoredMessage(messageId)).bodyRaw).toBe("Rettet udgave");

    const reply = await send(bo, conversationId, "Svar", { replyToMessageId: messageId });
    expect(reply.replyTo?.excerpt).toBe("Rettet udgave");
  });

  it("renders a field that will not open as a placeholder, and the thread still loads", async () => {
    const { conversationId, messageId: a } = await start(anna, [bo], "Den rigtige");
    const b = (await send(anna, conversationId, "Den anden")).id;
    // B now carries A's sealed html. The AAD names A's row, so it must not open as B.
    await admin`UPDATE messages SET body_html = (SELECT body_html FROM messages WHERE id = ${a}) WHERE id = ${b}`;
    const failuresBefore = dmMetrics.openFailures;

    const byId = new Map((await thread(anna, conversationId)).map((m) => [m.id, m.bodyHtml]));
    expect(byId.get(a)).toContain("Den rigtige");
    expect(byId.get(b)).toBe("<p>[Beskeden kunne ikke vises]</p>");
    expect(dmMetrics.openFailures).toBeGreaterThan(failuresBefore);
  });

  it("renders a plaintext value that slipped past the CHECKs as the placeholder (Release B)", async () => {
    const { conversationId, messageId } = await start(anna, [bo], "Forseglet");
    const restore = await dropDmChecks();
    try {
      await admin`UPDATE messages SET body_html = '<p>klartekst</p>' WHERE id = ${messageId}`;
      expect((await thread(anna, conversationId))[0]!.bodyHtml).toBe("<p>[Beskeden kunne ikke vises]</p>");
    } finally {
      await admin`UPDATE messages SET body_html = '' WHERE id = ${messageId}`;
      await restore();
    }
  });

  it("hands the bot its history in plaintext", async () => {
    const { conversationId } = await start(anna, [bo], "Til botten");
    const turns = await notificationsRepo.withSystemData((ctx) =>
      dmsRepo.recentMessagesForBot(ctx, conversationId, { limit: 5 }),
    );
    expect(turns.map((t) => t.bodyRaw)).toEqual(["Til botten"]);
  });
});

describe("conversation names and rename lines at rest", () => {
  async function groupConversation(): Promise<number> {
    return (await start(anna, [bo, carla], "Velkommen")).conversationId;
  }

  const rename = (conversationId: number, name: string | null) =>
    call("PATCH", `/api/v1/conversations/${conversationId}`, anna, { name });

  it("seals the name and the system line, and serves both", async () => {
    const conversationId = await groupConversation();
    const res = await rename(conversationId, "Loppemarkedsgruppen");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ data: { name: string | null } }>().data.name).toBe("Loppemarkedsgruppen");

    const [conv] = await admin<{ name: string }[]>`SELECT name FROM conversations WHERE id = ${conversationId}`;
    expect(conv!.name).toMatch(/^dm1\./);
    expect(await openStoredName(conversationId)).toBe("Loppemarkedsgruppen");

    const [line] = await admin<{ id: string; action_text: string }[]>`
      SELECT id, action_text FROM messages
       WHERE conversation_id = ${conversationId} AND action_code = 'renamed_conversation'`;
    expect(line!.action_text).toMatch(/^dm1\./);
    expect((await openStoredMessage(Number(line!.id))).actionText).toBe("Loppemarkedsgruppen");
    expect((await thread(anna, conversationId)).map((m) => m.actionText)).toContain("Loppemarkedsgruppen");
  });

  it("writes nothing for a rename to the same name, although every seal differs", async () => {
    const conversationId = await groupConversation();
    await rename(conversationId, "Samme navn");
    await rename(conversationId, "Samme navn");
    const lines = await admin`
      SELECT 1 FROM messages WHERE conversation_id = ${conversationId} AND action_code = 'renamed_conversation'`;
    expect(lines).toHaveLength(1);
  });

  /** REVIEW FOCUS 5 — the double Enter, now that no two seals of a name are equal. */
  it("appends exactly one line for two identical renames sent at once", async () => {
    const conversationId = await groupConversation();
    const [a, b] = await Promise.all([rename(conversationId, "Dobbelt Enter"), rename(conversationId, "Dobbelt Enter")]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const lines = await admin`
      SELECT 1 FROM messages WHERE conversation_id = ${conversationId} AND action_code = 'renamed_conversation'`;
    expect(lines).toHaveLength(1);
  });

  it("clears a name that will not open — it shows as NULL, but is not equal to NULL", async () => {
    const conversationId = await groupConversation();
    await rename(conversationId, "Snart ulæselig");
    // Sealed, but for another field: the shape of ciphertext, and it will never open as the name.
    await admin`
      UPDATE conversations SET name = (
        SELECT body_raw FROM messages WHERE conversation_id = ${conversationId} AND kind = 'regular' LIMIT 1)
       WHERE id = ${conversationId}`;
    const cleared = await rename(conversationId, null);
    expect(cleared.statusCode, cleared.body).toBe(200);
    const [conv] = await admin<{ name: string | null }[]>`SELECT name FROM conversations WHERE id = ${conversationId}`;
    expect(conv!.name).toBeNull();
    const lines = await admin`
      SELECT 1 FROM messages WHERE conversation_id = ${conversationId} AND action_code = 'renamed_conversation'`;
    expect(lines).toHaveLength(2);
  });

  it("clears a sealed name back to NULL", async () => {
    const conversationId = await groupConversation();
    await rename(conversationId, "Midlertidig");
    const cleared = await rename(conversationId, null);
    expect(cleared.json<{ data: { name: string | null } }>().data.name).toBeNull();
    const [conv] = await admin<{ name: string | null }[]>`SELECT name FROM conversations WHERE id = ${conversationId}`;
    expect(conv!.name).toBeNull();
  });
});

describe("notification excerpts at rest", () => {
  async function accepted(): Promise<number> {
    const { conversationId } = await start(anna, [bo], "Hej Bo");
    await send(bo, conversationId, "Hej Anna"); // replying accepts, which opens the gate
    return conversationId;
  }

  async function dmNotificationsFor(userId: number, conversationId: number) {
    return admin<{ id: string; data: Record<string, unknown> }[]>`
      SELECT id, data FROM notifications
       WHERE user_id = ${userId} AND notification_type = ${NOTIFICATION_TYPES.directMessage}
         AND data->>'conversation_id' = ${String(conversationId)}
       ORDER BY id`;
  }

  it("stores the excerpt sealed, and every reader gets the words", async () => {
    const conversationId = await accepted();
    const messageId = (await send(anna, conversationId, "Kage på fredag?")).id;
    const row = (await dmNotificationsFor(bo.id, conversationId)).find((n) => n.data.message_id === messageId)!;
    expect(String(row.data.excerpt)).toMatch(/^dm1\./);
    expect(await openStoredExcerpt(Number(row.id))).toBe("Kage på fredag?");

    const forJob = await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.findNotificationForJob(ctx, Number(row.id)),
    );
    expect(forJob?.data.excerpt).toBe("Kage på fredag?"); // what push and mail are built from
  });

  /**
   * OSO-950: a reaction's push quotes the message it is on. The quote is the
   * reacted message's words, so it is sealed like any excerpt — under the
   * reaction row's own id — and opened for the push job like one.
   */
  it("seals a reaction's quote of the message, and the push job gets the words", async () => {
    const conversationId = await accepted();
    const messageId = (await send(anna, conversationId, "Tager du kagen med?")).id;
    const reacted = await call("PUT", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent("👍")}`, bo);
    expect(reacted.statusCode, reacted.body).toBe(200);

    const row = (await dmNotificationsFor(anna.id, conversationId)).find((n) => n.data.reaction === "👍")!;
    expect(row.data.message_id).toBe(messageId);
    expect(String(row.data.excerpt)).toMatch(/^dm1\./);
    expect(await openStoredExcerpt(Number(row.id))).toBe("Tager du kagen med?");

    const forJob = await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.findNotificationForJob(ctx, Number(row.id)),
    );
    expect(forJob?.data.excerpt).toBe("Tager du kagen med?");
  });

  it("quotes nothing for a reaction on a message that will not open — never the placeholder", async () => {
    const conversationId = await accepted();
    const messageId = (await send(anna, conversationId, "Bliver ulæselig")).id;
    // Another message's sealed body: valid ciphertext under the wrong AAD.
    await admin`
      UPDATE messages SET body_raw = (SELECT body_raw FROM messages WHERE conversation_id = ${conversationId}
                                        AND id <> ${messageId} AND body_raw LIKE 'dm1.%' LIMIT 1)
       WHERE id = ${messageId}`;
    const reacted = await call("PUT", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent("👍")}`, bo);
    expect(reacted.statusCode, reacted.body).toBe(200);

    const row = (await dmNotificationsFor(anna.id, conversationId)).find((n) => n.data.reaction === "👍")!;
    expect(row.data.excerpt).toBe("");
  });

  it("keeps the gated excerpt empty — it is never sealed", async () => {
    const { conversationId } = await start(anna, [carla], "Anmodning");
    const [row] = await dmNotificationsFor(carla.id, conversationId);
    expect(row!.data.excerpt).toBe("");
  });

  it("scrubs a deleted message's notification by its id", async () => {
    const conversationId = await accepted();
    const gone = (await send(anna, conversationId, "Fortryder")).id;
    const kept = (await send(anna, conversationId, "Bliver")).id;
    expect((await call("DELETE", `/api/v1/messages/${gone}`, anna)).statusCode).toBe(204);
    const rows = await dmNotificationsFor(bo.id, conversationId);
    expect(rows.find((n) => n.data.message_id === gone)!.data).not.toHaveProperty("excerpt");
    expect(await openStoredExcerpt(Number(rows.find((n) => n.data.message_id === kept)!.id))).toBe("Bliver");
  });

  /**
   * OSO-1983: a conversation that is GONE (a group's chat deleted, OSO-1693)
   * takes its key with it, while its notifications stay. Their excerpts open
   * to no preview, and that is not an open failure — nothing was tampered
   * with and no key went missing from a conversation that still exists. The
   * same row with the conversation still there and its key gone IS one.
   */
  it("opens a deleted conversation's excerpts to no preview, without counting a failure", async () => {
    const gone = await accepted();
    const goneMessage = (await send(anna, gone, "Chatten slettes")).id;
    const [goneRow] = (await dmNotificationsFor(bo.id, gone)).filter((n) => n.data.message_id === goneMessage);
    const keyless = await accepted();
    const keylessMessage = (await send(anna, keyless, "Nøglen forsvinder")).id;
    const [keylessRow] = (await dmNotificationsFor(bo.id, keyless)).filter((n) => n.data.message_id === keylessMessage);

    await admin`DELETE FROM conversations WHERE id = ${gone}`;
    await admin`UPDATE conversations SET dek_wrapped = NULL WHERE id = ${keyless}`;

    const before = dmMetrics.openFailures;
    const forJob = await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.findNotificationForJob(ctx, Number(goneRow!.id)),
    );
    expect(forJob?.data.excerpt).toBe("");
    expect(dmMetrics.openFailures).toBe(before);

    const keylessForJob = await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.findNotificationForJob(ctx, Number(keylessRow!.id)),
    );
    expect(keylessForJob?.data.excerpt).toBe("");
    expect(dmMetrics.openFailures).toBe(before + 1);
  });

  it("does not call a conversation gone because the viewer cannot see it", async () => {
    const theirs = await accepted(); // anna and bo; carla is not in it
    const missing = await accepted();
    await admin`DELETE FROM conversations WHERE id = ${missing}`;
    const gone = await withData({ id: carla.id, isStaff: false }, (ctx) =>
      dmKeysRepo.goneConversations(ctx, [theirs, missing]),
    );
    expect([...gone]).toEqual([missing]);
  });

  it("crypto-shreds a conversation once every participant has deleted their account", async () => {
    // Two users of its own: deleting anna or bo would break every later test.
    const dora = await createUser({ name: "Dora Dahl" });
    const erik = await createUser({ name: "Erik Eriksen" });
    for (const user of [dora, erik]) {
      await createMembership(user.id, group.id);
      cookies.set(user.id, await signIn(user.id));
    }
    const { conversationId } = await start(dora, [erik], "Hej Erik");
    await send(erik, conversationId, "Hej Dora");
    const dekOf = async () =>
      (await admin<{ dek_wrapped: string | null }[]>`SELECT dek_wrapped FROM conversations WHERE id = ${conversationId}`)[0]!
        .dek_wrapped;
    const leave = (user: SeededUser) =>
      withData({ id: user.id, isStaff: false }, (ctx) => usersRepo.deleteAccount(ctx, user.id));

    await leave(erik);
    expect(await dekOf()).not.toBeNull(); // one participant remains: kept, as today
    await leave(dora);
    expect(await dekOf()).toBeNull();
  });

  it("crypto-shreds a conversation with a bot once its last person is gone: a bot seat does not count", async () => {
    const frida = await createUser({ name: "Frida Fisker" });
    const bot = await createUser({ name: "Gruppe-bot", isBot: true });
    await createMembership(frida.id, group.id);
    cookies.set(frida.id, await signIn(frida.id));
    const { conversationId } = await start(frida, [carla], "Hej");
    await admin`INSERT INTO conversation_participants (conversation_id, user_id) VALUES (${conversationId}, ${bot.id})`;
    await admin`DELETE FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${carla.id}`;

    await withData({ id: frida.id, isStaff: false }, (ctx) => usersRepo.deleteAccount(ctx, frida.id));
    const [row] = await admin<{ dek_wrapped: string | null }[]>`
      SELECT dek_wrapped FROM conversations WHERE id = ${conversationId}`;
    expect(row!.dek_wrapped).toBeNull();
    const seats = await admin`
      SELECT 1 FROM conversation_participants WHERE conversation_id = ${conversationId} AND user_id = ${bot.id}`;
    expect(seats).toHaveLength(1); // the bot's seat is still there, and changes nothing
  });
});

describe("report snapshots at rest", () => {
  it("seals the snapshot; the group's moderator reads it, a plain member gets no key", async () => {
    const spammer = await createUser({ name: "Sigurd Spam" });
    const mod = await createUser({ name: "Mona Moderator" });
    // The reported user moderates the group too — and still gets no key to a
    // report about himself (drizzle/0092, like `findReport`).
    await createMembership(spammer.id, group.id, { role: "moderator" });
    await createMembership(mod.id, group.id, { role: "moderator" });
    for (const user of [spammer, mod]) cookies.set(user.id, await signIn(user.id));

    const { conversationId } = await start(spammer, [carla], "Køb billige solbriller");
    const filed = await call("POST", `/api/v1/conversations/${conversationId}/reports`, carla, {
      userId: spammer.id,
      groupId: group.id,
      reason: "Spam",
    });
    expect(filed.statusCode, filed.body).toBe(201);

    const [report] = await admin<{ id: string; messages_snapshot: { text: string }[] }[]>`
      SELECT id, messages_snapshot FROM dm_reports WHERE conversation_id = ${conversationId}`;
    const reportId = Number(report!.id);
    expect(report!.messages_snapshot[0]!.text).toMatch(/^dm1\./);
    expect(await openStoredSnapshotTexts(conversationId)).toEqual(["Køb billige solbriller"]);

    const queue = await call("GET", `/api/v1/groups/${group.slug}/dm-reports`, mod);
    expect(queue.statusCode, queue.body).toBe(200);
    const item = queue
      .json<{ data: { id: number; messages: { text: string }[] }[] }>()
      .data.find((r) => r.id === reportId);
    expect(item!.messages.map((m) => m.text)).toEqual(["Køb billige solbriller"]);

    // The single lookup (`findReport`) opens it too: closing the case answers with the report.
    const single = await call("PATCH", `/api/v1/groups/${group.slug}/dm-reports/${reportId}`, mod, {
      status: "handled",
    });
    expect(single.statusCode, single.body).toBe(200);
    expect(single.json<{ data: { messages: { text: string }[] } }>().data.messages.map((m) => m.text)).toEqual([
      "Køb billige solbriller",
    ]);

    const keyFor = (viewerId: number) =>
      withData({ id: viewerId, isStaff: false }, (ctx) => dmKeysRepo.wrappedReportKeys(ctx, [reportId]));
    expect((await keyFor(mod.id)).size).toBe(1);
    expect((await keyFor(anna.id)).size).toBe(0); // a plain member of the group
    expect((await keyFor(spammer.id)).size).toBe(0); // the reported moderator
  });
});

describe("DM bot transcripts at rest", () => {
  it("seals the transcript and serves it to a participant", async () => {
    const owner = await createUser({ name: "Olga Ejer" });
    const botGroup = await createGroup({ privacyLevel: "public_group", slug: uniq("dmbot") });
    await createMembership(owner.id, botGroup.id, { role: "admin" });
    await createMembership(carla.id, botGroup.id);
    cookies.set(owner.id, await signIn(owner.id));
    await setGroupFeature(botGroup.id, "group_bots");
    // Created through the gated route, exactly as test/llm-bot-job.test.ts does.
    const botRes = await call("POST", `/api/v1/groups/${botGroup.slug}/bot`, owner, {
      name: "Hjælperen",
      persona: "Kort og venlig.",
    });
    expect(botRes.statusCode, botRes.body).toBe(201);
    const botUserId = botRes.json<{ data: { user: { id: number } } }>().data.user.id;

    setJobQueue(new RecordingQueue());
    setLlmClient({
      configured: true,
      async chatCompletion() {
        return { content: "Loppemarkedet er lørdag.", toolCalls: [] };
      },
    });
    try {
      const bot: SeededUser = { id: botUserId, email: "" }; // `start` reads only the id
      const { conversationId, messageId } = await start(carla, [bot], "Hvornår er loppemarkedet?");
      await runBotReplyJob({ kind: "dm", conversationId, botUserId, triggeringMessageId: messageId });

      const [trace] = await admin<{ message_id: string; transcript: unknown }[]>`
        SELECT t.message_id, t.transcript FROM group_bot_traces t
          JOIN messages m ON m.id = t.message_id
         WHERE t.kind = 'dm' AND m.conversation_id = ${conversationId}`;
      expect(trace!.transcript).toEqual({ enc: expect.stringMatching(/^dm1\./) });
      expect(JSON.stringify(trace).toLowerCase()).not.toContain("loppemarked");

      const served = await call("GET", `/api/v1/messages/${trace!.message_id}/bot/trace`, carla);
      expect(served.statusCode, served.body).toBe(200);
      expect(JSON.stringify(served.json<{ data: { transcript: unknown } }>().data.transcript)).toContain(
        "Hvornår er loppemarkedet?",
      );
    } finally {
      setLlmClient(null);
    }
  });
});

describe("idempotent replays of a DM", () => {
  it("stores the answer sealed and replays the same words", async () => {
    const { conversationId } = await start(anna, [bo], "Start");
    const key = `replay-${uniq("k")}`;
    const post = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/conversations/${conversationId}/messages`,
        headers: { cookie: cookies.get(anna.id)!, "x-theta-client": "theta-test/1.0", "idempotency-key": key },
        payload: { bodyMarkdown: "Sendt to gange" },
      });
    const first = await post();
    expect(first.statusCode, first.body).toBe(201);
    const [stored] = await admin<{ body: unknown }[]>`
      SELECT body FROM idempotency_keys WHERE user_id = ${anna.id} AND key = ${key}`;
    expect(stored!.body).toEqual({ enc: expect.stringMatching(/^dm1\./), c: conversationId });

    const again = await post();
    expect(again.statusCode).toBe(201);
    expect(again.json<{ data: unknown }>().data).toEqual(first.json<{ data: unknown }>().data);
    expect(again.json<{ meta: { idempotentReplay?: boolean } }>().meta.idempotentReplay).toBe(true);
  });

  it("seals a new conversation's answer — its first message — and replays it", async () => {
    const key = `replay-${uniq("k")}`;
    const post = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/conversations",
        headers: { cookie: cookies.get(anna.id)!, "x-theta-client": "theta-test/1.0", "idempotency-key": key },
        payload: { recipientUserIds: [carla.id], bodyMarkdown: "Første ord" },
      });
    const first = await post();
    expect(first.statusCode, first.body).toBe(201);
    const conversationId = first.json<{ data: { id: number } }>().data.id;
    const [stored] = await admin<{ body: unknown }[]>`
      SELECT body FROM idempotency_keys WHERE user_id = ${anna.id} AND key = ${key}`;
    expect(stored!.body).toEqual({ enc: expect.stringMatching(/^dm1\./), c: conversationId });
    expect(JSON.stringify(stored)).not.toContain("Første ord");

    const again = await post();
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json<{ data: unknown }>().data).toEqual(first.json<{ data: unknown }>().data);
  });
});
