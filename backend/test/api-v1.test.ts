import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AUTHENTICATED,
  defineRoute,
  installRouteGuard,
  PUBLIC,
  STAFF,
  groupVisible,
} from "../src/http/define-route.ts";
import { ok } from "../src/http/envelope.ts";
import { installProblemHandler } from "../src/http/problems.ts";
import { config, resetConfig } from "../src/config.ts";
import { platformMeta } from "../src/routes/v1/meta.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE /api/v1 PIPELINE — spec §4.1 Step 1
 *
 * Two endpoints carry the whole pipeline: `GET /meta` and `GET /me`. Nothing
 * about the domain is at risk in either, which is the point — what is being
 * proven is that the LOOP CLOSES, and that the mechanisms every later domain
 * inherits actually work:
 *
 *   the envelope · the one error shape · a required visibility declaration
 *   that is enforced and not merely declared · unknown query parameters as a
 *   400 · `?ifChanged=` with a state token that moves when the document does ·
 *   the OpenAPI document the client is generated from · and `/theta/*`
 *   answering exactly as it did before any of this was mounted.
 */

let app: FastifyInstance;
let user: SeededUser;
let cookie: string;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  user = await createUser({ name: "Test Bruger", active: true });
  cookie = await signIn(user.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("GET /api/v1/meta", () => {
  it("answers anonymously, in the envelope, with a request id", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/meta" });
    expect(res.statusCode).toBe(200);

    const body = res.json<{ data: Record<string, unknown>; meta: { requestId: string } }>();
    expect(Object.keys(body).sort()).toEqual(["data", "meta"]);
    expect(body.meta.requestId).toMatch(/^req_/);
    // The values are the CONFIG's, not a copy of them.
    expect(body.data).toEqual(platformMeta());
  });

  it("publishes the limits and policy a client would otherwise hard-code", async () => {
    const { data } = (await app.inject({ method: "GET", url: "/api/v1/meta" })).json<{
      data: {
        uploads: { authorizedExtensions: string[]; videoExtensions: string[] };
        policy: { dmRequiresSharedGroup: boolean; maxGroupDepth: number };
        reservedEmojiShortcodes: string[];
      };
    }>();

    // Ruling 6: video is allowed, and it is its own upload class.
    expect(data.uploads.authorizedExtensions).toContain("mp4");
    expect(data.uploads.videoExtensions).toContain("mov");
    // OSO-1341: a 1:1 needs no shared group any more.
    expect(data.policy.dmRequiresSharedGroup).toBe(false);
    expect(data.policy.maxGroupDepth).toBe(3);
    expect(data.reservedEmojiShortcodes).toContain("+1");
  });

  it("says the newest store app per platform, from config, and null when unset (OSO-1682)", () => {
    try {
      vi.stubEnv("THETA_LATEST_APP_IOS", " 1.0.13 ");
      vi.stubEnv("THETA_LATEST_APP_ANDROID", "");
      resetConfig();
      expect(platformMeta().latestApp).toEqual({ ios: "1.0.13", android: null });
      // A typo is a boot failure, not a banner that never shows.
      vi.stubEnv("THETA_LATEST_APP_ANDROID", "1.0.13-beta");
      resetConfig();
      expect(() => config()).toThrow(/THETA_LATEST_APP_ANDROID/);
    } finally {
      vi.unstubAllEnvs();
      resetConfig();
    }
  });

  it("refuses an unknown query parameter instead of ignoring it (§1.4)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/meta?verbose=1" });
    expect(res.statusCode).toBe(400);

    const body = res.json<{
      error: { code: string; message: string; fields: { path: string }[] | null };
      meta: { requestId: string };
    }>();
    expect(body.error.code).toBe("unknownParameter");
    expect(body.error.message).toContain("verbose");
    expect(body.meta.requestId).toMatch(/^req_/);
    // The error envelope never carries `data`.
    expect(body).not.toHaveProperty("data");
  });
});

describe("GET /api/v1/me", () => {
  it("answers 200 with a null user when signed out — not 401 (§1.6)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me" });
    expect(res.statusCode).toBe(200);

    const body = res.json<{ data: null; meta: { state: string } }>();
    expect(body.data).toBeNull();
    expect(body.meta.state).toMatch(/^st_/);
  });

  it("carries identity, badge counters and global capabilities", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    expect(res.statusCode).toBe(200);

    const { data, meta } = res.json<{
      data: {
        id: number;
        name: string | null;
        avatar: { small: string; medium: string; large: string };
        badges: Record<string, number>;
        can: { createGroup: boolean; administerSite: boolean };
      };
      meta: { state: string; pollAfterMs: number };
    }>();

    expect(data.id).toBe(user.id);
    expect(data.name).toBe("Test Bruger");
    // §1.11: three concrete URLs, no `{size}` placeholder anywhere.
    expect(data.avatar.small).not.toContain("{size}");
    expect(data.avatar.large).toMatch(/256/);
    expect(data.badges).toEqual({
      unreadNotificationCount: 0,
      unreadConversationCount: 0,
      unreadMessageCount: 0,
      hasUnseenDmActivity: false,
    });
    expect(data.can).toEqual({ createGroup: true, administerSite: false, handleReports: false, invite: true });
    expect(meta.pollAfterMs).toBeGreaterThan(0);
  });

  it("serializes only what the schema declares", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    const { data } = res.json<{ data: Record<string, unknown> }>();
    // `AuthUser` also carries `admin` and `moderator`, and the response schema
    // does not. The serializer strips them — this is the mechanical property
    // that makes a leaked column impossible rather than merely unlikely (§3.2).
    // No `username`: ruling O-21 deleted it from the whole v1 contract, so a
    // key that used to be here being absent IS the assertion.
    expect(Object.keys(data).sort()).toEqual([
      "avatar",
      "badges",
      "boldText",
      "can",
      "dmSharedGroupsOnly",
      "email",
      "enabledExperiments",
      "experiments",
      "firstName",
      "groupActivity",
      "hasPassword",
      "highContrast",
      "id",
      "lastName",
      "locale",
      "name",
      "nameChangesLeft",
      "organisation",
      "staffLocked",
      "textSize",
      "theme",
      "twoStepOffer",
      "verification",
      "verifiedName",
      "vouchedBy",
      "vouching",
      "vouchingOffers",
      "welcome",
      "whoCanMessage",
    ]);
  });

  it("answers `unchanged` while nothing rendered has changed (§1.10)", async () => {
    const first = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    const state = first.json<{ meta: { state: string } }>().meta.state;

    const again = await app.inject({
      method: "GET",
      url: `/api/v1/me?ifChanged=${encodeURIComponent(state)}`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(200);
    const body = again.json<{ data: null; meta: { unchanged: boolean; state: string } }>();
    expect(body.data).toBeNull();
    expect(body.meta.unchanged).toBe(true);
    // The token comes back even though it did not move, so a client that keeps
    // only the last response still has one for the next poll.
    expect(body.meta.state).toBe(state);
  });

  it("moves the state token when ANY rendered element changes", async () => {
    const stateNow = async (): Promise<string> => {
      const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
      return res.json<{ meta: { state: string } }>().meta.state;
    };

    // Each mutation below is one thing the document renders. The failure this
    // guards against is a token built from `updatedAt`, which would move for
    // the name and not for a counter — a screen that silently stops updating.
    const before = await stateNow();

    await admin`UPDATE users SET first_name = 'Nyt', last_name = 'Navn' WHERE id = ${user.id}`;
    const afterName = await stateNow();
    expect(afterName).not.toBe(before);

    await admin`
      INSERT INTO notifications (user_id, notification_type, read)
      VALUES (${user.id}, 1001, false)`;
    const afterNotification = await stateNow();
    expect(afterNotification).not.toBe(afterName);

    // And the avatar, which is three URLs derived from one column.
    const uploadRows = await admin<{ id: number }[]>`
      INSERT INTO uploads (sha1, original_filename, url, extension, filesize)
      VALUES (${`sha-${user.id}-avatar`}, 'a.jpg', '/uploads/a.jpg', 'jpg', 10)
      RETURNING id`;
    await admin`UPDATE users SET avatar_upload_id = ${uploadRows[0]!.id} WHERE id = ${user.id}`;
    expect(await stateNow()).not.toBe(afterNotification);
  });
});

describe("the error shape", () => {
  it("answers an unrouted /api/v1 path with a problem, not the legacy shape", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/nothing-here" });
    expect(res.statusCode).toBe(404);
    const body = res.json<{ error: { code: string }; meta: { requestId: string } }>();
    expect(body.error.code).toBe("notFound");
    expect(body).not.toHaveProperty("error_code");
  });

  it("leaves /theta/* on the legacy shape (§4.1 Step 4 has not happened)", async () => {
    const res = await app.inject({ method: "GET", url: "/theta/nothing-here" });
    expect(res.statusCode).toBe(404);
    const body = res.json<{ error_code: string; errors: string[] }>();
    expect(body.error_code).toBe("not_found");
    expect(Array.isArray(body.errors)).toBe(true);
  });
});

/**
 * What this block used to assert, and what step 4 left of it.
 *
 * "mounting /api/v1 does not disturb /theta/*" pinned the COEXISTENCE of the
 * two surfaces while the frontend was being migrated across: that
 * `GET /session/current.json` still answered with the old `{size}`-template
 * avatar, and that `GET /theta/groups` still answered 200 next to the new
 * scope. Step 4 deleted `/theta/*`, so there is no second surface to disturb
 * and the assertion has nothing left to compare. RETIRED, not moved: the
 * session poll it names is `GET /api/v1/me` (pinned above and in
 * test/api-v1-auth.test.ts) and the group listing is `GET /api/v1/groups`
 * (test/api-v1-groups.test.ts).
 *
 * `/health` is the half that survives, and it survives for a reason that has
 * nothing to do with `/theta`: it is registered on the ROOT, OUTSIDE the v1
 * scope, so the swagger transform hides it and the v1 error handler never sees
 * it. A load balancer polls it. Mounting the scope must not shadow it.
 */
describe("the root instance, outside the v1 scope", () => {
  it("answers /health/live without the database (the kubelet's probe)", async () => {
    const live = await app.inject({ method: "GET", url: "/health/live" });
    expect(live.statusCode).toBe(200);
    expect(live.json<{ status: string }>().status).toBe("ok");
  });

  it("still answers /health next to the mounted /api/v1 scope", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json<{ status: string }>().status).toBe("ok");
  });

  /**
   * And the ONE compatibility path Step 4 kept. It is on the root for the same
   * reason `/health` is, and it must not answer with the v1 envelope: nothing
   * fetches it, it is an `<img src>` inside a migrated post body. A missing
   * key is a bare 404, not a Problem document.
   * See src/routes/compat-uploads.ts.
   */
  it("answers GET /uploads/* — the surviving compatibility path — outside the envelope", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/uploads/default/original/1X/" + "0".repeat(40) + ".png",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("requestId");
  });
});

describe("GET /api/v1/openapi.json", () => {
  it("serves the document the client is generated from", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    expect(res.statusCode).toBe(200);

    const doc = res.json<{
      openapi: string;
      paths: Record<string, Record<string, { "x-theta-visibility": string }>>;
      components: { schemas: Record<string, unknown> };
    }>();
    expect(doc.openapi).toBe("3.1.0");
    // Prefix-stripped paths, because `servers` carries the two base URLs (D1).
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/admin/calls",
      "/admin/content-reports",
      "/admin/content-reports/{id}/delete",
      "/admin/content-reports/{id}/dismiss",
      "/admin/content-reports/{id}/hide",
      "/admin/content-reports/{id}/unhide",
      "/admin/dm-reports",
      "/admin/dm-reports/counts",
      "/admin/dm-reports/{id}",
      "/admin/feedbacks",
      "/admin/feedbacks/counts",
      "/admin/feedbacks/sync-linear",
      "/admin/feedbacks/{id}",
      "/admin/feedbacks/{id}/linear-issue",
      "/admin/feedbacks/{id}/linear-issue/link",
      "/admin/feedbacks/{id}/reply",
      "/admin/feedbacks/{id}/transcribe",
      "/admin/group-reports",
      "/admin/group-reports/counts",
      "/admin/group-reports/{id}",
      "/admin/groups/{ref}",
      "/admin/groups/{ref}/features",
      "/admin/groups/{ref}/features/{feature}",
      "/admin/groups/{ref}/peek",
      "/admin/organisations",
      "/admin/organisations/{id}",
      "/admin/stats",
      "/admin/users/lookup",
      "/admin/users/{id}",
      "/admin/users/{id}/can-invite",
      "/admin/users/{id}/deletion-preview",
      "/admin/users/{id}/dm-strangers-revoked",
      "/admin/users/{id}/features",
      "/admin/users/{id}/features/{feature}",
      "/admin/users/{id}/mitid-release",
      "/admin/users/{id}/name-changes",
      "/admin/users/{id}/review-account",
      "/admin/users/{id}/security-events",
      "/admin/users/{id}/suspension",
      "/admin/users/{id}/theta-verification",
      "/admin/users/{id}/two-step-reset",
      "/admin/users/{id}/verified-name",
      "/admin/verification",
      "/admin/verification-requests",
      "/admin/verification-requests/{id}/dismiss",
      "/admin/verification/announcement",
      "/calls/{id}",
      "/calls/{id}/answer",
      "/calls/{id}/cancel",
      "/calls/{id}/decline",
      "/calls/{id}/feedback",
      "/calls/{id}/join",
      "/calls/{id}/stats",
      "/conversation-invite-links/token/{token}",
      "/conversation-invite-links/token/{token}/join",
      "/conversation-invite-links/token/{token}/registrations",
      "/conversations",
      "/conversations/search",
      "/conversations/with",
      "/conversations/{id}",
      "/conversations/{id}/accept",
      "/conversations/{id}/calls",
      "/conversations/{id}/decline",
      "/conversations/{id}/invite-link",
      "/conversations/{id}/invite-link/link",
      "/conversations/{id}/join",
      "/conversations/{id}/leave",
      "/conversations/{id}/messages",
      "/conversations/{id}/participants",
      "/conversations/{id}/participants/{userId}",
      "/conversations/{id}/participation",
      "/conversations/{id}/read",
      "/conversations/{id}/rejoin",
      "/conversations/{id}/report-targets",
      "/conversations/{id}/reports",
      "/conversations/{id}/unread",
      "/documents/{id}",
      "/email-preferences/{token}",
      "/email-preferences/{token}/unsubscribe",
      "/event-signups/redeem",
      "/events",
      "/events/map",
      "/events/{id}",
      "/events/{id}/attendance-request",
      "/events/{id}/attendance-requests",
      "/events/{id}/attendance-requests/decisions",
      "/events/{id}/editors/{userId}",
      "/events/{id}/host-groups",
      "/events/{id}/invitees",
      "/events/{id}/mention-candidates",
      "/events/{id}/mute",
      "/events/{id}/people-invites",
      "/events/{id}/people-invites/{userId}",
      "/events/{id}/posts",
      "/events/{id}/posts/{postId}",
      "/events/{id}/removals",
      "/events/{id}/removals/{userId}",
      "/events/{id}/rsvp",
      "/events/{id}/rsvps",
      "/events/{id}/signups",
      "/feed",
      "/feedback",
      "/feedback-faq",
      "/flags/{id}/delete-post",
      "/flags/{id}/dismiss",
      "/flags/{id}/hide-post",
      "/frontend-metrics",
      "/group-count",
      "/group-creation-requests",
      "/group-creation-requests/preview",
      "/group-creation-requests/redeem",
      "/group-creation-requests/redeem-code",
      "/group-locations",
      "/group-points",
      "/groups",
      "/groups/near",
      "/groups/{ref}",
      "/groups/{ref}/attachments",
      "/groups/{ref}/audience-preview",
      "/groups/{ref}/banned-words",
      "/groups/{ref}/banned-words/{id}",
      "/groups/{ref}/bot",
      "/groups/{ref}/bot/disable",
      "/groups/{ref}/bot/enable",
      "/groups/{ref}/bot/traces",
      "/groups/{ref}/broadcasts",
      "/groups/{ref}/broadcasts/{id}",
      "/groups/{ref}/chat",
      "/groups/{ref}/dm-reports",
      "/groups/{ref}/dm-reports/{id}",
      "/groups/{ref}/documents",
      "/groups/{ref}/documents/folders",
      "/groups/{ref}/documents/folders/{id}",
      "/groups/{ref}/emojis",
      "/groups/{ref}/emojis/{shortcode}",
      "/groups/{ref}/flags",
      "/groups/{ref}/follow",
      "/groups/{ref}/hidden-posts",
      "/groups/{ref}/invite-link",
      "/groups/{ref}/invites",
      "/groups/{ref}/members",
      "/groups/{ref}/members/export",
      "/groups/{ref}/members/{userId}",
      "/groups/{ref}/members/{userId}/approve",
      "/groups/{ref}/members/{userId}/ban",
      "/groups/{ref}/members/{userId}/expel",
      "/groups/{ref}/members/{userId}/reject",
      "/groups/{ref}/members/{userId}/removal-preview",
      "/groups/{ref}/members/{userId}/suspension",
      "/groups/{ref}/membership",
      "/groups/{ref}/membership/leave-preview",
      "/groups/{ref}/messenger-import",
      "/groups/{ref}/move",
      "/groups/{ref}/move-preview",
      "/groups/{ref}/move-targets",
      "/groups/{ref}/organisation-invites",
      "/groups/{ref}/organisation-invites/{id}",
      "/groups/{ref}/posts",
      "/groups/{ref}/reports",
      "/groups/{ref}/rules",
      "/groups/{ref}/rules/{id}",
      "/groups/{ref}/stats",
      "/invite-links/token/{token}",
      "/invite-links/token/{token}/join",
      "/invite-links/token/{token}/registrations",
      "/invite-links/{id}",
      "/invite-links/{id}/link",
      "/invites/token/{token}",
      "/invites/token/{token}/accept",
      "/invites/token/{token}/decline",
      "/invites/{id}",
      "/invites/{id}/link",
      "/invites/{id}/resend",
      "/legacy-ids/{kind}/{old}",
      "/link-previews",
      "/link-previews/image",
      "/link-previews/youtube-thumbnail/{videoId}",
      "/link-previews/youtube/{videoId}",
      "/login-codes",
      "/login-codes/redeem",
      "/login-links/redeem",
      "/me",
      "/me/account-code",
      "/me/blocks",
      "/me/blocks/{userId}",
      "/me/bookmarks",
      "/me/contact-requests",
      "/me/contact-requests/{id}",
      "/me/contact-requests/{id}/accept",
      "/me/contact-requests/{id}/decline",
      "/me/contacts",
      "/me/contacts/{userId}",
      "/me/data-exports",
      "/me/data-exports/{id}/download",
      "/me/deletion-preview",
      "/me/email-change",
      "/me/email-change/confirm",
      "/me/emoji-frequencies",
      "/me/emojis",
      "/me/experiments/{feature}",
      "/me/group-order",
      "/me/held-group-creations/{id}",
      "/me/identity-verification",
      "/me/identity-verification/app-flow",
      "/me/identity-verification/app-flow/complete",
      "/me/incoming-call",
      "/me/invite-links",
      "/me/invite-links/{id}",
      "/me/invite-links/{id}/link",
      "/me/notification-preferences",
      "/me/notification-preferences/groups/{ref}",
      "/me/notification-preferences/unsubscribe",
      "/me/organisation-invites",
      "/me/organisation-invites/{id}",
      "/me/organisation-invites/{id}/accept",
      "/me/organisations",
      "/me/password",
      "/me/push-subscriptions",
      "/me/push-subscriptions/{id}",
      "/me/saved",
      "/me/theta-news",
      "/me/two-step",
      "/me/two-step/activate",
      "/me/two-step/factors/{id}",
      "/me/two-step/offer/dismiss",
      "/me/two-step/passkeys",
      "/me/two-step/passkeys/options",
      "/me/two-step/recovery-codes",
      "/me/two-step/totp",
      "/me/two-step/totp/confirm",
      "/me/verification",
      "/me/verification-request",
      "/me/verification/complete-held",
      "/me/verification/held-conversation-joins/{conversationId}",
      "/me/verified-name",
      "/me/verified-name/app-flow/complete",
      "/me/verified-name/mitid",
      "/me/welcome",
      "/me/welcome/seen",
      "/media/deleted-person-avatars/{file}",
      "/media/group-avatars/{a}/{b}/{file}",
      "/media/letter-avatars/{letter}/{colour}/{file}",
      "/media/letter-avatars/{letter}/{file}",
      "/media/{id}/hls",
      "/media/{id}/hls/{*}",
      "/media/{id}/mp4",
      "/media/{id}/poster.jpg",
      "/media/{id}/{rendition}",
      "/messages/{id}",
      "/messages/{id}/bot/trace",
      "/messages/{id}/reactions",
      "/messages/{id}/reactions/{emoji}",
      "/messenger-claims/{token}",
      "/messenger-claims/{token}/registrations",
      "/messenger-imports/{id}",
      "/messenger-imports/{id}/authors/{authorId}",
      "/messenger-imports/{id}/authors/{authorId}/link",
      "/messenger-imports/{id}/commit",
      "/messenger-imports/{id}/items",
      "/messenger-imports/{id}/media",
      "/meta",
      "/name-changes/undo",
      "/news",
      "/news/prefs",
      "/news/sources",
      "/news/sources/{id}/icon",
      "/news/{id}/image",
      "/notifications",
      "/notifications/delete",
      "/notifications/read",
      "/notifications/unread",
      "/notifications/{id}",
      "/notifications/{id}/mute-options",
      "/organisation-vouches/token/{token}",
      "/organisation-vouches/token/{token}/accept",
      "/organisation-vouches/token/{token}/registrations",
      "/organisations",
      "/organisations/erhverv",
      "/organisations/{id}/activation-mail",
      "/organisations/{id}/owner-offer",
      "/organisations/{id}/owner-offer/accept",
      "/organisations/{id}/takeover",
      "/organisations/{id}/two-step-reset",
      "/organisations/{id}/vouchers",
      "/organisations/{id}/vouchers/accept",
      "/organisations/{id}/vouchers/{userId}",
      "/organisations/{id}/vouches",
      "/organisations/{id}/vouches/{vouchId}",
      "/organisations/{id}/vouches/{vouchId}/resend",
      "/organisations/{id}/vouching",
      "/password-resets",
      "/password-resets/redeem",
      "/personal-invite-links/token/{token}",
      "/personal-invite-links/token/{token}/registrations",
      "/places/areas/{token}/shape",
      "/places/search",
      "/posts/read",
      "/posts/{id}",
      "/posts/{id}/bookmark",
      "/posts/{id}/bot/trace",
      "/posts/{id}/comments",
      "/posts/{id}/flags",
      "/posts/{id}/hide",
      "/posts/{id}/make-private",
      "/posts/{id}/make-public",
      "/posts/{id}/mute",
      "/posts/{id}/participants",
      "/posts/{id}/pin",
      "/posts/{id}/polls/{pollId}/vote",
      "/posts/{id}/reaction",
      "/posts/{id}/reactions",
      "/posts/{id}/reports",
      "/posts/{id}/share-in-chat",
      "/posts/{id}/unhide",
      "/posts/{id}/unpin",
      "/registrations",
      "/registrations/activate",
      "/registrations/activation-resend",
      "/registrations/activation-status",
      "/search",
      "/sessions",
      "/sessions/current",
      "/sessions/passkey",
      "/sessions/passkey/options",
      "/sessions/{id}",
      "/signup-requests",
      "/signup-requests/redeem-code",
      "/theta-news",
      "/theta-news/audience",
      "/theta-news/seen",
      "/theta-news/top",
      "/theta-news/{id}",
      "/two-step/mitid-reset",
      "/two-step/mitid-reset/app-flow",
      "/two-step/mitid-reset/app-flow/complete",
      "/two-step/mitid-reset/start",
      "/two-step/passkey-options",
      "/two-step/verify",
      "/uploads",
      "/uploads/video",
      "/uploads/{id}",
      "/uploads/{id}/content",
      "/users",
      "/users/{id}",
      "/users/{id}/messaging",
    ]);
    // Every route's access declaration is readable from the artefact (D20) —
    // including the two group rules, which is what makes "which operations
    // apply the content rule" answerable from the artefact rather than from
    // forty source files.
    expect(doc.paths["/meta"]!.get!["x-theta-visibility"]).toBe("public");
    expect(doc.paths["/me"]!.get!["x-theta-visibility"]).toBe("viewerScoped");
    expect(doc.paths["/groups/{ref}"]!.get!["x-theta-visibility"]).toBe("group:exists");
    expect(doc.paths["/groups/{ref}/posts"]!.get!["x-theta-visibility"]).toBe(
      "group:content",
    );
    // The WRITE deliberately carries the weaker rule: a denied write is a 403
    // and not a 404 (§1.5), so it must not 404 a private group's shell.
    expect(doc.paths["/groups/{ref}/posts"]!.post!["x-theta-visibility"]).toBe(
      "group:exists",
    );
    // The post-scoped reads are not group-prefixed, so they resolve the group
    // from the row and answer anonymous callers a viewer-shaped 404 (§1.6).
    expect(doc.paths["/posts/{id}"]!.get!["x-theta-visibility"]).toBe("viewerScoped");
    expect(doc.paths["/posts/{id}/comments"]!.get!["x-theta-visibility"]).toBe(
      "viewerScoped",
    );
    // OSO-695: the reads that list PEOPLE are login-only, public group or not —
    // and the artefact says so, which is what lets "who can list members
    // signed out" be answered as "nobody" without reading the handlers.
    expect(doc.paths["/groups/{ref}/members"]!.get!["x-theta-visibility"]).toBe(
      "group:people",
    );
    for (const path of ["/events/{id}/rsvps", "/posts/{id}/reactions"]) {
      expect(doc.paths[path]!.get!["x-theta-visibility"], path).toBe("authenticated");
    }
    // `/users/{id}` is signed-in only in substance too, but its refusal comes
    // AFTER the id resolves so `/profil/{id}` can keep 404-ing ids that name
    // nobody — see the route's visibility note.
    expect(doc.paths["/users/{id}"]!.get!["x-theta-visibility"]).toBe("viewerScoped");
    // Named components, not anonymous blobs — without these the client has no
    // `Me` type at all (§3.2 rule 1).
    expect(doc.components.schemas).toHaveProperty("Me");
    expect(doc.components.schemas).toHaveProperty("PlatformMeta");
    // Nothing from the legacy surface (`/theta/...`) is documented as if it had
    // a contract. `/theta-news` (OSO-2326) is not that surface.
    expect(Object.keys(doc.paths).some((p) => p === "/theta" || p.startsWith("/theta/"))).toBe(false);
  });
});

/**
 * The declaration itself. These build their own scope rather than using the
 * real one, because what is under test is `defineRoute`, not a route.
 */
describe("visibility is required, and enforced", () => {
  async function scopeWith(
    register: (scope: FastifyInstance) => void,
  ): Promise<FastifyInstance> {
    const local = Fastify({ logger: false });
    // The two decorators `defineRoute`'s guards call. The real ones come from
    // installAuth; here they are stubs, so the guard is what is being tested.
    const stubUser = {
      id: 1,
      name: null,
      firstName: null,
      lastName: null,
      email: "stub@example.test",
      admin: false,
      moderator: false,
      avatarUploadId: null,
      locale: null,
      theme: null,
      textSize: null,
      boldText: null,
      highContrast: null,
      staffLocked: null,
      isOrganisation: false,
    };
    local.decorateRequest("optionalUser", function () {
      return this.headers["x-test-user"] ? stubUser : null;
    });
    local.decorateRequest("viewer", {
      getter(this: { headers: Record<string, unknown> }) {
        return { id: null, isStaff: this.headers["x-test-staff"] === "1" };
      },
    });
    await local.register(async (scope) => {
      scope.setValidatorCompiler(validatorCompiler);
      scope.setSerializerCompiler(serializerCompiler);
      installProblemHandler(scope);
      installRouteGuard(scope);
      register(scope);
    });
    await local.ready();
    return local;
  }

  /**
   * THE COMPILE-TIME ASSERTION, and the most important line in this file.
   *
   * It is never CALLED — `pnpm typecheck` is what runs it. If `visibility`
   * ever stops being required, the `@ts-expect-error` below becomes an
   * "unused directive" error and the typecheck goes red. That is the whole of
   * D20: being outside the check is impossible, not merely noticed in review.
   */
  function neverCalled(scope: FastifyInstance): void {
    defineRoute(
      scope,
      // @ts-expect-error — `visibility` is a required property (D20).
      {
        method: "GET",
        url: "/no-visibility",
        summary: "a route that does not say who may see it",
        response: { data: z.object({ ok: z.boolean() }) },
        handler: async () => ok({ ok: true }),
      },
    );
  }

  it("does not compile without `visibility`", () => {
    expect(typeof neverCalled).toBe("function");
  });

  it("401s an `authenticated` route with no session", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/private",
        visibility: AUTHENTICATED,
        summary: "test",
        response: { data: z.object({ ok: z.boolean() }) },
        handler: async () => ok({ ok: true }),
      });
    });

    const denied = await local.inject({ method: "GET", url: "/private" });
    expect(denied.statusCode).toBe(401);
    expect(denied.json<{ error: { code: string } }>().error.code).toBe("unauthenticated");
    // §1.6: `Bearer`, never `Basic` — no browser dialog over the app.
    expect(denied.headers["www-authenticate"]).toBe("Bearer");

    const allowed = await local.inject({
      method: "GET",
      url: "/private",
      headers: { "x-test-user": "1" },
    });
    expect(allowed.statusCode).toBe(200);
    await local.close();
  });

  it("403s a `staff` route for a signed-in non-staff viewer", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/admin-thing",
        visibility: STAFF,
        summary: "test",
        response: { data: z.object({ ok: z.boolean() }) },
        handler: async () => ok({ ok: true }),
      });
    });

    const anon = await local.inject({ method: "GET", url: "/admin-thing" });
    expect(anon.statusCode).toBe(401);

    const member = await local.inject({
      method: "GET",
      url: "/admin-thing",
      headers: { "x-test-user": "1" },
    });
    expect(member.statusCode).toBe(403);

    const staff = await local.inject({
      method: "GET",
      url: "/admin-thing",
      headers: { "x-test-user": "1", "x-test-staff": "1" },
    });
    expect(staff.statusCode).toBe(200);
    await local.close();
  });

  /**
   * The group guard itself is exercised against real groups and a real
   * anonymous viewer in test/api-v1-group-slice.test.ts — it needs a database,
   * which this file's throwaway scopes deliberately do not have.
   *
   * What IS this file's business is the structural half: a `group` rule names
   * a subject, so a route that declares one and has no `:ref` to apply it to
   * must not start. Before Step 2 that route would have answered 501 forever
   * and looked guarded.
   */
  it("refuses at BOOT a group rule with no :ref to apply it to", async () => {
    await expect(
      scopeWith((scope) => {
        defineRoute(scope, {
          method: "GET",
          url: "/groups/things",
          visibility: groupVisible,
          summary: "test",
          response: { data: z.object({ ok: z.boolean() }) },
          handler: async () => ok({ ok: true }),
        });
      }),
    ).rejects.toThrow(/:ref path parameter/);
  });

  it("refuses at BOOT to register a route that bypasses defineRoute", async () => {
    await expect(
      scopeWith((scope) => {
        scope.get("/sneaky", async () => ({ leaked: true }));
      }),
    ).rejects.toThrow(/visibility declaration/);
  });

  it("still refuses an unknown query parameter on a route that declares none", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/plain",
        visibility: PUBLIC,
        summary: "test",
        response: { data: z.object({ ok: z.boolean() }) },
        handler: async () => ok({ ok: true }),
      });
    });

    expect((await local.inject({ method: "GET", url: "/plain" })).statusCode).toBe(200);
    const res = await local.inject({ method: "GET", url: "/plain?page=2" });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("unknownParameter");
    await local.close();
  });
});

describe("packKey / unpackKey — the one composite-cursor convention", () => {
  const SEP = "\u001f";
  const ESC = "\u001e";

  it("round-trips components containing the separator and the escape", async () => {
    const { packKey, unpackKey } = await import("../src/http/cursor.ts");
    const nasty = [
      "plain",
      `with${SEP}separator`,
      `with${ESC}escape`,
      `both${SEP}${ESC}here`,
      "",
    ];
    expect(unpackKey(packKey(nasty), nasty.length)).toEqual(nasty);
  });

  it("packs null as an empty component and keeps arity", async () => {
    const { packKey, unpackKey } = await import("../src/http/cursor.ts");
    expect(unpackKey(packKey(["a", null, 3]), 3)).toEqual(["a", "", "3"]);
  });

  it("pads rather than throwing when an old cursor has fewer components", async () => {
    const { packKey, unpackKey } = await import("../src/http/cursor.ts");
    expect(unpackKey(packKey(["a"]), 3)).toEqual(["a", "", ""]);
  });

  it("does not confuse a packed separator with a real one", async () => {
    const { packKey, unpackKey } = await import("../src/http/cursor.ts");
    // The failure this exists to prevent: one component that CONTAINS a
    // separator packing to the same string as two components that are split
    // by one. Unescaped, both are "a<SEP>b" and the page silently repeats.
    const two = packKey(["a", "b"]);
    const one = packKey([`a${SEP}b`]);
    expect(two).not.toBe(one);
    expect(unpackKey(one, 1)).toEqual([`a${SEP}b`]);
    expect(unpackKey(two, 2)).toEqual(["a", "b"]);
  });
});
