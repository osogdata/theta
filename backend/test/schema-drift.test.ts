import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as schema from "../src/db/schema/index.ts";
import { build as buildSnapshot } from "../scripts/db-snapshot.ts";
import { readFileSync } from "node:fs";

/**
 * The recorded state must be true — OSO-475.
 *
 * `drizzle-kit generate` never looks at the database and never looks at the
 * migrations. It diffs `src/db/schema/*.ts` against the LAST snapshot in
 * `drizzle/meta/` and emits the DDL that would turn one into the other. Every
 * migration from 0003 on is hand-written, and a hand-written migration writes
 * no snapshot, so the recorded state froze at 0020 while the schema kept
 * moving. By the time it was noticed, `pnpm db:generate` was offering to drop
 * `users.username` a second time and to re-create `feedback_uploads` — as
 * ordinary-looking output that the next person would have committed.
 *
 * A snapshot is a claim, and this file is what makes the claim checkable. It
 * asserts the two things that have to hold together, because either alone is
 * satisfiable by a lie:
 *
 *   1. THE SNAPSHOT DESCRIBES THE SCHEMA. `pnpm db:generate` therefore emits
 *      nothing until somebody actually changes something.
 *   2. THE SCHEMA DESCRIBES THE DATABASE. The suite's own database was built
 *      by running the migration chain from 0000 (test/global-setup.ts); this
 *      builds a second one from `src/db/schema/*.ts` and compares the two.
 *
 * (1) without (2) would mean drizzle-kit diffing confidently against a
 * fiction. (2) without (1) is where this issue started.
 *
 * WHEN THIS FAILS, it is telling you one of three things:
 *   * you hand-wrote a migration and did not run `pnpm db:snapshot` — do that;
 *   * you changed `src/db/schema/*.ts` without a migration — write one;
 *   * your migration and your schema genuinely disagree — the interesting
 *     case, and the reason the comparison is here rather than in a script
 *     somebody remembers to run.
 */

/**
 * WHAT LIVES ONLY IN HAND-WRITTEN SQL, and is therefore expected to exist in
 * the migrated database and not in the schema-built one.
 *
 * Nothing here is a defect. Drizzle's schema DSL cannot express row-level
 * security, triggers or views at all, and the nine indexes are expression and
 * partial indexes that it CAN express — but each one it records is one more
 * definition that has to match production byte for byte, and drizzle-kit only
 * ever emits DDL for an object it has recorded. An index it has never heard of
 * is an index it cannot drop, which is the safer side to be on. The trigram
 * index on `users.name` (0143) is the tenth, and the one it could not build:
 * its operator class comes from the `pg_trgm` extension, which the schema
 * DSL does not create.
 *
 * ADDING TO THIS LIST IS THE POINT. A new hand-written object is a deliberate
 * line here, in the same commit as the migration that creates it, rather than
 * a silent divergence discovered a year later.
 */
const HAND_WRITTEN_ONLY = {
  views: ["broadcast_admin_details", "effective_memberships_source"],
  // CONSTRAINT TRIGGERS live in pg_constraint (contype 't'), and drizzle's DSL
  // has no triggers. Migration 0166's deferred feed-version bumps.
  constraintTriggers: ["group_feed_version"],
  indexes: [
    "feedbacks_linear_issue_unrecorded_idx",
    "feedbacks_voice_upload_id_idx",
    "groups_description_trgm_idx",
    "groups_name_lower_idx",
    "groups_name_trgm_idx",
    "memberships_group_admins_idx",
    "memberships_group_joined_idx",
    "memberships_group_role_joined_idx",
    "memberships_group_roster_idx",
    "notifications_excerpt_post_idx",
    "notifications_title_root_idx",
    "posts_feed_group_created_idx",
    "posts_feed_group_pinned_bumped_idx",
    "posts_feed_group_pinned_created_idx",
    "posts_search_danish_idx",
    "search_title_trgm_idx",
    "users_name_fold_trgm_idx",
    "users_name_trgm_idx",
  ],
};

const adminUrl = ((): string => {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL is not set (vitest.config.ts sets it)");
  return url;
})();

/** `…/theta_test_123` -> `…/theta_test_123_schema`, and the maintenance URL. */
const chainDb = new URL(adminUrl).pathname.slice(1);
const referenceDb = `${chainDb}_schema`;
const maintenanceUrl = adminUrl.replace(/\/[^/]+$/, "/postgres");
const referenceUrl = adminUrl.replace(/\/[^/]+$/, `/${referenceDb}`);

// The same guardrail global-setup.ts uses, for the same reason: this issues
// DROP DATABASE on a host that also carries `theta_stage`.
if (!/^theta_test_[a-z0-9_]+$/.test(referenceDb)) {
  throw new Error(`Refusing to create/drop ${JSON.stringify(referenceDb)}`);
}

let reference: postgres.Sql | undefined;
let migrated: postgres.Sql | undefined;

/** The suite's own database — the one global-setup.ts migrated from 0000. */
function chain(): postgres.Sql {
  migrated ??= postgres(adminUrl, { max: 1, prepare: false, onnotice: () => {} });
  return migrated;
}

afterAll(async () => {
  await reference?.end();
  await migrated?.end();
  const maintenance = postgres(maintenanceUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${referenceDb}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
});

/** Build a database from `src/db/schema/*.ts` alone — no migrations involved. */
async function buildReferenceDatabase(): Promise<postgres.Sql> {
  const maintenance = postgres(maintenanceUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await maintenance.unsafe(`DROP DATABASE IF EXISTS "${referenceDb}" WITH (FORCE)`);
    await maintenance.unsafe(`CREATE DATABASE "${referenceDb}"`);
  } finally {
    await maintenance.end();
  }
  const empty = generateDrizzleJson({}, undefined, undefined, "snake_case");
  const current = generateDrizzleJson(schema, empty.id, undefined, "snake_case");
  const sql = postgres(referenceUrl, { max: 1, prepare: false, onnotice: () => {} });
  // The id generators the remapped tables' DEFAULTs call (OSO-883) are
  // functions, which drizzle's DSL cannot declare — and a DEFAULT naming a
  // function that does not exist yet is refused at CREATE TABLE. They are
  // taken from the migration that owns them rather than copied here.
  for (const fn of readFileSync("drizzle/0076_public_ids.sql", "utf8")
    .split("--> statement-breakpoint")
    .filter((s) => /CREATE FUNCTION (random_public_id|gen_public_id|gen_time_public_id)\(/.test(s))) {
    await sql.unsafe(fn);
  }
  for (const statement of await generateMigration(empty, current)) {
    await sql.unsafe(statement);
  }
  return sql;
}

/** One comparable line per object, so a failure prints the object and not a heap. */
const CATALOGUE = {
  enums: `select t.typname || ' (' ||
                 array_to_string(array_agg(e.enumlabel order by e.enumsortorder), ', ') || ')' as line
            from pg_type t
            join pg_enum e on e.enumtypid = t.oid
            join pg_namespace n on n.oid = t.typnamespace
           where n.nspname = 'public' group by t.typname order by 1`,
  tables: `select c.relname as line
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' order by 1`,
  columns: `select c.relname || '.' || a.attname || ' ' ||
                   format_type(a.atttypid, a.atttypmod) ||
                   case when a.attnotnull then ' NOT NULL' else '' end ||
                   coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') ||
                   case a.attidentity::text when '' then '' else ' IDENTITY(' || a.attidentity::text || ')' end ||
                   case a.attgenerated::text when '' then '' else ' GENERATED' end as line
              from pg_attribute a
              join pg_class c on c.oid = a.attrelid
              join pg_namespace n on n.oid = c.relnamespace
              left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
             where n.nspname = 'public' and c.relkind = 'r'
               and a.attnum > 0 and not a.attisdropped
             order by 1`,
  constraints: `select c.relname || ' ' || con.conname || ' ' || pg_get_constraintdef(con.oid) as line
                  from pg_constraint con
                  join pg_class c on c.oid = con.conrelid
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' order by 1`,
  indexes: `select indexdef as line from pg_indexes where schemaname = 'public' order by 1`,
  sequences: `select c.relname || ' ' || s.seqtypid::regtype::text || ' start ' || s.seqstart ||
                     ' inc ' || s.seqincrement || ' max ' || s.seqmax as line
                from pg_sequence s
                join pg_class c on c.oid = s.seqrelid
                join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' order by 1`,
};

async function catalogue(sql: postgres.Sql, query: string): Promise<string[]> {
  const rows = (await sql.unsafe(query)) as unknown as { line: string }[];
  return rows.map((r) => r.line);
}

describe("the recorded state", () => {
  it("describes the schema, so `pnpm db:generate` emits nothing", () => {
    const { file, json } = buildSnapshot();
    let committed: string;
    try {
      committed = readFileSync(file, "utf8");
    } catch {
      throw new Error(`${file} does not exist. Run \`pnpm db:snapshot\`.`);
    }
    // Compare parsed, not byte-for-byte: what matters is the recorded schema,
    // and a mismatch should print the object that differs rather than a
    // 200 kB string. `id` is a uuid the writer mints and carries no meaning.
    const strip = (s: string) => {
      const { id: _id, ...rest } = JSON.parse(s) as Record<string, unknown>;
      return rest;
    };
    expect(
      strip(committed),
      `${file} is stale — run \`pnpm db:snapshot\` and commit it. ` +
        "Until then `pnpm db:generate` diffs against a state that does not exist " +
        "and emits DDL built on that false premise (OSO-475).",
    ).toEqual(strip(json));
  });
});

describe("the schema and the migration chain", () => {
  it.each(Object.entries(CATALOGUE))(
    "agree about %s",
    async (kind, query) => {
      reference ??= await buildReferenceDatabase();
      const fromChain = await catalogue(chain(), query);
      const fromSchema = await catalogue(reference, query);

      const allowed = (line: string) =>
        (kind === "indexes" && HAND_WRITTEN_ONLY.indexes.some((n) => line.includes(` ${n} `))) ||
        (kind === "constraints" &&
          HAND_WRITTEN_ONLY.constraintTriggers.some((n) => line.includes(` ${n} TRIGGER`)));

      const inSchema = new Set(fromSchema);
      expect(
        fromChain.filter((l) => !inSchema.has(l) && !allowed(l)),
        `these ${kind} exist in the migrated database but not in src/db/schema — ` +
          "either the schema is missing them, or they belong in HAND_WRITTEN_ONLY",
      ).toEqual([]);

      const inChain = new Set(fromChain);
      expect(
        fromSchema.filter((l) => !inChain.has(l)),
        `src/db/schema declares these ${kind}, and no migration creates them`,
      ).toEqual([]);
    },
    120_000,
  );

  it("has no stale entries in HAND_WRITTEN_ONLY.indexes", async () => {
    // Otherwise the list outlives the migration that dropped the index, and
    // the next real divergence hides behind a name nothing creates any more.
    const present = await catalogue(
      chain(),
      `select indexname as line from pg_indexes where schemaname = 'public'`,
    );
    expect(HAND_WRITTEN_ONLY.indexes.filter((n) => !present.includes(n))).toEqual([]);
  });

  it("agrees about which views are hand-written", async () => {
    reference ??= await buildReferenceDatabase();
    const query = `select c.relname as line from pg_class c
                     join pg_namespace n on n.oid = c.relnamespace
                    where n.nspname = 'public' and c.relkind in ('v', 'm') order by 1`;
    expect(await catalogue(chain(), query)).toEqual(HAND_WRITTEN_ONLY.views);
    // Drizzle can declare a view. If one ever appears here, it is a second
    // definition of something the migrations already own.
    expect(await catalogue(reference, query)).toEqual([]);
  });
});
