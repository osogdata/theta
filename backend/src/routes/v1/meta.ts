import type { FastifyInstance } from "fastify";
import { verificationPolicy } from "../../modules/verification/policy.ts";
import { config } from "../../config.ts";
import { defineRoute, PUBLIC } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { VIDEO_EXTENSIONS } from "../../lib/mime.ts";
import { SEARCH_RANK_FORMULA } from "../../data/discovery.ts";
import { platformInfo } from "../../modules/discovery/platform-info.ts";
import { GROUP_RANK, GROUP_RANK_FORMULA } from "../../modules/groups/rank.ts";
import { RESERVED_SHORTCODES } from "../../modules/reactions/emoji.ts";
import { PlatformMetaSchema, type PlatformMeta } from "../../schemas/meta.ts";
import { adminRoutes } from "./admin.ts";
import { broadcastRoutes } from "./broadcasts.ts";
import { searchRoutes } from "./search.ts";
import { MAX_GROUP_DEPTH } from "../../modules/groups/tree.ts";

/**
 * `GET /api/v1/meta` — survey operation 123.
 *
 * Every constant a client would otherwise hard-code. It touches no database,
 * needs no session, and is the cheapest possible proof that the whole
 * Zod → OpenAPI → generated-client pipeline works end to end (§4.1 Step 1).
 *
 * The values are read from `config()`, never re-declared here: a limit that
 * appears in two places is a limit that will be enforced at one value and
 * advertised at another.
 */
export async function metaRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/meta",
    visibility: PUBLIC,
    summary: "Platformens konstanter: versioner, uploadgrænser og politik.",
    description:
      "Anonymous. Read once at start-up and re-read when the client " +
      "detects a new build; nothing here changes per viewer.",
    response: { data: PlatformMetaSchema },
    handler: async () => ok(platformMeta()),
  });

  /**
   * THE DISCOVERY DOMAIN IS MOUNTED HERE, AND IT IS A TEMPORARY ADDRESS
   *
   * `src/routes/v1/index.ts` is orchestrator-owned and this batch may not edit
   * it, so these three plugins are registered as CHILDREN of this one — the
   * same mechanism `groupRoutes` uses for memberships and invitations, and it
   * works for the same reason: an encapsulated child inherits the /api/v1
   * scope, so the Zod compilers, the problem handler, the client-header guard
   * and `installRouteGuard`'s boot-time visibility check all apply, and a
   * route added to any of them without a `visibility` declaration still takes
   * the process down at start-up.
   *
   * THE INTENDED FINAL SHAPE is three `await app.register(...)` lines in
   * index.ts and this block deleted. The handover carries that diff. If both
   * happen, Fastify refuses to boot with `FST_ERR_DUPLICATED_ROUTE` and
   * `test/boot-smoke.test.ts` says so — a loud failure rather than a silent
   * double mount, which is why this is safe to leave in place until the move.
   *
   * `metaRoutes` is a strange parent for `/admin/stats`, and that is
   * deliberate rather than disguised: it is the one plugin in this domain's
   * ownership that index.ts already registers. Nothing about the routes
   * depends on it.
   */
  await app.register(searchRoutes);
  await app.register(broadcastRoutes);
  await app.register(adminRoutes);
}

/** Exported for the tests, which assert it against `config()` rather than a copy. */
export function platformMeta(): PlatformMeta {
  const cfg = config();
  return {
    version: "v1",
    build: cfg.THETA_BUILD,
    /**
     * FOLDS IN `GET /theta/info` (§2.13's site-info row), so the Om page stops
     * needing an endpoint of its own. `platformInfo()` never throws: it reads
     * the environment and falls back to `build_info.json` and then to a
     * constant, which is what a version banner needs.
     *
     * DS10 stands and is not fixed here: `modules/discovery/platform-info.ts`
     * reads `process.env` directly, which `src/config.ts`'s header reserves to
     * itself. Declaring THETA_VERSION / THETA_BUILD_COMMIT / THETA_BUILD_DATE
     * in the config schema is the clean fix and touches a file this domain
     * does not own; the values are optional strings with nothing to validate,
     * so nothing is lost in the meantime.
     */
    release: (() => {
      const info = platformInfo();
      return {
        version: info.version,
        commit: info.commit,
        // `built_at` is whatever the build wrote. An unparseable value is
        // `null` rather than a 500 on the one endpoint that must never fail.
        builtAt: isoOrNull(info.built_at),
      };
    })(),
    pushPublicKey: cfg.pushEnabled ? cfg.THETA_VAPID_PUBLIC_KEY : null,
    uploads: {
      maxImageSizeKb: cfg.UPLOADS_MAX_IMAGE_SIZE_KB,
      maxVideoSizeKb: cfg.UPLOADS_MAX_VIDEO_SIZE_KB,
      maxAttachmentSizeKb: cfg.UPLOADS_MAX_ATTACHMENT_SIZE_KB,
      maxImageMegapixels: cfg.UPLOADS_MAX_IMAGE_MEGAPIXELS,
      authorizedExtensions: [...cfg.uploadsAuthorizedExtensions].sort(),
      videoExtensions: [...VIDEO_EXTENSIONS].sort(),
      videoHost: cfg.VIDEO_HOST,
      videoTus: cfg.VIDEO_HOST === "bunny" || cfg.VIDEO_LOCAL_TUS,
    },
    reservedEmojiShortcodes: [...RESERVED_SHORTCODES].sort(),
    policy: {
      // False since OSO-1341: a 1:1 needs no shared group (a group
      // conversation still does). No client reads it; kept, not dropped, so
      // the wire stays additive.
      dmRequiresSharedGroup: false,
      // OSO-1375: group > undergruppe > under-undergruppe. The same cap as
      // `app_max_group_depth()`, which `groups_enforce_depth` enforces.
      maxGroupDepth: MAX_GROUP_DEPTH,
      // Null on purpose — nothing caps this today. See the schema.
      maxAttachmentsPerPost: null,
      popularSortFormula:
        "(replyCount * 3 + reactionCount) / (ageDays + 2)^1.5, pinned first in a group's listing (not on the home feed)",
      // The one place `GET /search`'s rank is stated. The constant lives with
      // the query that computes it so the sentence and the SQL move together.
      searchRankFormula: SEARCH_RANK_FORMULA,
      groupRank: { formula: GROUP_RANK_FORMULA, weights: { ...GROUP_RANK } },
    },
    verification: verificationPolicy(),
    latestApp: cfg.latestApp,
  };
}

/**
 * A build timestamp that may be anything the deploy script wrote.
 *
 * `GET /meta` is the endpoint a client reads at start-up and the one that must
 * never fail, so an unparseable `THETA_BUILD_DATE` is `null` — not a
 * serialization error on a field nobody renders but the Om page.
 */
function isoOrNull(value: string | null): string | null {
  if (value == null) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
