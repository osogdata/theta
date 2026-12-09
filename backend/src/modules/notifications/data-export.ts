import { randomBytes } from "node:crypto";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import yazl from "yazl";
import { config } from "../../config.ts";
import { dataExportsRepo, notificationsRepo } from "../../data/index.ts";
import type { ExportFile } from "../../data/data-exports.ts";
import { reportError } from "../../sentry.ts";
import { appUrl, buildDataExportReadyEmail } from "../mail/templates.ts";
import { sendEmail } from "../mail/outbox.ts";
import { withLocale } from "../../lib/i18n.ts";
import { attachmentKindFor } from "../../lib/mime.ts";
import { BUNNY_MP4_RUNGS, bunnyCdnUrl, bunnyMp4Name } from "../uploads/bunny.ts";
import { keyForUrl, uploadStore } from "../uploads/store.ts";

/**
 * "DOWNLOAD DINE DATA" — the job behind `POST /me/data-exports` (OSO-693).
 *
 * Here and not in a module of its own because it reads on the system
 * connection (`withSystemData`), which the chokepoint test allows only under
 * src/modules/notifications — the same reason `theta.mail` and the transcode
 * handler are declared here. See data/data-exports.ts for why the system
 * connection at all.
 *
 * THE SHAPE: collect (one read transaction) → check that every file of the
 * member's can be fetched → stream the zip, one file at a time, straight into
 * the store → mark ready → retire older exports → mail. Network work happens
 * outside any transaction (jobs.ts, rule 1).
 *
 * NOTHING TOUCHES THE DISK. The first version fetched every file to a temp
 * directory and zipped from there; the first real member to ask had 4.4 GB of
 * uploads, the worker's /tmp is a 1 GiB emptyDir, and Kubernetes evicted the
 * pod a minute in — taking the job, whatever else the worker was running, and
 * the handler's `catch` with it, so the row sat `pending`. Streamed, the job's
 * footprint is a few multipart buffers whatever the export weighs.
 *
 * THE MEMBER CHOOSES THE FILES (OSO-814): photos, videos and the rest can each
 * be left out, and a Bunny video comes as the MP4 the site plays unless they
 * asked for originals. What is left out still gets its line in `filer.json`.
 *
 * THE CHECK COMES FIRST because a zip entry cannot be taken back: one video
 * that will not download (a Bunny original the library does not expose, a key
 * with no bytes behind it) would abort the archive midway. Checked first, a
 * missing file is a line in `filer.json` and the rest still ships. A file that
 * passes the check and then breaks mid-transfer does abort the export, which
 * is marked failed like any other.
 *
 * ONE ATTEMPT. A failure marks the export `failed` and is reported, not
 * rethrown: the member sees "noget gik galt" and can ask again, which is a
 * better retry than pg-boss's — it starts from a fresh collection.
 */

const DATA_EXPORT_TTL_DAYS = 7;
const TTL_MS = DATA_EXPORT_TTL_DAYS * 24 * 60 * 60 * 1000;
/** A pending export this old was lost by a worker, not slow. */
const STALE_PENDING_MS = 24 * 60 * 60 * 1000;

const README = `Dine data fra Theta
===================

Denne zip-fil indeholder de oplysninger, Theta har om dig (databeskyttelses-
forordningens artikel 15 og 20). Filerne er i JSON, et almindeligt
maskinlæsbart format, og kan åbnes i en teksteditor.

  konto.json            Din konto og profil, notifikationsindstillinger,
                        enheder der får notifikationer, hvem du har blokeret,
                        og hvilke eksperimenter du har fået adgang til.
  sessioner.json        Dine logins: hvornår, fra hvilken browser og IP-adresse.
  grupper.json          De grupper du er med i, din rolle og dine ansøgningssvar.
  foelger.json          De offentlige grupper du følger uden at være medlem.
  opslag.json           Dine opslag.
  kommentarer.json      Dine kommentarer og svar.
  reaktioner.json       Dine reaktioner på opslag og beskeder.
  bogmaerker.json       Dine bogmærker.
  afstemninger.json     Dine svar i afstemninger.
  begivenheder.json     Begivenheder du har oprettet.
  tilmeldinger.json     Begivenheder du har tilmeldt dig.
  dokumenter.json       Dokumenter du har lagt op.
  beskeder.json         Dine samtaler, med alle deltageres beskeder.
  feedback.json         Feedback du har sendt til os, og vores svar.
  notifikationer.json   De notifikationer du har fået.
  filer.json            Oversigt over dine billeder, videoer og filer, også
                        dem du valgte ikke at få med.
  filer/                De filer du valgte. Et tal i JSON-filerne under "file",
                        "attachments" eller "images" peger på en fil her;
                        "description" er den beskrivelse, du skrev til billedet.
                        Videoer er den komprimerede udgave, der afspilles på
                        Theta, medmindre du bad om originalerne. Oplysningerne
                        i filer.json gælder altid den fil, du lagde op.

Adgangskoder, loginnøgler og dit MitID-id er ikke med. Det er nøgler til
kontoen, ikke oplysninger om dig.

Spørgsmål: support@theta.dk
`;

/** Safe inside a zip and on every desktop OS: no separators, no control characters, bounded. */
function safeName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").trim();
  return (cleaned || "fil").slice(0, 120);
}

type Kind = "images" | "videos" | "files";

function kindOf(file: ExportFile): Kind {
  if (file.host === "bunny") return "videos";
  const kind = attachmentKindFor(file);
  return kind === "image" ? "images" : kind === "video" ? "videos" : "files";
}

const LEFT_OUT: Record<Kind, string> = {
  images: "Ikke med: du valgte billeder fra.",
  videos: "Ikke med: du valgte videoer fra.",
  files: "Ikke med: du valgte andre filer fra.",
};

/** Where a file's bytes are: a key in our store, or one file in a Bunny video's directory. */
type Source = { key: string } | { guid: string; name: string };

/**
 * Where to fetch a file's bytes from, or null when they cannot be had. Asked of
 * every file before the zip starts; see above.
 *
 * A Bunny video comes as the largest MP4 rung it has, unless the member asked
 * for originals: from the rung its dimensions name down, or from the top when
 * they are unknown (`bunnyMp4Name` then says 360p, a floor for playback and far
 * too low for the member's only copy). With no rung at all it comes as the
 * original: a large file is better than no file.
 */
async function locate(file: ExportFile, originals: boolean): Promise<Source | null> {
  if (file.host === "bunny") {
    if (!file.externalId || !config().bunny) return null;
    const top = file.width && file.height ? BUNNY_MP4_RUNGS.indexOf(bunnyMp4Name(file.width, file.height)) : 0;
    const names = originals ? ["original"] : [...BUNNY_MP4_RUNGS.slice(top), "original"];
    for (const name of names) {
      // A GET, not a HEAD: the request `openFile` will make, so a CDN that
      // answers the two differently cannot pass the check and fail the zip. One
      // byte of it, so a cache miss does not pull the whole original to the edge.
      // A probe that throws is a rung we cannot have, not the end of the ladder.
      const res = await fetch(bunnyCdnUrl(file.externalId, name), { headers: { range: "bytes=0-0" } }).catch(() => null);
      await res?.body?.cancel();
      if (res?.ok) return { guid: file.externalId, name };
    }
    return null;
  }
  const key = keyForUrl(file.url);
  return key != null && (await uploadStore().exists(key)) ? { key } : null;
}

async function openFile(source: Source): Promise<Readable> {
  if ("guid" in source) {
    const res = await fetch(bunnyCdnUrl(source.guid, source.name));
    if (!res.ok || !res.body) throw new Error(`bunny ${source.name} ${res.status}`);
    return Readable.fromWeb(res.body as WebReadableStream<Uint8Array>);
  }
  const object = await uploadStore().get(source.key);
  if (!object) throw new Error("no bytes at the upload's key");
  return object.body;
}

/**
 * The zip as one stream, with its length counted on the way out. yazl opens
 * each file only when the entry before it is done, so one download is in
 * flight at a time.
 *
 * yazl does not pass on a source stream's error — its pipe just stalls — so
 * each source is wired to fail the output itself, or a dropped connection
 * would hang the upload for good.
 */
function zipStream(sections: Record<string, unknown>, files: { from: Source; zipPath: string }[]) {
  const zip = new yazl.ZipFile();
  let bytes = 0;
  let source: Readable | null = null;
  const out = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  const fail = (error: unknown) => out.destroy(error instanceof Error ? error : new Error(String(error)));
  // yazl starts pumping now, and a file can fail before `putStream` is reading.
  // With no listener that error would crash the worker; the consumer still
  // gets it, because a destroyed stream hands its error to whoever reads next.
  out.on("error", () => {});
  zip.on("error", fail);
  // A failed upload leaves the current download paused mid-body; close it.
  out.on("close", () => source?.destroy());
  zip.outputStream.pipe(out);

  zip.addBuffer(Buffer.from(README, "utf8"), "LAES-MIG.txt");
  for (const [name, value] of Object.entries(sections)) {
    zip.addBuffer(Buffer.from(JSON.stringify(value, null, 2), "utf8"), name);
  }
  // Photos and videos are compressed already; storing them saves minutes of CPU for nothing lost.
  for (const { from, zipPath } of files) {
    zip.addReadStreamLazy(zipPath, { compress: false }, (cb) => {
      openFile(from).then((stream) => {
        if (out.destroyed) return stream.destroy();
        source = stream.on("error", fail);
        cb(null, stream);
      }, fail);
    });
  }
  zip.end();
  return { body: out as Readable, size: () => bytes };
}

export async function runDataExportJob(data: { exportId: number }): Promise<{ status: string }> {
  const exportId = Number(data.exportId);
  const row = await notificationsRepo.withSystemData((ctx) => dataExportsRepo.dataExportForJob(ctx, exportId));
  if (!row || row.status !== "pending" || row.userId == null) return { status: "skipped" };
  const userId = row.userId;
  const include = row.include;

  try {
    const collected = await notificationsRepo.withSystemData((ctx) => dataExportsRepo.collectDataExportForJob(ctx, userId));

    const present: { from: Source; zipPath: string }[] = [];
    const index = [];
    for (const file of collected.files) {
      const meta = { file: file.id, filename: file.filename, contentType: file.contentType, size: file.filesize, uploadedAt: file.createdAt };
      const kind = kindOf(file);
      if (!include[kind]) {
        index.push({ ...meta, path: null, notIncluded: LEFT_OUT[kind] });
        continue;
      }
      const source = await locate(file, include.videoOriginals).catch(() => null);
      if (source) {
        // The compressed copy is an MP4 whatever was uploaded, and is named so.
        const compressed = "guid" in source && source.name !== "original";
        const ext = file.extension ? `.${file.extension}` : null;
        const base = ext && file.filename.toLowerCase().endsWith(ext.toLowerCase()) ? file.filename.slice(0, -ext.length) : file.filename;
        const name = compressed ? `${safeName(base)}.mp4` : safeName(file.filename);
        const zipPath = `filer/${file.id}-${name}`;
        present.push({ from: source, zipPath });
        index.push({ ...meta, path: zipPath, ...(compressed ? { version: "komprimeret" } : {}) });
      } else {
        index.push({ ...meta, path: null, missing: "Filen kunne ikke hentes. Skriv til support@theta.dk, hvis du har brug for den." });
      }
    }

    // Outside `default/` — the prefix a CDN may serve — and unguessable, so
    // the key is not an address even if the bucket were listable by path.
    const storageKey = `exports/${userId}/${exportId}-${randomBytes(16).toString("hex")}.zip`;
    const zip = zipStream({ ...collected.sections, "filer.json": index }, present);
    await uploadStore().putStream(storageKey, zip.body, "application/zip");
    const size = zip.size();

    const expiresAt = new Date(Date.now() + TTL_MS);
    const retired = await notificationsRepo.withSystemData(async (ctx) =>
      (await dataExportsRepo.markDataExportReadyForJob(ctx, exportId, { storageKey, filesize: size, expiresAt }))
        ? dataExportsRepo.expireDataExportsForJob(ctx, { supersededBy: { userId, id: exportId } })
        : null,
    );
    // Given up on while it ran (OSO-807): the member may already hold a newer
    // export. Keep that one, drop this file, and mail nobody.
    if (retired == null) {
      await deleteFiles([{ storageKey }]);
      return { status: "failed" };
    }
    await deleteFiles(retired);

    const to = collected.email;
    if (to) {
      await sendEmail(
        withLocale(collected.locale, () =>
          buildDataExportReadyEmail({ to, url: appUrl("/indstillinger/privatliv"), expiresAt }),
        ),
      );
    }
    return { status: "ready" };
  } catch (error) {
    reportError(error, { where: "data-export" });
    await notificationsRepo.withSystemData((ctx) =>
      dataExportsRepo.markDataExportFailedForJob(ctx, exportId, error instanceof Error ? error.message : String(error)),
    );
    return { status: "failed" };
  }
}

async function deleteFiles(rows: { storageKey: string }[]): Promise<void> {
  for (const r of rows) {
    // A file already gone is the outcome we wanted; one that will not delete
    // is reported and left for the next run (the row no longer points at it).
    await uploadStore()
      .delete(r.storageKey)
      .catch((error) => reportError(error, { where: "data-export-cleanup" }));
  }
}

/**
 * The nightly clean-up: files past their seven days, and files whose member
 * has since deleted their account (the row's `user_id` went NULL with them).
 * Also lets a member whose build was lost by a dying worker ask again.
 */
export async function runExpireDataExportsJob(now = new Date()): Promise<{ expired: number; stale: number }> {
  const { gone, stale } = await notificationsRepo.withSystemData(async (ctx) => ({
    gone: await dataExportsRepo.expireDataExportsForJob(ctx, { now }),
    stale: await dataExportsRepo.failStalePendingExportsForJob(ctx, new Date(now.getTime() - STALE_PENDING_MS)),
  }));
  await deleteFiles(gone);
  return { expired: gone.length, stale };
}
