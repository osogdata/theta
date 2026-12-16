import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { db } from "../src/db/client.ts";
import { ownPostExcluded, postContainerVisible, publishedSql } from "../src/db/visibility.ts";
import {
  ANONYMOUS,
  txSql,
  withData,
  withReplicaData,
  type DataContext,
  type Viewer,
} from "../src/data/context.ts";
import { groupActivityMarker } from "../src/data/groups.ts";
import {
  NOTIFICATION_GROUP_MEMBER_LIMIT,
  notificationCollapsedPage,
  unreadNotificationCount,
  type NotificationGroupRow,
  type NotificationPage,
} from "../src/data/notifications.ts";
import type { CursorPosition } from "../src/http/cursor.ts";
import { timestampKey } from "../src/http/cursor.ts";
import {
  BELL_TYPE_IDS,
  GROUPABLE_BY_EVENT_TYPE_IDS,
  GROUPABLE_BY_GROUP_TYPE_IDS,
  GROUPABLE_BY_POST_TYPE_IDS,
  GROUPABLE_BY_TYPE_TYPE_IDS,
  GROUPABLE_TYPE_IDS,
  NOTIFICATION_TYPES as T,
} from "../src/modules/notifications/types.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  type SeededUser,
} from "./factories.ts";

/**
 * THE THREE HOT POLL STATEMENTS, RAW postgres.js AGAINST THEIR DRIZZLE ORIGINALS.
 *
 * `unreadNotificationCount`, `notificationCollapsedPage` and
 * `groupActivityMarker` were moved from Drizzle's `sql` to postgres.js tagged
 * templates because building them cost more Node CPU than running them. The
 * Drizzle versions they replaced are kept below, verbatim, as the reference:
 * every case here runs both in the same transaction and wants the same rows,
 * in the same order, with the same JS types. A change to one is a change to
 * the other, and this file is where that shows.
 *
 * The marker's reference is built from the LIVE visibility helpers, and its
 * SQL text is compared too, so a change to `eventListed` or its neighbours
 * fails here even where the seeded rows would not notice.
 */

// ---------------------------------------------------------------------------
// The Drizzle reference implementations, as they were before the move.
// ---------------------------------------------------------------------------

function numberList(values: readonly number[]): SQL {
  if (values.length === 0) return sql`(NULL)`;
  return sql`(${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )})`;
}

function collapseKeyDrizzle(): SQL {
  const byRoot = sql`(n.root_post_id IS NOT NULL AND n.notification_type IN ${numberList([...GROUPABLE_TYPE_IDS])})`;
  const byPost = sql`(n.notification_type IN ${numberList([...GROUPABLE_BY_POST_TYPE_IDS])})`;
  const byEvent = sql`(n.data->>'event_id' IS NOT NULL AND n.notification_type IN ${numberList([...GROUPABLE_BY_EVENT_TYPE_IDS])})`;
  const byType = sql`(n.notification_type IN ${numberList([...GROUPABLE_BY_TYPE_TYPE_IDS])})`;
  const byGroup = sql`(n.group_id IS NOT NULL AND n.notification_type IN ${numberList([...GROUPABLE_BY_GROUP_TYPE_IDS])})`;
  const collapsible = sql`(${byRoot} OR ${byEvent} OR ${byType} OR ${byGroup})`;
  return sql`
        CASE WHEN ${collapsible} THEN NULL ELSE n.id END,
        CASE WHEN ${byRoot} THEN n.root_post_id END,
        CASE WHEN ${collapsible} THEN n.notification_type END,
        CASE WHEN ${byRoot} AND ${byPost} THEN n.post_id END,
        CASE WHEN ${byEvent} THEN n.data->>'event_id' END,
        CASE WHEN ${byType} THEN n.read END,
        CASE WHEN ${byGroup} THEN n.group_id END,
        CASE WHEN ${byGroup} THEN n.read END`;
}

async function unreadNotificationCountDrizzle(
  ctx: DataContext,
  userId: number,
  opts: { types?: readonly number[] | null } = {},
): Promise<number> {
  const types = opts.types === undefined ? BELL_TYPE_IDS : opts.types;
  if (types !== null && types.length === 0) return 0;
  const raw = await ctx.tx.execute(sql`
    SELECT count(*)::int AS count
    FROM (
      SELECT 1
      FROM notifications n
      WHERE n.user_id = ${userId}
        AND n.read = false
        ${types === null ? sql`` : sql`AND n.notification_type IN ${numberList([...types])} AND n.in_bell`}
      GROUP BY ${collapseKeyDrizzle()}
    ) g
  `);
  const row = (raw as unknown as Record<string, unknown>[])[0];
  return row ? Number(row["count"]) : 0;
}

type PageOpts = {
  types: readonly number[];
  unreadOnly: boolean;
  limit: number;
  after: CursorPosition | null;
};

async function notificationCollapsedPageDrizzle(
  ctx: DataContext,
  opts: PageOpts,
): Promise<NotificationPage> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null || opts.types.length === 0) {
    return { rows: [], hasMore: false, last: null };
  }
  const fetch = opts.limit + 1;
  const raw = await ctx.tx.execute(sql`
    SELECT g.primary_id, g.member_ids, g.notification_count, g.unread_count,
           g.all_read, g.max_created_at_text
    FROM (
      SELECT
        max(n.created_at)                                            AS max_created_at,
        max(n.created_at)::text                                      AS max_created_at_text,
        (array_agg(n.id ORDER BY n.created_at DESC, n.id DESC))[1]   AS primary_id,
        (array_agg(n.id ORDER BY n.created_at DESC, n.id DESC))[1:${NOTIFICATION_GROUP_MEMBER_LIMIT}]
                                                                     AS member_ids,
        count(*)::int                                                AS notification_count,
        count(*) FILTER (WHERE NOT n.read)::int                      AS unread_count,
        bool_and(n.read)                                             AS all_read
      FROM notifications n
      WHERE n.user_id = ${viewerId}
        AND n.notification_type IN ${numberList(opts.types)}
        AND n.in_bell
        ${opts.unreadOnly ? sql`AND n.read = false` : sql``}
      GROUP BY ${collapseKeyDrizzle()}
    ) g
    ${
      opts.after
        ? sql`WHERE (g.max_created_at, g.primary_id) < (${opts.after.key}::timestamptz, ${opts.after.id})`
        : sql``
    }
    ORDER BY g.max_created_at DESC, g.primary_id DESC
    LIMIT ${fetch}
  `);
  const all = (raw as unknown as Record<string, unknown>[]).map(
    (row): NotificationGroupRow => ({
      primaryId: Number(row["primary_id"]),
      memberIds: ((row["member_ids"] as unknown[]) ?? []).map(Number),
      notificationCount: Number(row["notification_count"]),
      unreadCount: Number(row["unread_count"]),
      allRead: row["all_read"] === true,
      maxCreatedAt: String(row["max_created_at_text"]),
    }),
  );
  const hasMore = all.length > opts.limit;
  const rows = hasMore ? all.slice(0, opts.limit) : all;
  const tail = rows.at(-1);
  return {
    rows,
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.maxCreatedAt), id: tail.primaryId }
      : null,
  };
}

function groupActivityMarkerSqlDrizzle(viewerId: number): SQL {
  return sql`
    SELECT left(md5(x.id::text || ':' || x.created_at::text), 16) AS marker
      FROM (
        SELECT m.group_id FROM memberships m WHERE m.user_id = ${viewerId} AND m.status = 'active'
        -- OSO-1524: a followed group's count under Følger is read again too.
        UNION SELECT f.group_id FROM group_follows f WHERE f.user_id = ${viewerId}
      ) m
      JOIN groups mg ON mg.id = m.group_id AND mg.deleted_at IS NULL
      CROSS JOIN LATERAL (
        SELECT p.id, p.created_at FROM posts p
         WHERE p.group_id = m.group_id
           AND p.deleted_at IS NULL
           AND p.parent_id IS NULL
           AND p.hidden_at IS NULL
           AND ${ownPostExcluded(viewerId)}
           AND ${postContainerVisible(sql`p.container_type`, sql`p.container_id`, viewerId)}
           AND ${publishedSql("p", viewerId)}
         ORDER BY p.created_at DESC
         LIMIT 1
      ) x
     ORDER BY x.created_at DESC, x.id DESC
     LIMIT 1
  `;
}

async function groupActivityMarkerDrizzle(ctx: DataContext): Promise<string | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;
  const rows = (await ctx.tx.execute(
    groupActivityMarkerSqlDrizzle(viewerId),
  )) as unknown as Array<{ marker: string }>;
  return rows[0]?.marker ?? null;
}

// ---------------------------------------------------------------------------

const viewerOf = (u: SeededUser | null): Viewer =>
  u == null ? ANONYMOUS : { id: u.id, isStaff: false };

let ada: SeededUser; // the recipient / member
let bob: SeededUser; // signed in, an outsider to Ada's rows and groups
let cy: SeededUser; // a follower of a public group, nothing else
let dee: SeededUser; // the author of most posts
let publicGroup: number;
let privateGroup: number;

async function notify(input: {
  userId: number;
  type: number;
  at: string;
  read?: boolean;
  inBell?: boolean;
  groupId?: number | null;
  rootPostId?: number | null;
  postId?: number | null;
  data?: Record<string, unknown>;
}): Promise<void> {
  await admin`
    INSERT INTO notifications (user_id, notification_type, actor_id, group_id,
                               root_post_id, post_id, read, in_bell, data, created_at)
    VALUES (${input.userId}, ${input.type}, ${dee.id}, ${input.groupId ?? null},
            ${input.rootPostId ?? null}, ${input.postId ?? null}, ${input.read ?? false},
            ${input.inBell ?? true}, ${admin.json((input.data ?? {}) as never)},
            ${input.at}::timestamptz)`;
}

beforeAll(async () => {
  ada = await createUser({ name: "Ada Eksempel" });
  bob = await createUser({ name: "Bob Eksempel" });
  cy = await createUser({ name: "Cy Eksempel" });
  dee = await createUser({ name: "Dee Eksempel" });
  publicGroup = (await createGroup({ privacyLevel: "public_group" })).id;
  privateGroup = (await createGroup({ privacyLevel: "private_group" })).id;
  await createMembership(ada.id, publicGroup);
  await createMembership(ada.id, privateGroup);
  await createMembership(dee.id, publicGroup);
  await createMembership(dee.id, privateGroup);
  await admin`INSERT INTO group_follows (user_id, group_id) VALUES (${cy.id}, ${publicGroup})`;

  // Posts for the root/post keys of Ada's notifications.
  const roots: number[] = [];
  for (let i = 0; i < 4; i++) {
    roots.push(await createPost({ groupId: publicGroup, authorId: ada.id, bodyRaw: `Rod ${i}` }));
  }
  const comments: number[] = [];
  for (let i = 0; i < 6; i++) {
    comments.push(
      await createPost({ groupId: publicGroup, authorId: dee.id, bodyRaw: `Svar ${i}`, parentId: roots[i % 4]! }),
    );
  }

  // Ada's bell: every collapse family, read and unread, in and out of the
  // bell, distinct times and two exact ties (the cursor's id tiebreak).
  let minute = 0;
  const at = (tie = false) => {
    if (!tie) minute += 1;
    return `2026-11-20 10:${String(minute).padStart(2, "0")}:00.123456+00`;
  };
  for (let i = 0; i < 6; i++) {
    // replies, collapsing by root post
    await notify({ userId: ada.id, type: T.reply, at: at(), read: i % 3 === 0, groupId: publicGroup, rootPostId: roots[i % 4]!, postId: comments[i]! });
  }
  for (let i = 0; i < 5; i++) {
    // reactions, collapsing by root post AND the specific post
    await notify({ userId: ada.id, type: T.reaction, at: at(i === 2), read: i === 4, groupId: publicGroup, rootPostId: roots[i % 2]!, postId: comments[i % 3]! });
  }
  for (let i = 0; i < 4; i++) {
    // event sign-ups, collapsing by data->>'event_id'
    await notify({ userId: ada.id, type: T.eventRsvp, at: at(), read: i === 1, data: { event_id: 100 + (i % 2) } });
  }
  for (let i = 0; i < 4; i++) {
    // invitee joined: by type, split by read state
    await notify({ userId: ada.id, type: T.inviteeJoined, at: at(i === 3), read: i % 2 === 0 });
  }
  for (let i = 0; i < 4; i++) {
    // joined via sub-group: by group, split by read state
    await notify({ userId: ada.id, type: T.joinedViaSubGroup, at: at(), read: i === 0, groupId: i < 2 ? publicGroup : privateGroup });
  }
  for (let i = 0; i < 5; i++) {
    // never collapses
    await notify({ userId: ada.id, type: T.membershipApproved, at: at(), read: i === 0, groupId: publicGroup });
  }
  // A reply with no root post: the root family needs one, so it stands alone.
  await notify({ userId: ada.id, type: T.reply, at: at(), postId: comments[0]! });
  // Out of the bell: counted only by `types: null`.
  await notify({ userId: ada.id, type: T.reply, at: at(), inBell: false, groupId: publicGroup, rootPostId: roots[3]!, postId: comments[3]! });
  // Not a bell type at all.
  await notify({ userId: ada.id, type: T.directMessage, at: at() });
  // Bob's own few, so the outsider is not looking at an empty table.
  await notify({ userId: bob.id, type: T.reply, at: at(), groupId: publicGroup, rootPostId: roots[0]!, postId: comments[0]! });
  await notify({ userId: bob.id, type: T.membershipApproved, at: at(), read: true });
});

afterAll(async () => {
  await closeFactories();
});

describe("txSql: the raw statements run on the request's transaction", () => {
  it("sees the viewer set_config pinned, on the same backend as Drizzle", async () => {
    for (const u of [ada, null]) {
      await withData(viewerOf(u), async (ctx) => {
        const [raw] = await txSql(ctx)<{ v: string; pid: number; started: string }[]>`
          SELECT current_setting('app.user_id', true) AS v, pg_backend_pid() AS pid,
                 now()::text AS started`;
        const drz = (await ctx.tx.execute(
          sql`SELECT pg_backend_pid() AS pid, now()::text AS started`,
        )) as unknown as Array<{ pid: number; started: string }>;
        expect(raw!.v).toBe(u == null ? "" : String(u.id));
        expect(raw!.pid).toBe(drz[0]!.pid);
        // `now()` is the transaction's start: the same value means the same transaction.
        expect(raw!.started).toBe(drz[0]!.started);
      });
    }
  });

  it("refuses a handle that is not a transaction (the pool)", () => {
    const ctx = { viewer: ANONYMOUS, tx: db } as unknown as DataContext;
    expect(() => txSql(ctx)).toThrow(/not a transaction/);
  });

  it.skipIf(process.env.DATABASE_TRANSACTION_POOLING === "1")(
    "prepares the statements (named, on this connection)",
    async () => {
      await withData(viewerOf(ada), async (ctx) => {
        await unreadNotificationCount(ctx, ada.id);
        await notificationCollapsedPage(ctx, { types: BELL_TYPE_IDS, unreadOnly: false, limit: 5, after: null });
        await groupActivityMarker(ctx);
        const rows = await txSql(ctx)<{ statement: string }[]>`SELECT statement FROM pg_prepared_statements`;
        const texts = rows.map((r) => r.statement);
        expect(texts.some((s) => s.includes("SELECT count(*)::int AS count") && s.includes("= ANY("))).toBe(true);
        expect(texts.some((s) => s.includes("max_created_at_text") && s.includes("= ANY("))).toBe(true);
        expect(texts.some((s) => s.includes("AS marker") && s.includes("pcv.is_private"))).toBe(true);
      });
    },
  );
});

describe("unreadNotificationCount: raw = Drizzle", () => {
  const typeCases: Array<[string, { types?: readonly number[] | null }]> = [
    ["default (bell)", {}],
    ["types: null (every unread row)", { types: null }],
    ["one type", { types: [T.reaction] }],
    ["no types", { types: [] }],
    ["a type with no rows", { types: [T.eventFull] }],
  ];

  for (const [who, pick] of [
    ["the recipient", () => ada],
    ["an outsider", () => bob],
    ["anonymous", () => null],
  ] as const) {
    for (const [label, opts] of typeCases) {
      it(`${who}, ${label}`, async () => {
        await withData(viewerOf(pick()), async (ctx) => {
          const raw = await unreadNotificationCount(ctx, ada.id, opts);
          const drz = await unreadNotificationCountDrizzle(ctx, ada.id, opts);
          expect(raw).toStrictEqual(drz);
          expect(typeof raw).toBe("number");
        });
      });
    }
  }

  it("the recipient's count is not trivially zero (the seed reaches every family)", async () => {
    const n = await withData(viewerOf(ada), (ctx) => unreadNotificationCount(ctx, ada.id));
    const all = await withData(viewerOf(ada), (ctx) => unreadNotificationCount(ctx, ada.id, { types: null }));
    expect(n).toBeGreaterThan(5);
    expect(all).toBeGreaterThan(n);
  });

  it("on the read pool too", async () => {
    await withReplicaData(viewerOf(ada), async (ctx) => {
      expect(await unreadNotificationCount(ctx, ada.id)).toStrictEqual(
        await unreadNotificationCountDrizzle(ctx, ada.id),
      );
    });
  });
});

describe("notificationCollapsedPage: raw = Drizzle", () => {
  /** Walk every page with both, comparing each page as it comes. */
  async function walk(viewer: Viewer, base: Omit<PageOpts, "after">): Promise<NotificationGroupRow[]> {
    return withData(viewer, async (ctx) => {
      const seen: NotificationGroupRow[] = [];
      let after: CursorPosition | null = null;
      for (let page = 0; page < 50; page++) {
        const raw = await notificationCollapsedPage(ctx, { ...base, after });
        const drz = await notificationCollapsedPageDrizzle(ctx, { ...base, after });
        expect(raw).toStrictEqual(drz);
        seen.push(...raw.rows);
        if (!raw.hasMore) return seen;
        after = raw.last;
      }
      throw new Error("pagination did not end");
    });
  }

  for (const unreadOnly of [false, true]) {
    for (const limit of [3, 100]) {
      it(`the recipient, unreadOnly=${unreadOnly}, limit ${limit}`, async () => {
        const rows = await walk(viewerOf(ada), { types: BELL_TYPE_IDS, unreadOnly, limit });
        expect(rows.length).toBeGreaterThan(5);
        // JS types, field by field (toStrictEqual already compared values).
        const first = rows[0]!;
        expect(typeof first.primaryId).toBe("number");
        expect(first.memberIds.every((id) => typeof id === "number")).toBe(true);
        expect(typeof first.maxCreatedAt).toBe("string");
        // Postgres's own text at the column's precision (microseconds), not a
        // JS Date, which would have cut it to milliseconds. (Under postgres.js
        // 3.x the seed itself was cut to .123: it sent a string bound for a
        // timestamptz through `new Date(x).toISOString()`. 4.x sends it as is.)
        expect(first.maxCreatedAt).toMatch(/^2026-11-20 10:\d\d:00\.123456\+00$/);
      });
    }
  }

  it("the pages are disjoint and complete (limit 3 walks to the same rows as limit 100)", async () => {
    const small = await walk(viewerOf(ada), { types: BELL_TYPE_IDS, unreadOnly: false, limit: 3 });
    const big = await walk(viewerOf(ada), { types: BELL_TYPE_IDS, unreadOnly: false, limit: 100 });
    expect(small).toStrictEqual(big);
  });

  it("a narrower type list", async () => {
    await walk(viewerOf(ada), { types: [T.reaction, T.inviteeJoined], unreadOnly: false, limit: 2 });
  });

  it("an outsider gets their own page, and both agree", async () => {
    const rows = await walk(viewerOf(bob), { types: BELL_TYPE_IDS, unreadOnly: false, limit: 3 });
    expect(rows.length).toBe(2);
  });

  it("empty results: anonymous, no types, a type with no rows", async () => {
    expect(await walk(viewerOf(null), { types: BELL_TYPE_IDS, unreadOnly: false, limit: 3 })).toStrictEqual([]);
    expect(await walk(viewerOf(ada), { types: [], unreadOnly: false, limit: 3 })).toStrictEqual([]);
    expect(await walk(viewerOf(cy), { types: BELL_TYPE_IDS, unreadOnly: true, limit: 3 })).toStrictEqual([]);
    expect(await walk(viewerOf(ada), { types: [T.eventFull], unreadOnly: false, limit: 3 })).toStrictEqual([]);
  });

  it("a cursor past the end", async () => {
    await withData(viewerOf(ada), async (ctx) => {
      const after: CursorPosition = { unpinned: true, key: timestampKey("2000-01-01 00:00:00+00"), id: 1 };
      const opts = { types: BELL_TYPE_IDS, unreadOnly: false, limit: 3, after };
      const raw = await notificationCollapsedPage(ctx, opts);
      expect(raw).toStrictEqual(await notificationCollapsedPageDrizzle(ctx, opts));
      expect(raw.rows).toStrictEqual([]);
    });
  });

  it("on the read pool too", async () => {
    await withReplicaData(viewerOf(ada), async (ctx) => {
      const opts = { types: BELL_TYPE_IDS, unreadOnly: false, limit: 4, after: null };
      expect(await notificationCollapsedPage(ctx, opts)).toStrictEqual(
        await notificationCollapsedPageDrizzle(ctx, opts),
      );
    });
  });
});

describe("groupActivityMarker: raw = Drizzle", () => {
  /** Every viewer we know, compared; returns what the raw one said. */
  async function compareAll(): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {};
    for (const [name, u] of [["ada", ada], ["bob", bob], ["cy", cy], ["dee", dee], ["anon", null]] as const) {
      out[name] = await withData(viewerOf(u), async (ctx) => {
        const raw = await groupActivityMarker(ctx);
        expect(raw).toStrictEqual(await groupActivityMarkerDrizzle(ctx));
        return raw;
      });
    }
    return out;
  }

  /** Make `postId` the newest post anywhere, so it is what the marker must name. */
  async function newest(postId: number): Promise<void> {
    await admin`UPDATE posts SET created_at = now() + interval '1 hour' * (SELECT count(*) FROM posts) WHERE id = ${postId}`;
  }

  it("SQL text: the raw statement is the Drizzle one, character for character (bar whitespace)", async () => {
    const dialect = new PgDialect({ casing: "snake_case" });
    const expected = dialect.sqlToQuery(groupActivityMarkerSqlDrizzle(ada.id)).sql;
    // postgres.js 4.x: a query's text is `statement.string` once it has run.
    type Captured = { statement?: { string?: string } | null };
    let captured: Captured | undefined;
    await withData(viewerOf(ada), async (ctx) => {
      const real = txSql(ctx) as unknown as (...a: unknown[]) => Captured;
      const client = Object.assign((...a: unknown[]) => (captured = real(...a)), { unsafe: () => {} });
      // Inherits from the real transaction, so src/db/tx-sql.ts still sees a PgTransaction.
      const tx = Object.create(ctx.tx, { session: { value: { client } } });
      await groupActivityMarker({ ...ctx, tx } as unknown as DataContext);
    });
    const norm = (s: string) =>
      s.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const text = captured?.statement?.string;
    expect(text).toBeDefined();
    expect(norm(text!)).toBe(norm(expected));
  });

  it("member, non-member, follower, author, anonymous: across a series of posts", async () => {
    // Nothing posted yet by anybody else: the marker reads the seeded roots
    // (Ada's own, so not Ada's), and Dee's comments are not top-level.
    let m = await compareAll();
    expect(m["anon"]).toBeNull();
    expect(m["bob"]).toBeNull();

    // A public-group post by Dee: moves Ada (member) and Cy (follower).
    const pub = await createPost({ groupId: publicGroup, authorId: dee.id, bodyRaw: "Offentligt" });
    await newest(pub);
    m = await compareAll();
    expect(m["ada"]).not.toBeNull();
    expect(m["cy"]).toBe(m["ada"]);

    // A private-group post: Ada's marker moves, Cy's (follower of the public
    // one only) and Bob's do not.
    const before = m;
    const priv = await createPost({ groupId: privateGroup, authorId: dee.id, bodyRaw: "Privat" });
    await newest(priv);
    m = await compareAll();
    expect(m["ada"]).not.toBe(before["ada"]);
    expect(m["cy"]).toBe(before["cy"]);
    expect(m["bob"]).toBeNull();

    // Ada's own post is not activity for Ada.
    const own = await createPost({ groupId: privateGroup, authorId: ada.id, bodyRaw: "Mit eget" });
    await newest(own);
    const afterOwn = await compareAll();
    expect(afterOwn["ada"]).toBe(m["ada"]);

    // An unpublished post (waiting on a transcode) and a hidden one move nobody.
    const pending = await createPost({ groupId: publicGroup, authorId: dee.id, bodyRaw: "Venter" });
    await admin`UPDATE posts SET published_at = NULL WHERE id = ${pending}`;
    await newest(pending);
    const hidden = await createPost({ groupId: publicGroup, authorId: dee.id, bodyRaw: "Skjult" });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;
    await newest(hidden);
    const afterPending = await compareAll();
    expect(afterPending["ada"]).toBe(afterOwn["ada"]);
    expect(afterPending["cy"]).toBe(afterOwn["cy"]);
  });

  it("event posts: a private event, a public one, an invite-only one", async () => {
    const mkEvent = async (isPrivate: boolean, groupId: number, extra: { inviteOnly?: boolean } = {}) => {
      const [e] = await admin<{ id: number }[]>`
        INSERT INTO events (author_id, title, starts_at, is_private, invite_only)
        VALUES (${dee.id}, 'Begivenhed', now() + interval '3 days', ${isPrivate}, ${extra.inviteOnly ?? false})
        RETURNING id`;
      const id = Number(e!.id);
      await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${groupId})`;
      return id;
    };
    const eventPost = async (eventId: number, groupId: number) => {
      const [p] = await admin<{ id: number }[]>`
        INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at)
        VALUES ('event', ${eventId}, ${groupId}, ${dee.id}, 'I begivenheden', '<p>I begivenheden</p>', now())
        RETURNING id`;
      const id = Number(p!.id);
      await newest(id);
      return id;
    };

    const privEvent = await mkEvent(true, privateGroup);
    await eventPost(privEvent, privateGroup);
    await compareAll();

    const pubEvent = await mkEvent(false, publicGroup);
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${pubEvent}, ${cy.id}, 'going')`;
    await eventPost(pubEvent, publicGroup);
    await compareAll();

    // A private event in the PUBLIC group, invite-only, Cy invited by address:
    // only the invitee arm admits Cy.
    const invited = await mkEvent(true, publicGroup, { inviteOnly: true });
    await admin`INSERT INTO event_invitees (event_id, email) VALUES (${invited}, ${cy.email.toLowerCase()})`;
    await eventPost(invited, publicGroup);
    await compareAll();

    // A private event in the public group, nobody invited: Cy is not a member.
    const closed = await mkEvent(true, publicGroup);
    await eventPost(closed, publicGroup);
    await compareAll();
  });

  it("a deleted group drops out for both", async () => {
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${privateGroup}`;
    try {
      await compareAll();
    } finally {
      await admin`UPDATE groups SET deleted_at = NULL WHERE id = ${privateGroup}`;
    }
  });

  it("on the read pool too", async () => {
    await withReplicaData(viewerOf(ada), async (ctx) => {
      expect(await groupActivityMarker(ctx)).toStrictEqual(await groupActivityMarkerDrizzle(ctx));
    });
  });
});
