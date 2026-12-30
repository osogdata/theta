import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dataExportsRepo } from "../../data/index.ts";
import { DATA_EXPORT_JOB_EXPIRY_SECONDS, type DataExportRow } from "../../data/data-exports.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { once, requestFingerprint, requireIdempotencyKey } from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { enqueue, QUEUES } from "../../modules/notifications/queue.ts";
import { uploadStore } from "../../modules/uploads/store.ts";
import { reportError } from "../../sentry.ts";
import { CreateDataExportBodySchema, DataExportSchema, type DataExport } from "../../schemas/user.ts";
import { t } from "../../lib/i18n.ts";
import userMessages from "../../messages/users.ts";

/**
 * "DOWNLOAD DINE DATA" — OSO-693 (GDPR art. 15 and 20).
 *
 * Asking is `POST`, and the build happens in the worker (`theta.data-export`),
 * which mails the member when it is done. The file is handed out only to its
 * owner's session — the mail links to the settings page, not to the file — and
 * only for seven days.
 */

const serialize = (r: DataExportRow): DataExport => ({
  id: r.id,
  status: r.status,
  filesize: r.filesize,
  requestedAt: r.requestedAt.toISOString(),
  completedAt: r.completedAt?.toISOString() ?? null,
  expiresAt: r.expiresAt?.toISOString() ?? null,
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });

/** `theta-data-2026-09-24.zip` — the day it was built, in Danish time. */
const downloadName = (at: Date | null) =>
  `theta-data-${new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Copenhagen" }).format(at ?? new Date())}.zip`;

export async function dataExportRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/me/data-exports",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Bestil en eksport af alle mine data.",
    schema: { body: CreateDataExportBodySchema.nullish() },
    description:
      "Starts building a zip of everything that is the caller's (JSON plus " +
      "the files they chose in `include`) and mails them when it is ready. " +
      "Without `include`, every file goes in and videos are compressed. ONE AT A TIME: `409` " +
      "while an earlier one is still being built. A `ready` one does not " +
      "block a new one; the new one replaces it once built. Requires an " +
      "`Idempotency-Key` (D13).",
    response: { data: DataExportSchema },
    handler: async (request, reply) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const key = requireIdempotencyKey(request);

      const { replay, result } = await request.data((ctx) =>
        once(ctx, { userId: viewer.id, key, requestHash: requestFingerprint(request), status: 201 }, async () => {
          const include = request.body?.include;
          const row = await dataExportsRepo.createDataExport(ctx, viewer.id, {
            images: include?.images ?? true,
            videos: include?.videos ?? true,
            files: include?.files ?? true,
            videoOriginals: include?.videoOriginals ?? false,
          });
          if (!row) {
            throw new Problem("conflict", {
              message: t(userMessages).exportAlreadyOrdered,
            });
          }
          return serialize(row);
        }),
      );

      if (!replay) {
        try {
          // After the commit: a job enqueued for a rolled-back row would find nothing.
          await enqueue(
            QUEUES.dataExport,
            { exportId: result.id },
            { retryLimit: 0, singletonKey: `data-export-${result.id}`, expireInSeconds: DATA_EXPORT_JOB_EXPIRY_SECONDS },
          );
        } catch (error) {
          // No job, no build: mark it failed now rather than leave a pending
          // row that blocks the next attempt until the nightly sweep.
          reportError(error, { requestId: request.id, where: "data-export-enqueue" });
          await request.data((ctx) => dataExportsRepo.markOwnDataExportFailed(ctx, viewer.id, result.id));
          throw new Problem("internalError", { message: t(userMessages).exportNotStarted });
        }
      }
      void reply.header("Location", `/api/v1/me/data-exports/${result.id}`);
      return ok(result, replay ? { idempotentReplay: true } : {});
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/data-exports",
    visibility: AUTHENTICATED,
    summary: "Mine seneste dataeksporter.",
    description: "Newest first, at most five: what the settings page shows.",
    response: { data: z.array(DataExportSchema) },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const rows = await request.data((ctx) => dataExportsRepo.listDataExports(ctx, viewer.id));
      return ok(rows.map(serialize));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/data-exports/:id/download",
    visibility: AUTHENTICATED,
    summary: "Hent en færdig dataeksport.",
    description:
      "The zip, as an attachment, to its owner's session only — somebody " +
      "else's export is `404`, never `403`. `410` once it has expired or " +
      "was replaced by a newer one, and while it is not built yet.",
    schema: { params: IdParam },
    response: { bytes: true, contentType: "application/zip" },
    handler: async (request, reply) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const row = await request.data((ctx) => dataExportsRepo.findDataExport(ctx, viewer.id, request.params.id));
      if (!row) throw new Problem("notFound");
      if (row.status !== "ready" || !row.storageKey || !row.expiresAt || row.expiresAt <= new Date()) {
        throw new Problem("gone", { message: t(userMessages).exportGone });
      }
      const object = await uploadStore().get(row.storageKey, null, request.signal);
      if (!object) throw new Problem("gone", { message: t(userMessages).exportGone });
      return reply
        .header("content-type", "application/zip")
        .header("content-length", String(object.size))
        .header("content-disposition", `attachment; filename="${downloadName(row.completedAt)}"`)
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .send(object.body);
    },
  });
}
