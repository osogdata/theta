/**
 * Move the upload BYTES between two S3 buckets, using the manifest the ETL's
 * loader wrote.
 *
 * INERT AS SHIPPED — nothing writes that manifest any more. The Discourse
 * migration ran and `src/etl/` was deleted; this file is kept because the key
 * mapping it encodes is the one a re-migration would need again, and because
 * the CopyObject loop is worth not rewriting. The producer is in the private
 * pre-release history (CONVENTIONS.md → Layout) if that day comes.
 *
 * Production Discourse kept its uploads in SeaweedFS (S3 API) under Discourse's
 * own keys (`original/1X/<sha1>.<ext>` — no `default/` prefix); the new service
 * asks for `default/original/1X/<sha1>.<ext>`. `src/etl/loaders/identity.ts`
 * wrote `upload-key-map.ndjson` next to the extracts with one line per
 * migrated upload: `source_path` (where Discourse kept it) and `target_key`
 * (where serveUpload will look). This copies FROM THAT MANIFEST, server-side
 * (CopyObject), so the bytes never leave the store.
 *
 *   UPLOADS_S3_ENDPOINT=http://127.0.0.1:8333 \
 *   UPLOADS_S3_ACCESS_KEY_ID=... UPLOADS_S3_SECRET_ACCESS_KEY=... \
 *   node tools/migrate-bytes-s3.mjs <source-bucket> <manifest> <target-bucket>
 *
 * Idempotent: an object already present at target_key with the same size is
 * skipped, so a re-run after a partial failure only does the remainder.
 * Missing sources are reported, not fatal — Discourse's reaper deleted live
 * files at least once (PR #108), so some manifest rows point at nothing.
 */
import { readFile } from "node:fs/promises";
import {
  CopyObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const [sourceBucket, manifestPath, targetBucket] = process.argv.slice(2);
if (!sourceBucket || !manifestPath || !targetBucket) {
  throw new Error("usage: migrate-bytes-s3.mjs <source-bucket> <manifest> <target-bucket>");
}

const env = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
};

const s3 = new S3Client({
  endpoint: env("UPLOADS_S3_ENDPOINT"),
  region: process.env.UPLOADS_S3_REGION || "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: env("UPLOADS_S3_ACCESS_KEY_ID"),
    secretAccessKey: env("UPLOADS_S3_SECRET_ACCESS_KEY"),
  },
});

async function head(bucket, key) {
  try {
    return await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === "NotFound") return null;
    throw err;
  }
}

const lines = (await readFile(manifestPath, "utf8")).split("\n").filter((l) => l.trim() !== "");
if (lines.length === 0) throw new Error(`${manifestPath} is empty — the loader wrote no manifest`);

let copied = 0, skipped = 0;
const missing = [], failed = [];
const CONCURRENCY = 8;
let next = 0;

async function worker() {
  while (next < lines.length) {
    const entry = JSON.parse(lines[next++]);
    // Discourse's S3 store has no `default/` prefix; its local store does.
    // The manifest records what the source row said; strip the local-store
    // spelling if it is there so the same manifest works for both.
    const sourceKey = String(entry.source_path).replace(/^\/?uploads\//, "").replace(/^default\//, "");
    const targetKey = String(entry.target_key);
    try {
      const src = await head(sourceBucket, sourceKey);
      if (!src) { missing.push(`${entry.id} ${sourceKey}`); continue; }
      const dst = await head(targetBucket, targetKey);
      if (dst && dst.ContentLength === src.ContentLength) { skipped++; continue; }
      await s3.send(new CopyObjectCommand({
        Bucket: targetBucket,
        Key: targetKey,
        CopySource: `/${sourceBucket}/${encodeURIComponent(sourceKey).replace(/%2F/g, "/")}`,
        ContentType: src.ContentType,
        MetadataDirective: "COPY",
      }));
      copied++;
      if ((copied + skipped) % 200 === 0) console.log(`  ${copied} copied, ${skipped} present, ${missing.length} missing`);
    } catch (err) {
      failed.push(`${entry.id} ${sourceKey} -> ${targetKey}: ${err.message}`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));

console.log(`copied ${copied}, already present ${skipped}, missing at source ${missing.length}, failed ${failed.length} (of ${lines.length})`);
if (missing.length) console.log("missing:\n  " + missing.slice(0, 50).join("\n  ") + (missing.length > 50 ? `\n  … ${missing.length - 50} more` : ""));
if (failed.length) {
  console.error("failed:\n  " + failed.join("\n  "));
  process.exit(1);
}
