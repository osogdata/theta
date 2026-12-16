import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { mediaRepo, uploadsRepo } from "../../data/index.ts";
import type { UploadRow } from "../../data/uploads.ts";
import type { DataContext } from "../../data/context.ts";
import { defineRoute, SIGNED } from "../../http/define-route.ts";
import { Problem } from "../../http/problems.ts";
import { hardenedHeaders } from "../../modules/media/serve.ts";
import {
  verifyBunnySignature,
  type BunnyRendition,
} from "../../modules/media/sign-url.ts";
import {
  bunnyMp4Name,
  bunnyCdnUrl,
  proxyChildPlaylist,
  proxyMasterPlaylist,
} from "../../modules/uploads/bunny.ts";

/**
 * BUNNY VIDEO DELIVERY — OSO-645 V7, fase 2.
 *
 *     GET /media/:id/hls          the master playlist, proxied
 *     GET /media/:id/hls/*        a child playlist, segments signed absolute
 *     GET /media/:id/mp4          302 → signed MP4 fallback on the CDN
 *     GET /media/:id/poster.jpg   302 → signed thumbnail on the CDN
 *
 * These sit BESIDE `GET /media/:id/:rendition` (the image variant route): the
 * segments here are static path names, and Fastify's router prefers a static
 * child over the `:rendition` parameter, so an image upload asking for `thumb`
 * still lands on the variant route and a bunny video asking for `hls` lands
 * here. A `host=local` row that reaches one of these is a 404 — the bytes are
 * not on Bunny.
 *
 * AUTHORIZATION IS THE MEDIA ROUTE's, restated for the bunny signature scheme:
 * a valid `?exp=&sig=` over `(id, rendition, exp)` is a complete credential; a
 * public-tier row is served unsigned; anything else is a 404, never a 403 (D7).
 * The visibility decision is `src/data/media.ts`, the one canonical predicate —
 * so a bunny video in a secret group is exactly as reachable as a local image
 * in one, and no more.
 *
 * THE PLAYLIST PROXY NEVER TOUCHES VIDEO BYTES. It fetches two small text files
 * (the master and one child playlist) and rewrites them; the segments carry
 * absolute, directory-token-signed CDN URLs and stream straight from Bunny.
 * That is what keeps this affordable on a 4-core box and what makes it work in
 * a native `<video>` with no client-side signing hook.
 */

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const ChildParams = z.object({
  id: z.coerce.number().int().positive(),
  "*": z.string().min(1).max(256),
});
// Not strict, and for the same reason `MediaQuery` in `media.ts` is not: these
// URLs leave the system into `<video>` elements and CDNs that append their own
// parameters. See that file's note.
const SigQuery = z.object({
  exp: z.coerce.number().int().positive().optional(),
  sig: z.string().min(16).max(128).optional(),
});

/**
 * Resolve the bunny video this request is entitled to, or throw the 404 that a
 * missing one gives. Mirrors the media route's signature-then-public order.
 */
async function authorizeBunnyVideo(
  request: FastifyRequest,
  id: number,
  rendition: BunnyRendition,
  query: { exp?: number | undefined; sig?: string | undefined },
): Promise<UploadRow> {
  const bunnyRow = (row: UploadRow | null): UploadRow => {
    // host=bunny AND ready: a processing/failed row has nothing on the CDN, and
    // a local row's bytes are not there at all.
    if (!row || row.host !== "bunny" || row.status !== "ready") {
      throw new Problem("notFound");
    }
    return row;
  };

  const { exp, sig } = query;
  if (exp != null && sig != null && verifyBunnySignature(id, rendition, exp, sig)) {
    return bunnyRow(await request.data((ctx: DataContext) => uploadsRepo.findForSignedUrl(ctx, id)));
  }

  const resolved = await request.data((ctx: DataContext) => mediaRepo.resolveMedia(ctx, id));
  if (!resolved || resolved.verdict.tier !== "public" || !resolved.verdict.visible) {
    throw new Problem("notFound");
  }
  return bunnyRow(resolved.row);
}

/** m3u8, hardened and privately cacheable to the end of the signature window. */
function sendPlaylist(reply: FastifyReply, body: string): FastifyReply {
  hardenedHeaders(reply);
  return reply
    .header("cache-control", "private, max-age=60")
    .type("application/vnd.apple.mpegurl")
    .send(body);
}

export async function bunnyMediaRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/media/:id/hls",
    visibility: SIGNED,
    summary: "En Bunny-videos HLS-afspilningsliste (proxy).",
    description:
      "The master playlist for a `host=bunny` video, with child-playlist URIs " +
      "rewritten back to this API. Same signature/public-tier rule as " +
      "`GET /media/{id}/{rendition}`; a bad signature is a 404.",
    schema: { params: IdParam, querystring: SigQuery },
    response: { bytes: true, contentType: "application/vnd.apple.mpegurl" },
    handler: async (request, reply) => {
      const { id } = request.params;
      const row = await authorizeBunnyVideo(request, id, "hls", request.query);
      const query = new URLSearchParams(request.query as Record<string, string>).toString();
      const suffix = query ? `?${query}` : "";
      const body = await proxyMasterPlaylist(
        row.externalId!,
        (name) => `/api/v1/media/${id}/hls/${name}${suffix}`,
      );
      if (body == null) throw new Problem("notFound");
      return sendPlaylist(reply, body);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/:id/hls/*",
    visibility: SIGNED,
    summary: "En child-playlist for en Bunny-video (proxy).",
    description:
      "A child playlist, every segment rewritten to an absolute, signed CDN " +
      "URL so it streams straight from Bunny. Same authorization as the master.",
    schema: { params: ChildParams, querystring: SigQuery },
    response: { bytes: true, contentType: "application/vnd.apple.mpegurl" },
    handler: async (request, reply) => {
      const { id } = request.params;
      const child = request.params["*"];
      const row = await authorizeBunnyVideo(request, id, "hls", request.query);
      const body = await proxyChildPlaylist(row.externalId!, child);
      if (body == null) throw new Problem("notFound");
      return sendPlaylist(reply, body);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/:id/mp4",
    visibility: SIGNED,
    summary: "En Bunny-videos MP4-fallback.",
    description:
      "302 to the signed single-file MP4 on the CDN — V8's last resort where " +
      "HLS is unsupported. Same authorization as the playlist.",
    schema: { params: IdParam, querystring: SigQuery },
    response: { bytes: true, contentType: "video/mp4" },
    handler: async (request, reply) => {
      const { id } = request.params;
      const row = await authorizeBunnyVideo(request, id, "mp4", request.query);
      return reply
        .header("cache-control", "private, max-age=60")
        .redirect(bunnyCdnUrl(row.externalId!, bunnyMp4Name(row.width, row.height)), 302);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/:id/poster.jpg",
    visibility: SIGNED,
    summary: "En Bunny-videos posterbillede.",
    description: "302 to the signed thumbnail on the CDN. Same authorization.",
    schema: { params: IdParam, querystring: SigQuery },
    response: { bytes: true, contentType: "image/jpeg" },
    handler: async (request, reply) => {
      const { id } = request.params;
      const row = await authorizeBunnyVideo(request, id, "poster", request.query);
      return reply
        .header("cache-control", "private, max-age=60")
        .redirect(bunnyCdnUrl(row.externalId!, "thumbnail.jpg"), 302);
    },
  });
}
