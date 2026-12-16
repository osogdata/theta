import { afterAll, beforeAll } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { forgetDmKeys } from "../src/crypto/dm/keys.ts";
import { appSql, readSql } from "../src/db/client.ts";
import { closeSystemData } from "../src/data/notifications.ts";
import { forgetGroupLocationFacets } from "../src/modules/groups/location-facet-cache.ts";
import { forgetPublicMedia } from "../src/modules/media/cache.ts";
import { admin, closeFactories, truncateAll } from "./factories.ts";

/**
 * One clean database per test FILE.
 *
 * The whole suite shares a single throwaway database and runs single-threaded
 * (see vitest.config.ts), so without this every file inherits whatever the
 * files before it left behind. Fixtures are uniquely named, which is enough
 * for a test that looks up its own rows — but not for the ones that ask a
 * GLOBAL question:
 *
 *   * `/theta/groups` pages at a fixed 20 and `/theta/admin/stats` returns a
 *     top-20, so a fixture group drops off the answer once enough other files
 *     have run;
 *   * `runEventReminderJob()` sweeps EVERY due event, so a leftover event from
 *     another file changes its return value.
 *
 * Those tests were passing or failing on vitest's file ordering, which is not
 * stable. Truncating here makes each file's world exactly the rows it seeded.
 *
 * This runs after the file's imports and before its own `beforeAll`, so a file
 * may seed in `beforeAll` as usual. It must NOT seed at module top level.
 *
 * Truncating the database is only half of it — the process remembers things.
 * `truncateAll()` runs `TRUNCATE … RESTART IDENTITY`, so the next file's first
 * group is id 1 again and so is the next file's first upload. Anything the
 * PROCESS is holding that is keyed on an id, or on a global aggregate, is
 * therefore not merely stale after a truncate — it is stale AND it collides.
 * `grep -rn '^const .*= new Map<' src/` returns TEN module-level caches, so
 * the three that are keyed on something the database issues are written out
 * as a list: the next reader checks an enumeration rather than a belief.
 *
 *   CLEARED HERE — keyed on an id or an aggregate the database issues, so a
 *   `RESTART IDENTITY` makes the entry stale AND colliding:
 *     * `src/modules/groups/location-facet-cache.ts` — (viewer id, parent id),
 *       cached 60 s. MEASURED: seed 12 public groups at `kommune:9999`, read
 *       `GET /group-locations`, run `truncateAll()`, read it again — it still
 *       answers `[{location: "kommune:9999", groupCount: 12}]` against a
 *       database with no groups in it. Only one file reads that endpoint
 *       today, so the suite was green on luck of the file ordering; the
 *       module's own header claimed the harness already called this, which is
 *       what made this the fix rather than a comment change.
 *     * `src/modules/media/cache.ts` — `publicCache` and `tierCache`, both on
 *       `uploads.id`, TTL 60 s; `forgetPublicMedia()` clears the pair. Two
 *       files cleared it in their own `beforeAll` (test/media.test.ts,
 *       test/api-v1-uploads.test.ts) precisely because they were bitten; a
 *       third file that serves media after either of them would get the
 *       previous file's verdict for its own upload id 1, so the rule is
 *       applied once here instead of per file.
 *     * `src/auth/rate-limit.ts` — `elastic` holds `of:`/`ot:<bucket>:u:<user
 *       id>`, which collides across a truncate exactly like the two above.
 *       The limiter is OFF unless `RATE_LIMIT_ENABLED` is set and the one
 *       file that sets it resets the stores itself, so this has never bitten
 *       — which is the reason to call it here rather than to argue it, since
 *       "no other file turns it on" is a property of the other files.
 *     * `src/crypto/dm/keys.ts` — conversation keys, keyed on the WRAPPED
 *       value, so a truncate cannot make an entry collide; cleared anyway so
 *       no file inherits another's cache hits in its unwrap counts.
 *
 *   NOT CLEARED, and why — no database value in the key or the value:
 *     * `src/routes/v1/link-previews.ts` — external URL, bounded at 500.
 *     * `src/modules/link-previews/image-proxy.ts` — remote image bytes under
 *       the remote URL, bounded by entry count AND total bytes. The file that
 *       stubs `fetch` for it calls `forgetProxiedImages()` itself, because
 *       there the ANSWER for one URL changes between tests.
 *     * `src/modules/uploads/letter-avatar.ts` — `glyph:colour:size` from a closed
 *       alphabet, palette and size list; the key space itself is finite.
 *     * `src/modules/auth/jwt.ts` — a third party's public keys under the
 *       JWKS URL from `MITID_DOMAIN`, capped at `MAX_JWKS_ENTRIES`. The file
 *       that stubs `fetch` calls `clearJwksCache()` itself.
 *     * `src/modules/notifications/types.ts` (`NAME_BY_ID`) and
 *       `src/modules/media/variants.ts` (`NAMED`) — immutable lookup tables
 *       built from module constants at load and never written again, so
 *       there is nothing a truncate can invalidate.
 *     * `src/auth/rate-limit.ts` — `fixed`, whose entire key space is spelled
 *       out in that file; it is reset by the same call as `elastic`.
 *
 * The remaining window is INSIDE a file: `factories.createGroup/updateGroup`
 * write through the admin connection rather than through `groupsRepo`, so a
 * test that reads the facet endpoint and then seeds more groups still sees the
 * cached answer for up to the TTL. A test that needs that ordering must clear
 * the cache itself.
 */
export async function freshDatabase(): Promise<void> {
  await truncateAll();
  forgetGroupLocationFacets();
  forgetPublicMedia();
  forgetDmKeys();
  resetAuthRateLimits();
}

beforeAll(freshDatabase);

/**
 * THE PIN for the teardown below: when this file starts, the only client
 * connections to the test database should be its own `factories.admin` pool
 * (max 2), which `truncateAll()` has just opened. Anything more is a pool an
 * EARLIER file left open — and since the suite is one process, those add up
 * across the run until some late, innocent file's first query gets "too many
 * clients". This turns that into a failure that names the cause, on the file
 * right after the leak rather than fifty files later. Before OSO-772 the count
 * here reached 31 by the end of a run.
 *
 * WHAT IT COUNTS: `client backend` rows only, so an autovacuum/autoanalyze
 * worker on this database (the suite truncates every file, so they are
 * frequent) never counts; and not the connection running this query, which
 * is one of `factories.admin`'s two — so the limit is the OTHER one, 1. It
 * re-reads for up to a second before failing, because `end()` resolves
 * before the server has reaped the previous file's backends, and a pool
 * closed a moment ago can still be listed.
 *
 * If this fires: the file that ran before this one opened a `postgres()`
 * client (or called something that does, like `withSystemData()`) and did
 * not end it. End it in that file's `afterAll`, or close it here below if
 * every file opens it.
 */
beforeAll(async () => {
  let others = 0;
  for (let attempt = 0; attempt < 20; attempt++) {
    const [row] = await admin<{ others: number }[]>`
      SELECT count(*)::int AS others FROM pg_stat_activity
      WHERE datname = current_database()
        AND backend_type = 'client backend'
        AND pid <> pg_backend_pid()`;
    others = row!.others;
    if (others <= 1) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `${others + 1} client connections to the test database are still open a ` +
      "second after this file started; at most 2 are its own. An earlier file " +
      "left a pool open (see test/setup-file.ts).",
  );
});

/**
 * AND CLOSE THIS FILE'S POOLS. Every file gets a fresh module registry, so
 * every file opens its own `appSql` pool (on its first request), its own
 * `factories.admin` pool (in `truncateAll()` above) and, if it reaches
 * `withSystemData()`, its own system-data admin pool — and nothing ended the
 * first, while only the files that remembered to call `closeFactories()` /
 * `closeSystemData()` ended the other two. The suite runs in ONE process, so
 * each file's idle connections outlived the file and accumulated towards
 * `max_connections` (100 here): OSO-692 tipped it when a late file's first request got "too
 * many clients" and answered 500. MEASURED before this closed the admin pool
 * too (OSO-772): the admin connections alone climbed from 1 to 31 over a full
 * run; closing `factories.admin` here still left 5, one per file that reached
 * `withSystemData()` without calling `closeSystemData()`.
 *
 * Registered here, before the file's own hooks, so it runs after them — a
 * file's own `closeFactories()` / `closeSystemData()` is then a harmless no-op
 * (`end()` on an ended pool returns the same promise; `closeSystemData()`
 * returns early once its handle is gone).
 */
afterAll(async () => {
  // `readSql`: the GET read pool (DATABASE_READ_URL, set for the whole suite).
  await Promise.all([appSql.end(), readSql?.end(), closeFactories(), closeSystemData()]);
});
