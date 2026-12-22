/**
 * Fill a LOCAL, EMPTY database with the fake world in `data.ts`, so someone
 * working on the look of Theta on their own laptop has a feed, groups, an
 * event and messages to look at. `pnpm db:seed` / `pnpm db:seed:reset`; the
 * laptop runbook (theta-internal/runbooks/local-laptop.md) is where it is used.
 *
 * EVERYTHING BUT THE ACCOUNTS GOES THROUGH THE REAL `/api/v1`, in-process with
 * `app.inject()` the way the test suite drives it. A hand-written INSERT would
 * have to know how a body is cooked, which counters and feed rows a post
 * touches, and how a message is encrypted, and would quietly stop matching the
 * app the next time one of those changed. Accounts are the exception because
 * signing up needs an invitation and a mailbox; they are written the way
 * `tools/seed-portstage-user.ts` writes one. Afterwards the posts are moved
 * back in time (`ago`), since a feed where everything happened this second
 * does not look like one.
 *
 * IT REFUSES ANY DATABASE IT DID NOT MAKE. The laptop's database has the same
 * name as a dev box's (`theta_stage`), so the name proves nothing. Instead:
 *   * the host must be this machine;
 *   * a first run needs a database with no accounts in it;
 *   * the run then marks the database (`COMMENT ON DATABASE`), and only a
 *     database carrying that mark may be reset — which empties every table.
 * A dev box, stage and prod all have accounts and no mark, so all three are
 * refused before anything is written.
 */
import type { FastifyInstance, InjectOptions } from "fastify";
import { randomBytes } from "node:crypto";
import type { Sql } from "postgres";
import { seedSiteSettings } from "./site-settings.ts";
import { hashPassword } from "../../src/auth/password.ts";
import {
  CONVERSATIONS,
  EVENTS,
  GROUPS,
  PASSWORD,
  POSTS,
  USERS,
  type CommentSeed,
  type UserKey,
} from "./data.ts";

export const SEED_MARK = "theta-local-seed";
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export class SeedRefused extends Error {}

/**
 * Throws `SeedRefused` unless this database may be filled (or, with `reset`,
 * emptied). `urls` is every connection the run writes through: the admin one
 * here, and the app's own (`DATABASE_URL`), which the API calls use.
 */
export async function checkSeedable(admin: Sql, urls: string[], reset: boolean): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new SeedRefused("NODE_ENV is production. The seed script only runs on a laptop.");
  }
  for (const url of urls) {
    const host = new URL(url).hostname;
    if (!LOCAL_HOSTS.has(host)) {
      throw new SeedRefused(`The database is on ${host}, not this machine. The seed script only fills a local database.`);
    }
  }
  const [row] = await admin<{ mark: string | null; accounts: number }[]>`
    SELECT shobj_description(d.oid, 'pg_database') AS mark,
           (SELECT count(*)::int FROM users WHERE NOT is_bot) AS accounts
    FROM pg_database d WHERE d.datname = current_database()`;
  const { mark, accounts } = row!;
  if (mark === SEED_MARK) {
    if (!reset) throw new SeedRefused("This database is already filled with test data. Run `pnpm db:seed:reset` to start over.");
    return;
  }
  if (accounts > 0) {
    throw new SeedRefused(
      `This database has ${accounts} real account(s) and was not made by the seed script, so it is left alone.`,
    );
  }
}

/**
 * Empty every application table (what `test/factories.ts` `truncateAll` does),
 * and the job queue: jobs the last run queued point at rows that are gone.
 */
async function emptyAllTables(admin: Sql): Promise<void> {
  const jobs = `${process.env.PGBOSS_SCHEMA ?? "pgboss"}.job`;
  const [queue] = await admin<{ found: string | null }[]>`SELECT to_regclass(${jobs})::text AS found`;
  // nosemgrep: theta-postgres-unsafe-dynamic -- dev seed: the job table name from PGBOSS_SCHEMA, which the operator sets; TRUNCATE takes no bound identifier
  if (queue?.found) await admin.unsafe(`TRUNCATE ${jobs}`);
  const rows = await admin<{ name: string }[]>`
    SELECT quote_ident(c.relname) AS name FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`;
  if (rows.length > 0) {
    // nosemgrep: theta-postgres-unsafe-dynamic -- dev seed: table names from pg_class through quote_ident()
    await admin.unsafe(`TRUNCATE ${rows.map((r) => r.name).join(", ")} RESTART IDENTITY CASCADE`);
    await seedSiteSettings(admin);
  }
}

interface Ids {
  users: Record<UserKey, number>;
  cookies: Record<UserKey, string>;
  groups: Record<string, number>;
}

function client(app: FastifyInstance) {
  return async function call<T = { id: number }>(
    who: string | undefined,
    method: "POST" | "PUT",
    url: string,
    payload?: InjectOptions["payload"],
  ): Promise<T> {
    const headers: Record<string, string> = {
      "x-theta-client": "theta-seed/1.0",
      "idempotency-key": randomBytes(16).toString("hex"),
    };
    if (who) headers.cookie = who;
    if (payload !== undefined) headers["content-type"] = "application/json";
    const res = await app.inject({ method, url: `/api/v1${url}`, headers, ...(payload !== undefined ? { payload } : {}) });
    if (res.statusCode >= 300) throw new Error(`${method} ${url} answered ${res.statusCode}: ${res.body}`);
    return (res.json() as { data: T }).data;
  };
}

/** `@{jens}` → `@[42]`. */
function withMentions(body: string, users: Record<UserKey, number>): string {
  return body.replace(/@\{(\w+)\}/g, (_, key: string) => {
    if (!(key in users)) throw new Error(`data.ts mentions @{${key}}, who is not in USERS`);
    return `@[${users[key as UserKey]}]`;
  });
}

function copenhagenOffset(at: Date): string {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Copenhagen", timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")!.value;
  return name.replace("GMT", "") || "+00:00";
}

/**
 * `inDays` from today at `hour` o'clock in Copenhagen. The offset is looked up
 * twice — at a guess, then at the answer — so a daylight-saving change between
 * now and the event cannot move it an hour.
 */
function copenhagenTime(inDays: number, hour: number): Date {
  const day = new Date(Date.now() + inDays * 86_400_000);
  const local = `${day.toLocaleDateString("sv-SE", { timeZone: "Europe/Copenhagen" })}T${String(hour).padStart(2, "0")}:00:00`;
  const guess = new Date(`${local}${copenhagenOffset(day)}`);
  return new Date(`${local}${copenhagenOffset(guess)}`);
}

/** The newest `ago` anywhere in a comment tree. */
function newestAgo(comments: CommentSeed[]): number {
  return Math.min(Infinity, ...comments.map((c) => Math.min(c.ago, newestAgo(c.replies ?? []))));
}

async function backdate(admin: Sql, postId: number, ago: number): Promise<void> {
  await admin`
    UPDATE posts SET created_at = now() - ${ago} * interval '1 hour',
                     published_at = now() - ${ago} * interval '1 hour',
                     bumped_at = now() - ${ago} * interval '1 hour'
    WHERE id = ${postId}`;
}

export interface SeedSummary {
  users: number;
  groups: number;
  posts: number;
  events: number;
  conversations: number;
}

export async function seedLocal(
  app: FastifyInstance,
  admin: Sql,
  urls: string[],
  opts: { reset?: boolean } = {},
): Promise<SeedSummary> {
  await checkSeedable(admin, urls, opts.reset ?? false);
  if (opts.reset) await emptyAllTables(admin);
  // Marked BEFORE anything is written, so a run that fails halfway leaves a
  // database `db:seed:reset` may still empty, not one that looks real.
  const [current] = await admin<{ db: string }[]>`SELECT current_database() AS db`;
  // nosemgrep: theta-postgres-unsafe-dynamic -- dev seed: current_database() and a constant; COMMENT ON takes no bound parameters
  await admin.unsafe(`COMMENT ON DATABASE "${current!.db}" IS '${SEED_MARK}'`);

  const call = client(app);
  const hash = await hashPassword(PASSWORD);
  const ids: Ids = { users: {} as Ids["users"], cookies: {} as Ids["cookies"], groups: {} };

  for (const [key, u] of Object.entries(USERS) as [UserKey, (typeof USERS)[UserKey]][]) {
    const [row] = await admin<{ id: number }[]>`
      INSERT INTO users (first_name, last_name, email, active, admin,
                         password_algorithm, password_hash, password_changed_at)
      VALUES (${u.first}, ${u.last}, ${u.email}, true, ${"admin" in u && u.admin},
              'argon2id', ${hash}, now())
      RETURNING id`;
    ids.users[key] = Number(row!.id);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { "x-theta-client": "theta-seed/1.0", "content-type": "application/json" },
      payload: { login: u.email, password: PASSWORD },
    });
    const cookie = res.cookies.find((c) => c.name === "_t");
    if (!cookie) throw new Error(`could not sign in as ${u.email}: ${res.statusCode} ${res.body}`);
    ids.cookies[key] = `_t=${cookie.value}`;
  }

  const groupIdOf = (key: string): number => {
    const id = ids.groups[key];
    if (id === undefined) throw new Error(`data.ts: group "${key}" must come before its sub-groups`);
    return id;
  };
  // Parents first, so a sub-group can name its parent's id.
  const groupOrder = Object.entries(GROUPS).sort(([, a], [, b]) => Number(!!a.parent) - Number(!!b.parent));
  for (const [key, g] of groupOrder) {
    const group = await call(ids.cookies[g.creator], "POST", "/groups", {
      name: g.name,
      description: g.description,
      privacyLevel: g.privacy,
      ...(g.parent ? { parentGroupId: groupIdOf(g.parent) } : {}),
    });
    ids.groups[key] = group.id;
    // Written directly: a private or secret group would otherwise need an
    // application and an admin's approval for every member.
    for (const member of g.members) {
      await admin`
        INSERT INTO memberships (user_id, group_id, status, role, joined_at)
        VALUES (${ids.users[member]}, ${group.id}, 'active', 'member', now())
        ON CONFLICT DO NOTHING`;
    }
  }

  const react = async (postId: number, reactions: [UserKey, string][] = []) => {
    for (const [who, emoji] of reactions) await call(ids.cookies[who], "PUT", `/posts/${postId}/reaction`, { emoji });
  };
  const comment = async (parentId: number, c: CommentSeed): Promise<number> => {
    const created = await call(ids.cookies[c.author], "POST", `/posts/${parentId}/comments`, {
      bodyMarkdown: withMentions(c.body, ids.users),
    });
    await backdate(admin, created.id, c.ago);
    await react(created.id, c.reactions);
    for (const reply of c.replies ?? []) await comment(created.id, reply);
    return created.id;
  };

  for (const p of POSTS) {
    const post = await call(ids.cookies[p.author], "POST", `/groups/${ids.groups[p.group]}/posts`, {
      bodyMarkdown: withMentions(p.body, ids.users),
      ...(p.title ? { title: p.title } : {}),
      ...(p.poll ? { polls: [{ name: p.poll.name, options: p.poll.options, type: "regular" }] } : {}),
    });
    await backdate(admin, post.id, p.ago);
    await react(post.id, p.reactions);
    const newest = Math.min(p.ago, newestAgo(p.comments ?? []));
    for (const c of p.comments ?? []) await comment(post.id, c);
    // A reply bumps its thread to the top; keep that true in the past too.
    await admin`UPDATE posts SET bumped_at = now() - ${newest} * interval '1 hour' WHERE id = ${post.id}`;
  }

  for (const e of EVENTS) {
    const startsAt = copenhagenTime(e.inDays, e.hour);
    const event = await call(ids.cookies[e.creator], "POST", "/events", {
      title: e.title,
      description: e.description,
      location: e.location,
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + e.durationHours * 3_600_000).toISOString(),
      groupIds: [ids.groups[e.group]],
    });
    for (const [who, status] of e.rsvps) await call(ids.cookies[who], "PUT", `/events/${event.id}/rsvp`, { status });
  }

  for (const c of CONVERSATIONS) {
    const [first, ...rest] = c.messages;
    const conv = await call<{ id: number }>(ids.cookies[c.from], "POST", "/conversations", {
      recipientUserIds: c.to.map((k) => ids.users[k]),
      bodyMarkdown: first![1],
    });
    // A first message from someone new is a request until it is accepted.
    for (const who of c.to) {
      await call(ids.cookies[who], "POST", `/conversations/${conv.id}/accept`);
    }
    for (const [who, body] of rest) await call(ids.cookies[who], "POST", `/conversations/${conv.id}/messages`, { bodyMarkdown: body });
  }

  // A notification is as old as the post or comment it is about.
  await admin`
    UPDATE notifications n SET created_at = p.created_at
    FROM posts p WHERE p.id = n.post_id`;
  // Sign the seed's own sessions out again; the person logs in themselves.
  await admin`DELETE FROM sessions WHERE user_id = ANY(${Object.values(ids.users)})`;

  return {
    users: Object.keys(ids.users).length,
    groups: Object.keys(ids.groups).length,
    posts: POSTS.length,
    events: EVENTS.length,
    conversations: CONVERSATIONS.length,
  };
}
