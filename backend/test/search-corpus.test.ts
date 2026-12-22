import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { admin, closeFactories, createGroup, createMembership, createPost, createUser, uniq } from "./factories.ts";
import { maintain } from "../tools/search/backfill.ts";
import { config, resetConfig } from "../src/config.ts";
import { shadowSearch } from "../src/modules/discovery/shadow.ts";
import { searchRanked, type SearchPage } from "../src/data/discovery.ts";
import { ANONYMOUS } from "../src/data/context.ts";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";

const app = postgres(process.env.DATABASE_URL!, { max: 1 });
afterAll(async () => { await app.end(); await closeFactories(); });
const audit = () => maintain(admin, "audit", 20, () => {});
async function scopes(kind: string, id: number) {
  const [doc] = await admin<{group_ids: string[] | null}[]>`SELECT group_ids FROM search_documents
    WHERE kind=${kind} AND source_id=${id}`;
  return doc ? doc.group_ids?.map(Number) ?? null : [];
}

describe("search projection", () => {
  it("preserves Danish letters, canonical accents and only rendered content", async () => {
    const [row] = await admin`SELECT search_fold('CAFÉ Café Å Å æ Ø aa ae oe') AS text,
      search_plain('<p>caf<strong>é</strong></p><a href="hidden">mere</a>') AS body`;
    expect(row).toEqual({ text: "cafe cafe å å æ ø aa ae oe", body: "café mere" });
  });

  it("tracks eligibility and a single global person scope; rolls back changes", async () => {
    const { id } = await createUser({ name: "Corpus Person" });
    const group = await createGroup({ name: uniq("club") });
    await createMembership(id, group.id);
    expect(await scopes("user", id)).toBeNull();
    await expect(admin`UPDATE search_documents SET group_ids=ARRAY[${group.id}::bigint] WHERE kind='user' AND source_id=${id}`).rejects.toMatchObject({ code: "23514" });
    await expect(admin`UPDATE search_documents SET group_ids=NULL WHERE kind='group' AND source_id=${group.id}`).rejects.toMatchObject({ code: "23514" });
    await expect(admin.begin(async (tx) => {
      await tx`UPDATE users SET first_name='Café' WHERE id=${id}`;
      expect((await tx`SELECT title FROM search_documents WHERE kind='user' AND source_id=${id}`)[0]?.title).toMatch(/^cafe/);
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    expect((await admin`SELECT title FROM search_documents WHERE kind='user' AND source_id=${id}`)[0]?.title).toBe("corpus person");
    await admin`UPDATE users SET active=false WHERE id=${id}`;
    expect(await scopes("user", id)).toEqual([]);
    await admin`UPDATE users SET active=true WHERE id=${id}`;
    expect(await scopes("user", id)).toBeNull();
    expect(await app`SELECT source_id FROM search_documents WHERE kind='user' AND source_id=${id}`).toHaveLength(0);
    await expect(app`SELECT refresh_search_document('user',${id})`).rejects.toMatchObject({ code: "42501" });
    await expect(app`DELETE FROM search_documents`).rejects.toMatchObject({ code: "42501" });
  });

  it("checks the live audience before returning any title ID to a direct app caller", async () => {
    const viewer = await createUser();
    const person = await createUser({ name: "ZqTitle Café" });
    const secret = await createGroup({ name: "ZqTitle Secret", privacyLevel: "secret_group" });
    const open = await createGroup({ name: "ZqTitle Public" });
    const [event] = await admin`INSERT INTO events(title,starts_at,is_private) VALUES ('ZqTitle Music',now(),false) RETURNING id`;
    await admin`INSERT INTO event_groups(event_id,group_id) VALUES (${event!.id},${open.id}),(${event!.id},${secret.id})`;
    const hits = (kind: string, id: number | null, scope: number | null = null, term = "zqtitle") => app.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${id == null ? "" : String(id)}, true)`;
      return (await tx`SELECT * FROM search_title_hits(${kind},${term},${scope}) ORDER BY source_id`).map(r => Number(r.source_id));
    });
    expect(await hits("group", null)).toEqual([open.id]);
    expect(await hits("event", null)).toEqual([Number(event!.id)]);
    expect(await hits("event", viewer.id, secret.id)).toEqual([]);
    expect(await hits("event", viewer.id, open.id)).toEqual([Number(event!.id)]);
    await admin`UPDATE events SET is_private=true WHERE id=${event!.id}`;
    expect(await hits("event", viewer.id)).toEqual([]);
    expect(await hits("user", null)).toEqual([]);
    expect(await hits("user", viewer.id, open.id)).toEqual([]);
    expect(await hits("user", viewer.id, null, "zqtitle cafe")).toEqual([person.id]);
    expect(await hits("user", viewer.id, null, "zqtitle%")).toEqual([]);
    await admin`INSERT INTO user_profiles(user_id, who_can_message) VALUES (${person.id}, 'contacts')
      ON CONFLICT (user_id) DO UPDATE SET who_can_message='contacts'`;
    expect(await hits("user", viewer.id)).toEqual([]);
    await createMembership(viewer.id, secret.id);
    await createMembership(person.id, secret.id);
    expect(await hits("user", viewer.id)).toEqual([person.id]);
    expect(await hits("event", viewer.id, secret.id)).toEqual([Number(event!.id)]);
    expect(await hits("group", viewer.id)).toContain(secret.id);
    await admin`INSERT INTO dm_blocks(user_id,blocked_user_id) VALUES (${person.id},${viewer.id})`;
    expect(await hits("user", viewer.id)).toEqual([]);
    await admin`UPDATE search_documents SET title='zqtitle stale' WHERE kind='group' AND source_id=${open.id}`;
    expect(await hits("group", viewer.id, null, "zqtitle stale")).toEqual([]);
    await admin`SELECT refresh_search_document('group',${open.id})`;
    expect(await hits("post", viewer.id)).toEqual([]);
  });

  it("never promotes the last link of a group event to global", async () => {
    const a = await createGroup({ name: uniq("first") }), b = await createGroup({ name: uniq("second") });
    const [event] = await admin`INSERT INTO events(title,starts_at,is_private) VALUES ('Musik',now(),false) RETURNING id`;
    const id = Number(event!.id);
    await admin`INSERT INTO event_groups(event_id,group_id) VALUES (${id},${a.id}),(${id},${b.id})`;
    expect(await scopes("event", id)).toEqual([a.id,b.id].sort((x,y) => x-y));
    await expect(app`SELECT group_ids FROM search_documents WHERE source_id=${id}`).rejects.toMatchObject({ code: "42501" });
    for (const invalid of ["{}", "{NULL}", "{1,NULL}"]) {
      await expect(admin`UPDATE search_documents SET group_ids=${invalid}::bigint[] WHERE kind='event' AND source_id=${id}`).rejects.toMatchObject({ code: "23514" });
    }
    await admin`DELETE FROM event_groups WHERE event_id=${id}`;
    expect(await scopes("event", id)).toEqual([]);
    await admin`UPDATE events SET groupless=true, is_public=true, open_signup=true, listed=true WHERE id=${id}`;
    expect(await scopes("event", id)).toBeNull();
    await admin`INSERT INTO event_groups(event_id,group_id) VALUES (${id},${a.id})`;
    expect(await scopes("event", id)).toEqual([a.id]);
    await admin`DELETE FROM event_groups WHERE event_id=${id}`;
    expect(await scopes("event", id)).toBeNull();
    await admin`DELETE FROM events WHERE id=${id}`;
    expect(await scopes("event", id)).toEqual([]);
  });

  it("reprojects replies on root moves and refuses direct reads of private posts", async () => {
    const { id } = await createUser({ name: "Test Author" });
    const a = await createGroup({ name: uniq("old"), privacyLevel: "private_group" });
    const b = await createGroup({ name: uniq("new"), privacyLevel: "private_group" });
    const post = await createPost({ groupId: a.id, authorId: id, bodyRaw: "morgen" });
    const child = await createPost({ groupId: a.id, authorId: id, bodyRaw: "aften", parentId: post });
    await admin`UPDATE posts SET group_id=${b.id},container_id=${b.id} WHERE id=${post}`;
    expect(await scopes("comment", child)).toEqual([b.id]);
    expect(await app`SELECT source_id FROM search_documents WHERE source_id IN (${post},${child})`).toHaveLength(0);
    await admin`UPDATE posts SET hidden_at=now() WHERE id=${child}`;
    expect(await scopes("comment", child)).toEqual([]);
    await admin`UPDATE posts SET hidden_at=null WHERE id=${child}`;
    expect(await scopes("comment", child)).toEqual([b.id]);
  });

  it("rejects malformed, incompatible and out-of-range resume cursors", async () => {
    for (const cursor of ["", "v2:user:1:2", "v1:unknown:1:2", "v1:group:5:4", "v1:user:1:9223372036854775808"]) {
      await expect(maintain(admin, "backfill", 1, () => {}, cursor)).rejects.toThrow("Invalid --resume");
    }
    await expect(maintain(admin, "audit", 1, () => {}, "v1:user:1:2")).rejects.toThrow("backfill only");
  });

  it("resumes after a committed batch, audits without writing, repairs and skips identical rows", async () => {
    const a = await createUser({ name: "Alfa" }), b = await createUser({ name: "Beta" });
    await admin`DELETE FROM search_documents WHERE kind='user' AND source_id IN (${a.id},${b.id})`;
    expect(await audit()).toBe(2);
    let cursor: string | undefined;
    await expect(maintain(admin, "backfill", 1, (info) => {
      cursor = info.cursor;
      throw new Error("stop");
    })).rejects.toThrow("stop");
    expect(cursor).toMatch(/^v1:user:\d+:\d+$/);
    const [, , last, high] = cursor!.split(":");
    // Public IDs aren't sequential. Explicitly insert above the captured bound.
    await admin`INSERT INTO users (id, first_name, email, active)
      VALUES (${high!}::bigint + 1, 'Later', 'later-backfill@example.test', true)`;
    const [expected] = await admin`SELECT count(*)::int AS remaining FROM users WHERE id > ${last!} AND id <= ${high!}`;
    let scanned = 0;
    await maintain(admin, "backfill", 2, (info) => {
      if (info.kind === "user") scanned += info.count;
    }, cursor);
    expect(scanned).toBe(expected!.remaining);
    expect(await audit()).toBe(0);
    const snapshot = () => admin`SELECT xmin::text,ctid::text FROM search_documents WHERE source_id=${a.id}`;
    const before = await snapshot();
    await maintain(admin, "backfill", 3, () => {});
    expect(await snapshot()).toEqual(before);
    await admin`UPDATE search_documents SET title='stale' WHERE kind='user' AND source_id=${b.id}`;
    expect(await audit()).toBe(1);
    expect(await maintain(admin, "repair", 2, () => {})).toBe(1);
    expect(await audit()).toBe(0);
  });

  it.each(["rename", "delete", "link", "move"].flatMap((op) => [true, false].map((writerFirst) => ({ op, writerFirst }))))(
    "refresh and $op converge (writer first: $writerFirst)", async ({ op, writerFirst }) => {
    const group = await createGroup({ name: uniq("old") });
    const other = await createGroup({ name: uniq("new") });
    let id = group.id, kind = "group";
    let write = (tx: postgres.TransactionSql) => tx`UPDATE groups SET name='Café' WHERE id=${group.id}`;
    if (op === "delete") write = (tx) => tx`DELETE FROM groups WHERE id=${group.id}`;
    if (op === "link") {
      const [event] = await admin`INSERT INTO events(title,starts_at,is_private) VALUES ('Concert',now(),false) RETURNING id`;
      id = Number(event!.id); kind = "event";
      write = (tx) => tx`INSERT INTO event_groups(event_id,group_id) VALUES (${id},${group.id})`;
    }
    if (op === "move") {
      const author = await createUser({ name: "Fixture" });
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "root" });
      id = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "reply", parentId: post });
      kind = "comment";
      write = (tx) => tx`UPDATE posts SET group_id=${other.id},container_id=${other.id} WHERE id=${post}`;
    }
    const read = (tx: postgres.TransactionSql) => tx`SELECT refresh_search_document(${kind},${id})`;
    let notify!: () => void, unlock!: () => void;
    const ready = new Promise<void>((resolve) => { notify = resolve; });
    const release = new Promise<void>((resolve) => { unlock = resolve; });
    const first = admin.begin(async (tx) => {
      await (writerFirst ? write : read)(tx);
      notify();
      await release;
    });
    await ready;
    const second = admin.begin(async (tx) => { await (writerFirst ? read : write)(tx); });
    try {
      await vi.waitFor(async () => {
        const [row] = await app`SELECT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted) AS waiting`;
        expect(row?.waiting).toBe(true);
      });
    } finally { unlock(); await Promise.all([first,second]); }
    expect(await audit()).toBe(0);
  });
});

describe("ranked corpus transactions", () => {
  it.each(["legacy", "corpus", "shadow"] as const)("scopes jit to %s on one connection", async (mode) => {
    // The production pools already start with jit off. Exercise an on session
    // so a missing SET LOCAL or a leaked SET would both be observable.
    const db = drizzle(app);
    await app`SET jit = on`;
    try {
      for (const rollback of [false, true]) {
        const run = db.transaction(async (tx) => {
          await searchRanked({ tx, viewer: ANONYMOUS }, {
            mode, term: "test", tsQuery: "test:*", types: ["groups"], limit: 1, after: null,
          });
          expect((await tx.execute(sql`SHOW jit`))[0]?.jit).toBe(mode === "legacy" ? "on" : "off");
          if (rollback) throw new Error("rollback search");
        });
        if (rollback) await expect(run).rejects.toThrow("rollback search");
        else await run;
        expect((await app`SHOW jit`)[0]?.jit).toBe("on");
      }
    } finally { await app`RESET jit`; }
  });

  it("authorizes direct calls against live membership and the complete thread", async () => {
    const member = await createUser();
    const staff = await createUser({ admin: true });
    const a = await createGroup({ privacyLevel: "private_group" });
    const b = await createGroup({ privacyLevel: "private_group" });
    await createMembership(member.id, a.id);
    const input = { groupId: a.id, authorId: staff.id, bodyRaw: "zqthread" };
    const root = await createPost(input);
    const middle = await createPost({ ...input, parentId: root, bodyRaw: "middle" });
    const reply = await createPost({ ...input, parentId: middle });
    const hits = (viewer: number | null, scope: number | null = null, masked = false) => app.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(viewer ?? "")}, true),
                      set_config('app.viewer_staff', ${masked ? "off" : ""}, true)`;
      return (await tx`SELECT h.* FROM (VALUES (false),(true)) k(c)
        CROSS JOIN LATERAL search_text_hits('zqthread:*','zqthread',${scope},k.c) h`).map(r => Number(r.source_id)).sort();
    });
    expect(await hits(null)).toEqual([]);
    expect(await hits(staff.id)).toEqual([]);
    expect(await hits(staff.id, null, true)).toEqual([]);
    expect(await hits(member.id, b.id)).toEqual([]);
    expect(await hits(member.id, a.id)).toEqual([root, reply].sort());
    await admin`UPDATE posts SET hidden_at=now() WHERE id=${middle}`;
    expect(await hits(member.id)).toEqual([root]);
    await admin`UPDATE posts SET hidden_at=NULL, deleted_at=now() WHERE id=${middle}`;
    expect(await hits(member.id)).toEqual([root, reply].sort());
    await admin`UPDATE posts SET published_at=NULL WHERE id=${root}`;
    expect(await hits(member.id)).toEqual([]);
    await admin`UPDATE posts SET published_at=now() WHERE id=${root}`;
    await admin`UPDATE users SET suspended_till=now()+interval '1 hour' WHERE id=${member.id}`;
    expect(await hits(member.id)).toEqual([]);
    await admin`UPDATE users SET suspended_till=NULL WHERE id=${member.id}`;
    await admin`UPDATE posts SET group_id=${b.id},container_id=${b.id} WHERE id IN (${root},${middle},${reply})`;
    expect(await hits(member.id)).toEqual([]);
    await expect(admin`UPDATE search_documents SET group_ids=ARRAY[${b.id},${a.id}]::bigint[]
      WHERE source_id IN (${root},${reply})`).rejects.toMatchObject({ code: "23514" });
    // Simulate corruption without leaving either bad data or a weakened CHECK.
    await expect(admin.begin(async (tx) => {
      await tx`ALTER TABLE search_documents DROP CONSTRAINT search_scope_kind`;
      await tx`UPDATE search_documents SET group_ids=ARRAY[${b.id},${a.id}]::bigint[] WHERE source_id IN (${root},${reply})`;
      await tx`SET LOCAL ROLE theta_app`;
      await tx`SELECT set_config('app.user_id', ${String(member.id)}, true)`;
      expect(await tx`SELECT h.* FROM (VALUES (false),(true)) k(c), (VALUES (NULL::bigint),(${a.id})) s(id)
        CROSS JOIN LATERAL search_text_hits('zqthread:*','zqthread',s.id,k.c) h`).toHaveLength(0);
      throw new Error("restore constraint");
    })).rejects.toThrow("restore constraint");
    const [acl] = await app`SELECT r.rolbypassrls OR r.rolsuper AS bypass, p.prosecdef,
      has_function_privilege('public', p.oid, 'execute') AS exposed
      FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
      WHERE p.oid='public.search_text_hits(tsquery,text,bigint,boolean)'::regprocedure`;
    expect(acl).toEqual({ bypass: true, prosecdef: true, exposed: false });
  });
});

it("bounds the optional shadow diagnostic timeout and keeps it local to the comparison", async () => {
  try {
    vi.stubEnv("THETA_SEARCH_SHADOW_TIMEOUT_MS", "5001"); resetConfig();
    expect(() => config()).toThrow();
    vi.stubEnv("THETA_SEARCH_SHADOW_TIMEOUT_MS", "5000"); resetConfig();
    await drizzle(app).transaction(async (tx) => {
      for (const mode of ["shadow", "corpus", "legacy"] as const) {
        await searchRanked({ tx, viewer: ANONYMOUS }, {
          mode, term: "test", tsQuery: "test:*", types: ["groups"], limit: 1, after: null,
        });
        expect((await tx.execute(sql`SHOW statement_timeout`))[0]?.statement_timeout).toBe(mode === "shadow" ? "5s" : "30s");
      }
    });
  } finally { vi.unstubAllEnvs(); resetConfig(); }
});

it("validates the provider and defaults to legacy", () => {
  try {
    vi.stubEnv("THETA_SEARCH_PROVIDER", undefined); resetConfig();
    expect(config().THETA_SEARCH_PROVIDER).toBe("legacy");
    vi.stubEnv("THETA_SEARCH_PROVIDER", "other"); resetConfig();
    expect(() => config()).toThrow();
  } finally { vi.unstubAllEnvs(); resetConfig(); }
});

it("logs only comparison counts, ordering and safe outcomes", async () => {
  const page = (...ids: number[]) => ({ rows: ids.map((id) => ({ id, resultType: "user", title: "private" })), hasMore: false, last: null } as SearchPage);
  const logs: object[] = [];
  const legacy = page(984321, 984322);
  for (const other of [legacy, page(984322,984321), page(984323), null]) {
    await shadowSearch(async () => { if (!other) throw new Error("private"); return other; }, legacy,
      (entry) => logs.push(entry), () => false);
  }
  expect(logs).toMatchObject([{ outcome: "match" }, { orderChanged: true }, { legacyOnly: 2, corpusOnly: 1 }, { outcome: "error" }]);
  expect(JSON.stringify(logs)).not.toMatch(/98432|private/);
});
