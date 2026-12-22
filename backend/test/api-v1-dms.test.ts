import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installClientHeaderGuard } from "../src/http/client-header.ts";
import { installRouteGuard } from "../src/http/define-route.ts";
import { installProblemHandler } from "../src/http/problems.ts";
import { MAX_PARTICIPANTS } from "../src/data/dms.ts";
import { conversationRoutes } from "../src/routes/v1/conversations.ts";
import { dmReportRoutes } from "../src/routes/v1/dm-reports.ts";
import { messageRoutes } from "../src/routes/v1/messages.ts";
import { buildServer } from "../src/server.ts";
import { fixtureConversationKey, openStoredSnapshotTexts } from "./dm-crypto-helpers.ts";
import { messageRef, sealText } from "../src/modules/dms/sealed.ts";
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
import { createUpload, signIn } from "./groups-factories.ts";
import { withData } from "../src/data/context.ts";
import { usersRepo } from "../src/data/index.ts";
import { jobQueue, QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";

/**
 * DIRECT MESSAGES — spec §2.10, eighteen operations
 *
 * What this file exists to pin, beyond the per-operation matrix:
 *
 *  1. THE STABLE MESSAGE RANGE (§4.1's "single biggest correctness win"). The
 *     legacy thread read is "the newest N" and that window SLIDES, so a burst
 *     between two polls silently drops messages. Every arm here is anchored on
 *     a message id, and the test that matters is the one that WRITES BETWEEN
 *     TWO READS and proves nothing is lost or repeated.
 *
 *  2. THE 404 THAT IS THE ACCESS MODEL. A non-participant — anonymous, a
 *     stranger, a SITE ADMIN, someone who has LEFT — gets a 404 that is
 *     byte-identical to a conversation that does not exist. Platform staff are
 *     not exempt, and that is the one place in the surface where they are
 *     already excluded: a 403 would confirm which ids are conversations.
 *
 *  3. A BLOCKED SENDER NEVER LEARNS THEY ARE BLOCKED. 201 and a silently
 *     declined participant row, on both the create path and the add path.
 *
 *  4. D11 CORRESPONDENCE IN BOTH DIRECTIONS. A `can` that says true means the
 *     route succeeds; one that says false means it refuses.
 *
 *  5. §1.10 POLLABLE COMPLETENESS. Both pollable reads get a test that mutates
 *     each rendered element in turn — including a participant's NAME, which
 *     has no natural mark and is the one most likely to be missed.
 *
 * WHY THIS FILE REGISTERS THE ROUTES ITSELF
 * `src/routes/v1/index.ts` is orchestrator-owned and this domain does not edit
 * it; the three-line diff is in the handover. The scope below installs exactly
 * what `apiV1Routes` installs, so every request goes through the real
 * envelope, the real Zod serializer and the real problem handler. When the
 * registration lands upstream this block stops firing and nothing else in the
 * file changes.
 */
async function buildAppWithDmRoutes(): Promise<FastifyInstance> {
  const app = await buildServer();
  if (!(await registeredInIndex())) {
    await app.register(
      async (scope) => {
        scope.setValidatorCompiler(validatorCompiler);
        scope.setSerializerCompiler(serializerCompiler);
        // Fastify permits one not-found handler per prefix and the real
        // `/api/v1` scope already registered it; shadow the setter so only the
        // error handler lands. See test/api-v1-users.test.ts for the full note.
        const shim = scope as unknown as { setNotFoundHandler: unknown };
        const original = shim.setNotFoundHandler;
        shim.setNotFoundHandler = () => scope;
        installProblemHandler(scope);
        shim.setNotFoundHandler = original;

        installRouteGuard(scope);
        installClientHeaderGuard(scope);
        await scope.register(conversationRoutes);
        await scope.register(messageRoutes);
        await scope.register(dmReportRoutes);
      },
      { prefix: "/api/v1" },
    );
  }
  await app.ready();
  return app;
}

async function registeredInIndex(): Promise<boolean> {
  const source = await readFile(
    new URL("../src/routes/v1/index.ts", import.meta.url),
    "utf8",
  );
  return source.includes("conversationRoutes");
}

let app: FastifyInstance;

/** The viewer most requests are made as. */
let me: SeededUser;
/** Shares `sharedG` with everybody in it. */
let peer: SeededUser;
let third: SeededUser;
/** Shares nothing with anyone. */
let stranger: SeededUser;
let siteAdmin: SeededUser;
/** Blocks `me` before any conversation exists. */
let blocker: SeededUser;
/** A moderator of `sharedG`, for the report queue. */
let moderator: SeededUser;
/** A plain member of `sharedG`, for the queue's negative case. */
let plainMember: SeededUser;

let sharedG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
/** Only `stranger` is in it — nothing is shared through it. */
let strangerG: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_ID = 987_654_321;

beforeAll(async () => {
  app = await buildAppWithDmRoutes();

  me = await createUser({ name: "Anna Andersen" });
  peer = await createUser({ name: "Bo Bendtsen" });
  third = await createUser({ name: "Carla Carlsen" });
  stranger = await createUser({ name: "Frida Fremmed" });
  siteAdmin = await createUser({ name: "Site Admin", admin: true });
  blocker = await createUser({ name: "Bea Blokerer" });
  moderator = await createUser({ name: "Mads Moderator" });
  plainMember = await createUser({ name: "Pia Plain" });

  sharedG = await createGroup({ privacyLevel: "public_group", slug: uniq("faelles") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  strangerG = await createGroup({ privacyLevel: "public_group", slug: uniq("fremmed") });

  for (const user of [me, peer, third, blocker, plainMember]) {
    await createMembership(user.id, sharedG.id);
  }
  await createMembership(moderator.id, sharedG.id, { role: "moderator" });
  await createMembership(stranger.id, strangerG.id);

  // `me` and `peer` also share a PRIVATE group, so `sharedGroups` has two rows
  // and the report dialog has two destinations.
  await createMembership(me.id, privateG.id, { role: "admin" });
  await createMembership(peer.id, privateG.id);
  // A SECRET group `me` and `peer` share: staff who are not members are 404'd
  // on its queue by the existence rule, which is the documented divergence.
  await createMembership(me.id, secretG.id, { role: "admin" });
  await createMembership(peer.id, secretG.id);

  await admin`
    INSERT INTO dm_blocks (user_id, blocked_user_id)
    VALUES (${blocker.id}, ${me.id})`;

  for (const user of [
    me, peer, third, stranger, siteAdmin, blocker, moderator, plainMember,
  ]) {
    cookies[user.id] = await signIn(user.id);
  }
});

/**
 * The 30-a-day cap is real and this file is not a person.
 *
 * `modules/dms/limits.ts` counts conversations created in a ROLLING 24 hours,
 * and this suite starts several times that many as the same handful of actors.
 * Ageing every existing conversation out of the window before each test keeps
 * the cap exercised in exactly one place — the test that seeds thirty rows
 * inside its own body — instead of firing at whichever test happens to run
 * thirty-first.
 */
beforeEach(async () => {
  await admin`UPDATE conversations SET created_at = now() - interval '2 days'`;
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// the driver

interface Res {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
  json: <T = unknown>() => T;
}

const get = (url: string, user?: SeededUser): Promise<Res> =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  }) as unknown as Promise<Res>;

const send = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
  extra: Record<string, string> = {},
): Promise<Res> =>
  app.inject({
    method,
    url,
    headers: {
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...CLIENT,
      ...extra,
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  }) as unknown as Promise<Res>;

let keyCounter = 0;
function newKey(): string {
  keyCounter += 1;
  return `dm-key-${keyCounter}-${Math.random().toString(36).slice(2)}`;
}

/** Byte-identical but for the request id, which is per request by design. */
const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

interface Envelope<T> {
  data: T;
  page?: { nextCursor: string | null; prevCursor: string | null; hasMore: boolean; limit: number };
  meta: Record<string, unknown>;
}

type AvatarUrls = { small: string; medium: string; large: string };
type Conv = {
  id: number;
  name: string | null;
  avatar: AvatarUrls;
  isGroup: boolean;
  isSelfConversation: boolean;
  state: string;
  isRequest: boolean;
  muted: boolean;
  unreadCount: number;
  hasUnseenActivity: boolean;
  lastReadMessageId: number | null;
  lastMessageAt: string | null;
  participantCount: number;
  participants: { user: { id: number; name: string; avatar: AvatarUrls }; isSelf: boolean }[];
  formerParticipants: { user: { id: number; name: string }; isSelf: boolean }[];
  deletedParticipantCount: number;
  createdBy: { id: number } | null;
  addedBy: { id: number } | null;
  lastMessage: { id: number; excerpt: string; author: { id: number } | null; isMine: boolean; attachmentKind: string | null } | null;
  lastReaction?: { emoji: string; author: { id: number }; isMine: boolean; messageId: number; excerpt: string } | null;
  sharedGroups: { group: { id: number; slug: string }; members: { user: { id: number } }[] }[];
  senderContext: {
    mitIdVerified: boolean;
    memberSince: string;
    event: { id: number; title: string; relation: string } | null;
  } | null;
  can: Record<string, boolean>;
};

type Msg = {
  id: number;
  conversationId: number;
  kind: string;
  actionCode: string | null;
  actionText: string | null;
  author: { id: number; name: string } | null;
  bodyHtml: string | null;
  editedAt: string | null;
  replyToMessageId: number | null;
  replyTo: { id: number; excerpt: string } | null;
  reactions: { emoji: string; count: number; mine: boolean; url: string | null }[];
  attachments: {
    id: number;
    uploadId: number;
    kind: string;
    url: string;
    durationSeconds: number | null;
  }[];
  isMine: boolean;
  can: Record<string, boolean>;
};

/** Start a conversation through the API, the way the composer does. */
async function startConversation(
  from: SeededUser,
  to: SeededUser[],
  text = "Hej",
): Promise<Conv> {
  const res = await send(
    "POST",
    "/api/v1/conversations",
    from,
    { recipientUserIds: to.map((u) => u.id), bodyMarkdown: text },
    { "idempotency-key": newKey() },
  );
  if (res.statusCode !== 201) {
    throw new Error(`startConversation ${res.statusCode}: ${res.body}`);
  }
  return res.json<Envelope<Conv>>().data;
}

/** A GROUP conversation from the start (`startAsGroup`): the only kind people are added to. */
async function startGroupConversation(from: SeededUser, to: SeededUser[], text = "Hej"): Promise<Conv> {
  const res = await send(
    "POST",
    "/api/v1/conversations",
    from,
    { recipientUserIds: to.map((u) => u.id), bodyMarkdown: text, startAsGroup: true },
    { "idempotency-key": newKey() },
  );
  if (res.statusCode !== 201) {
    throw new Error(`startGroupConversation ${res.statusCode}: ${res.body}`);
  }
  return res.json<Envelope<Conv>>().data;
}

async function sendMessage(
  from: SeededUser,
  conversationId: number,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<Res> {
  return send(
    "POST",
    `/api/v1/conversations/${conversationId}/messages`,
    from,
    { bodyMarkdown: text, ...extra },
    { "idempotency-key": newKey() },
  );
}

async function messageIds(user: SeededUser, conversationId: number, query = ""): Promise<number[]> {
  const res = await get(
    `/api/v1/conversations/${conversationId}/messages${query}`,
    user,
  );
  if (res.statusCode !== 200) throw new Error(`messages ${res.statusCode}: ${res.body}`);
  return res.json<Envelope<Msg[]>>().data.map((m) => m.id);
}

// the inbox — §2.10 #83

describe("GET /conversations", () => {
  it("lists my conversations newest-first, with the seat and the shared groups", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");

    const res = await get("/api/v1/conversations", me);
    expect(res.statusCode).toBe(200);
    const body = res.json<Envelope<Conv[]>>();

    const row = body.data.find((c) => c.id === conversation.id);
    expect(row).toBeDefined();
    expect(row!.state).toBe("accepted");
    expect(row!.isRequest).toBe(false);
    expect(row!.isGroup).toBe(false);
    expect(row!.participantCount).toBe(2);
    expect(row!.participants.map((p) => p.user.id).sort()).toEqual(
      [me.id, peer.id].sort(),
    );
    expect(row!.lastMessage?.excerpt).toBe("Foerste");
    expect(row!.lastMessage?.isMine).toBe(true);
    // /details is folded in: the shared groups carry tenure.
    expect(row!.sharedGroups.map((g) => g.group.id).sort()).toEqual(
      [sharedG.id, privateG.id, secretG.id].sort(),
    );
    expect(row!.sharedGroups[0]!.members.length).toBeGreaterThan(0);

    // §1.3: no total, ever.
    expect(body.page).toBeDefined();
    expect(Object.keys(body.page!)).toEqual(
      expect.arrayContaining(["nextCursor", "prevCursor", "hasMore", "limit"]),
    );
    expect(body.page).not.toHaveProperty("total");
    expect(body.page).not.toHaveProperty("page");
  });

  it("has NO username anywhere on the wire (ruling O-21)", async () => {
    await startConversation(me, [peer], "Ingen brugernavne");
    const res = await get("/api/v1/conversations", me);
    expect(res.body).not.toContain('"username"');
    // And no `seq`-derived ordinal either (§2.14, SQ 3).
    expect(res.body).not.toContain("postNumber");
    expect(res.body).not.toContain("post_number");
  });

  it("splits accepted from pending, and never lists declined or left", async () => {
    // `peer` starts one with `third`, who has never spoken to them: PENDING.
    const request = await startConversation(peer, [third], "Maa jeg?");

    const pending = await get("/api/v1/conversations?state=pending", third);
    expect(pending.json<Envelope<Conv[]>>().data.map((c) => c.id)).toContain(
      request.id,
    );
    const accepted = await get("/api/v1/conversations?state=accepted", third);
    expect(accepted.json<Envelope<Conv[]>>().data.map((c) => c.id)).not.toContain(
      request.id,
    );
    // Absent = both, which is today's inbox.
    const both = await get("/api/v1/conversations", third);
    expect(both.json<Envelope<Conv[]>>().data.map((c) => c.id)).toContain(request.id);

    await send("POST", `/api/v1/conversations/${request.id}/decline`, third);
    const afterDecline = await get("/api/v1/conversations", third);
    expect(
      afterDecline.json<Envelope<Conv[]>>().data.map((c) => c.id),
    ).not.toContain(request.id);

    const left = await startConversation(peer, [third], "Og en til");
    await send("POST", `/api/v1/conversations/${left.id}/leave`, third);
    const afterLeave = await get("/api/v1/conversations", third);
    expect(afterLeave.json<Envelope<Conv[]>>().data.map((c) => c.id)).not.toContain(
      left.id,
    );
  });

  it("refuses an unknown query parameter (§1.4)", async () => {
    const res = await get("/api/v1/conversations?statee=pending", me);
    expect(res.statusCode).toBe(400);
  });

  it("is 401 for anonymous", async () => {
    const res = await get("/api/v1/conversations");
    expect(res.statusCode).toBe(401);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("unauthenticated");
  });

  it("pages with a cursor and never repeats or drops a row", async () => {
    const pager = await createUser({ name: "Pager Person" });
    await createMembership(pager.id, sharedG.id);
    cookies[pager.id] = await signIn(pager.id);

    const ids: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push((await startConversation(pager, [peer], `Samtale ${i}`)).id);
    }

    const first = await get("/api/v1/conversations?limit=2", pager);
    const firstBody = first.json<Envelope<Conv[]>>();
    expect(firstBody.data).toHaveLength(2);
    expect(firstBody.page!.hasMore).toBe(true);

    const seen = firstBody.data.map((c) => c.id);
    let cursor = firstBody.page!.nextCursor;
    while (cursor) {
      const next = await get(
        `/api/v1/conversations?limit=2&cursor=${encodeURIComponent(cursor)}`,
        pager,
      );
      const page = next.json<Envelope<Conv[]>>();
      seen.push(...page.data.map((c) => c.id));
      cursor = page.page!.nextCursor;
    }

    expect(new Set(seen).size).toBe(seen.length);
    for (const id of ids) expect(seen).toContain(id);
    // Newest activity first.
    expect(seen.slice(0, 5)).toEqual([...ids].reverse());
  });

  it("refuses a cursor minted against a different filter (§1.3)", async () => {
    // Two rows of my own, so the first page is guaranteed to have a next one.
    await startConversation(me, [peer], "Cursor en");
    await startConversation(me, [peer], "Cursor to");
    const first = await get("/api/v1/conversations?limit=1", me);
    const cursor = first.json<Envelope<Conv[]>>().page!.nextCursor;
    expect(cursor).toBeTruthy();
    const res = await get(
      `/api/v1/conversations?limit=1&state=pending&cursor=${encodeURIComponent(cursor!)}`,
      me,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");
  });
});

// "Kun ulæste" and the inbox search — OSO-1280

describe("GET /conversations — ?unreadOnly= and ?q= (OSO-1280)", () => {
  /** A fresh viewer in `sharedG`, so the lists are this test's alone. */
  async function freshViewer(name: string): Promise<SeededUser> {
    const user = await createUser({ name });
    await createMembership(user.id, sharedG.id);
    cookies[user.id] = await signIn(user.id);
    return user;
  }
  const ids = async (url: string, user: SeededUser) => {
    const res = await get(url, user);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope<Conv[]>>().data.map((c) => c.id);
  };

  it("?unreadOnly=true lists the rows drawn unread, and a read one leaves", async () => {
    const viewer = await freshViewer("Ulla Ulaest");
    const read = await startConversation(viewer, [peer], "Min egen sidste");
    const unread = await startConversation(viewer, [third], "Hej");
    expect((await sendMessage(third, unread.id, "Svar til dig")).statusCode).toBe(201);
    const flagged = await startConversation(viewer, [plainMember], "Flag");
    await admin`
      UPDATE conversation_participants SET has_unseen_activity = true
       WHERE conversation_id = ${flagged.id} AND user_id = ${viewer.id}`;

    const all = await ids("/api/v1/conversations", viewer);
    expect(all).toEqual(expect.arrayContaining([read.id, unread.id, flagged.id]));
    const only = await ids("/api/v1/conversations?unreadOnly=true", viewer);
    expect(only.sort()).toEqual([unread.id, flagged.id].sort());
    expect(await ids("/api/v1/conversations?unreadOnly=false", viewer)).toEqual(all);

    await send("POST", `/api/v1/conversations/${unread.id}/read`, viewer, {});
    expect(await ids("/api/v1/conversations?unreadOnly=true", viewer)).toEqual([flagged.id]);
  });

  it("?q= matches the other people's names and the conversation's name, never message text", async () => {
    const viewer = await freshViewer("Quintus Querysen");
    const withBo = await startConversation(viewer, [peer], "Hemmelig tekst om Carla");
    const named = await startConversation(viewer, [peer, third], "Hej alle");
    const renamed = await send("PATCH", `/api/v1/conversations/${named.id}`, viewer, {
      name: "Fredagsklubben 100%",
    });
    expect(renamed.statusCode).toBe(200);

    // A participant's name, in any case: Bo is in both.
    expect((await ids("/api/v1/conversations?q=bENDTSEN", viewer)).sort()).toEqual(
      [withBo.id, named.id].sort(),
    );
    // Carla is only in the group, though the 1:1's message names her.
    expect(await ids("/api/v1/conversations?q=carla", viewer)).toEqual([named.id]);
    expect(await ids("/api/v1/conversations?q=fredagsklub", viewer)).toEqual([named.id]);
    // Message text is sealed at rest and never searched (OSO-935).
    expect(await ids("/api/v1/conversations?q=hemmelig", viewer)).toEqual([]);
    // The viewer's own name would match every row; it matches none.
    expect(await ids("/api/v1/conversations?q=quintus", viewer)).toEqual([]);
    // A wildcard is a character, not a pattern.
    expect(await ids(`/api/v1/conversations?q=${encodeURIComponent("%")}`, viewer)).toEqual([named.id]);
    // Blank is no search.
    expect((await ids("/api/v1/conversations?q=%20", viewer)).sort()).toEqual(
      [withBo.id, named.id].sort(),
    );
  });

  it("?q= matches a group chat by its group's name, while the group exists", async () => {
    const viewer = await freshViewer("Gitte Gruppesoeg");
    const club = await createGroup({ privacyLevel: "public_group", slug: uniq("strikkeklub") });
    await admin`UPDATE groups SET name = 'Strikkeklubben Maske' WHERE id = ${club.id}`;
    await createMembership(viewer.id, club.id);
    await createMembership(peer.id, club.id);
    const chat = await startConversation(viewer, [peer], "Hej klub");
    await admin`UPDATE conversations SET group_id = ${club.id} WHERE id = ${chat.id}`;

    expect(await ids("/api/v1/conversations?q=maske", viewer)).toEqual([chat.id]);
    // A deleted group's chat is still listed, but not found by the old name:
    // the row's title is no longer it. (RLS hides a deleted group as well; the
    // search says so itself, as the title's join does.)
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${club.id}`;
    expect(await ids("/api/v1/conversations", viewer)).toContain(chat.id);
    expect(await ids("/api/v1/conversations?q=maske", viewer)).toEqual([]);
  });

  it("keeps the filters in the cursor and in the poll's token", async () => {
    const viewer = await freshViewer("Tina Token");
    for (const text of ["En", "To"]) {
      const c = await startConversation(viewer, [peer], text);
      await sendMessage(peer, c.id, `Svar ${text}`);
    }
    const first = await get("/api/v1/conversations?limit=1", viewer);
    const body = first.json<Envelope<Conv[]>>();
    const cursor = body.page!.nextCursor!;
    const mismatch = await get(
      `/api/v1/conversations?limit=1&unreadOnly=true&cursor=${encodeURIComponent(cursor)}`,
      viewer,
    );
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");

    // The same row is on both, and still the unfiltered token is not the filtered list's.
    const state = encodeURIComponent(body.meta.state as string);
    const same = await get(`/api/v1/conversations?limit=1&ifChanged=${state}`, viewer);
    expect(same.json<Envelope<null>>().meta.unchanged).toBe(true);
    const filtered = await get(`/api/v1/conversations?limit=1&q=bo&ifChanged=${state}`, viewer);
    expect(filtered.json<Envelope<Conv[]>>().meta.unchanged).not.toBe(true);
    expect(filtered.json<Envelope<Conv[]>>().data.map((c) => c.id)).toEqual(
      body.data.map((c) => c.id),
    );
  });

  it("refuses a value that is not true or false, and a search over 100 characters (§1.4)", async () => {
    expect((await get("/api/v1/conversations?unreadOnly=1", me)).statusCode).toBe(400);
    expect((await get(`/api/v1/conversations?q=${"a".repeat(101)}`, me)).statusCode).toBe(400);
  });
});

// search in message text — OSO-815

describe("GET /conversations/search (OSO-815)", () => {
  interface Hit {
    messageId: number;
    conversation: Conv;
    isMine: boolean;
    author: { id: number } | null;
    excerpt: string;
    matchStart: number;
    matchLength: number;
  }
  async function freshViewer(name: string): Promise<SeededUser> {
    const user = await createUser({ name });
    await createMembership(user.id, sharedG.id);
    cookies[user.id] = await signIn(user.id);
    return user;
  }
  const search = async (q: string, user: SeededUser, cursor?: string) => {
    const url = `/api/v1/conversations/search?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await get(url, user);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope<Hit[]> & { page: { nextCursor: string | null; hasMore: boolean } }>();
  };
  const texts = (hits: Hit[]) => hits.map((h) => h.excerpt);

  it("finds words in any message of the viewer's, newest first, and marks where they are", async () => {
    const viewer = await freshViewer("Sigrid Soeger");
    const conv = await startConversation(viewer, [peer], "Ses vi i Nuuk på fredag?");
    expect((await sendMessage(peer, conv.id, "Ja! Mødet i NUUK er flyttet til kulturhuset")).statusCode).toBe(201);
    expect((await sendMessage(viewer, conv.id, "Intet her")).statusCode).toBe(201);

    const body = await search("nuuk", viewer);
    expect(texts(body.data)).toEqual(["Ja! Mødet i NUUK er flyttet til kulturhuset", "Ses vi i Nuuk på fredag?"]);
    expect(body.data.map((h) => h.isMine)).toEqual([false, true]);
    expect(body.data[0]!.author?.id).toBe(peer.id);
    expect(body.data[0]!.conversation.id).toBe(conv.id);
    for (const h of body.data) {
      expect(h.excerpt.slice(h.matchStart, h.matchStart + h.matchLength).toLowerCase()).toBe("nuuk");
    }
    expect(body.page.hasMore).toBe(false);
    expect(body.page.nextCursor).toBeNull();
  });

  it("never shows a request's text, a left or declined conversation, a deleted message or someone else's", async () => {
    const viewer = await freshViewer("Viggo Vaerdig");
    // A request to the viewer: its text stays hidden until they accept.
    const request = await startConversation(peer, [viewer], "zebrakode i anmodningen");
    expect(texts((await search("zebrakode", viewer)).data)).toEqual([]);
    expect((await send("POST", `/api/v1/conversations/${request.id}/accept`, viewer)).statusCode).toBeLessThan(300);
    expect(texts((await search("zebrakode", viewer)).data)).toEqual(["zebrakode i anmodningen"]);

    const left = await startConversation(viewer, [third], "zebrakode i en samtale jeg forlader");
    expect((await search("zebrakode", viewer)).data).toHaveLength(2);
    await send("POST", `/api/v1/conversations/${left.id}/leave`, viewer);
    expect(texts((await search("zebrakode", viewer)).data)).toEqual(["zebrakode i anmodningen"]);

    const declined = await startConversation(third, [viewer], "zebrakode i en afvist");
    await send("POST", `/api/v1/conversations/${declined.id}/decline`, viewer);
    expect(texts((await search("zebrakode", viewer)).data)).toEqual(["zebrakode i anmodningen"]);

    const mine = await sendMessage(viewer, request.id, "zebrakode som jeg sletter");
    expect(mine.statusCode).toBe(201);
    expect((await search("zebrakode", viewer)).data).toHaveLength(2);
    const id = mine.json<Envelope<{ id: number }>>().data.id;
    expect((await send("DELETE", `/api/v1/messages/${id}`, viewer)).statusCode).toBeLessThan(300);
    expect(texts((await search("zebrakode", viewer)).data)).toEqual(["zebrakode i anmodningen"]);

    // Two other people's conversation.
    await startConversation(peer, [third], "zebrakode mellem andre");
    expect(texts((await search("zebrakode", viewer)).data)).toEqual(["zebrakode i anmodningen"]);
  });

  it("is case-insensitive by Danish rules and keeps æ, ø and å as their own letters", async () => {
    const viewer = await freshViewer("Aase Aeblegaard");
    await startConversation(viewer, [peer], "Vi plukker blåbær og ØLLEBRØD i weekenden");
    expect(texts((await search("BLÅBÆR", viewer)).data)).toHaveLength(1);
    expect(texts((await search("øllebrød", viewer)).data)).toHaveLength(1);
    expect(texts((await search("blabaer", viewer)).data)).toEqual([]);
  });

  it("cuts a long message around the match", async () => {
    const viewer = await freshViewer("Lise Langtekst");
    const long = `${"ord ".repeat(40)}fyrtårnet ${"mere ".repeat(40)}`.trim();
    await startConversation(viewer, [peer], long);
    const [hit] = (await search("fyrtårnet", viewer)).data;
    expect(hit!.excerpt.startsWith("…")).toBe(true);
    expect(hit!.excerpt.endsWith("…")).toBe(true);
    expect(hit!.excerpt.length).toBeLessThan(120);
    expect(hit!.excerpt.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe("fyrtårnet");
  });

  it("stops at 20 hits and goes on from there with the cursor, which belongs to its own words", async () => {
    const viewer = await freshViewer("Mange Fund");
    const conv = await startConversation(viewer, [peer], "kvarts 0");
    for (let i = 1; i <= 20; i++) {
      expect((await sendMessage(viewer, conv.id, `kvarts ${i}`)).statusCode).toBe(201);
    }
    const first = await search("kvarts", viewer);
    expect(texts(first.data)).toEqual(Array.from({ length: 20 }, (_, i) => `kvarts ${20 - i}`));
    expect(first.page.hasMore).toBe(true);
    const second = await search("kvarts", viewer, first.page.nextCursor!);
    expect(texts(second.data)).toEqual(["kvarts 0"]);
    expect(second.page.hasMore).toBe(false);
    // Another search's words cannot reuse it.
    const other = await get(
      `/api/v1/conversations/search?q=kvartsen&cursor=${encodeURIComponent(first.page.nextCursor!)}`,
      viewer,
    );
    expect(other.statusCode).toBe(400);
  });

  it("needs two characters, and a signed-in viewer", async () => {
    expect((await get("/api/v1/conversations/search?q=%20a%20", me)).statusCode).toBe(422);
    expect((await get("/api/v1/conversations/search", me)).statusCode).toBe(400);
    expect((await get(`/api/v1/conversations/search?q=${"a".repeat(101)}`, me)).statusCode).toBe(400);
    expect((await get("/api/v1/conversations/search?q=hej")).statusCode).toBe(401);
  });
});

// the inbox is pollable, completely — §1.10

describe("GET /conversations — ?ifChanged= completeness", () => {
  it("answers unchanged, and EVERY rendered element moves the token", async () => {
    const poller = await createUser({ name: "Poller Person" });
    const partner = await createUser({ name: "Partner Person" });
    const extra = await createUser({ name: "Ekstra Person" });
    for (const u of [poller, partner, extra]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }

    const conversation = await startGroupConversation(poller, [partner], "Start");

    const token = async (): Promise<string> => {
      const res = await get("/api/v1/conversations", poller);
      expect(res.statusCode).toBe(200);
      return res.json<Envelope<Conv[]>>().meta.state as string;
    };

    const initial = await token();
    expect(typeof initial).toBe("string");

    // The conditional read itself.
    const unchanged = await get(
      `/api/v1/conversations?ifChanged=${encodeURIComponent(initial)}`,
      poller,
    );
    expect(unchanged.statusCode).toBe(200);
    const conditional = unchanged.json<Envelope<Conv[] | null>>();
    expect(conditional.data).toBeNull();
    expect(conditional.meta.unchanged).toBe(true);
    expect(conditional.meta.state).toBe(initial);
    expect(conditional.meta.pollAfterMs).toBe(5000);
    expect(conditional.page).toBeUndefined();

    let previous = initial;
    const moves = async (label: string, mutate: () => Promise<unknown>) => {
      await mutate();
      const next = await token();
      expect(next, `${label} must move the inbox state token`).not.toBe(previous);
      previous = next;
    };

    await moves("a new message", () =>
      sendMessage(partner, conversation.id, "Nyt"),
    );
    await moves("the read marker", () =>
      send("POST", `/api/v1/conversations/${conversation.id}/read`, poller, {}),
    );
    await moves("a mute", () =>
      send("PATCH", `/api/v1/conversations/${conversation.id}/participation`, poller, {
        muted: true,
      }),
    );
    await moves("a participant added", () =>
      send("POST", `/api/v1/conversations/${conversation.id}/participants`, poller, {
        userIds: [extra.id],
      }),
    );
    /**
     * THE CONVERSATION'S OWN NAME (OSO-442). A rename writes ONE column on
     * `conversations` and touches no seat, no message and no membership, so
     * every other mark in the fingerprint is blind to it — without
     * `max_conversation_at` the new label would sit in the database while the
     * other participants' five-second poll kept answering with the old one.
     */
    await moves("the conversation being NAMED", async () => {
      const named = await send(
        "PATCH",
        `/api/v1/conversations/${conversation.id}`,
        poller,
        { name: "Fredagsholdet" },
      );
      expect(named.statusCode).toBe(200);
      const row = await get("/api/v1/conversations", poller);
      const conv = row
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!;
      // The unconditional read really does carry the new label.
      expect(conv.name).toBe("Fredagsholdet");
    });
    await moves("the name being CLEARED again", () =>
      send("PATCH", `/api/v1/conversations/${conversation.id}`, poller, {
        name: null,
      }),
    );
    /**
     * A SEAT THAT ARRIVES WITHOUT A SYSTEM LINE — the ETL's path, and the one
     * that isolates the roster mark. `POST …/participants` writes an
     * `invited_user` message, so the token moves for THAT even if nothing
     * enumerates the roster; a row loaded straight into
     * `conversation_participants` writes no message, bumps nobody's
     * `last_message_at`, and still changes `participants`, `participantCount`
     * and `isGroup` on the rendered row.
     */
    const loaded = await createUser({ name: "Indlaest Person" });
    // Their `users.updated_at` is pushed into the past FIRST, so this step
    // cannot pass on the person mark by accident: a freshly created account is
    // the newest row in `max(users.updated_at)` and would move the token for
    // reasons that have nothing to do with the roster.
    await admin`
      UPDATE users SET updated_at = now() - interval '30 days' WHERE id = ${loaded.id}`;
    await moves("a seat inserted with no message written", async () => {
      await admin`
        INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
        VALUES (${conversation.id}, ${loaded.id}, 'accepted', now())`;
      const row = await get("/api/v1/conversations", poller);
      const conv = row
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!;
      expect(conv.participants.map((p) => p.user.id)).toContain(loaded.id);
    });
    await moves("a decline", () =>
      send("POST", `/api/v1/conversations/${conversation.id}/decline`, poller),
    );
    await moves("an accept", () =>
      send("POST", `/api/v1/conversations/${conversation.id}/accept`, poller),
    );
    /**
     * THE ONE WITH NO NATURAL MARK. A participant's display NAME is rendered
     * on the inbox row and `conversation_participants.updated_at` does not
     * move when `users.name` does. `inboxFingerprint` carries
     * `max(users.updated_at)` over seated co-participants for exactly this.
     */
    await moves("a participant's NAME changing", async () => {
      await admin`
        UPDATE users SET first_name = 'Partner', last_name = 'Omdoebt', updated_at = now()
        WHERE id = ${partner.id}`;
    });
    await moves("a leave by someone else", () =>
      send("POST", `/api/v1/conversations/${conversation.id}/leave`, extra),
    );
    /**
     * THE SHARED GROUPS. `sharedGroups` is on the inbox row and is the whole
     * justification a message request shows for why a stranger may write
     * (§2.14). A membership granted moves nothing on `conversations`,
     * `conversation_participants` or `messages` — the row changes and the
     * fingerprint had no mark for it at all.
     */
    const secondG = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("faelles2"),
    });
    await createMembership(poller.id, secondG.id);
    await moves("a co-participant joining another group I am in", async () => {
      await createMembership(partner.id, secondG.id);
      const row = await get("/api/v1/conversations", poller);
      const conv = row
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!;
      // The unconditional read really does render the new group — this is not
      // a token that moved for nothing.
      expect(conv.sharedGroups.map((g) => g.group.id)).toContain(secondG.id);
    });
    await moves("a shared group being RENAMED", async () => {
      await admin`
        UPDATE groups SET name = 'Faelles Omdoebt', updated_at = now()
         WHERE id = ${secondG.id}`;
    });
    await moves("a co-participant LOSING a shared membership", async () => {
      await admin`
        DELETE FROM memberships WHERE group_id = ${secondG.id} AND user_id = ${partner.id}`;
    });
    /**
     * THE LAST MESSAGE'S TEXT. Soft-deleting the newest message promotes the
     * previous one into the row — a different excerpt, a different author,
     * a different id — while `max(messages.id)` and `last_message_at` both
     * stay exactly where they were, and the unread counters do not move for a
     * row that is already read.
     */
    await moves("the newest message being DELETED", async () => {
      const sent = await sendMessage(partner, conversation.id, "Slettes straks");
      const messageId = sent.json<Envelope<Msg>>().data.id;
      await send("POST", `/api/v1/conversations/${conversation.id}/read`, poller, {});
      previous = await token();
      await admin`UPDATE messages SET deleted_at = now() WHERE id = ${messageId}`;
    });
    /**
     * A PERSON WHO HAS LEFT IS STILL RENDERED. The roster drops them, but
     * `lastMessage.author` (and `createdBy`) keep naming them, so the set the
     * name mark is taken over is EVERY seat-holder rather than the seated
     * ones — the narrower set leaves those two stanzas frozen.
     */
    await moves("a DEPARTED last-message author being renamed", async () => {
      expect(
        (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, partner))
          .statusCode,
      ).toBe(200);
      // Leaving writes a system line of its own, so re-baseline before the
      // rename: this step is about the rename and nothing else.
      previous = await token();
      await admin`
        UPDATE users SET first_name = 'Partner', last_name = 'Gaaet', updated_at = now()
         WHERE id = ${partner.id}`;
      const row = await get("/api/v1/conversations", poller);
      const conv = row
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!;
      expect(conv.participants.map((p) => p.user.id)).not.toContain(partner.id);
      expect(conv.lastMessage!.author!.id).toBe(partner.id);
    });
    await moves("the newest message being EDITED", async () => {
      const [newest] = await admin<{ id: string }[]>`
        SELECT id FROM messages
         WHERE conversation_id = ${conversation.id} AND deleted_at IS NULL AND kind = 'regular'
         ORDER BY id DESC LIMIT 1`;
      const sealed = sealText(
        await fixtureConversationKey(conversation.id),
        messageRef(Number(newest!.id), conversation.id, "body_html"),
        "<p>Rettet</p>",
      );
      await admin`UPDATE messages SET body_html = ${sealed}, updated_at = now() WHERE id = ${newest!.id}`;
    });
  });
});

// one conversation — §2.10 #103

describe("GET /conversations/{id}", () => {
  it("serves the participant a conversation with tenure and capabilities", async () => {
    const conversation = await startConversation(me, [peer], "Detaljer");
    const res = await get(`/api/v1/conversations/${conversation.id}`, me);

    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Conv>>().data;
    expect(data.id).toBe(conversation.id);
    expect(data.createdBy?.id).toBe(me.id);
    expect(data.can.reply).toBe(true);
    // A 1:1 never grows: it starts a group instead.
    expect(data.can.addParticipants).toBe(false);
    expect(data.can.startGroup).toBe(true);
    // /details folded in: every shared group carries its members' tenure.
    const shared = data.sharedGroups.find((g) => g.group.id === sharedG.id);
    expect(shared).toBeDefined();
    expect(shared!.members.map((m) => m.user.id)).toEqual([peer.id]);
    // The read is NOT pollable — no state token is offered.
    expect(res.json<Envelope<Conv>>().meta.state).toBeUndefined();
  });

  it("carries the conversation's face AS EACH VIEWER SEES IT (OSO-949)", async () => {
    const pair = await startConversation(me, [peer], "Ansigt");
    const fetchConv = async (id: number, who: SeededUser) =>
      (await get(`/api/v1/conversations/${id}`, who)).json<Envelope<Conv>>().data;
    const avatarOf = (c: Conv, u: SeededUser) =>
      c.participants.find((p) => p.user.id === u.id)!.user.avatar;

    // A 1:1 is the OTHER person, from either side.
    const mine = await fetchConv(pair.id, me);
    expect(mine.avatar).toEqual(avatarOf(mine, peer));
    expect((await fetchConv(pair.id, peer)).avatar).toEqual(avatarOf(mine, me));

    // A group is one composite of the first two others, per viewer.
    const group = await startConversation(me, [peer, third], "Gruppe");
    const forMe = (await fetchConv(group.id, me)).avatar;
    const forThird = (await fetchConv(group.id, third)).avatar;
    expect(forMe.small).toMatch(/^\/api\/v1\/media\/group-avatars\/[^/]+\/[^/]+\/48\.png\?sig=/);
    expect(forMe.small).not.toBe(forThird.small);
  });

  it("is a 404 for every non-participant, BYTE-IDENTICAL to a missing id", async () => {
    const conversation = await startConversation(me, [peer], "Privat");
    const missing = await get(`/api/v1/conversations/${MISSING_ID}`, stranger);
    expect(missing.statusCode).toBe(404);

    for (const [label, who] of [
      ["a stranger", stranger],
      /**
       * PLATFORM STAFF ARE NOT EXEMPT — routes/dms.ts:43-47. This is the one
       * place in the surface where an admin is already excluded, and a 403
       * would confirm which ids are conversations.
       */
      ["a site admin", siteAdmin],
      ["an unrelated member", plainMember],
    ] as const) {
      const res = await get(`/api/v1/conversations/${conversation.id}`, who);
      expect(res.statusCode, label).toBe(404);
      expect(strip(res.body), label).toBe(strip(missing.body));
    }
  });

  it("is 401 for anonymous, never 404 (D7 — the session comes first)", async () => {
    const conversation = await startConversation(me, [peer], "Anonymt");
    const res = await get(`/api/v1/conversations/${conversation.id}`);
    expect(res.statusCode).toBe(401);
  });

  it("still serves a DECLINED participant, so a bookmarked URL does not 404", async () => {
    const conversation = await startConversation(me, [peer], "Afvist");
    const declined = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/decline`,
      peer,
    );
    expect(declined.statusCode).toBe(200);

    const res = await get(`/api/v1/conversations/${conversation.id}`, peer);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Conv>>().data.state).toBe("declined");
    // …and it is gone from the inbox, which is the visible effect.
    const inbox = await get("/api/v1/conversations", peer);
    expect(inbox.json<Envelope<Conv[]>>().data.map((c) => c.id)).not.toContain(
      conversation.id,
    );
  });

  it("404s a participant who has LEFT (quirk D11)", async () => {
    const conversation = await startConversation(me, [peer], "Farvel");
    const leave = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/leave`,
      peer,
    );
    expect(leave.statusCode).toBe(200);
    const res = await get(`/api/v1/conversations/${conversation.id}`, peer);
    expect(res.statusCode).toBe(404);
    // …while the other participant still reads it.
    expect((await get(`/api/v1/conversations/${conversation.id}`, me)).statusCode).toBe(200);
  });

  it("names who LEFT, and tells whoever stayed: flagged and floated", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const before = (await get(`/api/v1/conversations/${conversation.id}`, me))
      .json<Envelope<Conv>>().data;
    expect(before.formerParticipants).toEqual([]);

    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, peer)).statusCode,
    ).toBe(200);

    const after = (await get(`/api/v1/conversations/${conversation.id}`, me))
      .json<Envelope<Conv>>().data;
    // The roster is just me now — the header names the leaver instead.
    expect(after.participants.map((p) => p.user.id)).toEqual([me.id]);
    expect(after.formerParticipants).toEqual([
      expect.objectContaining({ isSelf: false, user: expect.objectContaining({ id: peer.id }) }),
    ]);
    // A leave is news now (2026-10-21): an unread message, at the top of the inbox.
    expect(after.unreadCount).toBe(1);
    expect(after.lastMessage).toMatchObject({ actionCode: "user_left", excerpt: "" });
    expect(after.lastMessageAt! > before.lastMessageAt!).toBe(true);
  });
});

// THE STABLE MESSAGE RANGE — §2.10 #85, §4.1's headline

interface Thread {
  id: number;
  a: SeededUser;
  b: SeededUser;
  ids: number[];
}

/** A private thread nothing else in the file touches, with `count` messages. */
async function makeThread(count: number): Promise<Thread> {
  const a = await createUser({ name: uniq("Traad A") });
  const b = await createUser({ name: uniq("Traad B") });
  for (const u of [a, b]) {
    await createMembership(u.id, sharedG.id);
    cookies[u.id] = await signIn(u.id);
  }
  const conversation = await startConversation(a, [b], "m0");
  for (let i = 1; i < count; i += 1) {
    const res = await sendMessage(i % 2 === 0 ? a : b, conversation.id, `m${i}`);
    expect(res.statusCode).toBe(201);
  }
  const ids = await messageIds(a, conversation.id, "?limit=100");
  return { id: conversation.id, a, b, ids };
}

describe("GET /conversations/{id}/messages", () => {
  it("returns messages ASCENDING by id, and no ordinal reaches the wire", async () => {
    const t = await makeThread(4);
    expect(t.ids).toHaveLength(4);
    expect([...t.ids].sort((x, y) => x - y)).toEqual(t.ids);

    const res = await get(`/api/v1/conversations/${t.id}/messages`, t.a);
    const rows = res.json<Envelope<Msg[]>>().data;
    expect(rows.map((m) => m.bodyHtml)).toEqual([
      "<p>m0</p>",
      "<p>m1</p>",
      "<p>m2</p>",
      "<p>m3</p>",
    ]);
    // §2.14 SQ 3: `seq` and every ordinal derived from it are gone.
    expect(res.body).not.toContain('"seq"');
    expect(res.body).not.toContain("postNumber");
    expect(res.body).not.toContain('"username"');
    expect(rows[0]!.conversationId).toBe(t.id);
    expect(rows[0]!.can.react).toBe(true);
  });

  it("unanchored is the NEWEST limit — the only unanchored arm", async () => {
    const t = await makeThread(10);
    const res = await get(`/api/v1/conversations/${t.id}/messages?limit=3`, t.a);
    const body = res.json<Envelope<Msg[]>>();
    expect(body.data.map((m) => m.id)).toEqual(t.ids.slice(-3));
    // Nothing newer exists, so there is no next page; older ones do.
    expect(body.page!.hasMore).toBe(false);
    expect(body.page!.nextCursor).toBeNull();
    expect(body.page!.prevCursor).not.toBeNull();
  });

  it("?before= pages toward OLDER and ?after= toward NEWER", async () => {
    const t = await makeThread(10);

    const older = await get(
      `/api/v1/conversations/${t.id}/messages?before=${t.ids[5]}&limit=3`,
      t.a,
    );
    expect(older.json<Envelope<Msg[]>>().data.map((m) => m.id)).toEqual(
      t.ids.slice(2, 5),
    );

    const newer = await get(
      `/api/v1/conversations/${t.id}/messages?after=${t.ids[5]}&limit=3`,
      t.a,
    );
    expect(newer.json<Envelope<Msg[]>>().data.map((m) => m.id)).toEqual(
      t.ids.slice(6, 9),
    );
    expect(newer.json<Envelope<Msg[]>>().page!.hasMore).toBe(true);
  });

  it("prevCursor is REAL and walks the whole history backwards (§1.3)", async () => {
    const t = await makeThread(10);

    let res = await get(`/api/v1/conversations/${t.id}/messages?limit=3`, t.a);
    let body = res.json<Envelope<Msg[]>>();
    const seen = [...body.data.map((m) => m.id)];

    let guard = 0;
    while (body.page!.prevCursor && guard < 10) {
      guard += 1;
      res = await get(
        `/api/v1/conversations/${t.id}/messages?limit=3&cursor=${encodeURIComponent(
          body.page!.prevCursor!,
        )}`,
        t.a,
      );
      body = res.json<Envelope<Msg[]>>();
      seen.unshift(...body.data.map((m) => m.id));
    }

    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(t.ids);
  });

  it("nextCursor walks forward and meets the head exactly once", async () => {
    const t = await makeThread(10);

    let body = (
      await get(
        `/api/v1/conversations/${t.id}/messages?after=${t.ids[0]! - 1}&limit=4`,
        t.a,
      )
    ).json<Envelope<Msg[]>>();
    const seen = [...body.data.map((m) => m.id)];

    let guard = 0;
    while (body.page!.nextCursor && guard < 10) {
      guard += 1;
      body = (
        await get(
          `/api/v1/conversations/${t.id}/messages?limit=4&cursor=${encodeURIComponent(
            body.page!.nextCursor!,
          )}`,
          t.a,
        )
      ).json<Envelope<Msg[]>>();
      seen.push(...body.data.map((m) => m.id));
    }

    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(t.ids);
  });

  /**
   * THE REGRESSION THE WHOLE RESHAPE EXISTS FOR
   * The legacy read without `before_post_number` is THE NEWEST N, so the window
   * SLIDES: write more than `limit` messages between two reads and the second
   * read starts past where the first one ended. Every message in the gap is
   * returned by NO page, ever, and nothing reports an error.
   *
   * The first assertion below is that failure, reproduced against the legacy
   * shape (`?limit=` alone, twice, with writes in between) — it holds here
   * only because the second half of the test then shows the ANCHORED arm does
   * not have it. If `?after=` were ever implemented as "the newest N", the
   * second half fails.
   */
  it("does not drop messages written between two polls — the sliding window is gone", async () => {
    const t = await makeThread(4);
    const limit = 3;

    // A client that polls the UNANCHORED arm sees the window slide.
    const firstUnanchored = await messageIds(t.a, t.id, `?limit=${limit}`);
    for (let i = 0; i < 5; i += 1) {
      expect((await sendMessage(t.b, t.id, `burst ${i}`)).statusCode).toBe(201);
    }
    const secondUnanchored = await messageIds(t.a, t.id, `?limit=${limit}`);
    const overlap = secondUnanchored.filter((id) => firstUnanchored.includes(id));
    expect(
      overlap,
      "the unanchored arm slides: two consecutive reads share nothing",
    ).toHaveLength(0);

    // The ANCHORED arm cannot: the client asks for what is newer than the last
    // id it holds, so the pages overlap by construction and the union is
    // complete however large the burst was.
    const held = firstUnanchored[firstUnanchored.length - 1]!;
    const collected: number[] = [...firstUnanchored];
    let cursor: string | null = `?after=${held}&limit=${limit}`;
    let guard = 0;
    while (cursor && guard < 10) {
      guard += 1;
      const res: Res = await get(
        `/api/v1/conversations/${t.id}/messages${cursor}`,
        t.a,
      );
      const body: Envelope<Msg[]> = res.json<Envelope<Msg[]>>();
      collected.push(...body.data.map((m) => m.id));
      cursor = body.page!.nextCursor
        ? `?limit=${limit}&cursor=${encodeURIComponent(body.page!.nextCursor)}`
        : null;
    }

    const everything = await messageIds(t.a, t.id, "?limit=100");
    // Nothing repeated, and every message from the held id onwards is present.
    expect(new Set(collected).size).toBe(collected.length);
    for (const id of everything.filter((id) => id >= firstUnanchored[0]!)) {
      expect(collected, `message ${id} must be reachable`).toContain(id);
    }
  });

  it("refuses more than one anchor rather than silently ignoring one (§1.4)", async () => {
    const t = await makeThread(3);
    const res = await get(
      `/api/v1/conversations/${t.id}/messages?before=${t.ids[2]}&after=${t.ids[0]}`,
      t.a,
    );
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("validationFailed");
  });

  it("serves an UNACCEPTED conversation's messages — the gate hides them in the UI, not here", async () => {
    const sender = await createUser({ name: uniq("Afsender") });
    const target = await createUser({ name: uniq("Modtager") });
    for (const u of [sender, target]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const request = await startConversation(sender, [target], "Maa jeg skrive?");

    const conversation = await get(`/api/v1/conversations/${request.id}`, target);
    expect(conversation.json<Envelope<Conv>>().data.isRequest).toBe(true);

    const res = await get(`/api/v1/conversations/${request.id}/messages`, target);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Msg[]>>().data[0]!.bodyHtml).toBe("<p>Maa jeg skrive?</p>");
  });

  it("404s every non-participant, including a site admin and someone who LEFT", async () => {
    const t = await makeThread(2);
    const missing = await get(`/api/v1/conversations/${MISSING_ID}/messages`, stranger);
    expect(missing.statusCode).toBe(404);

    for (const [label, who] of [
      ["a stranger", stranger],
      ["a site admin", siteAdmin],
    ] as const) {
      const res = await get(`/api/v1/conversations/${t.id}/messages`, who);
      expect(res.statusCode, label).toBe(404);
      expect(strip(res.body), label).toBe(strip(missing.body));
    }

    await send("POST", `/api/v1/conversations/${t.id}/leave`, t.b);
    const afterLeave = await get(`/api/v1/conversations/${t.id}/messages`, t.b);
    expect(afterLeave.statusCode).toBe(404);
    expect(strip(afterLeave.body)).toBe(strip(missing.body));
  });

  it("is pollable, and every rendered element moves the token (§1.10)", async () => {
    const t = await makeThread(2);

    const token = async () => {
      const res = await get(`/api/v1/conversations/${t.id}/messages`, t.a);
      expect(res.statusCode).toBe(200);
      return res.json<Envelope<Msg[]>>().meta.state as string;
    };

    const initial = await token();
    const unchanged = await get(
      `/api/v1/conversations/${t.id}/messages?ifChanged=${encodeURIComponent(initial)}`,
      t.a,
    );
    const conditional = unchanged.json<Envelope<Msg[] | null>>();
    expect(conditional.data).toBeNull();
    expect(conditional.meta.unchanged).toBe(true);
    expect(conditional.meta.pollAfterMs).toBe(1000);

    let previous = initial;
    const moves = async (label: string, mutate: () => Promise<unknown>) => {
      await mutate();
      const next = await token();
      expect(next, `${label} must move the thread state token`).not.toBe(previous);
      previous = next;
    };

    let reactedTo = 0;
    await moves("a new message", async () => {
      const res = await sendMessage(t.b, t.id, "Endnu en");
      reactedTo = res.json<Envelope<Msg>>().data.id;
    });
    await moves("a reaction", () =>
      send("PUT", `/api/v1/messages/${reactedTo}/reactions/${encodeURIComponent("👍")}`, t.a),
    );
    await moves("a reaction removed", () =>
      send("DELETE", `/api/v1/messages/${reactedTo}/reactions/${encodeURIComponent("👍")}`, t.a),
    );
    /**
     * A DELETION REMOVES A RENDERED ROW AND MOVES NO OTHER MARK — not the max
     * id, not the max updated_at of the rows that remain. `max(deleted_at)` in
     * the fingerprint is the only thing that catches it, and without it the
     * message stays on screen until something unrelated happens.
     */
    await moves("a message deleted", async () => {
      await admin`UPDATE messages SET deleted_at = now() WHERE id = ${reactedTo}`;
    });
    let attachedUploadId = 0;
    await moves("an attachment", async () => {
      attachedUploadId = await createUpload();
      const last = await sendMessage(t.b, t.id, "Med fil");
      const messageId = last.json<Envelope<Msg>>().data.id;
      await admin`
        INSERT INTO message_attachments (message_id, upload_id, position, kind)
        VALUES (${messageId}, ${attachedUploadId}, 0, 'image')`;
    });
    /**
     * THE ATTACHMENT'S OWN ROW. `attachmentCount` catches one being added; it
     * does not move when the upload behind it changes, and the message renders
     * that row's url, filename and dimensions. Processing filling in
     * width/height after the message is on screen is the real case.
     */
    await moves("the upload behind an attachment changing", async () => {
      await admin`
        UPDATE uploads SET width = 1234, height = 5678, updated_at = now()
         WHERE id = ${attachedUploadId}`;
    });
    /**
     * THE ONE WITH NO MARK ON `messages` AT ALL, and the reason this test
     * exists in the form it does. Every line renders `userSummary(author)` — a
     * NAME and an avatar derived from it — and nothing on `messages` moves
     * when `users.name` does. Without `max(users.updated_at)` in the
     * fingerprint the open thread renders the OLD name on every line, for as
     * long as nobody writes, reacts or deletes: a screen that looks alive and
     * is frozen (§1.10).
     */
    await moves("a message author's NAME changing", async () => {
      await admin`
        UPDATE users SET first_name = 'Traad', last_name = 'Omdoebt', updated_at = now()
         WHERE id = ${t.b.id}`;
    });
    /**
     * AND FOR SOMEONE WHO HAS LEFT. Their messages stay on screen and are
     * still attributed to them, while their seat is `state = 'left'` and every
     * roster read filters it out — so a fingerprint that enumerated only
     * SEATED people would miss exactly this rename.
     */
    await moves("a DEPARTED author's name changing", async () => {
      expect(
        (await send("POST", `/api/v1/conversations/${t.id}/leave`, t.b)).statusCode,
      ).toBe(200);
      await admin`
        UPDATE users SET first_name = 'Traad', last_name = 'Gaaet', updated_at = now()
         WHERE id = ${t.b.id}`;
    });
  });
});

// a 1:1 with somebody you share no group with — OSO-1341

describe("POST /conversations to a stranger (OSO-1341)", () => {
  /** Fresh people each time: a 1:1 with the suite's `stranger` would leak into other tests. */
  const strangers = async () => {
    const lone = await createGroup({ privacyLevel: "public_group", slug: uniq("alene") });
    const sender = await createUser({ name: uniq("Afsender") });
    const recipient = await createUser({ name: uniq("Modtager") });
    await createMembership(sender.id, lone.id, { role: "admin" });
    for (const u of [sender, recipient]) cookies[u.id] = await signIn(u.id);
    return { sender, recipient, lone };
  };

  it("lets a 1:1 through, as a request with the push of any first message", async () => {
    const { sender, recipient } = await strangers();
    const created = await startConversation(sender, [recipient], "Hej, vi kender ikke hinanden");
    expect(created.isRequest).toBe(false);
    // The sender's own view carries no card: it is the recipient's to judge.
    expect(created.senderContext).toBeNull();

    const theirs = (await get(`/api/v1/conversations/${created.id}`, recipient)).json<Envelope<Conv>>().data;
    expect(theirs.isRequest).toBe(true);
    expect(theirs.state).toBe("pending");
    expect(theirs.sharedGroups).toEqual([]);

    const told = await admin<{ count: string }[]>`
      SELECT count(*) FROM notifications
       WHERE user_id = ${recipient.id} AND notification_type = 1016
         AND data->>'conversation_id' = ${String(created.id)}`;
    expect(Number(told[0]!.count)).toBe(1);
  });

  /**
   * OSO-1576: a GROUP conversation is decided as a 1:1 is — every recipient by
   * `messagingVerdict`. The OSO-361 rule that everyone share ONE group is gone;
   * strangers in it get it as a request.
   */
  it("lets a GROUP conversation include people who share no group, each as a request", async () => {
    const { sender, recipient } = await strangers();
    const other = await createUser({ name: uniq("Anden fremmed") });
    cookies[other.id] = await signIn(other.id);
    const created = await startConversation(sender, [recipient, other], "Hej begge");
    expect(created.isGroup).toBe(true);
    expect(created.isRequest).toBe(false);
    for (const u of [recipient, other]) {
      const theirs = (await get(`/api/v1/conversations/${created.id}`, u)).json<Envelope<Conv>>().data;
      expect(theirs.state).toBe("pending");
      expect(theirs.isRequest).toBe(true);
    }
  });

  it("seats a recipient the sender has written with before as accepted, not as a request", async () => {
    const { sender, recipient } = await strangers();
    const other = await createUser({ name: uniq("Anden fremmed") });
    cookies[other.id] = await signIn(other.id);
    // Contact: the recipient answered a 1:1 from the sender.
    const first = await startConversation(sender, [recipient], "Hej");
    await send("POST", `/api/v1/conversations/${first.id}/messages`, recipient, { bodyMarkdown: "Hej selv" }, { "idempotency-key": newKey() });
    const group = await startConversation(sender, [recipient, other], "Hej begge");
    const state = async (u: SeededUser) =>
      (await get(`/api/v1/conversations/${group.id}`, u)).json<Envelope<Conv>>().data.state;
    expect(await state(recipient)).toBe("accepted");
    expect(await state(other)).toBe("pending");
  });

  it("refuses a group conversation when a recipient takes messages from shared groups only, naming them", async () => {
    const { sender } = await strangers();
    const choosy = await createUser({ name: "Frede Fremmed" });
    const other = await createUser({ name: uniq("Anden fremmed") });
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${choosy.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    const res = await send(
      "POST",
      "/api/v1/conversations",
      sender,
      { recipientUserIds: [other.id, choosy.id], bodyMarkdown: "Alle sammen" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Frede Fremmed modtager kun beskeder fra sine kontakter og folk i fælles grupper",
    );
  });

  it("lets that recipient in when they share a group with the sender, if not with the others", async () => {
    const { sender, lone } = await strangers();
    const choosy = await createUser({ name: uniq("Kræsen") });
    const other = await createUser({ name: uniq("Anden fremmed") });
    await createMembership(choosy.id, lone.id);
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${choosy.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    const created = await startConversation(sender, [choosy, other], "Hej");
    expect(created.participantCount).toBe(3);
  });

  it("seats a recipient who blocked the sender declined, silently: a 201 all the same", async () => {
    const { sender, recipient } = await strangers();
    const other = await createUser({ name: uniq("Anden fremmed") });
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${recipient.id}, ${sender.id})`;
    const created = await startConversation(sender, [recipient, other], "Hej");
    const seat = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants
       WHERE conversation_id = ${created.id} AND user_id = ${recipient.id}`;
    expect(seat[0]!.state).toBe("declined");
  });

  it("adds another stranger to a group conversation with a stranger, as a request", async () => {
    const { sender, recipient } = await strangers();
    const other = await createUser({ name: uniq("Anden fremmed") });
    cookies[other.id] = await signIn(other.id);
    const created = await startGroupConversation(sender, [recipient], "Hej");
    expect(created.can.addParticipants).toBe(true);
    const res = await send(
      "POST",
      `/api/v1/conversations/${created.id}/participants`,
      sender,
      { userIds: [other.id] },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Conv>>().data.participantCount).toBe(3);
    const theirs = (await get(`/api/v1/conversations/${created.id}`, other)).json<Envelope<Conv>>().data;
    expect(theirs.state).toBe("pending");
    expect(theirs.isRequest).toBe(true);
  });

  it("refuses to add somebody who takes messages from shared groups only, naming them", async () => {
    const { sender, recipient, lone } = await strangers();
    const choosy = await createUser({ name: "Frida Kræsen" });
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${choosy.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    const created = await startGroupConversation(sender, [recipient], "Hej");
    const res = await send(
      "POST",
      `/api/v1/conversations/${created.id}/participants`,
      sender,
      { userIds: [choosy.id] },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Frida Kræsen modtager kun beskeder fra sine kontakter og folk i fælles grupper",
    );

    // Sharing a group with the adder is enough, whoever else is in the room.
    await createMembership(choosy.id, lone.id);
    const allowed = await send(
      "POST",
      `/api/v1/conversations/${created.id}/participants`,
      sender,
      { userIds: [choosy.id] },
    );
    expect(allowed.statusCode).toBe(200);
  });

  it("refuses with the recipient's setting when they take 1:1s from shared groups only", async () => {
    const { sender, recipient } = await strangers();
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${recipient.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    const res = await send(
      "POST",
      "/api/v1/conversations",
      sender,
      { recipientUserIds: [recipient.id], bodyMarkdown: "Hej" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Personen modtager kun beskeder fra sine kontakter og folk i fælles grupper",
    );
  });

  const verdict = async (viewer: SeededUser, subjectId: number) => {
    const res = await get(`/api/v1/users/${subjectId}/messaging`, viewer);
    return res.statusCode === 200
      ? res.json<{ data: { canMessage: boolean; reason: string | null } }>().data
      : { canMessage: false, reason: `status ${res.statusCode}` };
  };
  const startTo = (from: SeededUser, to: number) =>
    send(
      "POST",
      "/api/v1/conversations",
      from,
      { recipientUserIds: [to], bodyMarkdown: "Hej" },
      { "idempotency-key": newKey() },
    );

  /**
   * A GROUP'S BOT answers with its group's feed and members, and its pending
   * seat counts for `botToReply` — so a stranger may not open a 1:1 with one.
   * With a shared group nothing changed.
   */
  it("refuses a bot the sender shares no group with, and keeps a shared group's bot", async () => {
    const { sender, lone } = await strangers();
    const bot = await createUser({ name: uniq("Gruppebot"), isBot: true });
    const outsideBot = await createUser({ name: uniq("Fremmed bot"), isBot: true });
    await createMembership(bot.id, lone.id);

    expect(await verdict(sender, outsideBot.id)).toMatchObject({ canMessage: false, reason: "no_shared_group" });
    const profile = await get(`/api/v1/users/${outsideBot.id}`, sender);
    expect(profile.json<{ data: { can: { message: boolean } } }>().data.can.message).toBe(false);
    expect((await startTo(sender, outsideBot.id)).statusCode).toBe(403);

    expect(await verdict(sender, bot.id)).toMatchObject({ canMessage: true, reason: null });
  });

  it("refuses a deactivated or staged account the sender shares no group with", async () => {
    const { sender } = await strangers();
    const gone = await createUser({ name: uniq("Deaktiveret"), active: false });
    const placeholder = await createUser({ name: uniq("Inviteret"), staged: true });
    for (const subject of [gone, placeholder]) {
      expect((await verdict(sender, subject.id)).canMessage).toBe(false);
      expect((await startTo(sender, subject.id)).statusCode).not.toBe(201);
    }
    expect(await verdict(sender, gone.id)).toMatchObject({ canMessage: false, reason: "no_shared_group" });
  });

  /** The shared app-store login stays inside its own groups (modules/users/review-account.ts). */
  it("keeps the app-store review account to people it shares a group with", async () => {
    const { recipient } = await strangers();
    const reviewer = await createUser({ name: uniq("Anmelder") });
    await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
    cookies[reviewer.id] = await signIn(reviewer.id);

    expect(await verdict(reviewer, recipient.id)).toMatchObject({ canMessage: false, reason: "no_shared_group" });
    const res = await startTo(reviewer, recipient.id);
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Du kan kun sende beskeder til personer, du deler en gruppe med",
    );
    // …and nobody outside its groups may write TO it: it could accept and answer.
    expect(await verdict(recipient, reviewer.id)).toMatchObject({ canMessage: false, reason: "no_shared_group" });
    expect((await startTo(recipient, reviewer.id)).statusCode).toBe(403);
  });

  it("answers 201 to a stranger the recipient has BLOCKED, and lands nowhere", async () => {
    const { sender, recipient } = await strangers();
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${recipient.id}, ${sender.id})`;
    const res = await send(
      "POST",
      "/api/v1/conversations",
      sender,
      { recipientUserIds: [recipient.id], bodyMarkdown: "Hej igen" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(res.body.toLowerCase()).not.toContain("block");
    const id = res.json<Envelope<Conv>>().data.id;
    const seat = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants
       WHERE conversation_id = ${id} AND user_id = ${recipient.id}`;
    expect(seat[0]!.state).toBe("declined");
    const inbox = await get("/api/v1/conversations", recipient);
    expect(inbox.json<Envelope<Conv[]>>().data.map((c) => c.id)).not.toContain(id);
  });

  it("gives the recipient's request card MitID, member-since and no event when there is none", async () => {
    const { sender, recipient } = await strangers();
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${sender.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
    const [joined] = await admin<{ created_at: Date }[]>`
      SELECT created_at FROM users WHERE id = ${sender.id}`;
    const created = await startConversation(sender, [recipient], "Hej");
    const card = (await get(`/api/v1/conversations/${created.id}`, recipient)).json<Envelope<Conv>>().data
      .senderContext;
    expect(card).toEqual({
      mitIdVerified: true,
      thetaVerified: false,
      memberSince: new Date(joined!.created_at).toISOString(),
      event: null,
    });
    // The inbox row carries the same facts.
    const row = (await get("/api/v1/conversations", recipient))
      .json<Envelope<Conv[]>>()
      .data.find((c) => c.id === created.id);
    expect(row?.senderContext?.mitIdVerified).toBe(true);
  });

  it("names the event the sender ORGANIZES that the recipient asked to join", async () => {
    const { sender, recipient, lone } = await strangers();
    const title = uniq("Sommerfest");
    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private, invite_only)
      VALUES (${sender.id}, ${title}, now() + interval '3 days', false, true)
      RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${evt!.id}, ${lone.id})`;
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${evt!.id}, ${recipient.id}, 'requested')`;

    const created = await startConversation(sender, [recipient], "Om din anmodning");
    const card = (await get(`/api/v1/conversations/${created.id}`, recipient)).json<Envelope<Conv>>().data
      .senderContext;
    expect(card?.mitIdVerified).toBe(false);
    expect(card?.event).toEqual({ id: Number(evt!.id), title, relation: "organizer" });
  });

  it("names a CO-EDITOR as organizer, and not an admin of the hosting group who is neither", async () => {
    const { sender, recipient, lone } = await strangers();
    const creator = await createUser({ name: uniq("Opretter") });
    await createMembership(creator.id, lone.id);
    const title = uniq("Loppemarked");
    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private, invite_only)
      VALUES (${creator.id}, ${title}, now() + interval '3 days', false, true)
      RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${evt!.id}, ${lone.id})`;
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${evt!.id}, ${recipient.id}, 'requested')`;

    // `sender` is the admin of `lone` (see `strangers`), and that alone names nothing.
    const first = await startConversation(sender, [recipient], "Hej");
    const before = (await get(`/api/v1/conversations/${first.id}`, recipient)).json<Envelope<Conv>>().data;
    expect(before.senderContext?.event).toBeNull();

    // As a co-editor in force, the event is theirs to organize.
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${evt!.id}, ${sender.id})`;
    const after = (await get(`/api/v1/conversations/${first.id}`, recipient)).json<Envelope<Conv>>().data;
    expect(after.senderContext?.event).toEqual({ id: Number(evt!.id), title, relation: "organizer" });
  });

  it("names the recipient's event the sender joined, and not one the recipient cannot see", async () => {
    const { sender, recipient } = await strangers();
    const mine = await createGroup({ privacyLevel: "private_group", slug: uniq("min") });
    await createMembership(recipient.id, mine.id);
    const title = uniq("Generalforsamling");
    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${recipient.id}, ${title}, now() + interval '3 days', true)
      RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${evt!.id}, ${mine.id})`;
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${evt!.id}, ${sender.id}, 'going')`;
    // A NEWER connection the recipient may NOT open: a private event in a
    // private group they are not in, which the sender organizes and the
    // recipient once answered. It must not be named.
    const hidden = await createGroup({ privacyLevel: "private_group", slug: uniq("skjult") });
    await createMembership(sender.id, hidden.id);
    const [secret] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${sender.id}, ${uniq("Hemmeligt")}, now() + interval '4 days', true)
      RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${secret!.id}, ${hidden.id})`;
    await admin`
      INSERT INTO event_rsvps (event_id, user_id, status, created_at)
      VALUES (${secret!.id}, ${recipient.id}, 'interested', now() + interval '1 minute')`;

    const created = await startConversation(sender, [recipient], "Hej");
    const card = (await get(`/api/v1/conversations/${created.id}`, recipient)).json<Envelope<Conv>>().data
      .senderContext;
    expect(card?.event).toEqual({ id: Number(evt!.id), title, relation: "requester" });
  });

  /**
   * RLS IS NOT THE GUARANTEE FOR STAFF. `events_all` admits a platform admin
   * to every event row, so only `eventVisible` — the predicate `GET
   * /events/{id}` applies — keeps a secret group's private event off a staff
   * recipient's card.
   */
  it("names no event a STAFF recipient cannot open, although RLS lets staff read the row", async () => {
    const { sender } = await strangers();
    const staff = await createUser({ name: uniq("Personale"), admin: true });
    cookies[staff.id] = await signIn(staff.id);
    const hidden = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
    await createMembership(sender.id, hidden.id);
    const [secret] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${sender.id}, ${uniq("Lukket")}, now() + interval '4 days', true)
      RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${secret!.id}, ${hidden.id})`;
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${secret!.id}, ${staff.id}, 'interested')`;

    expect((await get(`/api/v1/events/${secret!.id}`, staff)).statusCode).toBe(404);
    const created = await startConversation(sender, [staff], "Hej");
    const card = (await get(`/api/v1/conversations/${created.id}`, staff)).json<Envelope<Conv>>().data
      .senderContext;
    expect(card).not.toBeNull();
    expect(card?.event).toBeNull();
  });

  it("leaves the card off a request from somebody who shares a group", async () => {
    const a = await createUser({ name: uniq("Kendt A") });
    const b = await createUser({ name: uniq("Kendt B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const created = await startConversation(a, [b], "Hej");
    const theirs = (await get(`/api/v1/conversations/${created.id}`, b)).json<Envelope<Conv>>().data;
    expect(theirs.isRequest).toBe(true);
    expect(theirs.sharedGroups.length).toBeGreaterThan(0);
    expect(theirs.senderContext).toBeNull();
  });
});

// starting one — §2.10 #86

describe("POST /conversations", () => {
  it("creates it, answers 201 + Location, and replays under the same key (D13)", async () => {
    const body = { recipientUserIds: [peer.id], bodyMarkdown: "Hej med dig" };
    const key = newKey();

    const first = await send("POST", "/api/v1/conversations", me, body, {
      "idempotency-key": key,
    });
    expect(first.statusCode).toBe(201);
    const created = first.json<Envelope<Conv>>();
    expect(first.headers.location).toBe(`/api/v1/conversations/${created.data.id}`);
    expect(created.meta.idempotentReplay).toBeUndefined();

    const replay = await send("POST", "/api/v1/conversations", me, body, {
      "idempotency-key": key,
    });
    expect(replay.statusCode).toBe(201);
    const again = replay.json<Envelope<Conv>>();
    expect(again.data.id).toBe(created.data.id);
    expect(again.meta.idempotentReplay).toBe(true);

    // The same key with a DIFFERENT body is a 409, never the wrong resource.
    const clash = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [peer.id], bodyMarkdown: "Noget andet" },
      { "idempotency-key": key },
    );
    expect(clash.statusCode).toBe(409);
    expect(clash.json<{ error: { code: string } }>().error.code).toBe(
      "idempotencyKeyReused",
    );
  });

  it("requires the Idempotency-Key header", async () => {
    const res = await send("POST", "/api/v1/conversations", me, {
      recipientUserIds: [peer.id],
      bodyMarkdown: "Uden nøgle",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { message: string } }>().error.message).toContain(
      "Idempotency-Key",
    );
  });

  it("starts a group conversation whose members do not all share one group (OSO-1576, was OSO-361)", async () => {
    // `me` shares `privateG` with `peer` and an island with a fourth person,
    // who shares no group with `peer`: no group holds all three.
    const island = await createGroup({ privacyLevel: "public_group", slug: uniq("oe") });
    const islander = await createUser({ name: "Oe Beboer" });
    await createMembership(islander.id, island.id);
    await createMembership(me.id, island.id);
    cookies[islander.id] = await signIn(islander.id);

    const created = await startConversation(me, [peer, islander], "Alle sammen");
    expect(created.participantCount).toBe(3);
  });

  it("caps the roster at MAX_PARTICIPANTS", async () => {
    const crowd = await createGroup({ privacyLevel: "public_group", slug: uniq("masse") });
    const host = await createUser({ name: "Vaert" });
    await createMembership(host.id, crowd.id);
    cookies[host.id] = await signIn(host.id);

    const recipients: number[] = [];
    for (let i = 0; i < MAX_PARTICIPANTS; i += 1) {
      const guest = await createUser({ name: `Gaest ${i}` });
      await createMembership(guest.id, crowd.id);
      recipients.push(guest.id);
    }

    const res = await send(
      "POST",
      "/api/v1/conversations",
      host,
      { recipientUserIds: recipients, bodyMarkdown: "Alle sammen" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toContain(
      `${MAX_PARTICIPANTS} deltagere`,
    );
  });

  it("refuses an empty body and an empty recipient list", async () => {
    const empty = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [peer.id], bodyMarkdown: "   " },
      { "idempotency-key": newKey() },
    );
    expect(empty.statusCode).toBe(422);
    expect(empty.json<{ error: { code: string } }>().error.code).toBe("bodyEmpty");

    const none = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [], bodyMarkdown: "Hej" },
      { "idempotency-key": newKey() },
    );
    // The schema's `.min(1)` catches it before the handler does; either way
    // the caller cannot start a conversation with nobody.
    expect(none.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("404s an id that names nobody real", async () => {
    const res = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [MISSING_ID], bodyMarkdown: "Hej" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(404);
  });

  it("rejects an unknown body field (z.strictObject, §1.4)", async () => {
    const res = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [peer.id], bodyMarkdown: "Hej", usernames: ["x"] },
      { "idempotency-key": newKey() },
    );
    // A body that names a field the contract does not have is refused, not
    // silently trimmed — `usernames` is exactly the legacy field D8 replaced.
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("validationFailed");
  });

  /**
   * A BLOCKED SENDER MUST NOT LEARN THEY ARE BLOCKED. The design is a 201 and
   * a silently declined participant row; `blocker` blocked `me` in the
   * fixtures. Nothing in the response — status, code, message or any field —
   * may say "blocked".
   */
  it("answers 201 for a recipient who has BLOCKED the sender, and never says so", async () => {
    const res = await send(
      "POST",
      "/api/v1/conversations",
      me,
      { recipientUserIds: [blocker.id], bodyMarkdown: "Hej" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(res.body.toLowerCase()).not.toContain("block");
    expect(res.body.toLowerCase()).not.toContain("blokeret");

    const conversation = res.json<Envelope<Conv>>().data;
    // The recipient is seated `declined`, so the message lands nowhere…
    const seat = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${blocker.id}`;
    expect(seat[0]!.state).toBe("declined");
    // …and it never appears in the blocker's inbox.
    const inbox = await get("/api/v1/conversations", blocker);
    expect(inbox.json<Envelope<Conv[]>>().data.map((c) => c.id)).not.toContain(
      conversation.id,
    );
    // The sender's own view is a perfectly ordinary conversation.
    expect(conversation.can.reply).toBe(true);
  });

  it("seats a recipient with PRIOR CONTACT as accepted and a first-timer as pending (quirk Q19/Q10)", async () => {
    const a = await createUser({ name: uniq("Kontakt A") });
    const b = await createUser({ name: uniq("Kontakt B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }

    const first = await startConversation(a, [b], "Foerste kontakt");
    const firstSeat = await get(`/api/v1/conversations/${first.id}`, b);
    expect(firstSeat.json<Envelope<Conv>>().data.isRequest).toBe(true);

    await send("POST", `/api/v1/conversations/${first.id}/accept`, b);

    const second = await startConversation(a, [b], "Anden gang");
    const secondSeat = await get(`/api/v1/conversations/${second.id}`, b);
    expect(secondSeat.json<Envelope<Conv>>().data.isRequest).toBe(false);
  });

  it("is rate limited at 30 a day (quirk D6 / D19)", async () => {
    const spammer = await createUser({ name: "Spam Bot" });
    await createMembership(spammer.id, sharedG.id);
    cookies[spammer.id] = await signIn(spammer.id);

    /**
     * 30 conversations already minted inside the rolling window. Seeded
     * directly — the cap is what is under test, not the create path — but WITH
     * the creator's participant row, because `conversations_select` is
     * `app_is_participant(id)` and a row with no seats is invisible to every
     * viewer. That is also why the cap survives a spammer LEAVING their
     * conversations: `app_is_participant` has no `state <> 'left'` clause, so
     * the seat keeps the row countable.
     */
    for (let i = 0; i < 30; i += 1) {
      const rows = await admin<{ id: number }[]>`
        INSERT INTO conversations (created_by_id, last_message_at, created_at)
        VALUES (${spammer.id}, now(), now())
        RETURNING id`;
      await admin`
        INSERT INTO conversation_participants (conversation_id, user_id, state)
        VALUES (${rows[0]!.id}, ${spammer.id}, 'accepted')`;
    }

    const res = await send(
      "POST",
      "/api/v1/conversations",
      spammer,
      { recipientUserIds: [peer.id], bodyMarkdown: "Endnu en" },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(429);
    const error = res.json<{ error: { code: string; retryAfter: number | null } }>().error;
    expect(error.code).toBe("rateLimited");
    expect(error.retryAfter).toBeGreaterThan(0);
    expect(res.headers["retry-after"]).toBeDefined();
  });
});

// sending — §2.10 #87

/**
 * MESSAGE YOURSELF — a note-to-self conversation, like Slack's own DM.
 * `recipientUserIds` naming only yourself: one seat, no shared group needed,
 * titled and pictured as you, found again through `GET /users/{me}/messaging`,
 * and never an unread count or a notification.
 */
describe("a conversation with yourself", () => {
  let solo: SeededUser;
  let emojiCode: string;

  beforeAll(async () => {
    solo = await createUser({ name: uniq("Sol Selv") });
    cookies[solo.id] = await signIn(solo.id);
    // A group of solo's own (nobody else in it) lends its emoji to the notes.
    const own = await createGroup({ privacyLevel: "private_group", slug: uniq("egen") });
    await createMembership(solo.id, own.id);
    emojiCode = uniq("noteemo").replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${own.id}, ${await createUpload()}, ${emojiCode})`;
  });

  it("is started with only yourself, needs no shared group, and never becomes a group conversation", async () => {
    // Before there is one, the lookup says yes and names nothing.
    const before = await get(`/api/v1/users/${solo.id}/messaging`, solo);
    expect(before.statusCode).toBe(200);
    expect(before.json<Envelope<Record<string, unknown>>>().data).toMatchObject({
      canMessage: true,
      reason: null,
      conversationId: null,
    });

    const conv = await startConversation(solo, [solo], `Husk mælk :${emojiCode}:`);
    expect(conv).toMatchObject({
      isSelfConversation: true,
      isGroup: false,
      participantCount: 1,
      unreadCount: 0,
      state: "accepted",
    });
    expect(conv.participants.map((p) => [p.user.id, p.isSelf])).toEqual([[solo.id, true]]);
    // Your own face, not the `?` of an empty room.
    expect(conv.avatar).toEqual(conv.participants[0]!.user.avatar);
    expect(conv.can).toMatchObject({
      reply: true,
      // Nobody to leave behind — and the route refuses it as `can` says.
      leave: false,
      addParticipants: false,
      startGroup: false,
      rename: false,
      report: false,
    });

    // The emoji of a group only you are in renders: you are the only reader.
    const page = await get(`/api/v1/conversations/${conv.id}/messages`, solo);
    expect(page.json<Envelope<Msg[]>>().data.at(-1)!.bodyHtml).toContain('class="theta-emoji"');

    // Starting it again finds this one.
    const again = await get(`/api/v1/users/${solo.id}/messaging`, solo);
    expect(again.json<Envelope<Record<string, unknown>>>().data).toMatchObject({
      canMessage: true,
      conversationId: conv.id,
      isRequest: false,
    });

    // The capabilities are what the routes do.
    const add = await send(
      "POST",
      `/api/v1/conversations/${conv.id}/participants`,
      solo,
      { userIds: [peer.id] },
    );
    // A 403 of its own, not the cap's 422: nobody adds to a note to yourself.
    expect(add.statusCode).toBe(403);
    expect(add.json<{ error: { code: string } }>().error.code).toBe("forbidden");
    const rename = await send("PATCH", `/api/v1/conversations/${conv.id}`, solo, {
      name: "Noter",
    });
    expect(rename.statusCode).toBeGreaterThanOrEqual(400);
    // Nor left: `can.leave` is false, and the route agrees.
    expect((await send("POST", `/api/v1/conversations/${conv.id}/leave`, solo)).statusCode).toBe(403);
    const after = await get(`/api/v1/conversations/${conv.id}`, solo);
    expect(after.json<Envelope<Conv>>().data).toMatchObject({
      name: null,
      participantCount: 1,
      isSelfConversation: true,
    });
  });

  it("makes no unread count and no notification, however many notes", async () => {
    const conv = await startConversation(solo, [solo], "Første note");
    expect((await sendMessage(solo, conv.id, "Anden note")).statusCode).toBe(201);

    const inbox = await get("/api/v1/conversations", solo);
    const row = inbox.json<Envelope<Conv[]>>().data.find((c) => c.id === conv.id)!;
    expect(row.unreadCount).toBe(0);
    expect(row.hasUnseenActivity).toBe(false);

    const session = await get("/api/v1/me", solo);
    expect(session.json<Envelope<{ badges: Record<string, unknown> }>>().data.badges).toMatchObject({
      unreadNotificationCount: 0,
      unreadConversationCount: 0,
      unreadMessageCount: 0,
    });
    const rows = await admin<{ count: string }[]>`
      SELECT count(*) FROM notifications WHERE user_id = ${solo.id}`;
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it("is not a 1:1 whose other half left — that one keeps the person's name", async () => {
    const conv = await startConversation(me, [peer], "Farvel");
    await send("POST", `/api/v1/conversations/${conv.id}/leave`, peer);
    const res = await get(`/api/v1/conversations/${conv.id}`, me);
    expect(res.json<Envelope<Conv>>().data.isSelfConversation).toBe(false);
    // Nor does the self lookup pick it up.
    const lookup = await get(`/api/v1/users/${me.id}/messaging`, me);
    expect(lookup.json<Envelope<{ conversationId: number | null }>>().data.conversationId).not.toBe(conv.id);
  });

  it("is not a 1:1 whose other half deleted their account — that one is with a nameless person who left", async () => {
    const anna = await createUser({ name: uniq("Anna") });
    const bo = await createUser({ name: uniq("Bo") });
    const cai = await createUser({ name: uniq("Cai") });
    for (const u of [anna, bo, cai]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const oneToOne = await startConversation(anna, [bo], "Hej Bo");
    const room = await startConversation(anna, [bo, cai], "Hej begge");
    await withData({ id: bo.id, isStaff: false }, (ctx) => usersRepo.deleteAccount(ctx, bo.id));

    const res = await get(`/api/v1/conversations/${oneToOne.id}`, anna);
    const conv = res.json<Envelope<Conv>>().data;
    expect(conv).toMatchObject({
      isSelfConversation: false,
      formerParticipants: [],
      deletedParticipantCount: 1,
      participantCount: 1,
    });
    expect(conv.participants.map((p) => p.user.id)).toEqual([anna.id]);
    // A grey person, not Anna's own face.
    expect(conv.avatar.small).toContain("/deleted-person-avatars/");
    expect(conv.can.reply).toBe(true);
    const lookup = await get(`/api/v1/users/${anna.id}/messaging`, anna);
    expect(lookup.json<Envelope<{ conversationId: number | null }>>().data.conversationId).not.toBe(oneToOne.id);

    // Nothing of Bo is kept on the seat.
    const seats = await admin<{ user_id: string | null; state: string }[]>`
      SELECT user_id, state FROM conversation_participants
       WHERE conversation_id = ${oneToOne.id} AND user_id IS DISTINCT FROM ${anna.id}`;
    expect(seats).toEqual([{ user_id: null, state: "left" }]);
    // In a room the seat goes, as before.
    const roomRes = await get(`/api/v1/conversations/${room.id}`, anna);
    expect(roomRes.json<Envelope<Conv>>().data.deletedParticipantCount).toBe(0);
  });

  it("is found by your own name in the inbox search (OSO-815)", async () => {
    const conv = await startConversation(solo, [solo], "noter");
    const res = await get(`/api/v1/conversations?q=${encodeURIComponent("Sol Selv")}`, solo);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ id: number }[]>>().data.map((c) => c.id)).toContain(conv.id);
  });

  it("is the only chat found by your own name — not a group's chat you are alone in (OSO-815)", async () => {
    const lone = await createGroup({ privacyLevel: "private_group", slug: uniq("alene") });
    await createMembership(solo.id, lone.id, { role: "admin" });
    const [chat] = await admin.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(solo.id)}, true)`;
      return tx<{ id: string }[]>`SELECT app_create_group_chat(${lone.id}) AS id`;
    });
    const res = await get(`/api/v1/conversations?q=${encodeURIComponent("Sol Selv")}`, solo);
    expect(res.json<Envelope<{ id: number }[]>>().data.map((c) => c.id)).not.toContain(Number(chat!.id));
  });

  it("is not a 1:1 whose other person deleted their account — a nameless seat is still someone (OSO-815)", async () => {
    await createMembership(solo.id, sharedG.id);
    const conv = await startConversation(me, [solo], "Hej Sol");
    // Account deletion keeps the seat with no person (0108).
    await admin`UPDATE conversation_participants SET user_id = NULL, state = 'left', left_at = now()
                 WHERE conversation_id = ${conv.id} AND user_id = ${me.id}`;
    const res = await get(`/api/v1/conversations?q=${encodeURIComponent("Sol Selv")}`, solo);
    expect(res.json<Envelope<{ id: number }[]>>().data.map((c) => c.id)).not.toContain(conv.id);
  });

  it("still drops yourself NEXT TO others — that is an ordinary conversation", async () => {
    const conv = await startConversation(me, [me, peer], "Hej Bo");
    expect(conv).toMatchObject({ isSelfConversation: false, participantCount: 2 });
  });
});

describe("a 1:1 one of the two left", () => {
  async function pair(): Promise<[SeededUser, SeededUser]> {
    const a = await createUser({ name: uniq("Ane") });
    const b = await createUser({ name: uniq("Bjørn") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    return [a, b];
  }
  const seatStates = async (conversationId: number) =>
    Object.fromEntries(
      (
        await admin<{ user_id: string; state: string; left_at: Date | null }[]>`
          SELECT user_id, state, left_at FROM conversation_participants WHERE conversation_id = ${conversationId}`
      ).map((r) => [Number(r.user_id), [r.state, r.left_at == null]]),
    );

  const messaging = async (viewer: SeededUser, other: SeededUser) =>
    (await get(`/api/v1/users/${other.id}/messaging`, viewer)).json<
      Envelope<{ conversationId: number | null; leftConversationId: number | null }>
    >().data;

  it("stays the one who stayed's: they write on, the one who left is not brought back", async () => {
    const [ane, bjorn] = await pair();
    const first = await startConversation(ane, [bjorn], "Hej Bjørn");
    await sendMessage(bjorn, first.id, "Hej Ane");
    await send("POST", `/api/v1/conversations/${first.id}/leave`, ane);

    expect((await sendMessage(bjorn, first.id, "Er du der?")).statusCode).toBe(201);
    expect((await seatStates(first.id))[ane.id]).toEqual(["left", false]);
    expect(await messaging(bjorn, ane)).toMatchObject({ conversationId: first.id, leftConversationId: null });
  });

  it("is offered back to the one who left, and rejoining is as if they never left", async () => {
    const [ane, bjorn] = await pair();
    const first = await startConversation(ane, [bjorn], "Hej Bjørn");
    await sendMessage(bjorn, first.id, "Hej Ane");
    await send("POST", `/api/v1/conversations/${first.id}/leave`, ane);
    expect((await get(`/api/v1/conversations/${first.id}`, ane)).statusCode).toBe(404);
    // Hers to go back to, in a field of its own: `conversationId` is for one she can open.
    expect(await messaging(ane, bjorn)).toMatchObject({ conversationId: null, leftConversationId: first.id });

    // Bjørn is told she went, as a message and a message notification…
    const unread = async () =>
      (await get(`/api/v1/conversations/${first.id}`, bjorn)).json<Envelope<Conv>>().data.unreadCount;
    const told = async () =>
      (
        await admin<{ membership: string }[]>`
          SELECT data->>'membership' AS membership FROM notifications
           WHERE user_id = ${bjorn.id} AND data->>'membership' IS NOT NULL ORDER BY created_at`
      ).map((r) => r.membership);
    expect(await unread()).toBe(1);
    expect(await told()).toEqual(["left"]);
    await send("POST", `/api/v1/conversations/${first.id}/read`, bjorn, {});

    const back = await send("POST", `/api/v1/conversations/${first.id}/rejoin`, ane);
    expect(back.statusCode).toBe(200);
    // …and that she is back, in a line of its own: she may not write a word.
    expect(await unread()).toBe(1);
    expect(await told()).toEqual(["left", "rejoined"]);
    const lines = (await get(`/api/v1/conversations/${first.id}/messages`, bjorn))
      .json<Envelope<Msg[]>>()
      .data.map((m) => m.actionCode)
      .filter(Boolean);
    expect(lines.slice(-2)).toEqual(["user_left", "user_rejoined"]);
    expect(await seatStates(first.id)).toEqual({ [ane.id]: ["accepted", true], [bjorn.id]: ["accepted", true] });
    expect(await messaging(ane, bjorn)).toMatchObject({ conversationId: first.id, leftConversationId: null });
    const page = await get(`/api/v1/conversations/${first.id}/messages`, ane);
    expect(page.json<Envelope<Msg[]>>().data.some((m) => (m.bodyHtml ?? "").includes("Hej Ane"))).toBe(true);
  });

  it("lets the one who left back past a block, silently: the blocker's seat is declined", async () => {
    const [ane, bjorn] = await pair();
    const first = await startConversation(ane, [bjorn], "Hej");
    await sendMessage(bjorn, first.id, "Hej selv");
    await send("POST", `/api/v1/conversations/${first.id}/leave`, bjorn);
    // Ane blocks him after he left: the block reaches the 1:1 he left.
    expect((await send("PUT", `/api/v1/me/blocks/${bjorn.id}`, ane)).statusCode).toBeLessThan(300);
    expect((await seatStates(first.id))[ane.id]?.[0]).toBe("declined");

    expect((await send("POST", `/api/v1/conversations/${first.id}/rejoin`, bjorn)).statusCode).toBe(200);
    expect((await sendMessage(bjorn, first.id, "Er du der?")).statusCode).toBe(201);
    // Nothing reaches her, and nothing tells him so.
    expect((await seatStates(first.id))[ane.id]?.[0]).toBe("declined");
    expect((await get(`/api/v1/conversations/${first.id}`, ane)).json<Envelope<Conv>>().data.state).toBe("declined");
  });

  type With = { conversationId: number | null; leftConversationId: number | null };
  const withThem = async (viewer: SeededUser, others: SeededUser[]) =>
    (await get(`/api/v1/conversations/with?userIds=${others.map((u) => u.id).join(",")}`, viewer)).json<Envelope<With>>()
      .data;

  it("does not offer back, or let back into, a group conversation somebody in it blocked you from", async () => {
    const [ane, bjorn] = await pair();
    const room = await startConversation(ane, [bjorn, peer], "Hej alle");
    await send("POST", `/api/v1/conversations/${room.id}/leave`, bjorn);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${ane.id}, ${bjorn.id})`;
    const withThem = await get(`/api/v1/conversations/with?userIds=${ane.id},${peer.id}`, bjorn);
    expect(withThem.json<Envelope<With>>().data).toEqual({ conversationId: null, leftConversationId: null });
    expect((await send("POST", `/api/v1/conversations/${room.id}/rejoin`, bjorn)).statusCode).toBe(404);
    expect((await seatStates(room.id))[bjorn.id]?.[0]).toBe("left");
  });

  it("sends you to a 1:1 you are in before one you left", async () => {
    const [ane, bjorn] = await pair();
    const old = await startConversation(ane, [bjorn], "Den gamle");
    await send("POST", `/api/v1/conversations/${old.id}/leave`, ane);
    // From before leaving stopped making room for a second one.
    const live = await startConversation(ane, [bjorn], "Den nye");
    expect(live.id).not.toBe(old.id);
    await sendMessage(bjorn, old.id, "Skriver stadig her");
    expect(await messaging(ane, bjorn)).toMatchObject({ conversationId: live.id, leftConversationId: null });
  });

  it("does not push a leave from a request never answered", async () => {
    const [ane, bjorn] = await pair();
    const request = await startConversation(ane, [bjorn], "Hej, kender vi hinanden?");
    expect((await seatStates(request.id))[bjorn.id]?.[0]).toBe("pending");
    expect((await send("POST", `/api/v1/conversations/${request.id}/leave`, bjorn)).statusCode).toBe(200);
    const told = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${ane.id} AND data->>'membership' IS NOT NULL`;
    expect(told[0]!.n).toBe(0);
  });

  it("rejoins only a seat that left: 404 otherwise", async () => {
    const [ane, bjorn] = await pair();
    const first = await startConversation(ane, [bjorn], "Hej");
    expect((await send("POST", `/api/v1/conversations/${first.id}/rejoin`, ane)).statusCode).toBe(404);
    const outsider = await createUser({ name: uniq("Ude") });
    cookies[outsider.id] = await signIn(outsider.id);
    expect((await send("POST", `/api/v1/conversations/${first.id}/rejoin`, outsider)).statusCode).toBe(404);
  });

  it("brings a group conversation back the same way", async () => {
    const [ane, bjorn] = await pair();
    const room = await startConversation(ane, [bjorn, peer], "Hej alle");
    await send("POST", `/api/v1/conversations/${room.id}/leave`, bjorn);
    expect((await sendMessage(ane, room.id, "Hallo?")).statusCode).toBe(201);
    expect((await seatStates(room.id))[bjorn.id]?.[0]).toBe("left");
    // A room is not a 1:1 with any one of them.
    expect((await messaging(ane, bjorn)).conversationId).not.toBe(room.id);
    // Found by exactly the same people, and only by the one who left.
    expect(await withThem(bjorn, [peer, ane])).toEqual({ conversationId: null, leftConversationId: room.id });
    expect((await withThem(bjorn, [ane])).leftConversationId).toBeNull();
    // Without him it is not a conversation with him in it, for those who stayed either.
    expect(await withThem(ane, [bjorn, peer])).toEqual({ conversationId: null, leftConversationId: null });
    expect((await send("POST", `/api/v1/conversations/${room.id}/rejoin`, bjorn)).statusCode).toBe(200);
    expect(await withThem(bjorn, [peer, ane])).toEqual({ conversationId: room.id, leftConversationId: null });
    expect((await seatStates(room.id))[bjorn.id]?.[0]).toBe("accepted");
  });

  it("finds the group conversation you are in with exactly the same people, as a 1:1 is found", async () => {
    const [ane, bjorn] = await pair();
    const room = await startConversation(ane, [bjorn, peer], "Hej alle");
    expect(await withThem(ane, [peer, bjorn])).toEqual({ conversationId: room.id, leftConversationId: null });
    expect(await withThem(bjorn, [ane, peer])).toEqual({ conversationId: room.id, leftConversationId: null });
    // One more, or one fewer, is other people.
    expect((await withThem(ane, [bjorn])).conversationId).toBeNull();
    const outsider = await createUser({ name: uniq("Ude") });
    expect((await withThem(ane, [bjorn, peer, outsider])).conversationId).toBeNull();
  });
});

describe("POST /conversations/{id}/messages", () => {
  async function pendingRequest(): Promise<{ conversationId: number; sender: SeededUser; target: SeededUser }> {
    const sender = await createUser({ name: uniq("Afs") });
    const target = await createUser({ name: uniq("Mod") });
    for (const u of [sender, target]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(sender, [target], "Anmodning");
    return { conversationId: conversation.id, sender, target };
  }

  it("answers 201 with the message, and requires an Idempotency-Key", async () => {
    const conversation = await startConversation(me, [peer], "Start");

    const noKey = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/messages`,
      me,
      { bodyMarkdown: "Uden nøgle" },
    );
    expect(noKey.statusCode).toBe(400);

    const res = await sendMessage(me, conversation.id, "Med nøgle");
    expect(res.statusCode).toBe(201);
    const message = res.json<Envelope<Msg>>().data;
    expect(message.bodyHtml).toBe("<p>Med nøgle</p>");
    expect(message.isMine).toBe(true);
    expect(message.kind).toBe("regular");
    expect(message.attachments).toEqual([]);
  });

  /**
   * §2.10 #87. The caller could not have predicted the accept, and the inbox
   * has to move the row out of the requests tab without a second read — so it
   * is DECLARED in `meta.sideEffects`. Undeclared keys are stripped silently by
   * the Zod serializer, which is why this is asserted rather than assumed.
   */
  it("ACCEPTS a pending conversation and declares it in meta.sideEffects", async () => {
    const { conversationId, target } = await pendingRequest();

    const before = await get(`/api/v1/conversations/${conversationId}`, target);
    expect(before.json<Envelope<Conv>>().data.isRequest).toBe(true);

    const res = await sendMessage(target, conversationId, "Ja tak");
    expect(res.statusCode).toBe(201);
    expect(res.json<Envelope<Msg>>().meta.sideEffects).toEqual({
      conversationAccepted: true,
    });

    const after = await get(`/api/v1/conversations/${conversationId}`, target);
    expect(after.json<Envelope<Conv>>().data.isRequest).toBe(false);
    expect(after.json<Envelope<Conv>>().data.state).toBe("accepted");

    // A SECOND message accepted nothing, so it declares nothing.
    const second = await sendMessage(target, conversationId, "Og mere");
    expect(second.json<Envelope<Msg>>().meta.sideEffects).toBeUndefined();
  });

  it("un-declines a DECLINED seat, and `can.reply` said so beforehand", async () => {
    const { conversationId, target } = await pendingRequest();
    await send("POST", `/api/v1/conversations/${conversationId}/decline`, target);

    const declined = await get(`/api/v1/conversations/${conversationId}`, target);
    expect(declined.json<Envelope<Conv>>().data.state).toBe("declined");
    // D11: the capability must not advertise something the route refuses, and
    // must not hide something it allows. Replying from a declined seat WORKS.
    expect(declined.json<Envelope<Conv>>().data.can.reply).toBe(true);

    const res = await sendMessage(target, conversationId, "Alligevel");
    expect(res.statusCode).toBe(201);
    expect(res.json<Envelope<Msg>>().meta.sideEffects).toEqual({
      conversationAccepted: true,
    });
    const after = await get(`/api/v1/conversations/${conversationId}`, target);
    expect(after.json<Envelope<Conv>>().data.state).toBe("accepted");
  });

  it("DROPS an unresolvable reply target rather than rejecting the message", async () => {
    const conversation = await startConversation(me, [peer], "Rod");
    const rooted = await sendMessage(me, conversation.id, "Svar paa mig");
    const rootId = rooted.json<Envelope<Msg>>().data.id;

    const good = await sendMessage(peer, conversation.id, "Svar", {
      replyToMessageId: rootId,
    });
    expect(good.statusCode).toBe(201);
    const quoted = good.json<Envelope<Msg>>().data;
    expect(quoted.replyToMessageId).toBe(rootId);
    expect(quoted.replyTo?.id).toBe(rootId);
    expect(quoted.replyTo?.excerpt).toBe("Svar paa mig");

    // A target in ANOTHER conversation, or one that does not exist, is
    // silently dropped: the message is still a message.
    const elsewhere = await startConversation(me, [third], "Andet sted");
    const foreign = await sendMessage(me, elsewhere.id, "Fremmed rod");
    const foreignId = foreign.json<Envelope<Msg>>().data.id;

    for (const target of [foreignId, MISSING_ID]) {
      const res = await sendMessage(peer, conversation.id, "Uden rod", {
        replyToMessageId: target,
      });
      expect(res.statusCode).toBe(201);
      expect(res.json<Envelope<Msg>>().data.replyToMessageId).toBeNull();
      expect(res.json<Envelope<Msg>>().data.replyTo).toBeNull();
    }
  });

  it("404s a non-participant, byte-identically to a missing conversation", async () => {
    const conversation = await startConversation(me, [peer], "Lukket");
    const missing = await sendMessage(stranger, MISSING_ID, "Hej");
    expect(missing.statusCode).toBe(404);
    for (const who of [stranger, siteAdmin]) {
      const res = await sendMessage(who, conversation.id, "Hej");
      expect(res.statusCode).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }
  });

  it("refuses an empty message with no attachments", async () => {
    const conversation = await startConversation(me, [peer], "Tom");
    const res = await sendMessage(me, conversation.id, "   ");
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("bodyEmpty");
  });

  // attachments, new in v1

  async function scopedUpload(
    ownerId: number,
    scope: { type: string; id: number | null },
    file: { extension: string; contentType: string } = {
      extension: "jpg",
      contentType: "image/jpeg",
    },
  ): Promise<number> {
    const uploadId = await createUpload();
    await admin`
      UPDATE uploads SET user_id = ${ownerId}, scope_type = ${scope.type},
                         scope_id = ${scope.id}, extension = ${file.extension},
                         content_type = ${file.contentType}
       WHERE id = ${uploadId}`;
    return uploadId;
  }

  /**
   * §1.4: an unknown key is REFUSED, not stripped. The nested attachment item
   * was the one `z.object` left in the domain, so a typo'd `kind` was accepted
   * and the attachment silently fell back to the derived kind — while
   * the identical typo one level up was refused. The assertion is the
   * CORRESPONDENCE: the nested field answers exactly what the top-level one
   * answers, rather than a status this test hard-codes.
   */
  it("refuses an unknown key INSIDE an attachment, the way it refuses one at the top", async () => {
    const conversation = await startConversation(me, [peer], "Med billede");
    const uploadId = await scopedUpload(me.id, {
      type: "conversation",
      id: conversation.id,
    });

    const topLevel = await sendMessage(me, conversation.id, "Se her", {
      kidn: "image",
    });
    const nested = await sendMessage(me, conversation.id, "Se her", {
      attachments: [{ uploadId, kidn: "image" }],
    });

    expect(topLevel.statusCode).toBeGreaterThanOrEqual(400);
    expect(nested.statusCode, "a typo'd nested key must refuse like a top-level one")
      .toBe(topLevel.statusCode);
    const error = nested.json<{ error: { code: string; fields?: { path: string }[] } }>().error;
    expect(error.code).toBe(
      topLevel.json<{ error: { code: string } }>().error.code,
    );
    // The issue is reported against the OBJECT that carried the unknown key,
    // which is what `unrecognized_keys` names.
    expect(error.fields?.[0]!.path).toBe("attachments.0");
  });

  it("attaches an upload the sender owns and scoped to THIS conversation", async () => {
    const conversation = await startConversation(me, [peer], "Med billede");
    const uploadId = await scopedUpload(me.id, {
      type: "conversation",
      id: conversation.id,
    });

    const res = await sendMessage(me, conversation.id, "Se her", {
      attachments: [{ uploadId, kind: "image" }],
    });
    expect(res.statusCode).toBe(201);
    const message = res.json<Envelope<Msg>>().data;
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0]!.uploadId).toBe(uploadId);
    expect(message.attachments[0]!.kind).toBe("image");
    // ONE `Attachment` shape, the content domain's, with renditions — not the
    // legacy `image_urls` array of bare strings.
    expect(res.body).toContain('"renditions"');
    expect(res.body).not.toContain("imageUrls");

    // It reads back through the range, with the same shape.
    const rows = await get(
      `/api/v1/conversations/${conversation.id}/messages?limit=100`,
      peer,
    );
    const stored = rows
      .json<Envelope<Msg[]>>()
      .data.find((m) => m.id === message.id);
    expect(stored!.attachments[0]!.uploadId).toBe(uploadId);
    // OSO-1158: the shared `Attachment` shape carries the length, null here.
    expect(stored!.attachments[0]!.durationSeconds).toBeNull();
  });

  it("sends a DM video's length (OSO-1158)", async () => {
    const conversation = await startConversation(me, [peer], "Med video");
    const uploadId = await scopedUpload(
      me.id,
      { type: "conversation", id: conversation.id },
      { extension: "mp4", contentType: "video/mp4" },
    );
    await admin`UPDATE uploads SET duration_seconds = 83 WHERE id = ${uploadId}`;

    const res = await sendMessage(me, conversation.id, "Se her", {
      attachments: [{ uploadId }],
    });
    expect(res.statusCode).toBe(201);
    const rows = await get(
      `/api/v1/conversations/${conversation.id}/messages?limit=100`,
      peer,
    );
    const stored = rows
      .json<Envelope<Msg[]>>()
      .data.find((m) => m.id === res.json<Envelope<Msg>>().data.id);
    expect(stored!.attachments[0]!.kind).toBe("video");
    expect(stored!.attachments[0]!.durationSeconds).toBe(83);
  });

  /**
   * THE KIND COMES FROM THE UPLOAD, NOT THE SENDER (OSO-437). The composer's
   * tray has three kinds and no `audio`, so it sends `kind: "file"` for a
   * voice memo and `kind: "video"` for a clip — and the route used to take its
   * word (`a.kind ?? inferKind(...)`). A `file` row is drawn as a chip, so the
   * memo lost its player; the same trust, on the post path, is what made a
   * whole video disappear. Both claims are wrong on purpose here.
   */
  it("classifies an attachment by the upload row, not by what the sender called it", async () => {
    const conversation = await startConversation(me, [peer], "Lyd og billede");
    const memo = await scopedUpload(
      me.id,
      { type: "conversation", id: conversation.id },
      { extension: "m4a", contentType: "audio/mp4" },
    );
    const clip = await scopedUpload(
      me.id,
      { type: "conversation", id: conversation.id },
      { extension: "mp4", contentType: "video/mp4" },
    );

    const res = await sendMessage(me, conversation.id, "Hør her", {
      attachments: [
        { uploadId: memo, kind: "file" },
        { uploadId: clip, kind: "image" },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(
      res.json<Envelope<Msg>>().data.attachments.map((a) => a.kind),
    ).toEqual(["audio", "video"]);
  });

  it("names the last message's attachment kind on the inbox row (OSO-708)", async () => {
    const conversation = await startConversation(me, [peer], "Tekst");
    const inboxRow = async () =>
      (await get("/api/v1/conversations", peer))
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!.lastMessage!;
    expect((await inboxRow()).attachmentKind).toBeNull();

    const clip = await scopedUpload(
      me.id,
      { type: "conversation", id: conversation.id },
      { extension: "mp4", contentType: "video/mp4" },
    );
    const res = await sendMessage(me, conversation.id, "", { attachments: [{ uploadId: clip }] });
    expect(res.statusCode).toBe(201);
    expect(await inboxRow()).toMatchObject({ excerpt: "", attachmentKind: "video" });
  });

  it("names only an attachment the thread would show that viewer", async () => {
    const conversation = await startConversation(me, [peer], "Tekst");
    const scope = { type: "conversation", id: conversation.id };
    const clip = await scopedUpload(me.id, scope, { extension: "mp4", contentType: "video/mp4" });
    const doc = await scopedUpload(me.id, scope, { extension: "pdf", contentType: "application/pdf" });
    const res = await sendMessage(me, conversation.id, "", {
      attachments: [{ uploadId: clip }, { uploadId: doc }],
    });
    expect(res.statusCode).toBe(201);
    // The video's transcode fails after the message is out: the recipient's
    // thread shows only the file, the sender's still shows both.
    await admin`UPDATE uploads SET status = 'failed' WHERE id = ${clip}`;

    const kindFor = async (viewer: SeededUser) =>
      (await get("/api/v1/conversations", viewer))
        .json<Envelope<Conv[]>>()
        .data.find((c) => c.id === conversation.id)!.lastMessage!.attachmentKind;
    expect(await kindFor(peer)).toBe("file");
    expect(await kindFor(me)).toBe("video");
  });

  it("refuses an upload owned by somebody else, or scoped elsewhere (§1.11)", async () => {
    const conversation = await startConversation(me, [peer], "Tyveri");
    const other = await startConversation(me, [third], "Andet sted");

    const foreign = await scopedUpload(peer.id, {
      type: "conversation",
      id: conversation.id,
    });
    const wrongScope = await scopedUpload(me.id, {
      type: "conversation",
      id: other.id,
    });
    const groupScoped = await scopedUpload(me.id, { type: "group", id: sharedG.id });

    for (const [label, uploadId] of [
      ["another person's upload", foreign],
      ["another conversation's upload", wrongScope],
      ["a group-scoped upload", groupScoped],
      ["an upload that does not exist", MISSING_ID],
    ] as const) {
      const res = await sendMessage(me, conversation.id, "Se her", {
        attachments: [{ uploadId }],
      });
      expect(res.statusCode, label).toBe(422);
      const error = res.json<{ error: { code: string; fields: { path: string }[] } }>().error;
      expect(error.code, label).toBe("attachmentNotOwned");
      expect(error.fields[0]!.path, label).toBe("attachments.0.uploadId");
    }
  });

  it("accepts a LEGACY-scoped upload, so migrated files keep working", async () => {
    const conversation = await startConversation(me, [peer], "Gammel fil");
    const uploadId = await scopedUpload(me.id, { type: "legacy", id: null });
    const res = await sendMessage(me, conversation.id, "Fra dengang", {
      attachments: [{ uploadId }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<Envelope<Msg>>().data.attachments).toHaveLength(1);
  });
});

// reactions — §2.10 #88 / #89

/**
 * OSO-476 — A `:shortcode:` IN A DM BODY, WHICH USED TO STAY LITERAL TEXT
 * `renderMarkdown`'s emoji rule only fires for shortcodes in the map it is
 * handed, and the DM write path handed it none — so a shortcode a DM reaction
 * resolved happily was written into `body_html` as text. The set is the
 * participants' SHARED groups, which is the set reactions already used; the
 * negative case below is what makes that a rule rather than a coincidence.
 */
describe("custom emoji in a DM body", () => {
  const codeFor = (prefix: string) =>
    uniq(prefix).replace(/[^a-z0-9_-]/g, "").slice(0, 40);

  let shared: string;
  let unshared: string;

  beforeAll(async () => {
    shared = codeFor("dmemo");
    unshared = codeFor("dmhem");
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${sharedG.id}, ${await createUpload()}, ${shared}),
             (${strangerG.id}, ${await createUpload()}, ${unshared})`;
  });

  const bodyOf = async (conversationId: number, messageId: number) => {
    const res = await get(`/api/v1/conversations/${conversationId}/messages`, me);
    return res.json<Envelope<Msg[]>>().data.find((m) => m.id === messageId)!.bodyHtml!;
  };

  it("renders it in the FIRST message, which is written before the row exists", async () => {
    const conv = await startConversation(me, [peer], `Hej :${shared}: og :${unshared}:`);
    const html = await bodyOf(conv.id, conv.lastMessage!.id);

    expect(html).toContain('class="theta-emoji"');
    // Relocated onto the signed v1 builder, not the internal `/theta/media`
    // address §2.14 deletes.
    expect(html).toContain("/api/v1/media/");
    expect(html).not.toContain("/theta/media/");
    // A group the two do NOT share cannot lend its vocabulary.
    expect(html).toContain(`:${unshared}:`);
  });

  it("renders it in a later message too", async () => {
    const conv = await startConversation(me, [peer], "Hej");
    const res = await sendMessage(me, conv.id, `Igen :${shared}:`);
    expect(res.statusCode).toBe(201);
    const html = await bodyOf(conv.id, res.json<Envelope<Msg>>().data.id);
    expect(html).toContain('class="theta-emoji"');
  });

  /**
   * THE OTHER TWO CONSUMERS OF `htmlExcerpt` — OSO-501/OSO-511.
   *
   * The helper strips `<img>`, and a custom emoji is one, so a message that is
   * only an emoji summarised as "". The third consumer, the abuse-report
   * snapshot, is the one that matters and is asserted where the reports are
   * (`POST /conversations/{id}/reports`); these two are the cosmetic pair, and
   * they are here because "verified at the call site" is the claim, not
   * "verified in the helper".
   */
  it("shows the shortcode in the inbox row for an emoji-only message", async () => {
    const conv = await startConversation(me, [peer], `:${shared}:`);
    const res = await get("/api/v1/conversations", me);
    const row = res
      .json<Envelope<Conv[]>>()
      .data.find((c) => c.id === conv.id);
    expect(row!.lastMessage!.excerpt).toBe(`:${shared}:`);
  });

  it("shows the shortcode in a reply preview for an emoji-only message", async () => {
    const conv = await startConversation(me, [peer], "Rod");
    const target = await sendMessage(me, conv.id, `:${shared}:`);
    expect(target.statusCode).toBe(201);
    const targetId = target.json<Envelope<Msg>>().data.id;

    const reply = await sendMessage(me, conv.id, "Svar", {
      replyToMessageId: targetId,
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json<Envelope<Msg>>().data.replyTo!.excerpt).toBe(`:${shared}:`);
  });

  it("leaves it literal when the participants share no group that defines it", async () => {
    const conv = await startConversation(me, [peer], `Kun :${unshared}:`);
    const html = await bodyOf(conv.id, conv.lastMessage!.id);
    expect(html).toBe(`<p>Kun :${unshared}:</p>`);
  });

  /**
   * OSO-513 — a group DM speaks only the groups *everybody* is in.
   *
   * The 1:1 cases above cannot tell a union from an intersection. Here `me`,
   * `peer` and `third` all sit in `sharedG`, and `me` and `peer` ALSO share
   * `secretG` — a group `third` cannot see. Under the old rule (any ONE other
   * participant shares it) the secret group's emoji rendered, and with it a
   * signed, fetchable URL to that group's picture reached `third`.
   */
  it("does not lend a group DM the vocabulary of a group one participant is not in", async () => {
    const secret = codeFor("dmsec");
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${secretG.id}, ${await createUpload()}, ${secret})`;

    const conv = await startConversation(me, [peer, third], `:${shared}: :${secret}:`);
    const html = await bodyOf(conv.id, conv.lastMessage!.id);

    // The group all three are in still lends its emoji ...
    expect(html).toContain('class="theta-emoji"');
    expect(html).toContain(`alt=":${shared}:"`);
    // ... the one `third` is not in stays literal text.
    expect(html).toContain(`:${secret}:`);
    expect(html).not.toContain(`alt=":${secret}:"`);
  });
});

/**
 * A message held back by an attachment that will never be ready — the case
 * `DELETE /messages/{id}` exists for (OSO-490 §4). `processing` is what the
 * send path's `hasPendingAttachments` checks, and a FAILED transcode leaves
 * the row in exactly this state forever: `published_at` NULL, delivered to
 * nobody. The reaction routes need the same fixture (OSO-579), so it lives out
 * here rather than in either describe.
 */
async function sendHeldBack(from: SeededUser, conversationId: number): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, scope_type, scope_id, status)
    VALUES (${from.id}, ${uniq("sha")}, 'klip.mov', ${`/uploads/${uniq("k")}.mov`},
            'mov', 'video/quicktime', 4242, 'conversation', ${conversationId}, 'processing')
    RETURNING id`;
  const res = await sendMessage(from, conversationId, "her er klippet", {
    attachments: [{ uploadId: Number(rows[0]!.id) }],
  });
  expect(res.statusCode).toBe(201);
  const messageId = res.json<Envelope<Msg>>().data.id;
  const state = await admin<{ published_at: Date | null }[]>`
    SELECT published_at FROM messages WHERE id = ${messageId}`;
  expect(state[0]!.published_at).toBeNull();
  return messageId;
}

describe("DELETE /messages/{id}", () => {
  const remove = (user: SeededUser, messageId: number) =>
    send("DELETE", `/api/v1/messages/${messageId}`, user);

  const messages = async (user: SeededUser, conversationId: number) => {
    const res = await get(`/api/v1/conversations/${conversationId}/messages?limit=100`, user);
    return res.json<Envelope<Msg[]>>().data;
  };

  it("takes the sender's own message out of everybody's thread", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    await sendMessage(me, conversation.id, "Beklager, forkert traad");
    const mine = (await messages(me, conversation.id)).at(-1)!;
    expect(mine.can.delete).toBe(true);

    expect((await remove(me, mine.id)).statusCode).toBe(204);

    expect((await messages(me, conversation.id)).map((m) => m.id)).not.toContain(mine.id);
    expect((await messages(peer, conversation.id)).map((m) => m.id)).not.toContain(mine.id);
  });

  /**
   * D11 in both directions: `can.delete` says false and the route refuses, on
   * the same row, for the same seat. A conversation has no moderators and
   * platform staff are not participants, so there is no second arm the way
   * `DELETE /posts/{id}` has one.
   */
  it("is the sender's alone — a recipient is refused, and the row stays", async () => {
    const conversation = await startConversation(me, [peer], "Min besked");
    const theirs = (await messages(peer, conversation.id)).at(-1)!;
    expect(theirs.can.delete).toBe(false);

    expect((await remove(peer, theirs.id)).statusCode).toBe(403);
    expect((await messages(peer, conversation.id)).map((m) => m.id)).toContain(theirs.id);
  });

  it("404s a system line, a stranger, a missing id and a replay", async () => {
    const conversation = await startGroupConversation(me, [peer], "Hej");
    await send("POST", `/api/v1/conversations/${conversation.id}/participants`, me, {
      userIds: [third.id],
    });
    const all = await messages(me, conversation.id);
    const system = all.find((m) => m.kind === "system")!;
    expect(system.can.delete).toBe(false);
    expect((await remove(me, system.id)).statusCode).toBe(404);

    const mine = all.find((m) => m.kind === "regular")!;
    expect((await remove(stranger, mine.id)).statusCode).toBe(404);
    expect((await remove(me, MISSING_ID)).statusCode).toBe(404);

    expect((await remove(me, mine.id)).statusCode).toBe(204);
    // A replay must not be the way to ask whether the first one landed.
    expect((await remove(me, mine.id)).statusCode).toBe(404);
  });

  /**
   * THE WHOLE POINT OF THE TICKET (OSO-564). A message a failed transcode is
   * holding back is never delivered and cannot be edited, so before this route
   * the `media_failed` notification pointed its own sender at a dead end.
   *
   * AND THE RECIPIENT GETS 404, NOT 403: an unpublished message is not a row
   * they may read, so §1.5's 403-for-a-refused-write would be telling them
   * that a message they have never been shown exists.
   */
  it("is the way out of a message a failed transcode is holding back", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    const held = await sendHeldBack(me, conversation.id);

    const seen = (await messages(me, conversation.id)).find((m) => m.id === held)!;
    expect(seen.can.delete).toBe(true);
    expect((await remove(peer, held)).statusCode).toBe(404);

    expect((await remove(me, held)).statusCode).toBe(204);
    expect((await messages(me, conversation.id)).map((m) => m.id)).not.toContain(held);
  });

  /**
   * The inbox row repairs itself: its last-message subquery takes `max(seq)`
   * over the LIVE rows, so the previous message is promoted with no second
   * write. `lastMessageAt` deliberately does NOT move — it is the inbox's sort
   * key, and dropping a thread down the list is not what withdrawing one line
   * from it means.
   */
  it("promotes the previous message into the inbox row, and leaves the sort key alone", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    await sendMessage(me, conversation.id, "Anden");
    const inbox = async () => {
      const res = await get("/api/v1/conversations", peer);
      return res.json<Envelope<Conv[]>>().data.find((c) => c.id === conversation.id)!;
    };
    const before = await inbox();
    expect(before.lastMessage!.excerpt).toContain("Anden");

    const second = (await messages(me, conversation.id)).at(-1)!;
    expect((await remove(me, second.id)).statusCode).toBe(204);

    const after = await inbox();
    expect(after.lastMessage!.excerpt).toContain("Foerste");
    expect(after.lastMessageAt).toBe(before.lastMessageAt);
    expect(after.unreadCount).toBe(before.unreadCount - 1);
  });
});

describe("PATCH /messages/{id}", () => {
  const edit = (user: SeededUser, messageId: number, bodyMarkdown: string) =>
    send("PATCH", `/api/v1/messages/${messageId}`, user, { bodyMarkdown });

  const messages = async (user: SeededUser, conversationId: number) => {
    const res = await get(`/api/v1/conversations/${conversationId}/messages?limit=100`, user);
    return res.json<Envelope<Msg[]>>().data;
  };

  /** OSO-2331: on every route that writes a message's words. */
  it("caps a message at 20,000 characters: a first message, a reply and an edit", async () => {
    const long = "a".repeat(20_001);
    const conversation = await startConversation(me, [peer], "Kort");
    const mine = (await messages(me, conversation.id)).at(-1)!;
    for (const res of [
      await send(
        "POST",
        "/api/v1/conversations",
        me,
        { recipientUserIds: [peer.id], bodyMarkdown: long },
        { "idempotency-key": newKey() },
      ),
      await sendMessage(me, conversation.id, long),
      await edit(me, mine.id, long),
    ]) {
      expect(res.statusCode).toBe(422);
      expect(res.json<{ error: { fields: unknown[] } }>().error.fields[0]).toMatchObject({
        path: "bodyMarkdown",
        message: "Beskeden kan højst være 20.000 tegn.",
      });
    }
    expect((await edit(me, mine.id, "a".repeat(20_000))).statusCode).toBe(200);
  });

  it("rewrites the sender's own words for everybody, and stamps editedAt", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    await sendMessage(me, conversation.id, "Vi ses klokken 5");
    const mine = (await messages(me, conversation.id)).at(-1)!;
    expect(mine.can.edit).toBe(true);
    expect(mine.editedAt).toBeNull();

    const res = await edit(me, mine.id, "Vi ses klokken 6");
    expect(res.statusCode, res.body).toBe(200);
    const updated = res.json<Envelope<Msg>>().data;
    expect(updated.bodyHtml).toContain("klokken 6");
    expect(updated.editedAt).not.toBeNull();

    // The recipient reads the new text, not the old one.
    const theirs = (await messages(peer, conversation.id)).find((m) => m.id === mine.id)!;
    expect(theirs.bodyHtml).toContain("klokken 6");
    expect(theirs.bodyHtml).not.toContain("klokken 5");
    expect(theirs.editedAt).not.toBeNull();
  });

  /**
   * AN EDIT DOES NOT MOVE THE MESSAGE. `seq`, `id` and `created_at` are the
   * conversation's ordering and its cursor fingerprint, and `last_message_at`
   * is the inbox's sort key — rewording one line is not a new arrival.
   */
  it("leaves the thread's order and the inbox's sort key alone", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    await sendMessage(me, conversation.id, "Anden");
    await sendMessage(me, conversation.id, "Tredje");
    const before = await messages(me, conversation.id);
    const second = before.find((m) => m.bodyHtml?.includes("Anden"))!;

    const inbox = async () => {
      const res = await get("/api/v1/conversations", peer);
      return res.json<Envelope<Conv[]>>().data.find((c) => c.id === conversation.id)!;
    };
    const inboxBefore = await inbox();

    expect((await edit(me, second.id, "Anden, rettet")).statusCode).toBe(200);

    expect((await messages(me, conversation.id)).map((m) => m.id)).toEqual(
      before.map((m) => m.id),
    );
    const inboxAfter = await inbox();
    expect(inboxAfter.lastMessageAt).toBe(inboxBefore.lastMessageAt);
    expect(inboxAfter.lastMessage!.excerpt).toContain("Tredje");
  });

  /**
   * D11 in both directions, exactly as `DELETE` has it: `can.edit` says false
   * and the route refuses, on the same row, for the same seat. Editing another
   * person's words is not a right anybody has here — there are no moderators
   * in a conversation to give it to.
   */
  it("is the sender's alone — a recipient is refused, and the words stay", async () => {
    const conversation = await startConversation(me, [peer], "Min besked");
    const theirs = (await messages(peer, conversation.id)).at(-1)!;
    expect(theirs.can.edit).toBe(false);

    expect((await edit(peer, theirs.id, "Noget andet")).statusCode).toBe(403);
    const after = (await messages(peer, conversation.id)).find((m) => m.id === theirs.id)!;
    expect(after.bodyHtml).toContain("Min besked");
    expect(after.editedAt).toBeNull();
  });

  it("404s a system line, a stranger, a missing id and a deleted message", async () => {
    const conversation = await startGroupConversation(me, [peer], "Hej");
    await send("POST", `/api/v1/conversations/${conversation.id}/participants`, me, {
      userIds: [third.id],
    });
    const all = await messages(me, conversation.id);
    const system = all.find((m) => m.kind === "system")!;
    expect(system.can.edit).toBe(false);
    expect((await edit(me, system.id, "Nej")).statusCode).toBe(404);

    const mine = all.find((m) => m.kind === "regular")!;
    expect((await edit(stranger, mine.id, "Nej")).statusCode).toBe(404);
    expect((await edit(me, MISSING_ID, "Nej")).statusCode).toBe(404);

    expect((await send("DELETE", `/api/v1/messages/${mine.id}`, me)).statusCode).toBe(204);
    expect((await edit(me, mine.id, "Nej")).statusCode).toBe(404);
  });

  /**
   * OSO-490 §4 / OSO-564 stand: a message a transcode is holding back is in
   * nobody's thread but its author's, and rewriting its text would not release
   * it. `DELETE` is still the whole recovery story, and `can` says exactly
   * that — delete true, edit false.
   */
  it("refuses a message a transcode is still holding back", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    const held = await sendHeldBack(me, conversation.id);

    const seen = (await messages(me, conversation.id)).find((m) => m.id === held)!;
    expect(seen.can.delete).toBe(true);
    expect(seen.can.edit).toBe(false);

    expect((await edit(me, held, "Uden klippet")).statusCode).toBe(409);
    // And the recipient gets 404, not 403: it is not a row they may read.
    expect((await edit(peer, held, "Nej")).statusCode).toBe(404);
  });

  it("refuses to empty a message that carries no file", async () => {
    const conversation = await startConversation(me, [peer], "Foerste");
    await sendMessage(me, conversation.id, "Noget tekst");
    const mine = (await messages(me, conversation.id)).at(-1)!;

    const res = await edit(me, mine.id, "   ");
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("bodyEmpty");
  });
});

describe("PUT / DELETE / GET /messages/{id}/reactions", () => {
  interface Reacted {
    conversationId: number;
    messageId: number;
    systemMessageId: number;
    a: SeededUser;
    b: SeededUser;
  }

  async function reactable(): Promise<Reacted> {
    const a = await createUser({ name: uniq("Reak A") });
    const b = await createUser({ name: uniq("Reak B") });
    const c = await createUser({ name: uniq("Reak C") });
    for (const u of [a, b, c]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startGroupConversation(a, [b], "Reagér på mig");
    const first = await messageIds(a, conversation.id, "?limit=100");
    // Adding `c` writes a SYSTEM line, which is not a reactable message.
    await send("POST", `/api/v1/conversations/${conversation.id}/participants`, a, {
      userIds: [c.id],
    });
    const all = await messageIds(a, conversation.id, "?limit=100");
    const systemMessageId = all.find((id) => !first.includes(id))!;
    return { conversationId: conversation.id, messageId: first[0]!, systemMessageId, a, b };
  }

  const react = (user: SeededUser, messageId: number, emoji: string) =>
    send("PUT", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, user);
  const unreact = (user: SeededUser, messageId: number, emoji: string) =>
    send("DELETE", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, user);

  /**
   * THE INBOX LINE (drizzle/0214): a row a reaction moved up says why —
   * "Mette: ❤️ → Eye of Sauron" — until a message comes after it or the
   * reaction is taken back.
   */
  it("the inbox row carries the newest reaction until a message or an undo replaces it", async () => {
    const t = await reactable();
    const row = async (user: SeededUser) =>
      (await get(`/api/v1/conversations/${t.conversationId}`, user)).json<Envelope<Conv>>().data;

    expect((await row(t.a)).lastReaction).toBeNull();

    expect((await react(t.b, t.messageId, "❤️")).statusCode).toBe(200);
    expect((await row(t.a)).lastReaction).toMatchObject({
      emoji: "❤️",
      author: { id: t.b.id },
      isMine: false,
      messageId: t.messageId,
      excerpt: "Reagér på mig",
    });
    expect((await row(t.b)).lastReaction).toMatchObject({ emoji: "❤️", isMine: true });

    // Taken back: the line is the message again.
    await unreact(t.b, t.messageId, "❤️");
    expect((await row(t.a)).lastReaction).toBeNull();

    // A message after it is the newer thing.
    await react(t.b, t.messageId, "😂");
    expect((await row(t.a)).lastReaction).toMatchObject({ emoji: "😂" });
    expect((await sendMessage(t.a, t.conversationId, "Og en til")).statusCode).toBe(201);
    const after = await row(t.a);
    expect(after.lastReaction).toBeNull();
    expect(after.lastMessage?.excerpt).toBe("Og en til");
  });

  /**
   * THE REGRESSION `setMessageReaction` EXISTS FOR
   * The legacy `toggleReaction` DELETEs the row and reports "removed" when it
   * existed. Under that implementation the SECOND PUT below removes the
   * reaction the caller asked for — a phone retrying a request whose answer it
   * never saw would silently undo it. A PUT is idempotent by definition.
   */
  it("PUT is IDEMPOTENT — replaying it does not remove the reaction", async () => {
    const t = await reactable();

    const first = await react(t.a, t.messageId, "👍");
    expect(first.statusCode).toBe(200);
    const summary = first.json<Envelope<{ messageId: number; reactions: Msg["reactions"] }>>().data;
    expect(summary.messageId).toBe(t.messageId);
    expect(summary.reactions).toEqual([
      { emoji: "👍", count: 1, mine: true, url: null },
    ]);

    const replay = await react(t.a, t.messageId, "👍");
    expect(replay.statusCode).toBe(200);
    expect(
      replay.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions,
      "a replayed PUT must leave the reaction standing",
    ).toEqual([{ emoji: "👍", count: 1, mine: true, url: null }]);
  });

  it("is N per user, not one: several emoji stand at once", async () => {
    const t = await reactable();
    await react(t.a, t.messageId, "👍");
    await react(t.a, t.messageId, "🎉");
    const res = await react(t.b, t.messageId, "👍");

    const reactions = res.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions;
    expect(reactions.find((r) => r.emoji === "👍")).toEqual({
      emoji: "👍",
      count: 2,
      mine: true,
      url: null,
    });
    expect(reactions.find((r) => r.emoji === "🎉")).toEqual({
      emoji: "🎉",
      count: 1,
      mine: false,
      url: null,
    });
    // NOT the post `ReactionSummary`: there is no `mine: string | null`
    // singleton, because "mine" is a property of each pill here.
    expect(res.body).not.toContain('"mine":"');
  });

  it("DELETE removes one, and answers 200 when there was nothing to remove (QR8)", async () => {
    const t = await reactable();
    await react(t.a, t.messageId, "👍");

    const removed = await unreact(t.a, t.messageId, "👍");
    expect(removed.statusCode).toBe(200);
    expect(removed.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions).toEqual([]);

    const again = await unreact(t.a, t.messageId, "👍");
    expect(again.statusCode, "a no-op delete is not a hard error").toBe(200);
    expect(again.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions).toEqual([]);
  });

  /**
   * A ZWJ SEQUENCE AND A SKIN-TONE MODIFIER MUST ROUND-TRIP BYTE-IDENTICALLY
   * through percent-encoding and Fastify's decoding, or the DELETE will not
   * find the row the PUT created. This is the whole risk of putting an emoji
   * in a path segment.
   */
  it("round-trips a ZWJ family and a skin-tone modifier through the path", async () => {
    const t = await reactable();
    for (const emoji of ["👨‍👩‍👧", "👍🏽", "🇩🇰"]) {
      const put = await react(t.a, t.messageId, emoji);
      expect(put.statusCode, emoji).toBe(200);
      const pills = put.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions;
      expect(pills.find((r) => r.emoji === emoji), emoji).toEqual({
        emoji,
        count: 1,
        mine: true,
        url: null,
      });

      const del = await unreact(t.a, t.messageId, emoji);
      expect(del.statusCode, emoji).toBe(200);
      expect(
        del.json<Envelope<{ reactions: Msg["reactions"] }>>().data.reactions.map((r) => r.emoji),
        `${emoji} must be gone, which means the DELETE found the PUT's row`,
      ).not.toContain(emoji);
    }
  });

  it("resolves a custom shortcode server-side and refuses one that is not shared", async () => {
    const t = await reactable();
    const uploadId = await createUpload();
    const shortcode = uniq("emo").replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${sharedG.id}, ${uploadId}, ${shortcode})`;

    const good = await react(t.a, t.messageId, shortcode);
    expect(good.statusCode).toBe(200);
    const pill = good
      .json<Envelope<{ reactions: Msg["reactions"] }>>()
      .data.reactions.find((r) => r.emoji === shortcode);
    expect(pill!.url).not.toBeNull();

    // A shortcode from a group the participants do NOT share is refused, even
    // though it exists — the client's claim is never trusted.
    const otherUpload = await createUpload();
    const otherCode = uniq("hem").replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${strangerG.id}, ${otherUpload}, ${otherCode})`;

    const bad = await react(t.a, t.messageId, otherCode);
    expect(bad.statusCode).toBe(422);
    expect(bad.json<{ error: { message: string } }>().error.message).toBe(
      "Denne emoji er ikke tilgængelig i jeres fælles grupper",
    );
  });

  // OSO-513: the same intersection rule as the message body — see the body
  // test of the same name for the setup.
  it("refuses a shortcode from a group one participant of a group DM is not in", async () => {
    const shortcode = uniq("sec").replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${secretG.id}, ${await createUpload()}, ${shortcode})`;
    const conv = await startConversation(me, [peer, third], "Hej alle");

    const res = await react(me, conv.lastMessage!.id, shortcode);
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Denne emoji er ikke tilgængelig i jeres fælles grupper",
    );
  });

  /**
   * OSO-485: the colon form used to be stored as a literal reaction, because
   * the colons keep it out of `CUSTOM_SHORTCODE_RE`. `DELETE` is deliberately
   * NOT restricted the same way — a row written before this landed still has
   * to be removable by the spelling it was created with.
   */
  it("refuses a `:shortcode:` on PUT without writing anything", async () => {
    const t = await reactable();
    const res = await react(t.a, t.messageId, ":niels:");
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Skriv emoji-navnet uden koloner, fx smil i stedet for :smil:",
    );
    const rows = await admin`
      SELECT emoji FROM message_reactions WHERE message_id = ${t.messageId}`;
    expect(rows).toHaveLength(0);
  });

  it("404s a system line, a deleted message, and every non-participant, identically", async () => {
    const t = await reactable();
    const missing = await react(stranger, MISSING_ID, "👍");
    expect(missing.statusCode).toBe(404);

    // A SYSTEM line is not a thing a person can react to.
    const system = await react(t.a, t.systemMessageId, "👍");
    expect(system.statusCode).toBe(404);
    expect(strip(system.body)).toBe(strip(missing.body));

    for (const who of [stranger, siteAdmin]) {
      const res = await react(who, t.messageId, "👍");
      expect(res.statusCode).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }

    // Someone who LEFT is stopped by `conversationReadable`, which is the
    // predicate `listReactors` and `findMessageForViewer` were moved to.
    await send("POST", `/api/v1/conversations/${t.conversationId}/leave`, t.b);
    const afterLeave = await react(t.b, t.messageId, "👍");
    expect(afterLeave.statusCode).toBe(404);
    expect(strip(afterLeave.body)).toBe(strip(missing.body));

    await admin`UPDATE messages SET deleted_at = now() WHERE id = ${t.messageId}`;
    const deleted = await react(t.a, t.messageId, "👍");
    expect(deleted.statusCode).toBe(404);
  });

  /**
   * OSO-579 — a message a transcode is still holding back (`published_at`
   * NULL, OSO-490 §4) has been sent to nobody, so there is nothing there to
   * react to yet; before this it answered 200 and stored the reaction.
   *
   * THE SENDER IS REFUSED TOO, and everybody gets the SAME 404. The recipient
   * has never been shown the message, so a 403 would tell them a message they
   * cannot read exists — and message ids are one sequence across every
   * conversation on the platform, which makes that an oracle over all of them.
   * `DELETE /messages/{id}` is the only route that separates the two cases,
   * and only for the author (OSO-564).
   */
  it("404s a message a transcode is still holding back, for the sender too", async () => {
    const t = await reactable();
    const held = await sendHeldBack(t.a, t.conversationId);
    const missing = await react(stranger, MISSING_ID, "👍");

    for (const who of [t.a, t.b]) {
      const res = await react(who, held, "👍");
      expect(res.statusCode).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }
    expect((await unreact(t.a, held, "👍")).statusCode).toBe(404);
    expect((await get(`/api/v1/messages/${held}/reactions`, t.a)).statusCode).toBe(404);

    const rows = await admin`
      SELECT emoji FROM message_reactions WHERE message_id = ${held}`;
    expect(rows).toHaveLength(0);
  });

  it("lists reactors in the SAME `Reactor` shape as post reactions, ordered by (createdAt, id)", async () => {
    const t = await reactable();
    await react(t.a, t.messageId, "👍");
    await react(t.b, t.messageId, "🎉");
    await react(t.b, t.messageId, "👍");

    const res = await get(`/api/v1/messages/${t.messageId}/reactions`, t.a);
    expect(res.statusCode).toBe(200);
    const rows = res.json<Envelope<
      { user: { id: number; name: string; avatar: Record<string, string> }; emoji: string; url: string | null; createdAt: string }[]
    >>().data;

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.emoji)).toEqual(["👍", "🎉", "👍"]);
    // O-21: a `UserSummary` with an avatar object — never `{username, name}`
    // and never `post_id` for a message id.
    expect(rows[0]!.user.id).toBe(t.a.id);
    expect(rows[0]!.user.avatar).toHaveProperty("small");
    expect(res.body).not.toContain('"username"');
    expect(res.body).not.toContain("postId");
    // Stable between polls: the same order, every time.
    const again = await get(`/api/v1/messages/${t.messageId}/reactions`, t.a);
    expect(strip(again.body)).toBe(strip(res.body));
  });

  /**
   * RULING D-B. This list first shipped as `data: Reactor[]`, matching
   * `GET /posts/{id}/reactions`. D4 is "one cursor scheme on every collection,
   * no exceptions" and names twelve-row lists specifically: paging is the one
   * thing that cannot be retrofitted once clients read the bare array. Both
   * routes become pages; this asserts the DM half walks properly rather than
   * merely carrying a `page` block.
   */
  it("is a CURSOR PAGE, and the cursor walks the reactors exactly once (D4/D-B)", async () => {
    const t = await reactable();
    await react(t.a, t.messageId, "👍");
    await react(t.b, t.messageId, "🎉");
    await react(t.b, t.messageId, "👍");

    type Reactor = { user: { id: number }; emoji: string; createdAt: string };
    const whole = await get(`/api/v1/messages/${t.messageId}/reactions`, t.a);
    const all = whole.json<Envelope<Reactor[]>>();
    expect(all.page).toBeDefined();
    expect(all.page!.hasMore).toBe(false);
    expect(all.page!.nextCursor).toBeNull();

    const first = await get(`/api/v1/messages/${t.messageId}/reactions?limit=2`, t.a);
    const firstPage = first.json<Envelope<Reactor[]>>();
    expect(firstPage.data).toHaveLength(2);
    expect(firstPage.page!.hasMore).toBe(true);
    expect(firstPage.page!.nextCursor).not.toBeNull();

    const second = await get(
      `/api/v1/messages/${t.messageId}/reactions?limit=2&cursor=${encodeURIComponent(
        firstPage.page!.nextCursor!,
      )}`,
      t.a,
    );
    const secondPage = second.json<Envelope<Reactor[]>>();
    expect(secondPage.data).toHaveLength(1);
    expect(secondPage.page!.hasMore).toBe(false);

    // Every reactor exactly once, in the same order the unpaged read gives.
    const walked = [...firstPage.data, ...secondPage.data];
    expect(walked.map((r) => `${r.user.id}:${r.emoji}`)).toEqual(
      all.data.map((r) => `${r.user.id}:${r.emoji}`),
    );
  });

  it("404s the reactor list for a non-participant and for someone who LEFT", async () => {
    const t = await reactable();
    await react(t.a, t.messageId, "👍");
    const missing = await get(`/api/v1/messages/${MISSING_ID}/reactions`, stranger);
    expect(missing.statusCode).toBe(404);

    for (const who of [stranger, siteAdmin]) {
      const res = await get(`/api/v1/messages/${t.messageId}/reactions`, who);
      expect(res.statusCode).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }

    /**
     * `listReactors` used the PERMISSIVE `conversationVisible`, which admits a
     * participant who has left (quirk D11). It was survivable only because the
     * one caller checked the seat first; the v1 route resolves the
     * conversation FROM the message and has no such check to rely on.
     */
    expect(
      (await send("POST", `/api/v1/conversations/${t.conversationId}/leave`, t.b))
        .statusCode,
    ).toBe(200);
    const afterLeave = await get(`/api/v1/messages/${t.messageId}/reactions`, t.b);
    expect(afterLeave.statusCode).toBe(404);
    expect(strip(afterLeave.body)).toBe(strip(missing.body));
  });

  it("clamps ?limit= to the shared bounds rather than accepting anything", async () => {
    const t = await reactable();
    const tooBig = await get(
      `/api/v1/conversations/${t.conversationId}/messages?limit=500`,
      t.a,
    );
    expect(tooBig.statusCode).toBe(400);
    const zero = await get(
      `/api/v1/conversations/${t.conversationId}/messages?limit=0`,
      t.a,
    );
    expect(zero.statusCode).toBe(400);
  });
});

// the read marker — §2.10 #90

describe("POST /conversations/{id}/read", () => {
  it("moves the marker forward and answers the new unread count", async () => {
    const a = await createUser({ name: uniq("Laes A") });
    const b = await createUser({ name: uniq("Laes B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "m0");
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, b);
    for (const text of ["m1", "m2", "m3"]) {
      await sendMessage(a, conversation.id, text);
    }
    const ids = await messageIds(b, conversation.id, "?limit=100");
    expect(ids).toHaveLength(4);

    const before = await get(`/api/v1/conversations/${conversation.id}`, b);
    expect(before.json<Envelope<Conv>>().data.unreadCount).toBe(4);

    const partial = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      b,
      { throughMessageId: ids[1] },
    );
    expect(partial.statusCode).toBe(200);
    expect(partial.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(2);

    /**
     * THE MARKER ONLY EVER MOVES FORWARD. A late call from a screen the user
     * scrolled up in must not un-read what they have since read.
     */
    const backwards = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      b,
      { throughMessageId: ids[0] },
    );
    expect(backwards.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(2);

    // No id at all means "everything".
    const all = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      b,
      {},
    );
    expect(all.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(0);
  });

  /**
   * OSO-1442: the iPhone's icon follows the read, but a thread on screen
   * re-marks read on every view, and a read that moves nothing is no push.
   */
  it("asks for the iPhone badge push only when the seat moved", async () => {
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const conversation = await startConversation(me, [peer], "Hej");
      await send("POST", `/api/v1/conversations/${conversation.id}/read`, peer, {});
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: peer.id }]);
      expect(queue.jobs.find((j) => j.queue === QUEUES.badgeSync)!.options).toMatchObject({ singletonKey: `badge-${peer.id}`, debounceSeconds: 5 });

      await send("POST", `/api/v1/conversations/${conversation.id}/read`, peer, {});
      expect(queue.for(QUEUES.badgeSync)).toHaveLength(1);

      // A declined request leaves the badge as well.
      const declined = await send("POST", `/api/v1/conversations/${conversation.id}/decline`, peer);
      expect(declined.statusCode).toBe(200);
      expect(queue.for(QUEUES.badgeSync)).toHaveLength(2);
    } finally {
      setJobQueue(before);
    }
  });

  it("NEVER points past a message that exists", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    // PAST every message: the top of the fifteen-digit id range (OSO-883) —
    // MISSING_ID sits below every public id now, not above them.
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      peer,
      { throughMessageId: 999_999_999_999_999 },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(0);

    const view = await get(`/api/v1/conversations/${conversation.id}`, peer);
    const marker = view.json<Envelope<Conv>>().data.lastReadMessageId;
    const ids = await messageIds(peer, conversation.id, "?limit=100");
    expect(marker).toBe(ids[ids.length - 1]);
  });

  /**
   * OSO-444 — "Jeg får e-mail notifikation om en DM jeg allerede har læst i
   * Appen."
   *
   * `runEmailJob` already drops a pending email whose notification is `read`
   * when the bundling window closes; nothing ever marked a `directMessage`
   * (1016) row read, because DMs are not in the bell and this route only moved
   * the marker on `conversation_participants`. An hour later the mail went out
   * about a conversation the recipient had been sitting in.
   *
   * Asserted through the ROUTE and against the rows, including the two things
   * the update must NOT do: touch another conversation, or touch anybody
   * else's notifications.
   */
  it("marks the conversation's DM notifications read (OSO-444)", async () => {
    const a = await createUser({ name: uniq("Notif A") });
    const b = await createUser({ name: uniq("Notif B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "m0");
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, b);
    for (const text of ["m1", "m2", "m3"]) {
      await sendMessage(a, conversation.id, text);
    }

    // A SECOND conversation, so the update has something it must not touch.
    const other = await startConversation(a, [b], "andet emne");

    const unreadIn = async (conversationId: number): Promise<number> => {
      const rows = await admin<{ count: string }[]>`
        SELECT count(*) FROM notifications
         WHERE user_id = ${b.id}
           AND notification_type = 1016
           AND read = false
           AND data->>'conversation_id' = ${String(conversationId)}`;
      return Number(rows[0]!.count);
    };

    expect(await unreadIn(conversation.id)).toBe(4);
    expect(await unreadIn(other.id)).toBe(1);

    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      b,
      {},
    );
    expect(res.statusCode).toBe(200);

    expect(await unreadIn(conversation.id)).toBe(0);
    // The other conversation still owes its email.
    expect(await unreadIn(other.id)).toBe(1);

    // And the SENDER has no notifications of their own to lose — nobody is
    // told about their own message.
    const senderRows = await admin<{ count: string }[]>`
      SELECT count(*) FROM notifications WHERE user_id = ${a.id}`;
    expect(Number(senderRows[0]!.count)).toBe(0);
  });

  /**
   * OSO-444, THE OTHER WAY OF DEALING WITH A MESSAGE. Declining a request from
   * the inbox never opens the thread, so `markReadThrough` never runs — and an
   * hour later the mail went out about a conversation that is no longer in the
   * recipient's inbox at all. Blocking the sender takes the same path.
   *
   * ACCEPTING is deliberately NOT enough on its own: it opens the thread, and
   * the thread marks itself read a moment later.
   */
  it("marks them read when the request is DECLINED, not only when it is read", async () => {
    const a = await createUser({ name: uniq("Afvist A") });
    const b = await createUser({ name: uniq("Afvist B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "Hej, må jeg?");

    const unread = async (): Promise<number> => {
      const rows = await admin<{ count: string }[]>`
        SELECT count(*) FROM notifications
         WHERE user_id = ${b.id} AND notification_type = 1016 AND read = false
           AND data->>'conversation_id' = ${String(conversation.id)}`;
      return Number(rows[0]!.count);
    };
    expect(await unread()).toBe(1);

    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/decline`,
      b,
      {},
    );
    expect(res.statusCode).toBe(200);
    expect(await unread()).toBe(0);
  });

  it("404s a non-participant", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const missing = await send("POST", `/api/v1/conversations/${MISSING_ID}/read`, stranger, {});
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/read`,
      siteAdmin,
      {},
    );
    expect(res.statusCode).toBe(404);
    expect(strip(res.body)).toBe(strip(missing.body));
  });
});

// the marker, backwards — OSO-520

describe("POST /conversations/{id}/unread", () => {
  /** A two-seat thread where `b` has read everything `a` wrote. */
  async function readThread(prefix: string, texts: string[]) {
    const a = await createUser({ name: uniq(`${prefix} A`) });
    const b = await createUser({ name: uniq(`${prefix} B`) });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], texts[0]!);
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, b);
    for (const text of texts.slice(1)) await sendMessage(a, conversation.id, text);
    await send("POST", `/api/v1/conversations/${conversation.id}/read`, b, {});
    return { a, b, conversation };
  }

  const unreadOf = async (id: number, user: SeededUser): Promise<number> =>
    (await get(`/api/v1/conversations/${id}`, user)).json<Envelope<Conv>>().data
      .unreadCount;

  /**
   * THE ANSWER IS 1, NOT 4. The marker goes back to just before the newest
   * message somebody else wrote, which is what a mail client does — restoring
   * "however many were unread before you read it" would mean having stored
   * that number, and nobody asked to be shown four again.
   */
  it("puts the thread back to unread, and the count is one", async () => {
    const { b, conversation } = await readThread("Ulaest", ["m0", "m1", "m2", "m3"]);
    expect(await unreadOf(conversation.id, b)).toBe(0);

    const res = await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(1);
    expect(await unreadOf(conversation.id, b)).toBe(1);
  });

  /** Idempotent (D10b): asserting a state it is already in is a 200. */
  it("is idempotent, and reading it again clears it", async () => {
    const { b, conversation } = await readThread("Igen", ["m0", "m1"]);

    await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b);
    const twice = await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b);
    expect(twice.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(1);

    const read = await send("POST", `/api/v1/conversations/${conversation.id}/read`, b, {});
    expect(read.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(0);
  });

  /**
   * IT MUST NOT UN-READ THE NOTIFICATIONS. `markReadThrough` marks the 1016
   * rows read as part of reading the thread, because `runEmailJob` drops a
   * pending e-mail whose notification is read by the time the window closes
   * (OSO-444). Flipping them back here would mail the recipient about a
   * conversation they have in fact read — they are asking to be reminded in
   * the inbox, not to be told they never saw it.
   */
  it("leaves the DM notifications READ, so OSO-444 does not come back", async () => {
    const { b, conversation } = await readThread("Mail", ["m0", "m1", "m2"]);

    const unreadNotifications = async (): Promise<number> => {
      const rows = await admin<{ count: string }[]>`
        SELECT count(*) FROM notifications
         WHERE user_id = ${b.id} AND notification_type = 1016 AND read = false
           AND data->>'conversation_id' = ${String(conversation.id)}`;
      return Number(rows[0]!.count);
    };
    expect(await unreadNotifications()).toBe(0);

    await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b);
    expect(await unreadNotifications()).toBe(0);
  });

  /**
   * A thread the viewer alone has written in has no message to mark unread —
   * the viewer's own messages never counted as unread for them. It answers 0
   * rather than refusing, and raises the seat's activity signal instead, so
   * the row still reads unread until the thread is read again.
   */
  it("answers 0 on a thread nobody else has written in, and flags it unread instead", async () => {
    const conversation = await startConversation(me, [peer], "Kun mig");
    const res = await send("POST", `/api/v1/conversations/${conversation.id}/unread`, me);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(0);
    const flagged = (await get(`/api/v1/conversations/${conversation.id}`, me)).json<Envelope<Conv>>().data;
    expect(flagged.hasUnseenActivity).toBe(true);

    await send("POST", `/api/v1/conversations/${conversation.id}/read`, me, {});
    const read = (await get(`/api/v1/conversations/${conversation.id}`, me)).json<Envelope<Conv>>().data;
    expect(read.hasUnseenActivity).toBe(false);
  });

  /**
   * "UNREAD FROM HERE" — OSO-1135. The named message and everything after it
   * are unread again; asking twice is the same state, and `{}` is still the
   * conversation-level answer.
   */
  it("marks unread from a named message on", async () => {
    const { b, conversation } = await readThread("Herfra", ["m0", "m1", "m2", "m3"]);
    const ids = await messageIds(b, conversation.id, "?limit=100");
    const url = `/api/v1/conversations/${conversation.id}/unread`;

    const res = await send("POST", url, b, { fromMessageId: ids[1] });
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(3);
    const twice = await send("POST", url, b, { fromMessageId: ids[1] });
    expect(twice.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(3);
    expect(await unreadOf(conversation.id, b)).toBe(3);

    const plain = await send("POST", url, b, {});
    expect(plain.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(1);
  });

  /**
   * An imported message with no mapped author (OSO-1016) has `author_id`
   * NULL. `unreadRows` counts it (`IS DISTINCT FROM`), so it is a message
   * you can mark unread from; a bare `<>` refused it with 422.
   */
  it("marks unread from an authorless (imported) message", async () => {
    const { b, conversation } = await readThread("Importeret", ["m0", "m1", "m2"]);
    const ids = await messageIds(b, conversation.id, "?limit=100");
    await admin`UPDATE messages SET author_id = NULL WHERE id = ${ids[1]!}`;

    const res = await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b, { fromMessageId: ids[1] });
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<{ unreadCount: number }>>().data.unreadCount).toBe(2);
  });

  /**
   * Only a message somebody else wrote, in THIS conversation: the viewer's own
   * messages are never unread for them, and a foreign id must not move this
   * marker. Refused, and nothing moves.
   */
  it("refuses the viewer's own message and another conversation's, and moves nothing", async () => {
    const { a, b, conversation } = await readThread("Afvist", ["m0", "m1"]);
    await sendMessage(b, conversation.id, "mit eget");
    await send("POST", `/api/v1/conversations/${conversation.id}/read`, b, {});
    const ids = await messageIds(b, conversation.id, "?limit=100");
    const mine = ids[ids.length - 1]!;
    const elsewhere = await startConversation(a, [peer], "et andet sted");
    const [foreign] = await messageIds(a, elsewhere.id);

    for (const fromMessageId of [mine, foreign!, MISSING_ID]) {
      const res = await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b, { fromMessageId });
      expect(res.statusCode).toBe(422);
    }
    expect(await unreadOf(conversation.id, b)).toBe(0);
  });

  /** One seat's marker, and nobody else's — `a` still has this thread read. */
  it("moves only the caller's own marker", async () => {
    const { a, b, conversation } = await readThread("Egen", ["m0", "m1"]);
    await send("POST", `/api/v1/conversations/${conversation.id}/read`, a, {});

    await send("POST", `/api/v1/conversations/${conversation.id}/unread`, b);

    expect(await unreadOf(conversation.id, b)).toBe(1);
    expect(await unreadOf(conversation.id, a)).toBe(0);
  });

  it("404s a non-participant", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const missing = await send("POST", `/api/v1/conversations/${MISSING_ID}/unread`, stranger);
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/unread`,
      siteAdmin,
    );
    expect(res.statusCode).toBe(404);
    expect(strip(res.body)).toBe(strip(missing.body));
  });
});

// my own seat — §2.10 #91

describe("PATCH /conversations/{id}/participation", () => {
  it("mutes, and a muted conversation still shows its TRUE unread count", async () => {
    const a = await createUser({ name: uniq("Mute A") });
    const b = await createUser({ name: uniq("Mute B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "m0");
    await sendMessage(a, conversation.id, "m1");

    const res = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}/participation`,
      b,
      { muted: true },
    );
    expect(res.statusCode).toBe(200);
    const seat = res.json<Envelope<{
      conversationId: number;
      muted: boolean;
      state: string;
      isRequest: boolean;
      unreadCount: number;
      lastReadMessageId: number | null;
      can: Record<string, boolean>;
    }>>().data;
    expect(seat.conversationId).toBe(conversation.id);
    expect(seat.muted).toBe(true);
    expect(seat.can.mute).toBe(true);

    /**
     * The two numbers answer different questions and must not be unified:
     * muting subtracts a conversation from the HEADER BADGE and from nothing
     * else. `unreadSummary` — which `GET /me` uses — excludes it; the inbox
     * row does not.
     */
    expect(seat.unreadCount).toBe(2);
    const inbox = await get("/api/v1/conversations", b);
    const row = inbox.json<Envelope<Conv[]>>().data.find((c) => c.id === conversation.id);
    expect(row!.muted).toBe(true);
    expect(row!.unreadCount).toBe(2);

    const unmuted = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}/participation`,
      b,
      { muted: false },
    );
    expect(unmuted.json<Envelope<{ muted: boolean }>>().data.muted).toBe(false);
  });

  it("mutes for a while, and a mute past its end counts as unmuted everywhere (OSO-1640)", async () => {
    const a = await createUser({ name: uniq("Timed A") });
    const b = await createUser({ name: uniq("Timed B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "t0");
    const url = `/api/v1/conversations/${conversation.id}/participation`;
    type Seat = { muted: boolean; mutedUntil: string | null };
    const until = new Date(Date.now() + 8 * 3_600_000).toISOString();

    const muted = await send("PATCH", url, b, { muted: true, mutedUntil: until });
    expect(muted.statusCode).toBe(200);
    expect(muted.json<Envelope<Seat>>().data).toMatchObject({ muted: true, mutedUntil: until });

    const pushesTo = async () =>
      Number(
        (
          await admin<{ count: string }[]>`
            SELECT count(*) FROM notifications
             WHERE user_id = ${b.id} AND notification_type = 1016
               AND data->>'conversation_id' = ${String(conversation.id)}`
        )[0]!.count,
      );
    const badge = async () =>
      (await get("/api/v1/me", b)).json<Envelope<{ badges: { unreadConversationCount: number } }>>().data.badges
        .unreadConversationCount;
    const inboxRow = async () =>
      (await get("/api/v1/conversations", b)).json<Envelope<(Conv & Seat)[]>>().data.find((c) => c.id === conversation.id)!;

    // In force: no notification, out of the badge, and the row says until when.
    const before = await pushesTo();
    const badgeBefore = await badge();
    await sendMessage(a, conversation.id, "t1");
    expect(await pushesTo()).toBe(before);
    expect(await badge()).toBe(badgeBefore);
    expect(await inboxRow()).toMatchObject({ muted: true, mutedUntil: until });

    // Past its end, nothing was written and nothing needs to be.
    await admin`UPDATE conversation_participants SET muted_until = now() - interval '1 minute'
                 WHERE conversation_id = ${conversation.id} AND user_id = ${b.id}`;
    expect(await inboxRow()).toMatchObject({ muted: false, mutedUntil: null });
    expect(await badge()).toBe(badgeBefore + 1);
    await sendMessage(a, conversation.id, "t2");
    expect(await pushesTo()).toBe(before + 1);

    // `muted: true` alone is until turned back on, whatever end there was.
    await send("PATCH", url, b, { muted: true, mutedUntil: until });
    const indefinite = await send("PATCH", url, b, { muted: true });
    expect(indefinite.json<Envelope<Seat>>().data).toMatchObject({ muted: true, mutedUntil: null });
    const [row] = await admin<{ muted_until: Date | null }[]>`
      SELECT muted_until FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${b.id}`;
    expect(row!.muted_until).toBeNull();
  });

  it("refuses an end in the past, too far ahead, or without `muted: true` (OSO-1640)", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const url = `/api/v1/conversations/${conversation.id}/participation`;
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    expect((await send("PATCH", url, me, { muted: true, mutedUntil: at(-1) })).statusCode).toBe(422);
    expect((await send("PATCH", url, me, { muted: true, mutedUntil: at(24 * 8) })).statusCode).toBe(422);
    const unmuting = await send("PATCH", url, me, { muted: false, mutedUntil: at(1) });
    expect(unmuting.statusCode).toBeGreaterThanOrEqual(400);
    expect(unmuting.statusCode).toBeLessThan(500);
    expect((await send("PATCH", url, me, { muted: true, mutedUntil: at(24) })).statusCode).toBe(200);
  });

  it("takes a REAL boolean — the legacy string coercion is gone", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const res = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}/participation`,
      me,
      { muted: "true" },
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
  });

  it("404s a non-participant", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const missing = await send(
      "PATCH",
      `/api/v1/conversations/${MISSING_ID}/participation`,
      stranger,
      { muted: true },
    );
    const res = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}/participation`,
      siteAdmin,
      { muted: true },
    );
    expect(res.statusCode).toBe(404);
    expect(strip(res.body)).toBe(strip(missing.body));
  });
});

// adding people — §2.10 #92

describe("PATCH /conversations/{id} — naming a group conversation", () => {
  /** A three-seat thread, which is the smallest thing that may be named. */
  async function group(): Promise<Conv> {
    const conversation = await startGroupConversation(me, [peer], "Hej alle");
    const grown = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      me,
      { userIds: [third.id] },
    );
    expect(grown.statusCode).toBe(200);
    return grown.json<Envelope<Conv>>().data;
  }

  it("names it, answers the conversation, and every participant reads the name", async () => {
    const conversation = await group();
    expect(conversation.name).toBeNull();

    const named = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Fredagsholdet",
    });
    expect(named.statusCode).toBe(200);
    expect(named.json<Envelope<Conv>>().data.name).toBe("Fredagsholdet");

    // Not the writer's private label: it is on the row, for everybody in it.
    for (const viewer of [me, peer, third]) {
      const seen = await get(`/api/v1/conversations/${conversation.id}`, viewer);
      expect(seen.json<Envelope<Conv>>().data.name).toBe("Fredagsholdet");
    }
    const inbox = await get("/api/v1/conversations", third);
    expect(
      inbox.json<Envelope<Conv[]>>().data.find((c) => c.id === conversation.id)!.name,
    ).toBe("Fredagsholdet");
  });

  it("lets ANY live seat rename it, not only the creator", async () => {
    const conversation = await group();
    // `peer` did not start this conversation, and a name reaches nobody who
    // is not already in the room.
    const renamed = await send("PATCH", `/api/v1/conversations/${conversation.id}`, peer, {
      name: "Omdoebt af en deltager",
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json<Envelope<Conv>>().data.name).toBe("Omdoebt af en deltager");
  });

  it("clears the name with null, and stores a blank one as null", async () => {
    const conversation = await group();
    await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Noget",
    });

    const cleared = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: null,
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json<Envelope<Conv>>().data.name).toBeNull();

    // "unnamed" HAS EXACTLY ONE REPRESENTATION. A whitespace-only name is not
    // an empty string on the row — the client's `name ?? participants`
    // fallback would render an empty header for one.
    const blank = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "   ",
    });
    expect(blank.statusCode).toBe(200);
    expect(blank.json<Envelope<Conv>>().data.name).toBeNull();
  });

  /**
   * A NAME OUTLIVES THE GROUP THAT MADE IT — the leave-flow trap.
   *
   * `participantCount` counts LIVE seats, so a named three-seat thread is a
   * two-seat thread the moment somebody leaves. On the count alone the two who
   * stayed kept rendering "Fredagsholdet" (the client renders `name`
   * unconditionally, and rightly), while `can.rename` went false and the route
   * answered 422 to a clear — a name nobody could change and nobody could
   * remove, reachable through the ordinary leave flow with no exit. The rule
   * is therefore: A CONVERSATION IS RENAMEABLE AS LONG AS IT HAS A NAME.
   *
   * OSO-1713 (D15) closed the trap at its root: "group" is a STORED fact, set
   * the moment a conversation first holds more than two seats and never
   * unset, so a group that shrinks stays a group, named or not, and stays
   * renameable after its name is cleared.
   */
  it("keeps a SHRUNK named thread a renameable group, before and after its name is cleared", async () => {
    const conversation = await group();
    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
        name: "Fredagsholdet",
      })).statusCode,
    ).toBe(200);

    // One of the three leaves. Two live seats remain, and it is a group still.
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, third))
        .statusCode,
    ).toBe(200);

    for (const viewer of [me, peer]) {
      const seen = await get(`/api/v1/conversations/${conversation.id}`, viewer).then(
        (r) => r.json<Envelope<Conv>>().data,
      );
      expect(seen.participantCount).toBe(2);
      expect(seen.isGroup).toBe(true);
      expect(seen.name).toBe("Fredagsholdet");
      // D11: the header shows a name, so the menu item that changes it is drawn.
      expect(seen.can.rename).toBe(true);
    }

    // true => the route succeeds, for a new name…
    const renamed = await send("PATCH", `/api/v1/conversations/${conversation.id}`, peer, {
      name: "Os to nu",
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json<Envelope<Conv>>().data.name).toBe("Os to nu");

    // …and for the clear, which is the exit: the participant names come back.
    const cleared = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: null,
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json<Envelope<Conv>>().data.name).toBeNull();

    // It holds no name and two seats, and it is a group all the same (D15):
    // it never turns into a 1:1, so it can be named again.
    const after = await get(`/api/v1/conversations/${conversation.id}`, me);
    expect(after.json<Envelope<Conv>>().data).toMatchObject({ isGroup: true, can: { rename: true } });

    const again = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Igen",
    });
    expect(again.statusCode).toBe(200);
  });

  it("refuses a thread born with two seats, and not a group that shrank to two", async () => {
    // Born that way: a 1:1, where the label IS the other person.
    const pair = await startConversation(me, [peer], "Kun os to");
    const seen = await get(`/api/v1/conversations/${pair.id}`, me).then(
      (r) => r.json<Envelope<Conv>>().data,
    );
    expect(seen.name).toBeNull();
    expect(seen.can.rename).toBe(false);
    const refused = await send("PATCH", `/api/v1/conversations/${pair.id}`, me, {
      name: "Ikke tilladt",
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json<{ error: { message: string } }>().error.message).toBe(
      "Kun samtaler med flere deltagere kan få et navn",
    );

    // Shrunk to two without ever being named: a group still (OSO-1713, D15).
    const shrunk = await group();
    expect(
      (await send("POST", `/api/v1/conversations/${shrunk.id}/leave`, third)).statusCode,
    ).toBe(200);
    const small = await get(`/api/v1/conversations/${shrunk.id}`, me).then(
      (r) => r.json<Envelope<Conv>>().data,
    );
    expect(small).toMatchObject({ name: null, isGroup: true, participantCount: 2 });
    expect(small.can.rename).toBe(true);
    expect(
      (await send("PATCH", `/api/v1/conversations/${shrunk.id}`, me, { name: "Nu to" })).statusCode,
    ).toBe(200);
  });

  it("trims what it stores", async () => {
    const conversation = await group();
    const named = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "  Med mellemrum  ",
    });
    expect(named.json<Envelope<Conv>>().data.name).toBe("Med mellemrum");
  });

  it("refuses a 1:1 in the words the menu renders, and says so in `can` first", async () => {
    const conversation = await startConversation(me, [peer], "Kun os to");
    expect(conversation.can.rename).toBe(false);

    const refused = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Os to",
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json<{ error: { message: string } }>().error.message).toBe(
      "Kun samtaler med flere deltagere kan få et navn",
    );

    const unchanged = await get(`/api/v1/conversations/${conversation.id}`, me);
    expect(unchanged.json<Envelope<Conv>>().data.name).toBeNull();
  });

  /**
   * THE DATABASE SAYS IT TOO, and it has to say the same thing the route says.
   * One-argument `btrim` trims SPACES ONLY, so E'\t' and E'\n' used to satisfy
   * `btrim(name) <> ''` and land on the header as a blank label — the exact
   * hole `conversations_name_shape` exists to close. The route trims these
   * before they ever get here; this asserts the backstop for a writer that
   * skipped it.
   */
  it("has a CHECK constraint that takes only a sealed name — blank and plaintext alike are refused", async () => {
    const conversation = await group();
    for (const plain of [" ", "\t", "\n", "\r", "\f", "\v", " \t\n ", "Rigtigt navn"]) {
      await expect(
        admin`UPDATE conversations SET name = ${plain} WHERE id = ${conversation.id}`,
      ).rejects.toThrow(/conversations_name_shape/);
    }
    // …and a name through the route still goes in, sealed (drizzle/0096).
    const named = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, { name: "Rigtigt navn" });
    expect(named.statusCode).toBe(200);
  });

  it("refuses a name over 80 characters, and an unknown body key (§1.4)", async () => {
    const conversation = await group();
    const tooLong = await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "n".repeat(81),
    });
    expect(tooLong.statusCode).toBeGreaterThanOrEqual(400);
    expect(tooLong.statusCode).toBeLessThan(500);

    const unknownKey = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}`,
      me,
      { name: "Fint", titel: "Ikke et felt" },
    );
    expect(unknownKey.statusCode).toBeGreaterThanOrEqual(400);
    expect(unknownKey.statusCode).toBeLessThan(500);
  });

  it("404s every non-participant — including a site admin — never 403", async () => {
    const conversation = await group();
    for (const outsider of [stranger, siteAdmin]) {
      const res = await send(
        "PATCH",
        `/api/v1/conversations/${conversation.id}`,
        outsider,
        { name: "Ikke min samtale" },
      );
      expect(res.statusCode).toBe(404);
    }
    const ghost = await send("PATCH", `/api/v1/conversations/${MISSING_ID}`, me, {
      name: "Findes ikke",
    });
    expect(ghost.statusCode).toBe(404);
  });

  it("404s a participant who has LEFT, so a name cannot be set from outside the room", async () => {
    const conversation = await group();
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, third))
        .statusCode,
    ).toBe(200);

    const res = await send("PATCH", `/api/v1/conversations/${conversation.id}`, third, {
      name: "Forladt",
    });
    expect(res.statusCode).toBe(404);
  });
});

// the DM inbox signal — OSO-549 / OSO-550, §2.10

/**
 * "SOMETHING HAPPENED HERE THAT WAS NOT A MESSAGE"
 * Two tickets, one mechanism, and this block is where the mechanism is pinned:
 *
 *   OSO-549  a rename now leaves a line in the history AND tells the room
 *   OSO-550  a reaction on a message you sent now reaches you at all
 *
 * The three properties that must hold whatever else changes:
 *
 *  1. `unreadCount` STILL MEANS UNREAD MESSAGES. Neither event may move it —
 *     `unreadRows` counts `kind = 'regular'` rows precisely so that "Niels
 *     forlod samtalen" cannot read as an unread message, and the signal is a
 *     separate field beside it rather than an addition to it.
 *  2. NOBODY IS SIGNALLED ABOUT THEIR OWN ACT. Enforced centrally in
 *     `signalConversationActivity`, the way `notify()` enforces it.
 *  3. IT CLEARS THROUGH THE READ MARKER THAT WAS ALREADY THERE — `POST
 *     …/read`, even when the marker itself has nowhere to move.
 */
describe("the DM inbox signal — a rename and a reaction (OSO-549/550)", () => {
  async function group(): Promise<Conv> {
    const conversation = await startGroupConversation(me, [peer], "Hej alle");
    const grown = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      me,
      { userIds: [third.id] },
    );
    expect(grown.statusCode).toBe(200);
    return grown.json<Envelope<Conv>>().data;
  }

  const row = async (viewer: SeededUser, id: number): Promise<Conv> => {
    const res = await get(`/api/v1/conversations/${id}`, viewer);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope<Conv>>().data;
  };

  const thread = async (viewer: SeededUser, id: number): Promise<Msg[]> => {
    const res = await get(`/api/v1/conversations/${id}/messages?limit=100`, viewer);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope<Msg[]>>().data;
  };

  const read = (viewer: SeededUser, id: number) =>
    send("POST", `/api/v1/conversations/${id}/read`, viewer, {});

  const reactTo = (user: SeededUser, messageId: number, emoji: string) =>
    send("PUT", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, user);

  /** Everybody starts level, so a raised flag later is this test's doing. */
  async function settle(id: number, viewers: SeededUser[]): Promise<void> {
    for (const viewer of viewers) expect((await read(viewer, id)).statusCode).toBe(200);
  }

  /**
   * A PAIR NOBODY ELSE IN THIS FILE HAS WRITTEN TO. `GET /me` reports the
   * badge across EVERY conversation the viewer sits in, so the two badge tests
   * below cannot use the shared `me` — the rest of the suite has left it with
   * unread messages, which is exactly what those tests assert the absence of.
   */
  async function freshPair(): Promise<{ author: SeededUser; other: SeededUser; conversation: Conv }> {
    const author = await createUser({ name: uniq("Signal A") });
    const other = await createUser({ name: uniq("Signal B") });
    for (const u of [author, other]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(author, [other], "Reagér på mig");
    return { author, other, conversation };
  }

  it("writes the rename into the history, carrying the NEW NAME on the line", async () => {
    const conversation = await group();

    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
        name: "Thetas første gruppesamtale",
      })).statusCode,
    ).toBe(200);

    const line = (await thread(peer, conversation.id)).at(-1)!;
    expect(line.kind).toBe("system");
    expect(line.actionCode).toBe("renamed_conversation");
    // Q20: a system line's author is the SUBJECT — here, the renamer.
    expect(line.author?.id).toBe(me.id);
    expect(line.bodyHtml).toBeNull();
    /**
     * THE NAME IS FROZEN ON THE ROW, which is the whole reason `action_text`
     * exists: renaming again must not rewrite what the first line says
     * happened. Read off `conversations.name` at render time, both lines below
     * would claim "Andet navn".
     */
    expect(line.actionText).toBe("Thetas første gruppesamtale");

    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
        name: "Andet navn",
      })).statusCode,
    ).toBe(200);

    const after = await thread(peer, conversation.id);
    expect(after.at(-2)!.actionText).toBe("Thetas første gruppesamtale");
    expect(after.at(-1)!.actionText).toBe("Andet navn");
  });

  it("records a CLEARED name as the same code with no text — it is a rename too", async () => {
    const conversation = await group();
    await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Kortvarigt",
    });
    await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, { name: null });

    const line = (await thread(peer, conversation.id)).at(-1)!;
    expect(line.actionCode).toBe("renamed_conversation");
    // ONE code for both directions; the payload says which, and `null` is the
    // clear rather than a missing value.
    expect(line.actionText).toBeNull();
  });

  it("raises the signal on the OTHER seats and never on the renamer's own", async () => {
    const conversation = await group();
    await settle(conversation.id, [me, peer, third]);

    await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Fredagsholdet",
    });

    for (const viewer of [peer, third]) {
      const seen = await row(viewer, conversation.id);
      expect(seen.hasUnseenActivity, "a rename is news to everybody else").toBe(true);
      /**
       * AND THE COUNT IS UNTOUCHED. The system line has a `seq` like any other
       * row; if it ever started counting, "Niels forlod samtalen" would too.
       */
      expect(seen.unreadCount).toBe(0);
    }
    expect(
      (await row(me, conversation.id)).hasUnseenActivity,
      "nobody is signalled about their own act",
    ).toBe(false);
  });

  /**
   * OSO-918: a rename raised the Beskeder badge (the flag above) but left the
   * thread where it was, so an old group chat being renamed gave a "1" you
   * could not find. It moves the thread the way a reaction does (OSO-908).
   *
   * The LINE still does not claim to be the newest message: `lastRows` builds
   * the preview from regular messages, so the excerpt stays the last real one.
   */
  it("moves a renamed thread to the top of the others' inbox (OSO-918)", async () => {
    const old = await group();
    await settle(old.id, [me, peer, third]);
    const lastMessage = (await row(peer, old.id)).lastMessage;
    await startConversation(peer, [third], "Nyere");

    expect(
      (await send("PATCH", `/api/v1/conversations/${old.id}`, me, {
        name: "Bare et nyt navn",
      })).statusCode,
    ).toBe(200);

    const res = await get("/api/v1/conversations?limit=1", peer);
    expect(res.statusCode).toBe(200);
    const top = res.json<Envelope<Conv[]>>().data[0]!;
    expect(top.id).toBe(old.id);
    expect(top.hasUnseenActivity).toBe(true);
    expect(top.lastMessage).toEqual(lastMessage);
    // The line IS in the history.
    expect((await thread(peer, old.id)).at(-1)!.actionCode).toBe("renamed_conversation");
  });

  /**
   * The signal goes where a reader will see it, and nowhere else.
   *
   * `inboxPage`, `unreadSummary` and `inboxFingerprint` all list
   * `state IN ('pending','accepted')`, so a flag raised on a `declined` or a
   * `left` seat is a column that can never come down — nothing renders it and
   * nothing clears it.
   */
  it("does not signal a seat no inbox query lists", async () => {
    // FOUR seats, because `third` is about to walk out and a two-seat thread
    // may not be renamed at all — the refusal would make this test pass for
    // the wrong reason.
    const fourth = await createUser({ name: uniq("Fjerde") });
    cookies[fourth.id] = await signIn(fourth.id);
    await createMembership(fourth.id, sharedG.id);

    const conversation = await group();
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/participants`, me, {
        userIds: [fourth.id],
      })).statusCode,
    ).toBe(200);
    await settle(conversation.id, [me, peer, third, fourth]);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, third, {})).statusCode,
    ).toBe(200);

    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
        name: "Kun for de tilbageblevne",
      })).statusCode,
    ).toBe(200);

    expect((await row(peer, conversation.id)).hasUnseenActivity).toBe(true);
    // A left seat 404s on every read, so the column is asserted directly: it
    // is the one nothing could ever bring back down.
    const [left] = await admin<{ has_unseen_activity: boolean }[]>`
      SELECT has_unseen_activity FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${third.id}`;
    expect(left!.has_unseen_activity).toBe(false);
  });

  it("writes nothing at all for a PATCH that does not change the name", async () => {
    const conversation = await group();
    await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
      name: "Samme navn",
    });
    await settle(conversation.id, [me, peer, third]);
    const before = (await thread(peer, conversation.id)).length;

    // A form that saves on blur, or a retry: the same name again, modulo the
    // trim the route applies before it compares.
    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}`, me, {
        name: "  Samme navn  ",
      })).statusCode,
    ).toBe(200);

    expect((await thread(peer, conversation.id)).length).toBe(before);
    expect((await row(peer, conversation.id)).hasUnseenActivity).toBe(false);
  });

  it("reaches the sender when somebody reacts to their message — and nobody else", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    expect(first.isMine).toBe(true);
    await settle(conversation.id, [me, peer, third]);

    expect((await reactTo(peer, first.id, "👍")).statusCode).toBe(200);

    const author = await row(me, conversation.id);
    expect(author.hasUnseenActivity, "OSO-550: the sender is told").toBe(true);
    /**
     * A reaction is not a message: it writes no row in `messages`, so it does
     * not move the unread count and must not be made to.
     */
    expect(author.unreadCount).toBe(0);

    // The reactor, and the bystander a reaction is not about.
    expect((await row(peer, conversation.id)).hasUnseenActivity).toBe(false);
    expect((await row(third, conversation.id)).hasUnseenActivity).toBe(false);
  });

  it("stays silent for your own reaction, for a replayed PUT, and for a withdrawal", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    const url = `/api/v1/messages/${first.id}/reactions/${encodeURIComponent("🎉")}`;
    await settle(conversation.id, [me, peer, third]);

    // Reacting to your own message.
    expect((await reactTo(me, first.id, "🎉")).statusCode).toBe(200);
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(false);

    // Somebody else's, then read it away.
    expect((await reactTo(peer, first.id, "🎉")).statusCode).toBe(200);
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(true);
    await read(me, conversation.id);
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(false);

    /**
     * THE REPLAY. `PUT` is an upsert so a retry cannot remove the reaction it
     * asked for; the signal keeps the same promise — a request the phone never
     * saw the answer to must not re-raise a dot the author has cleared.
     */
    expect((await reactTo(peer, first.id, "🎉")).statusCode).toBe(200);
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(false);

    // Withdrawing one is not an event the author needs chasing about.
    expect((await send("DELETE", url, peer)).statusCode).toBe(200);
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(false);
  });

  /**
   * THE CLEARING PATH IS THE ONE THAT WAS EASY TO GET WRONG. `markReadThrough`
   * returns early when the marker has nowhere to move, and a reaction writes
   * no message — so the read that is meant to clear the signal is exactly the
   * read that hits that return. The flag comes down above it.
   */
  it("clears on POST …/read even though the read marker has nowhere to move", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    await settle(conversation.id, [me, peer]);
    const marker = (await row(me, conversation.id)).lastReadMessageId;

    await reactTo(peer, first.id, "❤️");
    expect((await row(me, conversation.id)).hasUnseenActivity).toBe(true);

    expect((await read(me, conversation.id)).statusCode).toBe(200);
    const after = await row(me, conversation.id);
    expect(after.hasUnseenActivity).toBe(false);
    expect(after.lastReadMessageId, "nothing to move, and it did not").toBe(marker);
  });

  it("moves the inbox ?ifChanged= token, so the 5 s poll cannot 304 past it", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    await settle(conversation.id, [me, peer]);

    const token = async (): Promise<string> => {
      const res = await get("/api/v1/conversations", me);
      expect(res.statusCode).toBe(200);
      return res.json<Envelope<Conv[]>>().meta.state as string;
    };

    const before = await token();
    /**
     * A REACTION WRITES ONLY `message_reactions`, which nothing in
     * `inboxFingerprint` looks at. The token moves because the flag lives on
     * the viewer's own seat row, whose `updated_at` the fingerprint already
     * reads — which is why the signal is a stored column rather than a
     * predicate derived at read time.
     */
    await reactTo(peer, first.id, "🙏");
    const after = await token();
    expect(after, "the inbox must not answer 304 with a dot it has not shown").not.toBe(
      before,
    );
  });

  it("counts as a conversation in the header badge, never as a message (OSO-847)", async () => {
    const { author, other, conversation } = await freshPair();
    const first = (await thread(author, conversation.id))[0]!;
    await settle(conversation.id, [author, other]);

    const badges = async () => {
      const res = await get("/api/v1/me", author);
      expect(res.statusCode).toBe(200);
      return res.json<
        Envelope<{
          badges: {
            unreadConversationCount: number;
            unreadMessageCount: number;
            hasUnseenDmActivity: boolean;
          };
        }>
      >().data.badges;
    };

    expect(await badges()).toMatchObject({
      unreadMessageCount: 0,
      hasUnseenDmActivity: false,
    });

    await reactTo(other, first.id, "👀");

    const raised = await badges();
    expect(raised.hasUnseenDmActivity).toBe(true);
    // A reaction is not a message, so the message count stays put; the
    // conversation count moves, as it would for a new message (OSO-847).
    expect(raised.unreadMessageCount).toBe(0);
    expect(raised.unreadConversationCount).toBe(1);

    await read(author, conversation.id);
    expect(await badges()).toMatchObject({ hasUnseenDmActivity: false, unreadConversationCount: 0 });
  });

  /**
   * OSO-908: the badge counted a reacted-to thread that sat weeks down the
   * inbox, so the dock said "1" over a screen with nothing unread on it. A
   * reaction that raises the badge moves the thread the way a message would.
   */
  it("moves a reacted-to thread to the top of the author's inbox (OSO-908)", async () => {
    const old = await group();
    const first = (await thread(me, old.id))[0]!;
    await settle(old.id, [me, peer]);
    await startConversation(me, [third], "Nyere");

    await reactTo(peer, first.id, "👍");

    const res = await get("/api/v1/conversations?limit=1", me);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Conv[]>>().data[0]!.id).toBe(old.id);
  });

  /**
   * OSO-847: the author gets a push for every NEW reaction by somebody else,
   * as for a new message — a 1016 row, never mailed — and nobody else does.
   * A replayed PUT inserts nothing and pushes nothing; an earlier unread
   * reaction or a rename does not swallow the next one.
   */
  it("pushes the author for each new reaction, and never the bystander, the reactor or the mailbox", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    await settle(conversation.id, [me, peer, third]);

    const reactionRows = async (userId: number) =>
      admin<{ id: number; data: { reaction?: string } }[]>`
        SELECT id, data FROM notifications
         WHERE user_id = ${userId} AND notification_type = 1016
           AND data->>'conversation_id' = ${String(conversation.id)}
           AND data ? 'reaction'
         ORDER BY created_at, id`; // ids are random since OSO-883

    expect((await reactTo(peer, first.id, "🔥")).statusCode).toBe(200);
    expect((await reactTo(peer, first.id, "🔥")).statusCode).toBe(200); // the replay
    expect((await reactTo(third, first.id, "👏")).statusCode).toBe(200);
    expect((await reactTo(me, first.id, "🙂")).statusCode).toBe(200); // my own

    const rows = await reactionRows(me.id);
    expect(rows.map((r) => r.data.reaction)).toEqual(["🔥", "👏"]);
    const [mailed] = await admin<{ count: string }[]>`
      SELECT count(*) FROM pending_notification_emails
       WHERE notification_id IN ${admin(rows.map((r) => r.id))}`;
    expect(Number(mailed!.count)).toBe(0);
    expect(await reactionRows(peer.id)).toHaveLength(0);
    expect(await reactionRows(third.id)).toHaveLength(0);
  });

  /**
   * OSO-1470: a reaction taken back takes its 1016 row with it. One row per
   * emoji added, so each removal withdraws that emoji's row and the reactor's
   * others stay; a push still in its hold (`DM_PUSH_HOLD_SECONDS`) then finds
   * no row and is not sent.
   */
  it("withdraws the author's row for each reaction taken back, and only the reactor's", async () => {
    const conversation = await group();
    const first = (await thread(me, conversation.id))[0]!;
    await settle(conversation.id, [me, peer, third]);
    const unreactTo = (user: SeededUser, messageId: number, emoji: string) =>
      send("DELETE", `/api/v1/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, user);
    const reactionRows = async () =>
      admin<{ actor_id: string; reaction: string }[]>`
        SELECT actor_id, data->>'reaction' AS reaction FROM notifications
         WHERE user_id = ${me.id} AND notification_type = 1016
           AND data->>'message_id' = ${String(first.id)}
           AND data ? 'reaction'
         ORDER BY created_at, id`;

    for (const [user, emoji] of [[peer, "🔥"], [peer, "❤️"], [third, "❤️"]] as const) {
      expect((await reactTo(user, first.id, emoji)).statusCode).toBe(200);
    }
    expect(await reactionRows()).toHaveLength(3);

    expect((await unreactTo(peer, first.id, "❤️")).statusCode).toBe(200);
    expect((await reactionRows()).map((r) => [Number(r.actor_id), r.reaction])).toEqual([
      [peer.id, "🔥"],
      [third.id, "❤️"],
    ]);

    expect((await unreactTo(peer, first.id, "🔥")).statusCode).toBe(200);
    expect((await reactionRows()).map((r) => [Number(r.actor_id), r.reaction])).toEqual([
      [third.id, "❤️"],
    ]);
  });

  /**
   * MUTING IS SUBTRACTED FROM THE HEADER BADGE AND FROM NOTHING ELSE — the
   * same rule `unreadCount` already follows. A muted thread keeps its dot on
   * the row; what it does not do is light the icon in the header.
   */
  it("keeps the row's signal on a MUTED conversation but leaves the header badge dark", async () => {
    const { author, other, conversation } = await freshPair();
    const first = (await thread(author, conversation.id))[0]!;
    await settle(conversation.id, [author, other]);
    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}/participation`, author, {
        muted: true,
      })).statusCode,
    ).toBe(200);

    await reactTo(other, first.id, "😀");

    expect((await row(author, conversation.id)).hasUnseenActivity).toBe(true);
    const res = await get("/api/v1/me", author);
    expect(
      res.json<Envelope<{ badges: { hasUnseenDmActivity: boolean } }>>().data.badges
        .hasUnseenDmActivity,
    ).toBe(false);
  });

  /**
   * THE RULE THAT MUST NOT REGRESS: system lines are not unread MESSAGES —
   * except someone leaving or coming back (`NEWS_SYSTEM_CODES`, 2026-10-21).
   * Someone added is still not counted.
   */
  it("counts a leave as an unread message, and no other system line", async () => {
    const conversation = await startGroupConversation(me, [peer], "Kun os to");
    await settle(conversation.id, [me, peer]);

    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/participants`, me, {
        userIds: [third.id],
      })).statusCode,
    ).toBe(200);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, third))
        .statusCode,
    ).toBe(200);

    const seen = await row(peer, conversation.id);
    expect(seen.unreadCount, "the leave, not the add").toBe(1);
  });
});

describe("POST /conversations/{id}/participants", () => {
  it("lets the CREATOR add, and writes one system line authored by the NEWCOMER", async () => {
    const conversation = await startGroupConversation(me, [peer], "Start");
    const before = await messageIds(me, conversation.id, "?limit=100");

    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      me,
      { userIds: [third.id] },
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Conv>>().data;
    expect(data.participantCount).toBe(3);
    expect(data.isGroup).toBe(true);
    expect(data.participants.map((p) => p.user.id)).toContain(third.id);

    const after = await get(`/api/v1/conversations/${conversation.id}/messages?limit=100`, me);
    const rows = after.json<Envelope<Msg[]>>().data;
    const line = rows.find((m) => !before.includes(m.id))!;
    expect(line.kind).toBe("system");
    expect(line.actionCode).toBe("invited_user");
    // Quirk D2/Q20: the SUBJECT is the newcomer, not the adder.
    expect(line.author?.id).toBe(third.id);
    expect(line.bodyHtml).toBeNull();
    expect(line.can.react).toBe(false);
  });

  /** Fresh people in `sharedG`, signed in: no contact with anybody yet. */
  async function freshPeople(...names: string[]): Promise<SeededUser[]> {
    const people: SeededUser[] = [];
    for (const name of names) {
      const u = await createUser({ name: uniq(name) });
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
      people.push(u);
    }
    return people;
  }

  it("D11 in both directions: any ACCEPTED seat may add, a pending one may not (OSO-1630)", async () => {
    const [host, guest, newcomer] = await freshPeople("Vaert", "Gaest", "Ny");
    const conversation = await startGroupConversation(host!, [guest!], "Start");
    const url = `/api/v1/conversations/${conversation.id}/participants`;

    // The guest has never written with the host: their seat is a request,
    // and a request not yet answered does not reshape the room.
    const pending = (await get(`/api/v1/conversations/${conversation.id}`, guest)).json<Envelope<Conv>>().data;
    expect(pending.state).toBe("pending");
    expect(pending.can.addParticipants).toBe(false);
    // false => the route refuses, with a 403 (a denied WRITE, §1.5) and the
    // exact sentence the menu renders.
    const refused = await send("POST", url, guest!, { userIds: [newcomer!.id] });
    expect(refused.statusCode).toBe(403);
    expect(refused.json<{ error: { message: string } }>().error.message).toBe(
      "Accepter samtalen, før du tilføjer deltagere",
    );

    // Accepted, the guest may add, although they did not start it.
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, guest!);
    const accepted = (await get(`/api/v1/conversations/${conversation.id}`, guest)).json<Envelope<Conv>>().data;
    expect(accepted.can.addParticipants).toBe(true);
    // true => the route succeeds.
    const allowed = await send("POST", url, guest!, { userIds: [newcomer!.id] });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json<Envelope<Conv>>().data.participants.map((p) => p.user.id)).toContain(newcomer!.id);
  });

  /**
   * THE VOUCH IS THE ADDER'S OWN (OSO-1630). If the creator's contact decided
   * it, anybody in the room could seat the creator's acquaintances as
   * accepted: a transitive vouch. So each newcomer is decided by whether THE
   * ADDER has written with them, and a request names the adder.
   */
  it("decides each newcomer by the ADDER's prior contact, not the creator's, and the request is from the adder", async () => {
    const [host, guest, knowsHost, knowsGuest] = await freshPeople("Vaert", "Gaest", "KenderVaert", "KenderGaest");
    // Prior contact: an accepted seat in a conversation with that person.
    const withHost = await startConversation(host!, [knowsHost!], "Hej");
    await send("POST", `/api/v1/conversations/${withHost.id}/accept`, knowsHost!);
    const withGuest = await startConversation(guest!, [knowsGuest!], "Hej");
    await send("POST", `/api/v1/conversations/${withGuest.id}/accept`, knowsGuest!);

    const conversation = await startGroupConversation(host!, [guest!], "Start");
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, guest!);
    const res = await send("POST", `/api/v1/conversations/${conversation.id}/participants`, guest!, {
      userIds: [knowsHost!.id, knowsGuest!.id],
    });
    expect(res.statusCode).toBe(200);
    // The adder's own view: the host brought them in, at the start.
    expect(res.json<Envelope<Conv>>().data.addedBy?.id).toBe(host!.id);
    // And the host's: nobody brought them in.
    expect((await get(`/api/v1/conversations/${conversation.id}`, host)).json<Envelope<Conv>>().data.addedBy).toBeNull();

    // The host's acquaintance has never written with the GUEST: a request, from the guest.
    const hostsFriend = (await get(`/api/v1/conversations/${conversation.id}`, knowsHost)).json<Envelope<Conv>>().data;
    expect(hostsFriend.state).toBe("pending");
    expect(hostsFriend.isRequest).toBe(true);
    expect(hostsFriend.addedBy?.id).toBe(guest!.id);
    expect(hostsFriend.createdBy?.id).toBe(host!.id);
    // "Rapportér" on that request is about the adder, not the host.
    const targets = await get(`/api/v1/conversations/${conversation.id}/report-targets`, knowsHost);
    expect(targets.statusCode).toBe(200);
    expect(targets.json<Envelope<{ user: { id: number } }>>().data.user.id).toBe(guest!.id);

    // The guest's own acquaintance is seated accepted.
    const guestsFriend = (await get(`/api/v1/conversations/${conversation.id}`, knowsGuest)).json<Envelope<Conv>>().data;
    expect(guestsFriend.state).toBe("accepted");
    expect(guestsFriend.isRequest).toBe(false);
    expect(guestsFriend.addedBy?.id).toBe(guest!.id);
  });

  it("names NOBODY once the adder's account is gone, never the creator in their place", async () => {
    const [host, guest, newcomer] = await freshPeople("Vaert", "Gaest", "Ny");
    const conversation = await startGroupConversation(host!, [guest!], "Start");
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, guest!);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/participants`, guest!, {
        userIds: [newcomer!.id],
      })).statusCode,
    ).toBe(200);
    await withData({ id: guest!.id, isStaff: false }, (ctx) => usersRepo.deleteAccount(ctx, guest!.id));

    const theirs = (await get(`/api/v1/conversations/${conversation.id}`, newcomer)).json<Envelope<Conv>>().data;
    expect(theirs.isRequest).toBe(true);
    expect(theirs.addedBy).toBeNull();
    expect(theirs.createdBy?.id).toBe(host!.id);
    // "Rapportér" with no person chosen has nobody to report: not the host,
    // who never wrote to them.
    const targets = await get(`/api/v1/conversations/${conversation.id}/report-targets`, newcomer);
    expect(targets.statusCode).toBe(422);
  });

  it("serializes two adds of the same person: one seat, one line", async () => {
    const [host, guest, newcomer] = await freshPeople("Vaert", "Gaest", "Ny");
    const conversation = await startGroupConversation(host!, [guest!], "Start");
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, guest!);
    const url = `/api/v1/conversations/${conversation.id}/participants`;
    const both = await Promise.all([
      send("POST", url, host!, { userIds: [newcomer!.id] }),
      send("POST", url, guest!, { userIds: [newcomer!.id] }),
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const lines = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM messages
       WHERE conversation_id = ${conversation.id} AND action_code = 'invited_user'
         AND author_id = ${newcomer!.id}`;
    expect(lines[0]!.n).toBe(1);
    const seats = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${newcomer!.id}`;
    expect(seats[0]!.n).toBe(1);
  });

  it("refuses an add to a group's own chat with a 403, not the cap's 422", async () => {
    const [member, other, newcomer] = await freshPeople("Medlem", "Andet", "Ny");
    const club = await createGroup({ privacyLevel: "public_group", slug: uniq("klub") });
    for (const u of [member!, other!, newcomer!]) await createMembership(u.id, club.id);
    const chat = await startConversation(member!, [other!], "Hej klub");
    await admin`UPDATE conversations SET group_id = ${club.id} WHERE id = ${chat.id}`;

    const view = (await get(`/api/v1/conversations/${chat.id}`, member)).json<Envelope<Conv>>().data;
    expect(view.can.addParticipants).toBe(false);
    const res = await send("POST", `/api/v1/conversations/${chat.id}/participants`, member!, {
      userIds: [newcomer!.id],
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("forbidden");
  });

  it("adds a newcomer who shares no group with the roster, as a request (OSO-1576)", async () => {
    const conversation = await startGroupConversation(me, [peer], "Start");
    const outsider = await createUser({ name: uniq("Udefra") });
    cookies[outsider.id] = await signIn(outsider.id);
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      me,
      { userIds: [outsider.id] },
    );
    expect(res.statusCode).toBe(200);
    const theirs = (await get(`/api/v1/conversations/${conversation.id}`, outsider)).json<Envelope<Conv>>().data;
    expect(theirs.state).toBe("pending");
  });

  /**
   * The block oracle, and why the assertion is byte-identity.
   *
   * The rule this route lives under is non-negotiable #2 at the top of
   * `src/routes/v1/conversations.ts`: A BLOCKED SENDER MUST NEVER LEARN THEY
   * ARE BLOCKED. The block path therefore answers 200 and writes nothing.
   *
   * The obvious test — "200, and the body never says the word block" — cannot
   * see the leak, because the leak IS NOT SOMETHING THE BODY SAYS. It is the
   * DIFFERENCE between this body and the body of a permitted add: the roster
   * did not grow. Every other refusal on the route is a distinct status (403
   * seat-not-accepted, 403 no-shared-group, 422 cap, 404 unknown user), so a 200
   * whose roster did not grow has exactly one remaining cause — and in a 1:1
   * it names the one other person in the room.
   *
   * So the assertion is EQUALITY BETWEEN TWO RESPONSES, not a property of one:
   * the same request, in two rooms built identically down to the display
   * names, differing only in whether the other occupant has blocked the
   * caller. Serialising both and comparing the strings catches a divergence in
   * any field, in any nested stanza, and in the ORDER of keys and array
   * elements — including fields nobody thought to assert on and fields added
   * later. The ids and timestamps a real write necessarily allocates are
   * substituted for role names first; that is the only difference permitted,
   * and each substitution is a fact the test itself knows rather than one read
   * back out of the response.
   */
  interface Room {
    group: SeededGroup;
    adder: SeededUser;
    other: SeededUser;
    newcomer: SeededUser;
    conversation: Conv;
  }

  async function room(blocked: boolean): Promise<Room> {
    const group = await createGroup({
      privacyLevel: "public_group",
      name: "Ens Gruppe",
      slug: uniq("ens"),
    });
    // The two opening seats share a created_at, so the roster breaks the tie
    // on user id — random since OSO-883. The adder is the LOWER id in both
    // rooms, so the two rosters list the same roles in the same order.
    const [adder, other] = [await createUser(), await createUser()].sort(
      (a, b) => a.id - b.id,
    ) as [SeededUser, SeededUser];
    await admin`UPDATE users SET first_name = 'Ens', last_name = 'Vaert' WHERE id = ${adder.id}`;
    await admin`UPDATE users SET first_name = 'Ens', last_name = 'Modpart' WHERE id = ${other.id}`;
    const newcomer = await createUser({ name: "Ens Nykommer" });
    for (const u of [adder, other, newcomer]) {
      await createMembership(u.id, group.id);
      cookies[u.id] = await signIn(u.id);
    }
    if (blocked) {
      // Before the conversation exists, so the seat is `declined` at creation
      // — the same silent 201 the create path answers.
      await admin`
        INSERT INTO dm_blocks (user_id, blocked_user_id)
        VALUES (${other.id}, ${adder.id})`;
    }
    const conversation = await startGroupConversation(adder, [other], "Hej");
    return { group, adder, other, newcomer, conversation };
  }

  /**
   * The response with every id and timestamp replaced by the ROLE it plays.
   *
   * Substitution is BY THE SHAPE OF THE STANZA the value sits in, not by its
   * numeric value: a conversation id, a message id and a user id are drawn
   * from different sequences and collide with each other often enough that a
   * flat value map silently mislabels one of them. Counts (`participantCount`,
   * `unreadCount`) are left as real numbers — they are exactly the kind of
   * difference this comparison exists to catch.
   */
  function canonical(res: Res, r: Room): string {
    const person = new Map<number, string>([
      [r.adder.id, "<adder>"],
      [r.other.id, "<other>"],
      [r.newcomer.id, "<newcomer>"],
    ]);
    const has = (o: Record<string, unknown>, ...keys: string[]) =>
      keys.every((k) => k in o);

    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value !== null && typeof value === "object") {
        const o = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(o)) {
          if (key === "requestId") out[key] = "<request>";
          else if (key === "conversationId") out[key] = "<conversation>";
          else if (key === "lastReadMessageId")
            out[key] = inner === null ? null : "<message>";
          else if (key === "id" && typeof inner === "number") {
            // Which KIND of id this is, decided by what sits beside it. The
            // conversation first: it has an `avatar` and a `name` too (OSO-949).
            out[key] = has(o, "participants")
              ? "<conversation>"
              : has(o, "avatar", "name")
                ? (person.get(inner) ?? "<unknown-person>")
                : has(o, "slug", "name")
                  ? "<group>"
                  : has(o, "excerpt")
                    ? "<message>"
                    : "<unclassified-id>";
          } else if (key === "slug") out[key] = "<group-slug>";
          else out[key] = walk(inner);
        }
        return out;
      }
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
        return "<timestamp>";
      }
      return value;
    };
    return JSON.stringify(walk(res.json()));
  }

  it("answers a BLOCKED adder byte-identically to a permitted one, and writes nothing", async () => {
    const permitted = await room(false);
    const refused = await room(true);

    const add = (r: Room) =>
      send("POST", `/api/v1/conversations/${r.conversation.id}/participants`, r.adder, {
        userIds: [r.newcomer.id],
      });

    const yes = await add(permitted);
    const no = await add(refused);

    expect(yes.statusCode).toBe(200);
    expect(no.statusCode).toBe(200);
    expect(Object.keys(no.headers).sort()).toEqual(Object.keys(yes.headers).sort());
    expect(no.headers["content-type"]).toBe(yes.headers["content-type"]);
    expect(no.body.toLowerCase()).not.toContain("block");

    // THE ASSERTION. Same bytes, same order, same everything but the ids and
    // timestamps a real write necessarily allocates.
    expect(canonical(no, refused)).toBe(canonical(yes, permitted));
    // A canonical form that erased the roster would make the line above pass
    // for the wrong reason, and one that failed to CLASSIFY a value would be
    // comparing two placeholders rather than two answers.
    expect(canonical(yes, permitted)).toContain("<newcomer>");
    for (const shape of [canonical(yes, permitted), canonical(no, refused)]) {
      expect(shape).not.toContain("<unclassified-id>");
      expect(shape).not.toContain("<unknown-person>");
    }

    // AND NOTHING WAS WRITTEN. The savepoint rolled the whole thing back: no
    // seat, no system line, and the newcomer cannot read a word of it — which
    // is the point, because the person who blocked the adder is still in there
    // and has no idea any of this happened.
    const seats = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM conversation_participants
       WHERE conversation_id = ${refused.conversation.id}`;
    expect(seats[0]!.n).toBe(2);
    const lines = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM messages
       WHERE conversation_id = ${refused.conversation.id}`;
    expect(lines[0]!.n).toBe(1);
    expect(
      (await get(`/api/v1/conversations/${refused.conversation.id}`, refused.newcomer))
        .statusCode,
    ).toBe(404);

    // The permitted one really did happen: three seats, and a system line.
    const openSeats = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM conversation_participants
       WHERE conversation_id = ${permitted.conversation.id}`;
    expect(openSeats[0]!.n).toBe(3);
    expect(
      (await get(`/api/v1/conversations/${permitted.conversation.id}`, permitted.newcomer))
        .statusCode,
    ).toBe(200);
  });

  /**
   * A SEAT IS NEVER DELETED (quirk D11): leaving flips it to `left` and every
   * read filters those out, so the re-invited person looks like a newcomer to
   * the route and like a duplicate to
   * `conversation_participants_conversation_id_user_id_key`. That collision
   * was a 500 that rolled the system lines back with it.
   */
  it("RE-SEATS someone who LEFT rather than colliding with the unique index", async () => {
    const creator = await createUser({ name: uniq("Vaert") });
    const stays = await createUser({ name: uniq("Bliver") });
    const goes = await createUser({ name: uniq("Gaar") });
    for (const u of [creator, stays, goes]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startGroupConversation(creator, [stays, goes], "Gruppe");
    const goesFirst = (await get(`/api/v1/conversations/${conversation.id}`, goes)).json<Envelope<Conv>>().data;
    expect(goesFirst.addedBy?.id).toBe(creator.id);

    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, goes)).statusCode,
    ).toBe(200);
    // Gone from the roster, and the thread 404s for them.
    const afterLeave = await get(`/api/v1/conversations/${conversation.id}`, creator);
    expect(
      afterLeave.json<Envelope<Conv>>().data.participants.map((p) => p.user.id),
    ).not.toContain(goes.id);
    expect((await get(`/api/v1/conversations/${conversation.id}`, goes)).statusCode).toBe(404);

    // Brought back by `stays`, not by the creator (OSO-1630: any accepted seat adds).
    await send("POST", `/api/v1/conversations/${conversation.id}/accept`, stays);
    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      stays,
      { userIds: [goes.id] },
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Conv>>().data;
    expect(data.participants.map((p) => p.user.id)).toContain(goes.id);
    expect(data.participantCount).toBe(3);

    // Really re-seated: the thread reads again, and there is exactly ONE row,
    // now brought in by the one who re-added them.
    const back = await get(`/api/v1/conversations/${conversation.id}`, goes);
    expect(back.statusCode).toBe(200);
    expect(back.json<Envelope<Conv>>().data.addedBy?.id).toBe(stays.id);
    const rows = await admin<{ n: number; left_at: string | null }[]>`
      SELECT count(*)::int AS n, max(left_at)::text AS left_at
        FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${goes.id}`;
    expect(rows[0]!.n).toBe(1);
    expect(rows[0]!.left_at).toBeNull();
  });

  it("404s a non-participant and 404s an id that names nobody", async () => {
    const conversation = await startGroupConversation(me, [peer], "Start");
    const missing = await send(
      "POST",
      `/api/v1/conversations/${MISSING_ID}/participants`,
      stranger,
      { userIds: [third.id] },
    );
    expect(missing.statusCode).toBe(404);
    const outsider = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      siteAdmin,
      { userIds: [third.id] },
    );
    expect(strip(outsider.body)).toBe(strip(missing.body));

    const ghost = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      me,
      { userIds: [MISSING_ID] },
    );
    expect(ghost.statusCode).toBe(404);
  });
});

// leave / accept / decline — #93 #94 #95

describe("POST /conversations/{id}/leave, /accept, /decline", () => {
  it("leaving KEEPS the seat, writes a system line, and answers the conversation", async () => {
    const conversation = await startConversation(me, [peer], "Farvel");
    const before = await messageIds(peer, conversation.id, "?limit=100");

    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/leave`,
      peer,
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Conv>>().data;
    expect(data.id).toBe(conversation.id);
    expect(data.state).toBe("left");
    // The seat is kept so the history stays attributable (quirk D11).
    const seat = await admin<{ state: string; left_at: Date | null }[]>`
      SELECT state, left_at FROM conversation_participants
       WHERE conversation_id = ${conversation.id} AND user_id = ${peer.id}`;
    expect(seat[0]!.state).toBe("left");
    expect(seat[0]!.left_at).not.toBeNull();

    // The system line was written while the seat was STILL LIVE — RLS on
    // `messages` requires a participant row.
    const after = await get(`/api/v1/conversations/${conversation.id}/messages?limit=100`, me);
    const line = after.json<Envelope<Msg[]>>().data.find((m) => !before.includes(m.id))!;
    expect(line.kind).toBe("system");
    expect(line.actionCode).toBe("user_left");
    expect(line.author?.id).toBe(peer.id);

    // …and every later read 404s for the person who left.
    expect((await get(`/api/v1/conversations/${conversation.id}`, peer)).statusCode).toBe(404);
  });

  it("lets the LAST participant leave; the conversation is simply orphaned", async () => {
    const solo = await createUser({ name: uniq("Solo") });
    const other = await createUser({ name: uniq("Anden") });
    for (const u of [solo, other]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(solo, [other], "Hej");
    expect((await send("POST", `/api/v1/conversations/${conversation.id}/leave`, other)).statusCode).toBe(200);
    expect((await send("POST", `/api/v1/conversations/${conversation.id}/leave`, solo)).statusCode).toBe(200);
    expect((await get(`/api/v1/conversations/${conversation.id}`, solo)).statusCode).toBe(404);
  });

  it("accepts, idempotently, and answers the conversation with `can` recomputed", async () => {
    const a = await createUser({ name: uniq("Acc A") });
    const b = await createUser({ name: uniq("Acc B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "Anmodning");

    const first = await send("POST", `/api/v1/conversations/${conversation.id}/accept`, b);
    expect(first.statusCode).toBe(200);
    expect(first.json<Envelope<Conv>>().data.isRequest).toBe(false);
    expect(first.json<Envelope<Conv>>().data.state).toBe("accepted");
    // The envelope replaces `{success: true}`.
    expect(first.body).not.toContain('"success"');

    // Idempotent — and `can.accept` said true beforehand, which is why it is
    // true for any live seat rather than only a pending one (D11).
    const again = await send("POST", `/api/v1/conversations/${conversation.id}/accept`, b);
    expect(again.statusCode).toBe(200);
    expect(again.json<Envelope<Conv>>().data.state).toBe("accepted");
  });

  it("declines without telling the sender anything", async () => {
    const a = await createUser({ name: uniq("Dec A") });
    const b = await createUser({ name: uniq("Dec B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "Anmodning");

    const notificationsBefore = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM notifications WHERE user_id = ${a.id}`;

    const res = await send("POST", `/api/v1/conversations/${conversation.id}/decline`, b);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Conv>>().data.state).toBe("declined");

    /**
     * NOTHING IS SENT TO THE SENDER. A decline receipt is a probe a spammer
     * could use to find live accounts.
     */
    const notificationsAfter = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM notifications WHERE user_id = ${a.id}`;
    expect(notificationsAfter[0]!.count).toBe(notificationsBefore[0]!.count);

    /**
     * AND THE SENDER'S OWN VIEW CANNOT TELL EITHER. The roster publishes no
     * per-seat state precisely so this response is not a decline receipt —
     * see `ConversationParticipantSchema`.
     */
    const senderView = await get(`/api/v1/conversations/${conversation.id}`, a);
    expect(senderView.statusCode).toBe(200);
    expect(senderView.json<Envelope<Conv>>().data.state).toBe("accepted");
    expect(senderView.body.toLowerCase()).not.toContain("declined");
    expect(
      senderView.json<Envelope<Conv>>().data.participants.map((p) => p.user.id).sort(),
      "the declined participant is still seated, and indistinguishable",
    ).toEqual([a.id, b.id].sort());
  });

  it("404s all three for a non-participant, identically", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    for (const action of ["leave", "accept", "decline"] as const) {
      const missing = await send(
        "POST",
        `/api/v1/conversations/${MISSING_ID}/${action}`,
        stranger,
      );
      const res = await send(
        "POST",
        `/api/v1/conversations/${conversation.id}/${action}`,
        siteAdmin,
      );
      expect(res.statusCode, action).toBe(404);
      expect(strip(res.body), action).toBe(strip(missing.body));
    }
  });
});

// reporting — §2.10 #96 / #97

interface ReportFixture {
  conversationId: number;
  spammer: SeededUser;
  victim: SeededUser;
  group: SeededGroup;
}

/** A real message request: the spammer opened it and wrote in it. */
async function reportable(): Promise<ReportFixture> {
  const group = await createGroup({ privacyLevel: "public_group", slug: uniq("anmeld") });
  const spammer = await createUser({ name: uniq("Spammer") });
  const victim = await createUser({ name: uniq("Offer") });
  const mod = await createUser({ name: uniq("Vagt") });
  for (const u of [spammer, victim]) await createMembership(u.id, group.id);
  await createMembership(mod.id, group.id, { role: "moderator" });
  for (const u of [spammer, victim, mod]) cookies[u.id] = await signIn(u.id);

  const conversation = await startConversation(spammer, [victim], "Køb mine ting");
  await sendMessage(spammer, conversation.id, "Køb dem nu");
  // The moderator is reachable through the group for the queue tests.
  reportModerators.set(conversation.id, mod);
  return { conversationId: conversation.id, spammer, victim, group };
}

const reportModerators = new Map<number, SeededUser>();

type Targets = {
  user: { id: number; name: string };
  groups: { id: number; slug: string }[];
  toStaff: boolean;
  alreadyReported: boolean;
  can: { report: boolean };
};

describe("GET /conversations/{id}/report-targets", () => {
  it("defaults to the conversation's CREATOR — who a message request is from", async () => {
    const f = await reportable();
    const res = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets`,
      f.victim,
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Targets>>().data;
    expect(data.user.id).toBe(f.spammer.id);
    expect(data.groups.map((g) => g.id)).toEqual([f.group.id]);
    expect(data.toStaff).toBe(false);
    expect(data.alreadyReported).toBe(false);
    expect(data.can.report).toBe(true);
  });

  it("takes ?userId=, and refuses reporting yourself with a 422", async () => {
    const f = await reportable();
    const res = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets?userId=${f.victim.id}`,
      f.victim,
    );
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Du kan ikke anmelde dig selv",
    );
  });

  it("keeps somebody who has LEFT reportable — leaving must not escape review", async () => {
    const f = await reportable();
    expect(
      (await send("POST", `/api/v1/conversations/${f.conversationId}/leave`, f.spammer))
        .statusCode,
    ).toBe(200);

    const res = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets?userId=${f.spammer.id}`,
      f.victim,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Targets>>().data.user.id).toBe(f.spammer.id);
  });

  it("sends an EMPTY groups list to Theta's staff instead (OSO-1341)", async () => {
    const f = await reportable();
    // The only shared group goes away: no group's admins may read it.
    await admin`DELETE FROM memberships WHERE group_id = ${f.group.id} AND user_id = ${f.victim.id}`;

    const res = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets`,
      f.victim,
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Targets>>().data;
    expect(data.groups).toEqual([]);
    expect(data.toStaff).toBe(true);
    expect(data.can.report).toBe(true);

    // The group it left is still not a destination: re-validated server side.
    // The staff path itself is test/api-v1-staff-dm-reports.test.ts.
    const refused = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      f.victim,
      { userId: f.spammer.id, groupId: f.group.id },
      { "idempotency-key": newKey() },
    );
    expect(refused.statusCode).toBe(403);
  });

  /**
   * D11's DEAD BUTTON, in the direction that is easy to miss: `can.report`
   * used to be `groups.length > 0 && !alreadyReported`, while the route ALSO
   * refuses an evidence-free report from a conversation the reporter opened
   * themselves. The dialog drew an enabled submit button on a request that
   * 422s every single time.
   */
  it("says can.report=false when the target has written NOTHING in a thread I opened", async () => {
    const opener = await createUser({ name: uniq("Aabner") });
    const silent = await createUser({ name: uniq("Tavs") });
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("tavs") });
    for (const u of [opener, silent]) {
      await createMembership(u.id, group.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(opener, [silent], "Hej?");

    const res = await get(
      `/api/v1/conversations/${conversation.id}/report-targets?userId=${silent.id}`,
      opener,
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<Envelope<Targets>>().data;
    // A shared group exists and nothing is reported yet — the two facts the
    // capability used to be built from alone.
    expect(data.groups.map((g) => g.id)).toContain(group.id);
    expect(data.alreadyReported).toBe(false);
    expect(data.can.report).toBe(false);

    // D11: false means the route refuses, with the sentence the dialog renders.
    const refused = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/reports`,
      opener,
      { userId: silent.id, groupId: group.id },
      { "idempotency-key": newKey() },
    );
    expect(refused.statusCode).toBe(422);
    expect(refused.json<{ error: { message: string } }>().error.message).toBe(
      "Du kan kun anmelde nogen, der har skrevet i samtalen",
    );

    // And it flips back to true the moment they DO write — the capability
    // tracks the rule rather than a snapshot of it.
    expect((await sendMessage(silent, conversation.id, "Køb mine ting")).statusCode).toBe(201);
    const after = await get(
      `/api/v1/conversations/${conversation.id}/report-targets?userId=${silent.id}`,
      opener,
    );
    expect(after.json<Envelope<Targets>>().data.can.report).toBe(true);
  });

  it("404s a non-participant", async () => {
    const f = await reportable();
    const missing = await get(
      `/api/v1/conversations/${MISSING_ID}/report-targets`,
      stranger,
    );
    const res = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets`,
      siteAdmin,
    );
    expect(res.statusCode).toBe(404);
    expect(strip(res.body)).toBe(strip(missing.body));
  });
});

describe("POST /conversations/{id}/reports", () => {
  const file = (
    f: ReportFixture,
    body: Record<string, unknown>,
    who: SeededUser = f.victim,
  ) =>
    send("POST", `/api/v1/conversations/${f.conversationId}/reports`, who, body, {
      "idempotency-key": newKey(),
    });

  it("files it, freezes the snapshot, and answers {blocked, declined}", async () => {
    const f = await reportable();
    const res = await file(f, {
      userId: f.spammer.id,
      groupId: f.group.id,
      reason: "Spam",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<Envelope<{ blocked: boolean; declined: boolean }>>().data).toEqual({
      blocked: false,
      declined: false,
    });

    const rows = await admin<{ reason: string }[]>`
      SELECT reason FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    // The REPORTED USER'S OWN messages only — never the reporter's. Sealed at
    // rest (DM encryption), so read back the way the app reads it.
    expect(await openStoredSnapshotTexts(f.conversationId)).toEqual(["Køb mine ting", "Køb dem nu"]);
    expect(rows[0]!.reason).toBe("Spam");
  });

  it("caps the snapshot at ten messages, each truncated (quirk D7/Q11)", async () => {
    const f = await reportable();
    const long = "x".repeat(1500);
    for (let i = 0; i < 12; i += 1) {
      await sendMessage(f.spammer, f.conversationId, `${i} ${long}`);
    }
    await file(f, { userId: f.spammer.id, groupId: f.group.id });

    const rows = await admin<{ messages_snapshot: { text: string }[] }[]>`
      SELECT messages_snapshot FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    const snapshot = rows[0]!.messages_snapshot;
    expect(snapshot).toHaveLength(10);
    // The 1000-character cap is on the WORDS; the sealed value is longer.
    for (const text of await openStoredSnapshotTexts(f.conversationId)) {
      expect(text.length).toBeLessThanOrEqual(1000);
    }
    // Never a message id, a post number or any link into the conversation.
    expect(JSON.stringify(snapshot)).not.toContain("message_id");
    expect(Object.keys(snapshot[0]!).sort()).toEqual(["created_at", "text"]);
  });

  /**
   * THE SNAPSHOT IS EVIDENCE, AND AN EMOJI IS SOMETHING SOMEBODY SAID
   * `htmlExcerpt` strips `<img>`, and a custom emoji IS an `<img>`. So a
   * reported message that consisted of an emoji was frozen into
   * `dm_reports.messages_snapshot` as an EMPTY STRING, and the group admin
   * judging the report saw a blank line with no way to tell that anything had
   * been there (OSO-501/OSO-511).
   *
   * This is the consumer that makes the fix more than cosmetic — emoji are
   * exactly the kind of content a harassment report is about — so it is
   * asserted end to end, through the real route, rather than trusted to the
   * unit test on the helper in `dm-excerpt.test.ts`.
   */
  it("keeps a custom emoji's shortcode in the frozen snapshot", async () => {
    const f = await reportable();
    const shortcode = uniq("ondemo").replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, shortcode)
      VALUES (${f.group.id}, ${await createUpload()}, ${shortcode})`;

    // A message that is ONLY the emoji: the case that used to freeze as "".
    await sendMessage(f.spammer, f.conversationId, `:${shortcode}:`);
    await file(f, { userId: f.spammer.id, groupId: f.group.id });

    const texts = await openStoredSnapshotTexts(f.conversationId);
    expect(texts, "the emoji-only line must not be blank").toContain(`:${shortcode}:`);
  });

  it("RE-VALIDATES the chosen group as shared, server side", async () => {
    const f = await reportable();
    const elsewhere = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("andetsted"),
    });
    await createMembership(f.victim.id, elsewhere.id);

    const res = await file(f, { userId: f.spammer.id, groupId: elsewhere.id });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Du deler ikke den gruppe med denne person",
    );
    const rows = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM dm_reports WHERE group_id = ${elsewhere.id}`;
    expect(rows[0]!.count).toBe(0);
  });

  it("refuses a duplicate (conversation, reporter, reported)", async () => {
    const f = await reportable();
    expect((await file(f, { userId: f.spammer.id, groupId: f.group.id })).statusCode).toBe(201);

    const again = await file(f, { userId: f.spammer.id, groupId: f.group.id });
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { message: string } }>().error.message).toBe(
      "Du har allerede anmeldt denne person i denne samtale",
    );

    const targets = await get(
      `/api/v1/conversations/${f.conversationId}/report-targets`,
      f.victim,
    );
    expect(targets.json<Envelope<Targets>>().data.alreadyReported).toBe(true);
    expect(targets.json<Envelope<Targets>>().data.can.report).toBe(false);
  });

  it("refuses an EVIDENCE-FREE report from a conversation the reporter opened — the flood primitive", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("flood") });
    const abuser = await createUser({ name: uniq("Flooder") });
    const target = await createUser({ name: uniq("Maal") });
    for (const u of [abuser, target]) {
      await createMembership(u.id, group.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(abuser, [target], "Hej");

    const res = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/reports`,
      abuser,
      { userId: target.id, groupId: group.id },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      "Du kan kun anmelde nogen, der har skrevet i samtalen",
    );
  });

  it("blocks through the USERS domain when asked, and declines the thread", async () => {
    const f = await reportable();
    // Kontakter (D7): a request each way, each with its recipient's unread bell row.
    await admin`
      INSERT INTO contact_requests (from_user_id, to_user_id)
      VALUES (${f.victim.id}, ${f.spammer.id}), (${f.spammer.id}, ${f.victim.id})`;
    await admin`
      INSERT INTO notifications (user_id, notification_type, actor_id)
      VALUES (${f.spammer.id}, ${NOTIFICATION_TYPES.contactRequest}, ${f.victim.id}),
             (${f.victim.id}, ${NOTIFICATION_TYPES.contactRequest}, ${f.spammer.id})`;
    const res = await file(f, {
      userId: f.spammer.id,
      groupId: f.group.id,
      block: true,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<Envelope<{ blocked: boolean; declined: boolean }>>().data).toEqual({
      blocked: true,
      declined: true,
    });

    // `usersRepo.putBlock` is the single writer of dm_blocks (ruling R3).
    const blocks = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM dm_blocks
       WHERE user_id = ${f.victim.id} AND blocked_user_id = ${f.spammer.id}`;
    expect(blocks[0]!.count).toBe(1);

    const seat = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants
       WHERE conversation_id = ${f.conversationId} AND user_id = ${f.victim.id}`;
    expect(seat[0]!.state).toBe("declined");

    // The same bells as `PUT /me/blocks`: the victim's request's row gone from
    // the spammer's, as a withdraw takes it; the spammer's read in the victim's.
    const rows = await admin<{ user_id: number; read: boolean }[]>`
      SELECT user_id::float8 AS user_id, read FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.contactRequest}
         AND user_id IN (${f.victim.id}, ${f.spammer.id})`;
    expect(rows).toEqual([{ user_id: f.victim.id, read: true }]);

    // The spammer cannot tell: their own view is unchanged.
    const theirs = await get(`/api/v1/conversations/${f.conversationId}`, f.spammer);
    expect(theirs.statusCode).toBe(200);
    expect(theirs.body.toLowerCase()).not.toContain("block");
  });

  it("requires an Idempotency-Key and replays under it", async () => {
    const f = await reportable();
    const noKey = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      f.victim,
      { userId: f.spammer.id, groupId: f.group.id },
    );
    expect(noKey.statusCode).toBe(400);

    const key = newKey();
    const body = { userId: f.spammer.id, groupId: f.group.id };
    const first = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      f.victim,
      body,
      { "idempotency-key": key },
    );
    expect(first.statusCode).toBe(201);
    const replay = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      f.victim,
      body,
      { "idempotency-key": key },
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.json<Envelope<unknown>>().meta.idempotentReplay).toBe(true);
    // …and exactly ONE report exists.
    const rows = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect(rows[0]!.count).toBe(1);
  });

  it("is rate limited at 10 a day (quirk D6 / D19)", async () => {
    const f = await reportable();
    for (let i = 0; i < 10; i += 1) {
      const throwaway = await createUser({ name: uniq("Ofre") });
      await admin`
        INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id,
                                group_id, created_at)
        VALUES (${f.conversationId}, ${throwaway.id}, ${f.victim.id},
                ${f.group.id}, now())`;
    }

    const res = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      f.victim,
      { userId: f.spammer.id, groupId: f.group.id },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(429);
    const error = res.json<{ error: { code: string; retryAfter: number | null } }>().error;
    expect(error.code).toBe("rateLimited");
    expect(error.retryAfter).toBeGreaterThan(0);
  });

  it("404s a non-participant", async () => {
    const f = await reportable();
    const missing = await send(
      "POST",
      `/api/v1/conversations/${MISSING_ID}/reports`,
      stranger,
      { userId: f.spammer.id, groupId: f.group.id },
      { "idempotency-key": newKey() },
    );
    const res = await send(
      "POST",
      `/api/v1/conversations/${f.conversationId}/reports`,
      siteAdmin,
      { userId: f.spammer.id, groupId: f.group.id },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(404);
    expect(strip(res.body)).toBe(strip(missing.body));
  });
});

// the group's queue — §2.10 #104 / #105

type Report = {
  id: number;
  status: string;
  reason: string | null;
  reportedUser: { id: number } | null;
  reportedBy: { id: number } | null;
  messages: { createdAt: string; text: string }[];
  messageCount: number;
  handledBy: { id: number } | null;
  handledAt: string | null;
  note: string | null;
  can: { resolve: boolean };
};

describe("GET / PATCH /groups/{ref}/dm-reports", () => {
  interface Queue extends ReportFixture {
    moderator: SeededUser;
    reportId: number;
  }

  async function queued(privacy: "public_group" | "private_group" | "secret_group" = "public_group"): Promise<Queue> {
    const group = await createGroup({ privacyLevel: privacy, slug: uniq("kø") });
    const spammer = await createUser({ name: uniq("Kø Spammer") });
    const victim = await createUser({ name: uniq("Kø Offer") });
    const mod = await createUser({ name: uniq("Kø Vagt") });
    for (const u of [spammer, victim]) await createMembership(u.id, group.id);
    await createMembership(mod.id, group.id, { role: "moderator" });
    for (const u of [spammer, victim, mod]) cookies[u.id] = await signIn(u.id);

    const conversation = await startConversation(spammer, [victim], "Køb mine ting");
    const filed = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/reports`,
      victim,
      { userId: spammer.id, groupId: group.id, reason: "Spam i indbakken" },
      { "idempotency-key": newKey() },
    );
    expect(filed.statusCode).toBe(201);
    const rows = await admin<{ id: number }[]>`
      SELECT id FROM dm_reports WHERE conversation_id = ${conversation.id}`;
    return {
      conversationId: conversation.id,
      spammer,
      victim,
      group,
      moderator: mod,
      reportId: Number(rows[0]!.id),
    };
  }

  it("serves the moderator the frozen snapshot and NOTHING that reaches a message", async () => {
    const q = await queued();
    const res = await get(`/api/v1/groups/${q.group.slug}/dm-reports`, q.moderator);
    expect(res.statusCode).toBe(200);

    const body = res.json<Envelope<Report[]>>();
    const row = body.data.find((r) => r.id === q.reportId)!;
    expect(row.status).toBe("pending");
    expect(row.reason).toBe("Spam i indbakken");
    expect(row.reportedUser?.id).toBe(q.spammer.id);
    expect(row.reportedBy?.id).toBe(q.victim.id);
    expect(row.messages.map((m) => m.text)).toEqual(["Køb mine ting"]);
    expect(row.messageCount).toBe(1);
    expect(row.can.resolve).toBe(true);

    /**
     * §2.10 #104: there is NO PATH FROM HERE TO A MESSAGE. The conversation id
     * is dedupe and audit data and is never serialized; no message id, no
     * ordinal, no HTML, no link.
     */
    expect(res.body).not.toContain("conversationId");
    expect(res.body).not.toContain("messageId");
    expect(res.body).not.toContain("bodyHtml");
    expect(Object.keys(row.messages[0]!).sort()).toEqual(["createdAt", "pictureDescriptions", "text"]);

    // §1.3: cursor-paged, and `meta.pending_total` is gone.
    expect(body.page!.limit).toBeGreaterThan(0);
    expect(res.body).not.toContain("pending_total");
    expect(res.body).not.toContain("pendingTotal");
  });

  it("filters by status and pages on (createdAt DESC, id DESC)", async () => {
    const q = await queued();
    for (let i = 0; i < 3; i += 1) {
      const other = await createUser({ name: uniq("Ekstra Spam") });
      await admin`
        INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id,
                                group_id, status)
        VALUES (${q.conversationId}, ${other.id}, ${q.victim.id}, ${q.group.id}, 'handled')`;
    }

    const pending = await get(
      `/api/v1/groups/${q.group.slug}/dm-reports?status=pending`,
      q.moderator,
    );
    expect(pending.json<Envelope<Report[]>>().data.map((r) => r.id)).toEqual([q.reportId]);

    const handled = await get(
      `/api/v1/groups/${q.group.slug}/dm-reports?status=handled`,
      q.moderator,
    );
    expect(handled.json<Envelope<Report[]>>().data).toHaveLength(3);

    const all = await get(
      `/api/v1/groups/${q.group.slug}/dm-reports?status=all&limit=2`,
      q.moderator,
    );
    const first = all.json<Envelope<Report[]>>();
    expect(first.data).toHaveLength(2);
    expect(first.page!.hasMore).toBe(true);

    const seen = first.data.map((r) => r.id);
    let cursor = first.page!.nextCursor;
    while (cursor) {
      const next = await get(
        `/api/v1/groups/${q.group.slug}/dm-reports?status=all&limit=2&cursor=${encodeURIComponent(cursor)}`,
        q.moderator,
      );
      const page = next.json<Envelope<Report[]>>();
      seen.push(...page.data.map((r) => r.id));
      cursor = page.page!.nextCursor;
    }
    expect(new Set(seen).size).toBe(4);
  });

  /**
   * `reported_user_id <> viewer` IS LOAD-BEARING. A report may only be filed
   * into a group the reporter and the reported user SHARE, so the reported
   * user very often holds the exact role that reads this queue — and would
   * otherwise see the reporter's identity and be able to dismiss their own
   * case.
   */
  it("never shows the reported user their OWN case, however senior they are", async () => {
    const q = await queued();
    await admin`UPDATE memberships SET role = 'admin'
                 WHERE group_id = ${q.group.id} AND user_id = ${q.spammer.id}`;

    const res = await get(
      `/api/v1/groups/${q.group.slug}/dm-reports?status=all`,
      q.spammer,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Report[]>>().data.map((r) => r.id)).not.toContain(q.reportId);

    // And they cannot resolve it either.
    const patch = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.spammer,
      { status: "dismissed" },
    );
    expect(patch.statusCode).toBe(404);
  });

  it("404s a plain member and an anonymous caller, identically to a group with no queue", async () => {
    const q = await queued();
    const missing = await get(`/api/v1/groups/${MISSING_ID}/dm-reports`, q.victim);
    expect(missing.statusCode).toBe(404);

    const member = await get(`/api/v1/groups/${q.group.slug}/dm-reports`, q.victim);
    expect(member.statusCode).toBe(404);
    expect(strip(member.body)).toBe(strip(missing.body));

    const anon = await get(`/api/v1/groups/${q.group.slug}/dm-reports`);
    expect(anon.statusCode).toBe(404);
  });

  /**
   * `dmsRepo.reportGroupGate` grants platform staff explicitly, and states
   * why: a report is filed into a PRIVATE group by two of its members, and
   * staff — who are not members — are exactly who has to read it when the
   * group's own admins are the problem. `group:content` would 404 them before
   * that gate is consulted, which is why this route declares `group:exists`.
   */
  it("lets platform staff read a PRIVATE group's queue without being a member", async () => {
    const q = await queued("private_group");
    const res = await get(`/api/v1/groups/${q.group.slug}/dm-reports`, siteAdmin);
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<Report[]>>().data.map((r) => r.id)).toContain(q.reportId);
  });

  /**
   * THE DOCUMENTED NARROWING. A SECRET group's existence rule refuses a staff
   * non-member at the guard, before `canModerateGroup` runs. That is ruling
   * 3's stated cost (no ambient superuser) and it is asserted so the choice is
   * visible rather than discovered.
   */
  it("does NOT let platform staff reach a SECRET group's queue — the stated cost of ruling 3", async () => {
    const q = await queued("secret_group");
    const res = await get(`/api/v1/groups/${q.group.slug}/dm-reports`, siteAdmin);
    expect(res.statusCode).toBe(404);
    // A member with the moderator role still reads it.
    expect(
      (await get(`/api/v1/groups/${q.group.slug}/dm-reports`, q.moderator)).statusCode,
    ).toBe(200);
  });

  it("resolves a report as handled or dismissed, with a note", async () => {
    const q = await queued();
    const res = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.moderator,
      { status: "handled", note: "Advarsel sendt" },
    );
    expect(res.statusCode).toBe(200);
    const row = res.json<Envelope<Report>>().data;
    expect(row.status).toBe("handled");
    expect(row.note).toBe("Advarsel sendt");
    expect(row.handledBy?.id).toBe(q.moderator.id);
    expect(row.handledAt).not.toBeNull();
    // Resolved, so it can no longer be resolved (D11 both ways below).
    expect(row.can.resolve).toBe(false);
  });

  /**
   * THE C21 DIRECTION OF D11: a capability that says FALSE must mean the route
   * REFUSES. The response above publishes `can.resolve: false`, and the route
   * used to accept the next PATCH anyway — silently rewriting who closed the
   * case, when, and their note, and taking `handled -> dismissed`, which is
   * the "way back" §2.10 #105 says does not exist.
   */
  it("refuses a SECOND resolve on a closed case (409), leaving it exactly as it was", async () => {
    const q = await queued();
    const url = `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`;

    const first = await send("PATCH", url, q.moderator, {
      status: "handled",
      note: "Advarsel givet",
    });
    expect(first.statusCode).toBe(200);
    expect(first.json<Envelope<Report>>().data.can.resolve).toBe(false);

    const second = await send("PATCH", url, q.moderator, {
      status: "dismissed",
      note: "Nej alligevel",
    });
    expect(second.statusCode).toBe(409);
    expect(second.json<{ error: { message: string } }>().error.message).toBe(
      "Anmeldelsen er allerede behandlet.",
    );

    // The closed case is untouched: status, note, and WHO handled it.
    const rows = await admin<
      { status: string; note: string | null; handled_by_id: number | null }[]
    >`SELECT status, note, handled_by_id FROM dm_reports WHERE id = ${q.reportId}`;
    expect(rows[0]!.status).toBe("handled");
    expect(rows[0]!.note).toBe("Advarsel givet");
    expect(Number(rows[0]!.handled_by_id)).toBe(q.moderator.id);
  });

  it("does NOT accept `pending` — there is deliberately no way back (§2.10 #105)", async () => {
    const q = await queued();
    const res = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.moderator,
      { status: "pending" },
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);

    // And there is no destructive verb at all: a group admin cannot delete a
    // private message, because that would erase the victim's own evidence.
    const del = await send(
      "DELETE",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.moderator,
    );
    expect(del.statusCode).toBe(404);
  });

  it("caps the note at 500 characters", async () => {
    const q = await queued();
    const res = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.moderator,
      { status: "dismissed", note: "n".repeat(600) },
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
  });

  it("refuses a denied WRITE with 403, and a missing report with 404", async () => {
    const q = await queued();
    const outsider = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${q.reportId}`,
      q.victim,
      { status: "handled" },
    );
    expect(outsider.statusCode).toBe(403);
    expect(outsider.json<{ error: { message: string } }>().error.message).toBe(
      "Kun gruppens administratorer kan behandle anmeldelser.",
    );

    // The moderation check runs BEFORE the lookup, so the 403 is not an oracle
    // for which report ids exist — a moderator asking for a report that is not
    // theirs gets 404.
    const ghost = await send(
      "PATCH",
      `/api/v1/groups/${q.group.slug}/dm-reports/${MISSING_ID}`,
      q.moderator,
      { status: "handled" },
    );
    expect(ghost.statusCode).toBe(404);
  });
});

// D11 and the 401/403/404 matrix

describe("capabilities and the refusal matrix", () => {
  it("every capability that says TRUE means the route succeeds", async () => {
    const a = await createUser({ name: uniq("Kan A") });
    const b = await createUser({ name: uniq("Kan B") });
    for (const u of [a, b]) {
      await createMembership(u.id, sharedG.id);
      cookies[u.id] = await signIn(u.id);
    }
    const conversation = await startConversation(a, [b], "Alt muligt");
    const view = await get(`/api/v1/conversations/${conversation.id}`, a);
    const can = view.json<Envelope<Conv>>().data.can;

    expect(can).toEqual({
      reply: true,
      accept: true,
      decline: true,
      leave: true,
      mute: true,
      markRead: true,
      markUnread: true,
      // A 1:1 never grows: nobody is added to it, and "Start en gruppe"
      // starts a new conversation instead. Refused below.
      addParticipants: false,
      startGroup: true,
      // A 1:1 has no invite link and nobody to remove (OSO-1713); both are
      // a group conversation's. test/api-v1-conversation-invite-links.test.ts.
      inviteLink: false,
      removeParticipants: false,
      // FALSE, and the route below refuses in the same breath: this is a 1:1,
      // where the label IS the other person.
      rename: false,
      report: true,
      // Neither has the `calls` experiment (OSO-1655): no call button, and
      // the call routes refuse. test/experiments/calls/eligibility.test.ts
      // covers the true side.
      call: false,
      // FALSE on every seat: only a group chat's preview joins (drizzle/0193),
      // and a plain conversation refuses it.
      join: false,
    });

    const refusedJoin = await send("POST", `/api/v1/conversations/${conversation.id}/join`, a);
    expect(refusedJoin.statusCode).toBe(422);

    const refusedRename = await send(
      "PATCH",
      `/api/v1/conversations/${conversation.id}`,
      a,
      { name: "To personer" },
    );
    expect(refusedRename.statusCode).toBe(422);

    expect(can.reply && (await sendMessage(a, conversation.id, "Svar")).statusCode).toBe(201);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/read`, a, {})).statusCode,
    ).toBe(200);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/unread`, a)).statusCode,
    ).toBe(200);
    expect(
      (await send("PATCH", `/api/v1/conversations/${conversation.id}/participation`, a, {
        muted: true,
      })).statusCode,
    ).toBe(200);
    // `addParticipants` false => the route refuses, saying what to do instead.
    const grown = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      a,
      { userIds: [third.id] },
    );
    expect(grown.statusCode).toBe(403);
    expect(grown.json<{ error: { message: string } }>().error.message).toBe(
      "Der kan ikke tilføjes flere til en samtale mellem to. Start en gruppe i stedet.",
    );
    expect((await get(`/api/v1/conversations/${conversation.id}`, a)).json<Envelope<Conv>>().data.participantCount).toBe(2);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/accept`, a)).statusCode,
    ).toBe(200);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/decline`, a)).statusCode,
    ).toBe(200);
    expect(
      (await send("POST", `/api/v1/conversations/${conversation.id}/leave`, a)).statusCode,
    ).toBe(200);
  });

  it("turns can.addParticipants false once the roster is full, and then refuses", async () => {
    const crowd = await createGroup({ privacyLevel: "public_group", slug: uniq("fuld") });
    const host = await createUser({ name: uniq("Vaert") });
    await createMembership(host.id, crowd.id);
    cookies[host.id] = await signIn(host.id);

    const guests: SeededUser[] = [];
    for (let i = 0; i < MAX_PARTICIPANTS; i += 1) {
      const guest = await createUser({ name: `Fuld gaest ${i}` });
      await createMembership(guest.id, crowd.id);
      guests.push(guest);
    }

    const conversation = await startGroupConversation(host, guests.slice(0, MAX_PARTICIPANTS - 1), "Fuldt hus");
    const full = await get(`/api/v1/conversations/${conversation.id}`, host);
    expect(full.json<Envelope<Conv>>().data.participantCount).toBe(MAX_PARTICIPANTS);
    expect(full.json<Envelope<Conv>>().data.can.addParticipants).toBe(false);

    const refused = await send(
      "POST",
      `/api/v1/conversations/${conversation.id}/participants`,
      host,
      { userIds: [guests[MAX_PARTICIPANTS - 1]!.id] },
    );
    expect(refused.statusCode).toBe(422);
    expect(refused.json<{ error: { message: string } }>().error.message).toContain(
      `${MAX_PARTICIPANTS} deltagere`,
    );
  });

  it("answers 401, never 404, for anonymous on every operation", async () => {
    const conversation = await startConversation(me, [peer], "Hej");
    const ids = await messageIds(me, conversation.id, "?limit=1");

    const calls: [string, Promise<Res>][] = [
      ["inbox", get("/api/v1/conversations")],
      ["one", get(`/api/v1/conversations/${conversation.id}`)],
      ["messages", get(`/api/v1/conversations/${conversation.id}/messages`)],
      ["targets", get(`/api/v1/conversations/${conversation.id}/report-targets`)],
      ["reactors", get(`/api/v1/messages/${ids[0]}/reactions`)],
      ["create", send("POST", "/api/v1/conversations", null, {
        recipientUserIds: [peer.id],
        bodyMarkdown: "Hej",
      }, { "idempotency-key": newKey() })],
      ["send", send("POST", `/api/v1/conversations/${conversation.id}/messages`, null, {
        bodyMarkdown: "Hej",
      }, { "idempotency-key": newKey() })],
      ["read", send("POST", `/api/v1/conversations/${conversation.id}/read`, null, {})],
      ["unread", send("POST", `/api/v1/conversations/${conversation.id}/unread`, null)],
      ["mute", send("PATCH", `/api/v1/conversations/${conversation.id}/participation`, null, {
        muted: true,
      })],
      ["accept", send("POST", `/api/v1/conversations/${conversation.id}/accept`, null)],
      ["rename", send("PATCH", `/api/v1/conversations/${conversation.id}`, null, {
        name: "Anonymt",
      })],
      ["react", send("PUT", `/api/v1/messages/${ids[0]}/reactions/${encodeURIComponent("👍")}`, null)],
      ["delete message", send("DELETE", `/api/v1/messages/${ids[0]}`, null)],
    ];

    for (const [label, call] of calls) {
      const res = await call;
      expect(res.statusCode, label).toBe(401);
      expect(res.json<{ error: { code: string } }>().error.code, label).toBe(
        "unauthenticated",
      );
    }
  });
});
