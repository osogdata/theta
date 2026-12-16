/**
 * Verify the media domain against a REAL corpus.
 *
 * Reads a Theta database read-only, boots the HTTP surface, and asks for every
 * upload through every URL shape that addresses it. Nothing here writes.
 *
 * Written for `theta_port`, the Discourse migration's target. That migration
 * has run and `src/etl/` is deleted (it is in the private pre-release
 * history), but this tool never imported it — it imports the live
 * server, `src/lib/short-url.ts` and `src/data/media.ts` — so it still runs,
 * against any database, and is the fastest way to prove a whole upload corpus
 * still resolves after a store move.
 *
 *   UPLOADS_LOCAL_ROOT=/path/to/uploads \
 *   DATABASE_URL=postgres://theta_app:theta_app@127.0.0.1:5432/theta_port \
 *   DATABASE_ADMIN_URL=postgres://theta:theta@127.0.0.1:5432/theta_port \
 *   node tools/verify-migrated-uploads.mjs
 *
 * `DATABASE_ADMIN_URL` is optional and is used for the reference CENSUS only —
 * never for a request. Without it the census is itself filtered by RLS as the
 * anonymous role, which makes exactly the closed-group rows it exists to count
 * invisible, and `posts_closed` reads 0 whether or not there are any.
 *
 * WHAT CHANGED, AND WHY THE PASS CONDITION IS NOT "EVERYTHING 200s".
 *
 * Media is authorized now. This probe is ANONYMOUS, so the correct answer for
 * a protected upload is 404 and an all-200 run would mean the feature is not
 * working. Each upload is therefore classified first — by the same predicate
 * the endpoint uses, evaluated for the anonymous viewer — and then:
 *
 *   PUBLIC     must serve, at the media URL AND at every legacy shape.
 *   PROTECTED  must refuse anonymously, and its BYTES must still be in the
 *              store — which is what "would resolve for an entitled viewer"
 *              reduces to once the predicate is known good (test/media.test.ts
 *              covers the predicate itself, per reference class).
 *
 * A "protected" upload with missing bytes, or a public one that 404s, is the
 * failure this tool exists to catch — and it is exactly the shape blocker F-1
 * would take: a source `uploads.url` the key parser cannot read.
 *
 * ---------------------------------------------------------------------------
 * IT CANNOT PASS WITHOUT CHECKING ANYTHING.
 * ---------------------------------------------------------------------------
 *
 * The first version of this file skipped every url that did not start with
 * `/uploads/` and still exited 0. On stage that quietly skipped six rows
 * (Discourse's seeded logo and favicon) and reported a clean 70/70 over a
 * 76-row table. On a corpus migrated from PRODUCTION — where
 * `enable_s3_uploads` is on and every `uploads.url` is an absolute SeaweedFS
 * or CDN URL — it would have skipped EVERY ROW and printed GREEN having
 * fetched nothing at all.
 *
 * So the only tolerated skip is the DECLARED one: the six negative-id system
 * uploads Discourse seeds into every site, which `src/etl/transform/upload-url.ts`
 * now refuses to migrate at all. Any other unrecognised shape is a failure,
 * a non-canonical key is a failure, an empty corpus is a failure, and the
 * counts of what was checked are asserted against the row count rather than
 * merely printed.
 */
import postgres from "postgres";
import { buildServer } from "../src/server.ts";
import { shortUrlFor } from "../src/lib/short-url.ts";
import { withData, ANONYMOUS } from "../src/data/context.ts";
import { resolveMedia } from "../src/data/media.ts";
import { mediaUrl } from "../src/modules/media/url.ts";
import {
  canonicalStorageUrl,
  keyForUrl,
  uploadKey,
  uploadStore,
} from "../src/modules/uploads/store.ts";

const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false });
/** Census only. Falls back to the app role, with the caveat noted above. */
const censusSql = process.env.DATABASE_ADMIN_URL
  ? postgres(process.env.DATABASE_ADMIN_URL, { max: 1, prepare: false })
  : sql;
const app = await buildServer();
await app.ready();

const uploads = await sql`
  SELECT id, sha1, url, extension, original_filename FROM uploads ORDER BY id`;
const avatars = await sql`
  SELECT u.id FROM uploads u JOIN users s ON s.avatar_upload_id = u.id LIMIT 20`;
const attachments = await sql`
  SELECT u.id, u.sha1, u.extension FROM post_attachments a
  JOIN uploads u ON u.id = a.upload_id LIMIT 50`;

const tally = {
  public: 0,
  notPublic: 0,
  notOurUrl: 0,
  systemSeeded: 0,
  nonCanonical: 0,
  bytesPresent: 0,
  bytesMissing: 0,
};

/**
 * A census of what actually REFERENCES each upload, straight from the foreign
 * keys. The endpoint's verdict cannot produce this — asked as the anonymous
 * viewer it can only say public/not-public — and without it a run that refuses
 * everything looks the same as a run that works. This is how you see that the
 * protected bucket is protected for a REASON.
 */
const [census] = await censusSql`
  SELECT
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM post_attachments pa
      JOIN posts p ON p.id = pa.post_id JOIN groups g ON g.id = p.group_id
      WHERE pa.upload_id = u.id AND g.privacy_level = 'public_group'))::int
      AS posts_public,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM post_attachments pa
      JOIN posts p ON p.id = pa.post_id JOIN groups g ON g.id = p.group_id
      WHERE pa.upload_id = u.id AND g.privacy_level <> 'public_group'))::int
      AS posts_closed,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM message_attachments m
      WHERE m.upload_id = u.id))::int AS dm_attachments,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM users s
      WHERE s.avatar_upload_id = u.id))::int AS avatars,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM groups g
      WHERE g.cover_image_id = u.id))::int AS group_covers,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM user_profiles pr
      WHERE pr.cover_image_id = u.id))::int AS profile_covers,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM events e
      WHERE e.cover_image_id = u.id))::int AS event_covers,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM documents d
      WHERE d.upload_id = u.id))::int AS documents,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM custom_emojis c
      WHERE c.upload_id = u.id))::int AS custom_emojis
  FROM uploads u`;
const failures = [];

const get = (url) => app.inject({ method: "GET", url });

for (const row of uploads) {
  const id = Number(row.id);

  // The verdict the endpoint would reach for a signed-out visitor.
  const resolved = await withData(ANONYMOUS, (ctx) => resolveMedia(ctx, id));
  const isPublic = resolved?.verdict.visible === true;

  const key = keyForUrl(row.url);
  if (!key) {
    // THE ONE DECLARED SKIP. Discourse seeds six uploads with NEGATIVE ids
    // whose `url` is `/images/...` and whose `sha1` is not a hash at all — the
    // site logo and favicon, served from the app's own asset tree. The ETL
    // refuses to migrate them (src/etl/transform/upload-url.ts); a corpus
    // loaded before that fix still carries them. Anything ELSE that fails to
    // reduce to a key is blocker F-1 in the flesh and is a failure.
    if (id < 0 && String(row.url).startsWith("/images/")) {
      tally.systemSeeded += 1;
      continue;
    }
    failures.push(
      `unrecognised url on upload ${id}: ${JSON.stringify(row.url)} — ` +
        `does not reduce to a storage key`,
    );
    tally.notOurUrl += 1;
    continue;
  }

  // The canonical form is a pure function of (sha1, extension); anything else
  // means a store location — a bucket, a CDN host, a shard depth — leaked into
  // the column. This is the assertion that the ETL fix actually took effect.
  const canonical = uploadKey(row);
  if (key !== canonical) {
    tally.nonCanonical += 1;
    failures.push(
      `non-canonical key on upload ${id}: ${key} (expected ${canonical}, ` +
        `url should be ${canonicalStorageUrl(row)})`,
    );
  }

  if (await uploadStore().exists(key)) tally.bytesPresent += 1;
  else {
    tally.bytesMissing += 1;
    failures.push(`bytes missing for upload ${id} at ${key}`);
  }

  const byMedia = await get(mediaUrl(id));
  const byPath = await get(row.url);
  const short = shortUrlFor(row.sha1, row.extension).slice("upload://".length);
  const byShort = await get(`/uploads/short-url/${short}`);

  if (isPublic) {
    tally.public += 1;
    for (const [label, res, url] of [
      ["media", byMedia, mediaUrl(id)],
      ["path", byPath, row.url],
      ["short-url", byShort, short],
    ]) {
      // 302 is a pass: a CDN or presign redirect is the intended answer.
      if (![200, 302].includes(res.statusCode)) {
        failures.push(`public ${label} ${url} -> ${res.statusCode}`);
      }
    }
  } else {
    tally.notPublic += 1;
    for (const [label, res, url] of [
      ["media", byMedia, mediaUrl(id)],
      ["path", byPath, row.url],
      ["short-url", byShort, short],
    ]) {
      if (res.statusCode !== 404) {
        failures.push(`protected ${label} ${url} LEAKED -> ${res.statusCode}`);
      }
    }
  }
}

// Avatars are PUBLIC tier by the table in src/data/media.ts, so both the
// legacy shape and the new template must serve a signed-out visitor.
const avatarTally = { ok: 0, failed: 0 };
for (const row of avatars) {
  const id = Number(row.id);
  for (const url of [`/user_avatar/48/${id}.png`, `${mediaUrl(id)}/s48`]) {
    const res = await get(url);
    if ([200, 302].includes(res.statusCode)) avatarTally.ok += 1;
    else {
      avatarTally.failed += 1;
      failures.push(`avatar ${url} -> ${res.statusCode}`);
    }
  }
}

// Every attachment on a migrated post: public-group ones must serve, the rest
// must refuse. Same rule, spelled at the attachment level because that is the
// class the migrated corpus is mostly made of.
const attachmentTally = { served: 0, refused: 0, wrong: 0 };
for (const row of attachments) {
  const id = Number(row.id);
  const resolved = await withData(ANONYMOUS, (ctx) => resolveMedia(ctx, id));
  const res = await get(mediaUrl(id));
  const expected = resolved?.verdict.visible ? [200, 302] : [404];
  if (expected.includes(res.statusCode)) {
    if (res.statusCode === 404) attachmentTally.refused += 1;
    else attachmentTally.served += 1;
  } else {
    attachmentTally.wrong += 1;
    failures.push(`attachment ${id} -> ${res.statusCode}, expected ${expected}`);
  }
}

const letter = await get("/letter_avatar_proxy/v4/letter/n/48.png");
if (letter.statusCode !== 200) failures.push(`letter avatar -> ${letter.statusCode}`);

// An arbitrary integer variant must 404 rather than render (blocker F-6).
const f6 = uploads[0]
  ? await get(`${mediaUrl(Number(uploads[0].id))}/s137`)
  : { statusCode: 404 };
if (f6.statusCode !== 404) failures.push(`variant s137 -> ${f6.statusCode}, expected 404`);

/**
 * THE ANTI-VACUITY ASSERTIONS.
 *
 * Everything above can only fail if it ran. These say that it ran: an empty
 * corpus, a query that stopped returning rows, or a future `continue` slipped
 * back into the loop all land here instead of in a green exit code.
 */
if (uploads.length === 0) failures.push("the uploads table is EMPTY — nothing was verified");
const classified = tally.public + tally.notPublic + tally.systemSeeded + tally.notOurUrl;
if (classified !== uploads.length) {
  failures.push(
    `only ${classified} of ${uploads.length} uploads were classified and fetched`,
  );
}
if (tally.public + tally.notPublic === 0) {
  failures.push("every upload was skipped — no media request was actually made");
}
if (avatars.length === 0) {
  failures.push("no user has a migrated avatar — the avatar path is unverified");
}
if (attachments.length === 0) {
  failures.push("no post has a migrated attachment — the attachment path is unverified");
}

console.log(
  JSON.stringify(
    {
      uploads: uploads.length,
      unrecognised_urls: tally.notOurUrl,
      system_seeded_skipped: tally.systemSeeded,
      non_canonical_keys: tally.nonCanonical,
      // `not_public` covers both "protected" and "referenced by nothing"; the
      // anonymous verdict cannot tell them apart, and `references` below is
      // what shows the protected ones are protected for a reason.
      tier: { public: tally.public, not_public: tally.notPublic },
      references: {
        ...census,
        _note: process.env.DATABASE_ADMIN_URL
          ? "counted with BYPASSRLS"
          : "RLS-filtered as the anonymous role — closed-group rows undercount",
      },
      bytes: { present: tally.bytesPresent, missing: tally.bytesMissing },
      avatars: avatarTally,
      post_attachments: { checked: attachments.length, ...attachmentTally },
      letter_avatar: letter.statusCode,
      arbitrary_variant: f6.statusCode,
      failures: failures.slice(0, 20),
      total_failures: failures.length,
    },
    null,
    2,
  ),
);

await app.close();
if (censusSql !== sql) await censusSql.end();
await sql.end();
// The application pool in src/db/client.ts is opened at import time and never
// closed; without this the probe finishes its work and then hangs on it.
process.exit(failures.length === 0 ? 0 : 1);
