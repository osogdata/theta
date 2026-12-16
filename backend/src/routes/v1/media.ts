import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { mediaRepo, uploadsRepo } from "../../data/index.ts";
import { defineRoute, PUBLIC, SIGNED } from "../../http/define-route.ts";
import { Problem } from "../../http/problems.ts";
import {
  cachedPublicMedia,
  rememberPublicMedia,
  rememberPublicTier,
} from "../../modules/media/cache.ts";
import {
  deliverMedia,
  hardenedHeaders,
  IMMUTABLE_PUBLIC,
  keyFor,
  variantBytes,
} from "../../modules/media/serve.ts";
import {
  verifyGroupAvatarSignature,
  verifyMediaSignature,
} from "../../modules/media/sign-url.ts";
import { snapToAllowedSize, variantSize } from "../../modules/media/variants.ts";
import { groupAvatarPng } from "../../modules/uploads/group-avatar.ts";
import {
  LETTER_AVATAR_COLOURS,
  LETTER_AVATAR_SIZES,
  deletedPersonAvatarPng,
  letterAvatarPng,
  snapToLetterAvatarSize,
} from "../../modules/uploads/letter-avatar.ts";

/**
 * THE BYTES — spec §2.9, §1.11, D16
 *
 *     GET /api/v1/media/{id}/{rendition}[?exp=&sig=]
 *     GET /api/v1/media/letter-avatars/{letter}/{colourIndex}/{size}.png
 *     GET /api/v1/media/letter-avatars/{letter}/{size}.png   (legacy)
 *     GET /api/v1/media/deleted-person-avatars/{size}.png
 *     GET /api/v1/media/group-avatars/{a}/{b}/{size}.png?sig=
 *
 * DIVERGENCE FROM SPEC §2.9, RECORDED (orchestrator ruling R1, quirk S0-13)
 * §2.9 writes this route as `GET /media/{sha1}/{rendition}.{ext}`. It is
 * id-addressed here, with no extension segment. The full argument is in
 * `src/modules/media/sign-url.ts`; the short version is that the sha1 form
 * would require `sha1` and `extension` on every wire URL, which means joining
 * `uploads` into twelve repository files and 39 `avatarUploadId` call sites,
 * and it buys none of the properties D16 actually names.
 *
 * THIS ROUTE DOES NOT LOOK AT THE SESSION, AND THAT IS A BEHAVIOUR CHANGE
 * `/theta/media/:id` authorizes by SESSION: a signed-in member gets any image
 * they may see. This one authorizes by SIGNATURE or by PUBLIC TIER, and a
 * member hitting a protected id with no signature gets 404 where the old route
 * gave them bytes.
 *
 * That is D16 working rather than D16 failing. The whole reason the URL
 * carries its own credential is that an `<Image>` in React Native and an
 * `<img>` in an email carry no session — so if the session were an accepted
 * arm here, every serializer could keep emitting unsigned URLs, the two
 * consumers that cannot hold a cookie would keep being broken, and nothing
 * would ever force the signing path to be correct. Every serializer emits a
 * signed URL for protected media (`modules/media/sign-url.ts`), so no client
 * ever has to construct one.
 *
 * The consequence for testing is that `test/media-matrix.test.ts` cannot be
 * re-pointed at this path: the principal matrix belongs on
 * `GET /uploads/{id}/content`, which is where the viewer check now lives.
 *
 * The order of authorization, and every step of it is load-bearing:
 *  1. THE RENDITION NAME MUST BE IN THE CLOSED ALLOWLIST — checked before the
 *     database, before sharp and before the store. That closure is cutover
 *     blocker F-6: the old endpoint accepted any integer from 8 to 4096 as a
 *     size and RENDERED AND STORED it, unauthenticated, which is ~4,000
 *     objects per image reachable by a `for` loop.
 *  2. A VALID SIGNATURE serves the object, at exactly the rendition it names,
 *     unless the post, message or document it was on has been deleted.
 *  3. Otherwise the object must be PUBLIC TIER — the anonymous verdict from
 *     `src/data/media.ts`, the one canonical predicate — and is then served
 *     unsigned and `immutable`.
 *  4. Anything else is a 404. NEVER a 403: a status code that distinguishes
 *     "exists but not yours" from "does not exist" is an existence oracle for
 *     every secret group's file (D7, `src/db/visibility.ts` consequence 1).
 */

const MediaParams = z.object({
  id: z.coerce.number().int().positive(),
  /** A name from `modules/media/variants.ts`. Anything else 404s at step 1. */
  rendition: z.string().min(1).max(16),
});

/**
 * `exp` and `sig` are OPTIONAL in the schema and mandatory in the handler for
 * anything that is not public tier. They cannot be required here: a public
 * media URL carries neither, and a schema that demanded them would answer
 * `400 badRequest` for every avatar on the site.
 *
 * And it is deliberately not strict — the one exemption from §1.4. §1.4's
 * strict-query rule exists so `?statuss=pending` on a member list is a 400
 * instead of a silently unfiltered page: a mistyped filter that is ignored
 * returns the WRONG ROWS and nobody notices. That failure mode does not exist
 * here. This URL is a STRING THAT LEAVES THE SYSTEM — it goes into an `<img>`,
 * into a notification email, into a native client's image cache — and is then
 * re-fetched by software we do not control. A CDN appends its own parameters, a
 * mail gateway rewrites links with tracking parameters, and client code appends
 * `?v=2` to bust a cache. Under `strictObject` each of those answers `400
 * unknownParameter` in a JSON envelope where an image was expected, and the
 * member sees a broken image with no way to report anything useful.
 *
 * Nothing is silently ignored in the dangerous sense either: an unrecognised
 * parameter cannot change which bytes are served, and a MISSPELT `sig` is not
 * quietly honoured — it simply is not a signature, so the request falls
 * through to the public-tier arm and 404s if the object is protected. The
 * mistake is still loud; it is just loud in the right status code.
 *
 * This exemption is for the two operations that publish URLs into email and
 * native clients. Do not copy it onto a JSON collection.
 */
const MediaQuery = z.object({
  exp: z.coerce.number().int().positive().optional(),
  sig: z.string().min(16).max(128).optional(),
  /**
   * `1`: the bytes come from this origin as `attachment`, under the file's
   * own name, rather than by redirect (OSO-1628, `deliverMedia`). Not part of
   * the signature: it changes how the authorized bytes are delivered, never
   * which.
   */
  download: z.literal("1").optional(),
});

const LetterParams = z.object({
  letter: z.string().min(1).max(8),
  /** `48.png`. The extension is decoration; the size is the contract. */
  file: z.string().min(1).max(16),
});

/** The colour is checked in the handler: a bad one is a 404, as any media miss. */
const ColouredLetterParams = LetterParams.extend({ colour: z.string().max(4) });

const DeletedPersonParams = z.object({ file: z.string().min(1).max(16) });

const GroupAvatarParams = z.object({
  /** Face tokens — `http/serialize.ts#faceToken`. */
  a: z.string().min(1).max(24),
  b: z.string().min(1).max(24),
  file: z.string().min(1).max(16),
});

const GroupAvatarQuery = z.object({ sig: z.string().min(16).max(128).optional() });

/**
 * The letter param, decoded once more as it always was. A `%` the router
 * already decoded (`%25` in the URL) is not an escape, and `decodeURIComponent`
 * throws on it: that is a 404 like any other bad media address, not a 500.
 */
function letterOf(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    throw new Problem("notFound");
  }
}

/** `48.png` -> 48; anything that is not a sane pixel count is a 404. */
function sizeOf(file: string): number {
  const size = Number.parseInt(file, 10);
  if (!Number.isFinite(size) || size < 8 || size > 1024) throw new Problem("notFound");
  return size;
}

function sendPng(reply: FastifyReply, png: Buffer, cacheControl: string = IMMUTABLE_PUBLIC) {
  // `nosniff` + the sandbox CSP, for the same reason every other media
  // response carries them (quirk U3) — uniformity, so no media path is the
  // one somebody forgot.
  hardenedHeaders(reply);
  return reply.header("cache-control", cacheControl).type("image/png").send(png);
}

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/media/:id/:rendition",
    /**
     * `signed`, not `public`. Anonymous may call it — and for public-tier
     * media anonymous gets bytes — but the authorization for everything else
     * is the URL's own signature, and labelling that `public` would make it
     * indistinguishable in `openapi.json` from `GET /meta`. See the note on
     * the `signed` kind in src/http/define-route.ts.
     */
    visibility: SIGNED,
    summary: "Hent en fils bytes.",
    description:
      "Public-scope media is served unsigned and `immutable`. Private-scope " +
      "media requires `?exp=&sig=` (HMAC over id, rendition and expiry, " +
      "rounded so every viewer in the same hour gets a byte-identical URL). " +
      "A bad, missing or expired signature is a 404 — never a 403.",
    schema: { params: MediaParams, querystring: MediaQuery },
    response: { bytes: true, contentType: "image/*" },
    handler: async (request, reply) => {
      const { id, rendition } = request.params;

      /**
       * STEP 1 — THE ALLOWLIST GATE, BEFORE ANYTHING ELSE. An unknown
       * rendition never reaches the database, never reaches sharp and never
       * reaches the store. `undefined` means "not in the list"; `null` means
       * "the original", which is a legitimate answer.
       */
      const size = variantSize(rendition);
      if (size === undefined) throw new Problem("notFound");

      /**
       * STEP 2 — THE SIGNATURE. Checked before the database because a valid
       * one is a complete authorization and the anonymous probe is the
       * expensive half of this request.
       */
      const { exp, sig } = request.query;
      const download = request.query.download === "1";
      if (exp != null && sig != null && verifyMediaSignature(id, rendition, exp, sig)) {
        const row = await request.data((ctx) => uploadsRepo.findForSignedUrl(ctx, id));
        if (!row) throw new Problem("notFound");

        /**
         * A SIGNATURE AUTHORIZES ONE RENDITION AND ONLY THAT RENDITION.
         *
         * `keyFor` answers a thumbnail request for a PDF with the ORIGINAL at
         * size `null` — correct for a route, because the vocabulary is shared
         * by every kind of upload and asking a document for a thumbnail is not
         * an error. For a CREDENTIAL it is a widening: a `thumb` signature on
         * a non-raster upload would hand back the whole file, so a URL minted
         * to show a preview would serve the contract behind it.
         */
        if (size != null && keyFor(row, size)?.size == null) {
          throw new Problem("notFound");
        }

        /**
         * THE CREDENTIAL'S OWN EXPIRY GOES DOWN WITH IT. The browser must not
         * be told to keep these bytes for longer than the signature that
         * fetched them lives, or its revalidation lands on a 404 for an image
         * the reader is still entitled to. See `privateCacheFor`.
         */
        return deliverMedia(request, reply, row, size, "protected", exp, download);
      }

      /**
       * STEP 3 — PUBLIC TIER. A cached verdict answers without touching the
       * database at all: it is viewer-independent by construction (it IS the
       * anonymous viewer's answer), so this memoises a fact rather than an
       * authorization decision about a person.
       */
      const cached = cachedPublicMedia(id);
      if (cached) return deliverMedia(request, reply, cached, size, "public", null, download);

      const resolved = await request.data((ctx) => mediaRepo.resolveMedia(ctx, id));

      /**
       * `tier === "public"` IS THE ANONYMOUS VERDICT, and asking for it rather
       * than for `visible` is the entire difference from `/theta/media/:id`.
       * `resolveMedia` computes both — `public_ok` is
       * `referencedAndVisible(null)` regardless of who is asking — so this
       * takes the anonymous half and ignores the session half. A member's own
       * private image therefore needs its signature here, exactly like
       * everybody else's.
       */
      if (!resolved || resolved.verdict.tier !== "public" || !resolved.verdict.visible) {
        throw new Problem("notFound");
      }

      rememberPublicMedia(resolved.row);
      rememberPublicTier(resolved.row.id);
      return deliverMedia(request, reply, resolved.row, size, "public", null, download);
    },
  });

  /* letter avatars */

  defineRoute(app, {
    method: "GET",
    url: "/media/letter-avatars/:letter/:file",
    /**
     * GENUINELY PUBLIC, as is its coloured twin below. The image is a pure
     * function of the letter and the size in the URL: it touches no
     * upload, no row and no viewer, so there is nothing to authorize and
     * nothing a signature could protect.
     */
    visibility: PUBLIC,
    summary: "Den genererede bogstav-avatar for et medlem uden billede.",
    description:
      "A coloured square with a letter in it, generated here rather than " +
      "proxied. The form `avatar.{small,medium,large}` minted before OSO-949; " +
      "still served for the URLs in old emails, the colour hashed from the " +
      "letter alone.",
    schema: { params: LetterParams },
    response: { bytes: true, contentType: "image/png" },
    handler: async (request, reply) => {
      const { letter, file } = request.params;
      /**
       * SNAPPED INTO THE ALLOWLIST, not honoured. This URL is a string in an
       * email and in a browser cache and will eventually be requested with
       * some other size. Snapping bounds the rendering set exactly as F-6
       * requires while never 404ing a URL that used to work. The extension is
       * not validated: the response's own `Content-Type` is what a browser
       * reads.
       */
      const size = snapToAllowedSize(sizeOf(file));
      // No colour in the URL: the letter's own (OSO-949 kept it served).
      return sendPng(reply, await letterAvatarPng(letterOf(letter), null, size));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/letter-avatars/:letter/:colour/:file",
    /** As public as the form above, and for the same reason. */
    visibility: PUBLIC,
    summary: "Bogstav-avataren for et medlem uden billede, i navnets farve.",
    description:
      "The letter on one of the twelve identity colours, the colour index " +
      "being the clients' hash of the display name (OSO-949). " +
      "`avatar.{small,medium,large}` points here for every member with no " +
      "picture. Sizes snap up to 48, 96 or 256.",
    schema: { params: ColouredLetterParams },
    response: { bytes: true, contentType: "image/png" },
    handler: async (request, reply) => {
      const { letter, file } = request.params;
      const colour = Number(request.params.colour);
      if (!/^\d{1,2}$/.test(request.params.colour) || colour >= LETTER_AVATAR_COLOURS.length) {
        throw new Problem("notFound");
      }
      const size = snapToLetterAvatarSize(sizeOf(file));
      return sendPng(reply, await letterAvatarPng(letterOf(letter), colour, size));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/deleted-person-avatars/:file",
    /** As public as the letter avatars: the same picture for everyone. */
    visibility: PUBLIC,
    summary: "Billedet af en slettet konto.",
    description:
      "A grey person on a grey square, for a deleted account's seat in a " +
      "conversation (`Conversation.deletedParticipantCount`). Sizes snap up " +
      "to 48, 96 or 256.",
    schema: { params: DeletedPersonParams },
    response: { bytes: true, contentType: "image/png" },
    handler: async (request, reply) => {
      const size = snapToLetterAvatarSize(sizeOf(request.params.file));
      return sendPng(reply, await deletedPersonAvatarPng(size));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/media/group-avatars/:a/:b/:file",
    /**
     * `signed`: anonymous may call it, but only with the signature
     * `groupAvatarUrl` minted — see there for why a public image is signed.
     */
    visibility: SIGNED,
    summary: "En gruppesamtales avatar: to ansigter i ét billede.",
    description:
      "`Conversation.avatar` for a group: the second title person top-right, " +
      "the first bottom-left with a transparent gap around it. `a`/`b` are a " +
      "photo's upload id or a letter avatar's `{letter}.{colourIndex}`. An id " +
      "that is not somebody's CURRENT avatar is drawn as the '?' face; a bad signature or a size other " +
      "than 48/96/256 is a 404.",
    schema: { params: GroupAvatarParams, querystring: GroupAvatarQuery },
    response: { bytes: true, contentType: "image/png" },
    handler: async (request, reply) => {
      const { a, b, file } = request.params;
      const size = Number.parseInt(file, 10);
      const sig = request.query.sig;
      if (
        !(LETTER_AVATAR_SIZES as readonly number[]).includes(size) ||
        sig == null ||
        !verifyGroupAvatarSignature(a, b, size, sig)
      ) {
        throw new Problem("notFound");
      }

      /**
       * A PHOTO TOKEN RENDERS ONLY A CURRENT AVATAR — never "any public
       * upload", even under a valid signature, so the route cannot become a
       * way to fetch a group's images by id (`mediaRepo.currentAvatar`).
       *
       * One that is not (any more) somebody's avatar is drawn as the "?"
       * face rather than failing the whole picture: an inbox or a push minted
       * the URL before the photo changed, and half a group's face beats a
       * broken image — the push extension has seconds and one try. Nothing of
       * the upload reaches the response either way.
       */
      let standIn = false;
      const face = async (token: string): Promise<Buffer> => {
        if (/^\d+$/.test(token)) {
          const row = await request.data((ctx) => mediaRepo.currentAvatar(ctx, Number(token)));
          const bytes = row && (await variantBytes(row, size));
          if (bytes) return bytes;
          standIn = true;
          return letterAvatarPng("?", 0, size);
        }
        const letter = /^(.+)\.(\d{1,2})$/.exec(token);
        const colour = Number(letter?.[2]);
        if (!letter || colour >= LETTER_AVATAR_COLOURS.length) throw new Problem("notFound");
        return letterAvatarPng(letter[1]!, colour, size);
      };
      const [front, back] = await Promise.all([face(a), face(b)]);
      // No render cache in the process: a hit would skip the current-avatar
      // check above, and an `immutable` response is cached downstream anyway.
      // A stand-in face is NOT immutable: the same URL is minted again if its
      // owner switches back to that photo, and must then draw it.
      return sendPng(reply, await groupAvatarPng(front, back, size), standIn ? "no-store" : IMMUTABLE_PUBLIC);
    },
  });
}
