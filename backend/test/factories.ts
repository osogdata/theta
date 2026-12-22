import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { seedSiteSettings } from "../tools/seed-local/site-settings.ts";

/**
 * Seed helpers. They use the ADMIN connection (table owner, BYPASSRLS) on
 * purpose: a fixture must be able to create a secret group that the code under
 * test then fails to see. Seeding through the app role would mean the setup
 * itself was filtered, and a test that cannot construct the negative case
 * cannot prove anything.
 *
 * Everything is uniquely named per call, so tests do not have to clean up
 * after each other; `truncateAll()` exists for the one or two that count rows
 * globally.
 */
const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) {
  throw new Error("DATABASE_ADMIN_URL is not set — run through `pnpm test`.");
}

export const admin = postgres(adminUrl, {
  max: 2,
  prepare: false,
  // Migration 0001 is idempotent and emits a wall of "does not exist,
  // skipping" NOTICEs. Silence them; a failure still throws.
  onnotice: () => {},
});

/**
 * Vitest gives every test FILE a fresh module registry, so a plain counter
 * restarts at 1 in each one and two files collide on `users_email_key` (which,
 * since O-22 dropped `users_username_lower_key`, is the only uniqueness an
 * account has). The uuid fragment is what makes fixtures independent of run
 * order.
 */
const runId = randomUUID().slice(0, 8);
let counter = 0;
export function uniq(prefix: string): string {
  counter += 1;
  return `${prefix}-${runId}-${counter}`;
}

export interface SeededUser {
  id: number;
  email: string;
}

export async function createUser(
  overrides: {
    name?: string | null;
    email?: string;
    active?: boolean;
    admin?: boolean;
    /**
     * DS13's three exclusions from user search are `active`, `staged` and
     * `deleted_at`, and a test that cannot CONSTRUCT the excluded account
     * cannot prove the exclusion. All three are overridable here for that
     * reason; `deletedAt` also builds the soft-deleted user every identity
     * read in `src/data/users.ts` is supposed to answer 404 for.
     */
    staged?: boolean;
    deletedAt?: Date | null;
    /**
     * A GROUP'S BOT. Same argument as the three above: the delivery paths now
     * exclude bots (no push, no bundled mail, no digest — see `notify()`), and
     * a test that cannot construct one cannot prove the exclusion.
     */
    isBot?: boolean;
    passwordAlgorithm?: "argon2id" | "pbkdf2_sha256" | null;
    passwordHash?: string | null;
    legacyPasswordSalt?: string | null;
    legacyPasswordIterations?: number | null;
  } = {},
): Promise<SeededUser> {
  const email = overrides.email ?? `${uniq("user")}@example.test`;

  /**
   * `users.name` is GENERATED from the two halves (drizzle/0026), so the
   * factory keeps its one `name` override — what every test reads back — and
   * splits it the way the migration's backfill does: first word, rest.
   */
  const nameWords = (overrides.name ?? "").trim().split(/\s+/).filter(Boolean);
  const firstName = nameWords[0] ?? null;
  const lastName = nameWords.length > 1 ? nameWords.slice(1).join(" ") : null;

  const rows = await admin<{ id: number }[]>`
    INSERT INTO users (
      first_name, last_name, email, active, admin, staged, deleted_at,
      is_bot,
      password_algorithm, password_hash,
      legacy_password_salt, legacy_password_iterations
    ) VALUES (
      ${firstName}, ${lastName}, ${email},
      ${overrides.active ?? true}, ${overrides.admin ?? false},
      ${overrides.staged ?? false}, ${overrides.deletedAt ?? null},
      ${overrides.isBot ?? false},
      ${overrides.passwordAlgorithm ?? null}, ${overrides.passwordHash ?? null},
      ${overrides.legacyPasswordSalt ?? null}, ${overrides.legacyPasswordIterations ?? null}
    )
    RETURNING id`;

  const id = rows[0]?.id;
  if (id == null) throw new Error("user insert returned no row");
  return { id: Number(id), email };
}

export type Privacy = "public_group" | "private_group" | "secret_group";

export interface SeededGroup {
  id: number;
  /**
   * The ref a client addresses the group by — what the wire's deprecated
   * `slug` is since OSO-883: the id as a string, or the legacy slug the test
   * asked for (which resolves as a ref for a pre-OSO-883 group).
   */
  slug: string;
  name: string;
}

export async function createGroup(
  overrides: {
    name?: string;
    /** A LEGACY slug (OSO-883): what a group from before the random ids had. */
    slug?: string;
    privacyLevel?: Privacy;
    parentId?: number | null;
    /**
     * Who may put a file in the document tab (OSO-717). The column's own
     * default is `moderators_only`, so a suite that wants an ORDINARY MEMBER
     * to publish has to say so — which is the point of the setting, and the
     * reason this is an override rather than a factory default.
     */
    documentsWhoCanUpload?: "members" | "moderators_only";
    /** OSO-1452 (D1). The column's default is `open`, as the old build writes. */
    audience?: "open" | "members_only";
  } = {},
): Promise<SeededGroup> {
  const name = overrides.name ?? overrides.slug ?? uniq("group");

  const rows = await admin<{ id: number }[]>`
    INSERT INTO groups (name, legacy_slug, privacy_level, parent_id,
                        documents_who_can_upload, audience)
    VALUES (${name}, ${overrides.slug ?? null}, ${overrides.privacyLevel ?? "public_group"},
            ${overrides.parentId ?? null},
            ${overrides.documentsWhoCanUpload ?? "moderators_only"},
            ${overrides.audience ?? "open"})
    RETURNING id`;

  const id = rows[0]?.id;
  if (id == null) throw new Error("group insert returned no row");
  return { id: Number(id), slug: overrides.slug ?? String(id), name };
}

/**
 * The group stanza the wire carries since OSO-883 (`GroupSummary`): `slug` is
 * the id as a string (deprecated), whatever legacy slug the fixture was
 * seeded with.
 */
export function wireGroup(group: { id: number; name: string }) {
  return { id: group.id, slug: String(group.id), name: group.name };
}

export async function createMembership(
  userId: number,
  groupId: number,
  overrides: {
    status?: "active" | "pending" | "banned" | "invited" | "expelled";
    role?: "member" | "moderator" | "admin";
  } = {},
): Promise<void> {
  await admin`
    INSERT INTO memberships (user_id, group_id, status, role)
    VALUES (${userId}, ${groupId}, ${overrides.status ?? "active"},
            ${overrides.role ?? "member"})`;
}

/**
 * `user` joins the group chat `conversationId` — `app_join_group_chat`
 * (drizzle/0193), as they would from the chat's tab. Since 0193 nothing else
 * seats a member but the chat's creator, so a fixture that needs seated
 * members calls this for each.
 */
export async function joinAs(user: { id: number }, conversationId: number): Promise<void> {
  await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(user.id)}, true)`;
    await tx`SELECT app_join_group_chat(${conversationId})`;
  });
}

export async function createPost(input: {
  groupId: number;
  authorId: number;
  bodyRaw: string;
  bodyHtml?: string;
  parentId?: number | null;
}): Promise<number> {
  // `published_at` is stamped (OSO-490): a seeded post is a POSTED post. A
  // NULL here would mean "still waiting on a transcode", which is a state a
  // fixture has to ask for deliberately — see `createPendingPost`.
  const rows = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, parent_id,
                       author_id, body_raw, body_html, published_at)
    VALUES ('group', ${input.groupId}, ${input.groupId}, ${input.parentId ?? null},
            ${input.authorId}, ${input.bodyRaw},
            ${input.bodyHtml ?? `<p>${input.bodyRaw}</p>`}, now())
    RETURNING id`;
  const id = rows[0]?.id;
  if (id == null) throw new Error("post insert returned no row");
  return Number(id);
}

/**
 * Empty every application table and restart every identity sequence.
 *
 * `test/setup-file.ts` calls this once before each test FILE, which is what
 * makes the suite order-independent. It has to be exhaustive rather than a
 * hand-maintained list: the earlier version named eight tables and relied on
 * CASCADE to reach the rest, so a table nothing referenced (`events`,
 * `uploads`, `feedbacks`, …) survived into the next file and any test that
 * counted globally — the admin dashboard, the event-reminder sweep, the
 * unpaginated group listing — passed or failed depending on which file vitest
 * happened to run first.
 *
 * The table list is read from the catalogue, so a new table is covered the day
 * it is created. `drizzle.__drizzle_migrations` lives in its own schema and is
 * not touched.
 */
export async function truncateAll(): Promise<void> {
  const rows = await admin<{ name: string }[]>`
    SELECT quote_ident(c.relname) AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`;
  if (rows.length === 0) return;
  const tables = rows.map((r) => r.name).join(", ");
  await admin.unsafe(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
  await restoreSiteSettings();
}

export const restoreSiteSettings = () => seedSiteSettings(admin);

/**
 * OSO-1643: the event host group drizzle/0178 creates, which `truncateAll`
 * empties with every other row. A file that makes groupless events puts it
 * back, as production has it. Its id is random, as in production.
 */
export async function ensureEventHostGroup(): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO groups (name, privacy_level, allow_anonymous_posts, allow_public_posts, custom_emojis_enabled, system_role)
    SELECT 'Begivenheder uden gruppe', 'secret_group', false, false, false, 'event_host'
     WHERE NOT EXISTS (SELECT 1 FROM groups WHERE system_role = 'event_host')`;
  void rows;
  const [host] = await admin<{ id: number }[]>`SELECT id FROM groups WHERE system_role = 'event_host'`;
  return Number(host!.id);
}

/** OSO-2326: the "Nyheder fra Theta" system group, put back as `ensureEventHostGroup` puts its own. */
export async function ensureThetaNewsGroup(): Promise<number> {
  await admin`
    INSERT INTO groups (name, privacy_level, allow_anonymous_posts, allow_public_posts, custom_emojis_enabled, system_role)
    SELECT 'Nyheder fra Theta', 'secret_group', false, false, false, 'theta_news'
     WHERE NOT EXISTS (SELECT 1 FROM groups WHERE system_role = 'theta_news')`;
  const [group] = await admin<{ id: number }[]>`SELECT id FROM groups WHERE system_role = 'theta_news'`;
  return Number(group!.id);
}

export async function closeFactories(): Promise<void> {
  await admin.end();
}

/**
 * Switch an experiment on (or off) for a group — `group_features`.
 *
 * Written through the ADMIN connection, deliberately: the row is staff-only by
 * RLS (`group_features_write`), and a test that had to sign in as staff just
 * to arrange its preconditions would be testing the admin route on its way to
 * testing something else.
 */
export async function setGroupFeature(
  groupId: number,
  feature: string,
  enabled = true,
): Promise<void> {
  await admin`
    INSERT INTO group_features (group_id, feature, enabled)
    VALUES (${groupId}, ${feature}, ${enabled})
    ON CONFLICT (group_id, feature) DO UPDATE SET enabled = ${enabled}
  `;
}
