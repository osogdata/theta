import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withData, type DataContext } from "../src/data/context.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories } from "./factories.ts";
import { buildWorld, type World } from "./acl-world.ts";

/**
 * Attacking the backstop.
 *
 * The permission matrix proves the REPOSITORY layer filters correctly. This
 * file proves the layer underneath it does too — that a repository which
 * FORGETS the predicate returns zero rows instead of everything, which is the
 * exact failure PR #107 shipped.
 *
 * So every query below is deliberately UNGUARDED: raw SQL, no
 * `src/db/visibility.ts` predicate, run inside a real request transaction.
 * Anything that comes back came back because Postgres allowed it.
 */

let app: FastifyInstance;
let world: World;

/** The unguarded reads, one per protected relation. */
const UNGUARDED = {
  posts: sql`select id, body_raw from posts order by id`,
  groups: sql`select id, legacy_slug as slug from groups order by id`,
  post_attachments: sql`select id, post_id from post_attachments order by id`,
  conversations: sql`select id from conversations order by id`,
  messages: sql`select id, conversation_id from messages order by id`,
  reactions: sql`select id, post_id from reactions order by id`,
  notifications: sql`select id, user_id from notifications order by id`,
  // Relations with NO policy — the demonstration below is what "no backstop"
  // costs when a repository forgets.
  memberships: sql`select id, group_id, application_answers::text as answers from memberships order by id`,
  documents: sql`select id, group_id, title from documents order by id`,
  document_folders: sql`select id, group_id, name from document_folders order by id`,
  events: sql`select id, title from events order by id`,
  moderation_flags: sql`select id, group_id, reason from moderation_flags order by id`,
  moderation_words: sql`select id, group_id, word from moderation_words order by id`,
  invites: sql`select id, group_id, email from invites order by id`,
  conversation_participants: sql`select id, conversation_id, user_id from conversation_participants order by id`,
  message_reactions: sql`select id, message_id from message_reactions order by id`,
  user_profiles: sql`select user_id, mitid_cpr_hash from user_profiles order by user_id`,
  sessions: sql`select id, user_id, token_hash from sessions order by id`,
} as const;

beforeAll(async () => {
  app = await buildServer();

  /**
   * A route that does what a careless repository would do: raw table access
   * inside `request.data()`, with no viewer predicate anywhere. It exists only
   * here — registering it proves the claim at the HTTP boundary rather than in
   * a unit test that could be running under different plumbing.
   */
  /**
   * THE SAME IDEA FOR A WRITE, and it exists for ruling O-20a.
   *
   * drizzle/0017 widened `memberships_update` and `memberships_delete` with a
   * moderator arm, which is a REAL GRANT of database authority — a group
   * moderator can now ban and expel where they previously could not. A
   * migration that only proves the positive case is how a policy comes to
   * admit everybody, so this route runs the raw statement with NO application
   * check anywhere and reports how many rows it touched. Everything the
   * matrix below asserts is Postgres' answer, not a handler's.
   */
  /**
   * The same for the two MODERATION tables, whose policies drizzle/0017 SPLIT
   * 0006 gave them `FOR ALL USING
   * (app_can_see_group_content …)`, so at the database level any ordinary
   * member could set a verdict on a flag or edit the wordlist. Reading stays
   * group content; writing is a moderator's. This route is how that is proved
   * without a route in the way.
   */
  app.get("/__unguarded-moderation/:op/:id", async (request, reply) => {
    const { op, id } = request.params as {
      op: "verdict" | "add-word" | "drop-word" | "file";
      id: string;
    };
    const target = Number(id);
    const viewer = request.viewer.id;
    const statement =
      op === "verdict"
        ? sql`update moderation_flags set status = 'dismissed', review_note = 'zqprobe'
               where id = ${target} returning id`
        : op === "drop-word"
          ? sql`delete from moderation_words where id = ${target} returning id`
          : op === "file"
            ? sql`insert into moderation_flags (post_id, group_id, flagged_by_id, status, reason)
                   select p.id, p.group_id, ${viewer}, 'pending', 'zqprobefiled'
                     from posts p where p.id = ${target}
                   returning id`
            : sql`insert into moderation_words (group_id, word)
                   values (${target}, ${`zqprobe${Math.random().toString(36).slice(2, 8)}`})
                   returning id`;
    const rows = await request.data(async (ctx: DataContext) =>
      ctx.tx.execute(statement),
    );
    return reply.send({ affected: [...rows].length });
  });

  app.get("/__unguarded-write/:op/:membershipId", async (request, reply) => {
    const { op, membershipId } = request.params as {
      op: "update" | "delete" | "promote";
      membershipId: string;
    };
    const id = Number(membershipId);
    const statement =
      op === "delete"
        ? sql`delete from memberships where id = ${id} returning id`
        : op === "promote"
          ? sql`update memberships set role = 'admin' where id = ${id} returning id`
          : sql`update memberships set status = 'banned', ban_reason = 'zqrlsprobe'
                 where id = ${id} returning id`;
    const rows = await request.data(async (ctx: DataContext) =>
      ctx.tx.execute(statement),
    );
    return reply.send({ affected: [...rows].length });
  });

  app.get("/__unguarded/:table", async (request, reply) => {
    const table = (request.params as { table: keyof typeof UNGUARDED }).table;
    const query = UNGUARDED[table];
    if (!query) return reply.code(404).send({});
    const rows = await request.data(async (ctx: DataContext) =>
      ctx.tx.execute(query),
    );
    return reply.send({ rows: [...rows] });
  });

  await app.ready();
  world = await buildWorld(app);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await closeFactories();
});

async function unguarded(
  table: keyof typeof UNGUARDED,
  cookie: string | null,
): Promise<Array<Record<string, unknown>>> {
  const res = await app.inject({
    method: "GET",
    url: `/__unguarded/${table}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });
  expect(res.statusCode, `unguarded ${table}`).toBe(200);
  return res.json<{ rows: Array<Record<string, unknown>> }>().rows;
}

describe("RLS engages when the repository layer is bypassed", () => {
  it("refuses private and secret posts to an anonymous request", async () => {
    const rows = await unguarded("posts", null);
    const bodies = rows.map((r) => String(r.body_raw)).join(" ");

    expect(rows.length, "anonymous saw rows at all").toBeGreaterThan(0);
    expect(bodies).toContain("zqpubpost");
    for (const token of [
      "zqprivpost",
      "zqsecpost",
      "zqparentpost",
      "zqchildpost",
      "zqprivcomment",
      "zqseccomment",
    ]) {
      expect(bodies, `anonymous read ${token} through an unguarded query`).not.toContain(
        token,
      );
    }
  });

  it("refuses private and secret posts to a signed-in non-member", async () => {
    const bodies = (await unguarded("posts", world.actor.outsider!.cookie))
      .map((r) => String(r.body_raw))
      .join(" ");
    expect(bodies).toContain("zqpubpost");
    for (const token of ["zqprivpost", "zqsecpost", "zqchildpost"]) {
      expect(bodies, `outsider read ${token}`).not.toContain(token);
    }
  });

  it("refuses them to a PENDING applicant, a BANNED and an EXPELLED member", async () => {
    for (const key of ["pending", "banned", "expelled"]) {
      const bodies = (await unguarded("posts", world.actor[key]!.cookie))
        .map((r) => String(r.body_raw))
        .join(" ");
      expect(bodies, `${key} lost public access`).toContain("zqpubpost");
      for (const token of ["zqprivpost", "zqsecpost"]) {
        expect(bodies, `${key} read ${token} through an unguarded query`).not.toContain(
          token,
        );
      }
    }
  });

  it("admits them to an ACTIVE member", async () => {
    const bodies = (await unguarded("posts", world.actor.member!.cookie))
      .map((r) => String(r.body_raw))
      .join(" ");
    for (const token of ["zqpubpost", "zqprivpost", "zqsecpost", "zqchildpost"]) {
      expect(bodies, `active member could not read ${token}`).toContain(token);
    }
  });

  it("does NOT admit them to a PLATFORM ADMIN — RLS knows no staff", async () => {
    const bodies = (await unguarded("posts", world.actor.siteadmin!.cookie))
      .map((r) => String(r.body_raw))
      .join(" ");
    expect(bodies).toContain("zqpubpost");
    // NOT a divergence any more, and this is the assertion that keeps it
    // that way: the policies refuse staff a private group's posts, and so does
    // `contentRuleAllows` one layer up. The service-layer rule that DID grant
    // them went with `/theta/*` (OSO-472). Asserted so the day somebody
    // "fixes" either half, this test names the other.
    expect(bodies).not.toContain("zqprivpost");
    expect(bodies).not.toContain("zqsecpost");
  });

  /**
   * FLIPPED ON PURPOSE BY OSO-932 (drizzle/0080): this was "hides a SECRET
   * group's very existence". A Skjult group's row is readable by anybody who
   * holds its id, like a private group's shell; keeping it out of LISTINGS is
   * the app's `groupListed`, and its CONTENT is still refused below.
   */
  it("admits every live group's row, a Skjult one included, and no Skjult post", async () => {
    for (const [key, actor] of Object.entries(world.actor)) {
      if (key === "member" || key === "gmod" || key === "gadmin") continue;
      if (key === "dma" || key === "dmb") continue;
      const slugs = (await unguarded("groups", actor.cookie)).map((r) =>
        String(r.slug),
      );
      expect(slugs, `${key} saw the public group`).toContain("zqpubgroup");
      expect(slugs, `${key} missed the Skjult group's row`).toContain("zqsecgroup");
      const bodies = (await unguarded("posts", actor.cookie))
        .map((r) => String(r.body_raw))
        .join(" ");
      expect(bodies, `${key} read a Skjult group's post`).not.toContain("zqsecpost");
    }
  });

  it("refuses conversations and messages to every non-participant", async () => {
    for (const [key, actor] of Object.entries(world.actor)) {
      const convos = await unguarded("conversations", actor.cookie);
      // Ids, not words: the body is sealed at rest (DM encryption), so a
      // search for "zqdmbody" would pass vacuously even if RLS leaked the row.
      const messageIds = (await unguarded("messages", actor.cookie)).map((r) => Number(r.id));

      if (key === "dma" || key === "dmb") {
        expect(messageIds, `${key} is a participant and saw nothing`).toContain(world.dmMessageId);
        continue;
      }
      expect(convos, `${key} saw a conversation row`).toEqual([]);
      expect(messageIds, `${key} read a DM row`).toEqual([]);
    }
  });

  it("refuses another user's notifications", async () => {
    await admin`
      INSERT INTO notifications (user_id, notification_type, actor_id)
      VALUES (${world.actor.member!.id}, 1, ${world.actor.gadmin!.id})`;

    for (const [key, actor] of Object.entries(world.actor)) {
      const rows = await unguarded("notifications", actor.cookie);
      const foreign = rows.filter((r) => Number(r.user_id) !== actor.id);
      expect(foreign, `${key} read notifications belonging to somebody else`).toEqual(
        [],
      );
    }
  });

  it("refuses reactions and attachments that hang off invisible posts", async () => {
    const visiblePostIds = new Set(
      (await unguarded("posts", world.actor.outsider!.cookie)).map((r) =>
        Number(r.id),
      ),
    );
    for (const table of ["reactions", "post_attachments"] as const) {
      const rows = await unguarded(table, world.actor.outsider!.cookie);
      const orphans = rows.filter((r) => !visiblePostIds.has(Number(r.post_id)));
      expect(orphans, `${table} leaked rows for posts the viewer cannot see`).toEqual(
        [],
      );
    }
  });
});

/**
 * THE BACKSTOP THAT WAS ADDED — regression guards, not documentation
 *
 * These four tests were written the other way round. The brief mandated
 * policies on five relations, and this file's original second half ASSERTED
 * THE HOLE everywhere else: an anonymous request could read a secret group's
 * application answers, its documents, its wordlist and every conversation's
 * participant list, and the tests said so on purpose, to be deleted the day
 * somebody closed it.
 *
 * drizzle/0006 closed it. The tests then failed — which is exactly what they
 * were built to do — and the right response is NOT to delete them but to turn
 * them over: the same reads, the same canaries, the opposite expectation. They
 * are now what stops the hole being re-opened by a policy someone drops while
 * debugging, and they are the reason F-3's fix went through a SECURITY DEFINER
 * aggregate rather than a wider `memberships_select`.
 *
 * Each one asserts BOTH halves. "Sees nothing" would also pass a policy of
 * `USING (false)`, which is an outage rather than a fix, so every test also
 * asserts the PUBLIC group's row is still there.
 */
describe("relations that gained a policy keep an anonymous request out", () => {
  /** Every group in the world except the public one. */
  const NON_PUBLIC = ["sec", "priv", "parent", "child"] as const;

  it("refuses an ANONYMOUS request every non-public group's membership data", async () => {
    const rows = await unguarded("memberships", null);
    const answers = rows.map((r) => String(r.answers ?? "")).join(" ");
    expect(rows.length, "anonymous lost the public group's rows too").toBeGreaterThan(
      0,
    );
    expect(answers).toContain("zqpubanswer");
    for (const key of NON_PUBLIC) {
      expect(answers, `anonymous read zq${key}answer`).not.toContain(`zq${key}answer`);
    }
  });

  it("refuses an ANONYMOUS request non-public documents, events and moderation rows", async () => {
    const docs = (await unguarded("documents", null))
      .map((r) => String(r.title))
      .join(" ");
    expect(docs).toContain("zqpubdoc");

    // A FOLDER NAME IS A DISCLOSURE (OSO-716) — "Bestyrelsens lukkede sager"
    // tells a stranger what a private group is doing without opening a file.
    const folders = (await unguarded("document_folders", null))
      .map((r) => String(r.name))
      .join(" ");
    expect(folders).toContain("zqpubfolder");

    const events = (await unguarded("events", null))
      .map((r) => String(r.title))
      .join(" ");
    expect(events).toContain("zqpubevent");

    const flags = (await unguarded("moderation_flags", null))
      .map((r) => String(r.reason))
      .join(" ");
    expect(flags).toContain("zqpubflag");

    const words = (await unguarded("moderation_words", null))
      .map((r) => String(r.word))
      .join(" ");
    expect(words).toContain("zqpubword");

    for (const key of NON_PUBLIC) {
      expect(docs, `anonymous read zq${key}doc`).not.toContain(`zq${key}doc`);
      expect(folders, `anonymous read zq${key}folder`).not.toContain(`zq${key}folder`);
      expect(events, `anonymous read zq${key}event`).not.toContain(`zq${key}event`);
      expect(flags, `anonymous read zq${key}flag`).not.toContain(`zq${key}flag`);
      expect(words, `anonymous read zq${key}word`).not.toContain(`zq${key}word`);
    }
  });

  it("refuses an ANONYMOUS request the participant list of a conversation", async () => {
    const rows = await unguarded("conversation_participants", null);
    const mine = rows.filter(
      (r) => Number(r.conversation_id) === world.conversationId,
    );
    expect(mine, "anonymous read a conversation's participants").toEqual([]);

    // And a participant still can, so the policy is a filter and not an outage.
    const asDma = (await unguarded("conversation_participants", world.actor.dma!.cookie))
      .filter((r) => Number(r.conversation_id) === world.conversationId);
    expect(asDma.length, "a participant lost their own conversation").toBe(2);
  });
});

/**
 * Where the backstop is still not
 *
 * What is left after 0006. These two DO still assert the hole, and they are
 * still red-flag documentation: each fails the day it is closed, which is the
 * moment to turn it over the way the three above were turned over.
 */
describe("relations still without a row-level backstop (documented gap)", () => {
  /**
   * `invites_all` opens on `app_current_user_id() IS NULL`, and that arm is
   * deliberate: `GET /theta/invites/:token` and `POST /theta/signup?invite=`
   * are reached by somebody with no account, and both find the row BY TOKEN
   * HASH. RLS cannot express "by token hash", so what the policy actually buys
   * is that a SIGNED-IN stranger reads nothing — asserted here as well, because
   * it is the half that is real.
   *
   * The residue is that an anonymous query which forgets its token predicate
   * still hands out every pending invitation's email address.
   */
  it("hands an ANONYMOUS request every pending invitation's email address", async () => {
    const anon = (await unguarded("invites", null))
      .map((r) => String(r.email))
      .join(" ");
    expect(anon).toContain("zqsecinvite");

    const stranger = (await unguarded("invites", world.actor.outsider!.cookie))
      .map((r) => String(r.email))
      .join(" ");
    for (const key of ["sec", "priv", "pub", "parent", "child"]) {
      expect(stranger, `a signed-in stranger read zq${key}invite`).not.toContain(
        `zq${key}invite`,
      );
    }
  });

  it("hands an ANONYMOUS request MitID hashes and live session tokens", async () => {
    const profiles = await unguarded("user_profiles", null);
    expect(profiles.some((r) => String(r.mitid_cpr_hash).startsWith("zq"))).toBe(
      true,
    );

    const sessionRows = await unguarded("sessions", null);
    expect(
      sessionRows.length,
      "sessions has no policy: a forgotten predicate exposes session token hashes",
    ).toBeGreaterThan(0);
  });
});

describe("the viewer setting is transaction-local", () => {
  it("does not survive its own transaction", async () => {
    const member = world.actor.member!;
    await withData({ id: member.id, isStaff: false }, async (ctx) => {
      const rows = await ctx.tx.execute<{ v: string | null }>(
        sql`select nullif(current_setting('app.user_id', true), '') as v`,
      );
      expect(rows[0]?.v).toBe(String(member.id));
    });
    await withData({ id: null, isStaff: false }, async (ctx) => {
      const rows = await ctx.tx.execute<{ v: string | null }>(
        sql`select nullif(current_setting('app.user_id', true), '') as v`,
      );
      expect(rows[0]?.v ?? null).toBeNull();
    });
  });

  /**
   * The PgBouncer hazard, reproduced: the same backend connection serving one
   * viewer and then another. A session-scoped `SET` would carry the first
   * viewer into the second transaction. `set_config(..., true)` must not.
   */
  it("does not leak one viewer into the next request on a reused connection", async () => {
    const member = world.actor.member!;
    // A Skjult group's POST, not its row: since OSO-932 the row is every
    // viewer's (drizzle/0080), so only content still tells two viewers apart.
    for (let i = 0; i < 8; i += 1) {
      const asMember = await withData(
        { id: member.id, isStaff: false },
        (ctx) => ctx.tx.execute(sql`select id from posts where body_raw = 'kanariefugl zqsecpost'`),
      );
      expect([...asMember], "member lost the secret group's post").toHaveLength(1);

      const asAnon = await withData({ id: null, isStaff: false }, (ctx) =>
        ctx.tx.execute(sql`select id from posts where body_raw = 'kanariefugl zqsecpost'`),
      );
      expect(
        [...asAnon],
        "the previous viewer leaked into an anonymous transaction",
      ).toHaveLength(0);
    }
  });
});

describe("the database is configured the way the design assumes", () => {
  const adminUrl = process.env.DATABASE_ADMIN_URL!;

  it("runs requests as a role with no BYPASSRLS and no table ownership", async () => {
    const rows = await admin<
      { rolname: string; rolbypassrls: boolean; rolsuper: boolean }[]
    >`SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'theta_app'`;
    expect(rows[0]).toBeDefined();
    expect(rows[0]!.rolbypassrls, "theta_app holds BYPASSRLS").toBe(false);
    expect(rows[0]!.rolsuper, "theta_app is a superuser").toBe(false);

    const owned = await admin<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_roles r ON r.oid = c.relowner
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND r.rolname = 'theta_app'`;
    expect(owned, "theta_app owns tables, which would bypass FORCE RLS").toEqual([]);

    // And the connection the server actually opens is that role.
    const appUrl = process.env.DATABASE_URL!;
    expect(appUrl).toContain("theta_app");
    expect(adminUrl).not.toBe(appUrl);
  });

  it("has RLS enabled AND forced on every relation the brief names", async () => {
    const required = [
      "groups",
      "posts",
      "post_attachments",
      "conversations",
      "messages",
    ];
    const rows = await admin<
      { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]
    >`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'`;
    const byName = new Map(rows.map((r) => [r.relname, r]));

    for (const table of required) {
      expect(byName.get(table)?.relrowsecurity, `${table}: RLS not enabled`).toBe(true);
      expect(byName.get(table)?.relforcerowsecurity, `${table}: RLS not forced`).toBe(
        true,
      );
    }
  });

  /**
   * Not an assertion — an INVENTORY. Every table WITHOUT a policy is a table
   * whose only defence is the repository layer remembering. Printed so the
   * list is a decision rather than an oversight.
   */
  it("reports which tables have no policy at all", async () => {
    const rows = await admin<{ relname: string; rls: boolean; policies: number }[]>`
      SELECT c.relname,
             c.relrowsecurity AS rls,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname`;
    const unprotected = rows.filter((r) => !r.rls || r.policies === 0);
    // eslint-disable-next-line no-console
    console.log(
      `\nTABLES WITH NO ROW-LEVEL SECURITY (${unprotected.length}/${rows.length}):\n  ` +
        unprotected.map((r) => r.relname).join("\n  "),
    );
    expect(rows.length).toBeGreaterThan(20);
  });

  /**
   * The unprivileged role must not be able to turn the policies off, drop the
   * predicate functions, or read through a SECURITY DEFINER helper it should
   * not reach.
   */
  it("cannot disable its own policies", async () => {
    const appSql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    try {
      await expect(
        appSql`ALTER TABLE posts DISABLE ROW LEVEL SECURITY`,
      ).rejects.toThrow();
      await expect(appSql`DROP POLICY posts_all ON posts`).rejects.toThrow();
      await expect(
        appSql`CREATE POLICY zq_evil ON posts FOR SELECT USING (true)`,
      ).rejects.toThrow();
      await expect(
        appSql`ALTER FUNCTION app_can_see_group_content(bigint) OWNER TO theta_app`,
      ).rejects.toThrow();
    } finally {
      await appSql.end();
    }
  });

  /**
   * OSO-1676: `posts_all` (and through it `reactions_all`) now trusts two set
   * functions (drizzle/0167). Replacing either one's body is the same as
   * rewriting those policies, so the unprivileged role must not be able to,
   * and each must pin its own `search_path` — a SECURITY DEFINER function
   * that resolves names through the caller's path runs whatever the caller
   * put first on it.
   */
  it("cannot replace the viewer-set functions the posts policy trusts", async () => {
    const appSql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    try {
      for (const fn of ["app_viewer_content_group_ids", "app_viewer_member_event_ids"]) {
        await expect(
          appSql.unsafe(`ALTER FUNCTION ${fn}() OWNER TO theta_app`),
        ).rejects.toThrow();
        await expect(
          appSql.unsafe(
            `CREATE OR REPLACE FUNCTION ${fn}() RETURNS SETOF bigint LANGUAGE sql AS $$ SELECT id FROM groups $$`,
          ),
        ).rejects.toThrow();
        await expect(appSql.unsafe(`DROP FUNCTION ${fn}()`)).rejects.toThrow();
      }
      await expect(
        appSql`ALTER POLICY posts_all ON posts USING (true)`,
      ).rejects.toThrow();
      await expect(
        appSql`ALTER POLICY reactions_all ON reactions USING (true)`,
      ).rejects.toThrow();
    } finally {
      await appSql.end();
    }

    const fns = await admin<{ proname: string; prosecdef: boolean; proconfig: string[] | null }[]>`
      SELECT proname, prosecdef, proconfig FROM pg_proc
       WHERE proname IN ('app_viewer_content_group_ids', 'app_viewer_member_event_ids')
       ORDER BY proname`;
    expect(fns.map((f) => f.proname)).toEqual(["app_viewer_content_group_ids", "app_viewer_member_event_ids"]);
    for (const f of fns) {
      expect(f.prosecdef, `${f.proname} is SECURITY DEFINER`).toBe(true);
      expect(f.proconfig ?? [], `${f.proname} pins search_path`).toContain("search_path=public, pg_temp");
    }
  });

  /**
   * `set_config` is not privileged, so a viewer id arriving from anywhere but
   * the session is the one way to forge identity. The only writer is
   * `withViewer`, and it takes a `ViewerId` — but prove the GUC cannot be
   * poisoned through a request parameter by checking the one place a string
   * reaches it.
   */
  it("cannot be talked into another identity through a parameter", async () => {
    const rows = await withData({ id: null, isStaff: false }, (ctx) =>
      ctx.tx.execute<{ v: string | null }>(
        sql`select nullif(current_setting('app.user_id', true), '') as v`,
      ),
    );
    expect(rows[0]?.v ?? null).toBeNull();
  });
});

/**
 * THE MODERATOR WRITE ARM — ruling O-20a, drizzle/0017
 *
 * `memberships_update` and `memberships_delete` gained
 * `role = 'member' AND app_is_group_moderator(group_id)`. That is a genuine
 * increase in what a group moderator may do, so it is asserted the way a grant
 * has to be: the tier that gained it CAN, and every tier below it — and every
 * tier BESIDE it, on a row the arm deliberately does not cover — still CANNOT.
 *
 * These go through the unguarded write route, so no route check, no
 * capability, no service-layer predicate is in the way. What answers is the
 * policy.
 */
describe("the membership write policies admit a moderator, and nobody else new", () => {
  /** A fresh, disposable membership row in the PRIVATE group. */
  async function freshTarget(
    role: "member" | "moderator" | "admin" = "member",
  ): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO users (first_name, last_name, email, active)
      VALUES ('Zq', 'Target',
              ${`zqtarget${Date.now()}${Math.random().toString(36).slice(2, 8)}@example.test`},
              true)
      RETURNING id`;
    const userId = Number(rows[0]!.id);
    const membership = await admin<{ id: number }[]>`
      INSERT INTO memberships (user_id, group_id, status, role, joined_at)
      VALUES (${userId}, ${world.groups.priv.id}, 'active', ${role}, now())
      RETURNING id`;
    return Number(membership[0]!.id);
  }

  /**
   * How many rows the statement touched — or `null` when POSTGRES REFUSED IT
   * OUTRIGHT.
   *
   * The two refusals look different and both are refusals. A `USING` failure
   * FILTERS: the row is simply not visible to the statement, so it affects
   * zero rows and returns normally. A `WITH CHECK` failure RAISES
   * ("new row violates row-level security policy"), because the statement did
   * find a row it was allowed to touch and then tried to leave it in a state
   * it is not allowed to produce — a moderator promoting a member is exactly
   * that. The route above has no error handling, so a raise surfaces as a 500;
   * `null` is that case, and the assertions below accept either as long as the
   * write did not land.
   */
  async function attempt(
    op: "update" | "delete" | "promote",
    membershipId: number,
    cookie: string | null,
  ): Promise<number | null> {
    const res = await app.inject({
      method: "GET",
      url: `/__unguarded-write/${op}/${membershipId}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
    if (res.statusCode !== 200) return null;
    return res.json<{ affected: number }>().affected;
  }

  it("lets a MODERATOR ban a plain member — the write that used to touch zero rows", async () => {
    const target = await freshTarget();
    expect(await attempt("update", target, world.actor.gmod!.cookie)).toBe(1);
    const row = await admin<{ status: string }[]>`
      SELECT status FROM memberships WHERE id = ${target}`;
    expect(row[0]!.status).toBe("banned");
  });

  it("lets a MODERATOR delete a plain member's row", async () => {
    const target = await freshTarget();
    expect(await attempt("delete", target, world.actor.gmod!.cookie)).toBe(1);
    expect((await admin`SELECT 1 FROM memberships WHERE id = ${target}`).length).toBe(0);
  });

  it("still refuses every tier BELOW a moderator, on both verbs", async () => {
    for (const key of ["member", "pending", "banned", "expelled", "outsider"] as const) {
      const actor = world.actor[key]!;
      const forUpdate = await freshTarget();
      expect(
        await attempt("update", forUpdate, actor.cookie),
        `${key} updated a membership`,
      ).toBe(0);

      const forDelete = await freshTarget();
      expect(
        await attempt("delete", forDelete, actor.cookie),
        `${key} deleted a membership`,
      ).toBe(0);
    }
  });

  it("still refuses an ANONYMOUS delete", async () => {
    /**
     * `memberships_update` carries `app_current_user_id() IS NULL` — signup
     * through an invitation opens a transaction with no viewer — so an
     * anonymous UPDATE is admitted BY DESIGN and is not asserted here.
     * `memberships_delete` has no such arm and must not grow one: the
     * anonymous decline path goes through `app_decline_invite_by_token_hash`
     * (drizzle/0017), which is keyed on the token and deletes only an
     * `invited` row.
     */
    const target = await freshTarget();
    expect(await attempt("delete", target, null), "anonymous deleted a membership").toBe(
      0,
    );
  });

  it("does NOT let a moderator touch an ADMIN's or another MODERATOR's row", async () => {
    // The `role = 'member'` half of the arm: without it, widening the policy
    // for moderators would be privilege escalation by removal.
    for (const role of ["admin", "moderator"] as const) {
      const target = await freshTarget(role);
      expect(
        await attempt("update", target, world.actor.gmod!.cookie),
        `moderator banned a ${role}`,
      ).toBe(0);
      expect(
        await attempt("delete", target, world.actor.gmod!.cookie),
        `moderator deleted a ${role}`,
      ).toBe(0);
    }
  });

  it("does NOT let a moderator PROMOTE anybody — the WITH CHECK half", async () => {
    /**
     * `USING` passes (the old row is a plain member's) and `WITH CHECK` does
     * not (the new row would be an admin's), so Postgres RAISES rather than
     * filtering — `attempt` reports that as `null`. Either way the promotion
     * does not happen: role changes stay admin-only, which is what §2.4 says
     * and what `PATCH /groups/{ref}/members/{userId}` refuses with a 403
     * before any SQL runs.
     */
    const target = await freshTarget();
    const refused = await attempt("promote", target, world.actor.gmod!.cookie);
    expect(refused, "a moderator promoted a member").not.toBe(1);
    const after = await admin<{ role: string }[]>`
      SELECT role FROM memberships WHERE id = ${target}`;
    expect(after[0]!.role).toBe("member");

    // …and an ADMIN of the group still can, so the policy is a filter and not
    // an outage.
    expect(await attempt("promote", target, world.actor.gadmin!.cookie)).toBe(1);
  });

  it("does not spill across groups: moderating one group is not moderating another", async () => {
    // A group `gmod` has no relationship to at all. The world seeds them as a
    // moderator of every fixture group, so the negative case has to be built.
    const stamp = `zqelse${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    const groupRows = await admin<{ id: number }[]>`
      INSERT INTO groups (name, legacy_slug, privacy_level)
      VALUES (${stamp}, ${stamp}, 'public_group')
      RETURNING id`;
    const otherGroup = Number(groupRows[0]!.id);

    const userRows = await admin<{ id: number }[]>`
      INSERT INTO users (first_name, last_name, email, active)
      VALUES ('Zq', 'Other', ${`${stamp}@example.test`}, true)
      RETURNING id`;
    const membership = await admin<{ id: number }[]>`
      INSERT INTO memberships (user_id, group_id, status, role, joined_at)
      VALUES (${Number(userRows[0]!.id)}, ${otherGroup}, 'active', 'member', now())
      RETURNING id`;
    const target = Number(membership[0]!.id);

    expect(
      await attempt("update", target, world.actor.gmod!.cookie),
      "a moderator reached into a group they do not moderate",
    ).toBe(0);
  });
});

/**
 * THE MODERATION TABLES, AFTER THE SPLIT — drizzle/0017
 *
 * 0006's `FOR ALL USING (app_can_see_group_content(group_id) OR
 * app_is_staff())` meant an ordinary member of the group could, with a
 * database connection, set a verdict on a flag and name themselves its
 * reviewer, or edit the banned-word list. Only application code stood in the
 * way — the mirror image of the bug O-20a fixes, pointing the other direction.
 *
 * The split keeps READING at group content (a flag names a post, a reason and
 * who reported it; a wordlist is a private group telling you what it is
 * arguing about) and moves the VERDICT to a moderator.
 */
describe("moderation writes are a moderator's; reading them is still group content", () => {
  /**
   * A POST NOBODY HAS REPORTED YET, made fresh for each probe.
   *
   * drizzle/0018 (the moderation domain's) added
   * `moderation_flags_post_flagged_by_uniq` on `(post_id, flagged_by_id)`, and
   * the world already seeds one report by `member` on every group's root post
   * — so a second probe report by the same member on the same post is now a
   * constraint violation rather than a policy question. A new post per probe
   * keeps the report attributed to a PLAIN MEMBER, which is the half of "no
   * longer lets a plain MEMBER record one" worth keeping: not even the
   * reporter may rule on their own report.
   */
  async function probePostIn(key: "priv"): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('group', ${world.groups[key].id}, ${world.groups[key].id},
              ${world.actor.member!.id}, 'zqprobepost', '<p>zqprobepost</p>')
      RETURNING id`;
    return Number(rows[0]!.id);
  }

  async function flagIn(key: "priv"): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status, reason)
      VALUES (${await probePostIn(key)}, ${world.groups[key].id},
              ${world.actor.member!.id}, 'pending', 'zqprobeflag')
      RETURNING id`;
    return Number(rows[0]!.id);
  }

  async function moderationAttempt(
    op: "verdict" | "add-word" | "drop-word" | "file",
    id: number,
    cookie: string | null,
  ): Promise<number | null> {
    const res = await app.inject({
      method: "GET",
      url: `/__unguarded-moderation/${op}/${id}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
    if (res.statusCode !== 200) return null;
    return res.json<{ affected: number }>().affected;
  }

  it("lets a MODERATOR record a verdict", async () => {
    const flag = await flagIn("priv");
    expect(await moderationAttempt("verdict", flag, world.actor.gmod!.cookie)).toBe(1);
  });

  it("no longer lets a plain MEMBER record one", async () => {
    const flag = await flagIn("priv");
    expect(
      await moderationAttempt("verdict", flag, world.actor.member!.cookie),
      "a member set a verdict",
    ).toBe(0);
    const row = await admin<{ status: string }[]>`
      SELECT status FROM moderation_flags WHERE id = ${flag}`;
    expect(row[0]!.status).toBe("pending");
  });

  it("still lets a plain MEMBER FILE a report, and READ the queue", async () => {
    /**
     * The exception the split keeps, and it is load-bearing twice:
     * `POST /posts/{id}/flags` is a MEMBER's action, and the automatic
     * wordlist/approval-mode hold inserts a flag AS THE AUTHOR
     * (`contentRepo.flagPostForReview`), who is an ordinary member. A
     * moderator-only INSERT would break both.
     */
    // On a post they have not already reported — `member` filed the world's
    // seeded `zqprivflag` against the root post, and drizzle/0018 makes a
    // second report by the same person on the same post a unique violation.
    expect(
      await moderationAttempt("file", await probePostIn("priv"), world.actor.member!.cookie),
      "a member could no longer file a report",
    ).toBe(1);

    // And reading stays group content, exactly as 0006 had it.
    const reasons = (await unguarded("moderation_flags", world.actor.member!.cookie))
      .map((r) => String(r.reason))
      .join(" ");
    expect(reasons).toContain("zqprivflag");
  });

  it("keeps the WORDLIST out of a member's hands, and in a moderator's", async () => {
    const words = await admin<{ id: number }[]>`
      SELECT id FROM moderation_words WHERE group_id = ${world.groups.priv.id} LIMIT 1`;
    const wordId = Number(words[0]!.id);

    expect(
      await moderationAttempt("drop-word", wordId, world.actor.member!.cookie),
      "a member deleted a banned word",
    ).toBe(0);
    expect(
      await moderationAttempt("add-word", world.groups.priv.id, world.actor.member!.cookie),
      "a member added a banned word",
    ).not.toBe(1);

    expect(
      await moderationAttempt("add-word", world.groups.priv.id, world.actor.gmod!.cookie),
    ).toBe(1);
    expect(await moderationAttempt("drop-word", wordId, world.actor.gmod!.cookie)).toBe(1);
  });
});
