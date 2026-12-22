import type { FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { z } from "zod";
import { videoStartup } from "../../lib/metrics.ts";
import { defineRoute, installRouteGuard, PUBLIC } from "../../http/define-route.ts";
import { installClientHeaderGuard } from "../../http/client-header.ts";
import { installLegacyIdShim } from "../../http/legacy-ids.ts";
import { installProblemHandler } from "../../http/problems.ts";
import { conversationRoutes } from "./conversations.ts";
import { dmReportRoutes } from "./dm-reports.ts";
import { contentReportRoutes } from "./content-reports.ts";
import { groupReportRoutes } from "./group-reports.ts";
import { staffGroupRoutes } from "./staff-groups.ts";
import { groupFollowRoutes } from "./group-follows.ts";
import { documentRoutes } from "./documents.ts";
import { emailPreferencesRoutes } from "./email-preferences.ts";
import { emojiRoutes } from "./emojis.ts";
import { eventRoutes } from "./events.ts";
import { eventOrganizerRoutes } from "./event-organizers.ts";
import { feedRoutes } from "./feed.ts";
import { groupRoutes } from "./groups.ts";
import { feedbackFaqRoutes } from "./feedback-faq.ts";
import { thetaNewsRoutes } from "./theta-news.ts";
import { groupRuleRoutes } from "./group-rules.ts";
import { legacyIdRoutes } from "./legacy-ids.ts";
import { linkPreviewRoutes } from "./link-previews.ts";
import { placesRoutes } from "./places.ts";
import { mediaRoutes } from "./media.ts";
import { bunnyMediaRoutes } from "./bunny-media.ts";
import { messageRoutes } from "./messages.ts";
import { moderationRoutes } from "./moderation.ts";
import { newsRoutes } from "../../experiments/news/routes.ts";
import { messengerImportRoutes } from "../../experiments/messenger-import/routes.ts";
import { callRoutes } from "../../experiments/calls/routes.ts";
import { groupChatRoutes } from "./group-chat.ts";
import { metaRoutes } from "./meta.ts";
import { notificationRoutes } from "./notifications.ts";
import { pollRoutes } from "./polls.ts";
import { postRoutes } from "./posts.ts";
import { identityVerificationRoutes } from "./identity-verification.ts";
import { registrationRoutes } from "./registrations.ts";
import { personalInviteLinkRoutes } from "./personal-invite-links.ts";
import { conversationInviteLinkRoutes } from "./conversation-invite-links.ts";
import { welcomeRoutes } from "./welcome.ts";
import { sessionRoutes } from "./session.ts";
import { loginCodesRoutes } from "./login-codes.ts";
import { sessionsRoutes } from "./sessions.ts";
import { twoStepRoutes } from "./two-step.ts";
import { userRoutes } from "./users.ts";
import { organisationRoutes } from "./organisations.ts";
import { organisationVouchRoutes } from "./organisation-vouches.ts";
import { dataExportRoutes } from "./data-exports.ts";
import { uploadRoutes } from "./uploads.ts";
import { uploadTusRoutes } from "./uploads-tus.ts";
import { verificationRoutes } from "./verifications.ts";
import { appApiRoutes } from "./app.ts";
import { cardActionRoutes } from "./card-actions.ts";
import { isInteropEnabled } from "../../modules/interop/flag.ts";
// LAST, on purpose: its schemas extend auth's and invites', and importing it
// any earlier evaluates those first and reorders `openapi.json`'s components.
import { eventSignupRoutes } from "./event-signups.ts";
import { groupCreationRequestRoutes } from "./group-creation-requests.ts";
import { signupRequestRoutes } from "./signup-requests.ts";
import { eventAttendanceRoutes } from "./event-attendance.ts";

/**
 * /api/v1 — the new surface
 *
 * Registered with a prefix from `src/server.ts`, in ONE encapsulated scope.
 * Everything that makes this surface different from `/theta/*` is installed
 * here and reaches nothing above it:
 *
 *   - the Zod validator and serializer compilers, so a route's schema IS its
 *     serializer (§3.2) — a Drizzle row cannot leak a column the contract does
 *     not name, because the compiler strips it;
 *   - the problem error handler, so `/api/v1` answers `{error:{code,message}}`
 *     with 401 for "not signed in" while `/theta/*` keeps its `{error, errors,
 *     error_code}` shape and its 403 (see src/http/problems.ts);
 *   - the boot-time route guard, so a route registered inside this scope
 *     without a visibility declaration takes the process down at start-up.
 *
 * That encapsulation is the whole reason `/theta/*` can stay untouched while
 * this is built. Fastify resolves compilers and error handlers from the
 * innermost scope outward; the old routes are siblings, not children, so they
 * see none of it.
 *
 * STEP 1 CARRIES TWO ENDPOINTS ON PURPOSE (§4.1). `GET /meta` and `GET /me`
 * put nothing about the domain at risk; the point is that the loop closes —
 * a Zod change appears in openapi.json, appears in schema.d.ts, and breaks
 * next-app's typecheck if it should. Domains land from Step 2 on, one file
 * per resource, exactly as `src/routes/*.ts` does today.
 */
export async function apiV1Routes(app: FastifyInstance): Promise<void> {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installProblemHandler(app);
  installRouteGuard(app);
  /**
   * D6's replacement for the CSRF token, and the reason `/theta/*` keeps its
   * own: a cookie-authenticated mutation here must carry `X-Theta-Client` and
   * an acceptable `Origin`, and must NOT carry `X-CSRF-Token`. The legacy hook
   * on the root skips this prefix (see src/auth/plugin.ts).
   */
  installClientHeaderGuard(app);
  // OSO-883: old ids in a path, for the month after the random ids — see the file.
  installLegacyIdShim(app);

  /**
   * The contract, served by the service that implements it (§2.1).
   *
   * NOT declared through `defineRoute`, because it is the one response in the
   * surface that is not an envelope: it is an OpenAPI 3.1 document, and
   * wrapping it would mean every tool that reads it needs to know about Theta's
   * envelope first. It therefore sets the visibility marker by hand — which is
   * exactly what `installRouteGuard` demands, and the reason the guard checks
   * the marker rather than "was defineRoute called".
   */
  app.get(
    "/openapi.json",
    { config: { thetaVisibility: PUBLIC, thetaTier: "stable" }, schema: { hide: true } },
    async (_request, reply) => reply.type("application/json").send(app.swagger()),
  );

  defineRoute(app, {
    method: "POST",
    url: "/frontend-metrics",
    visibility: PUBLIC,
    summary: "Record one observation of a supported frontend metric.",
    schema: {
      body: z.strictObject({
        metric: z.literal("video_startup_seconds"),
        seconds: z.number().min(0).max(120),
      }),
    },
    response: { noContent: true },
    handler: async (request) => {
      videoStartup.observe(request.body.seconds);
    },
  });

  await app.register(metaRoutes);
  await app.register(sessionRoutes);
  /**
   * §2.1 #3-#9 and #11 — the authentication surface: sign in, sign out, the
   * session list, password reset, signup, activation, password change and
   * MitID. Registered next to `GET /me` because they are the same section of
   * the spec and the same viewer question; kept in two files because a session
   * and an account are different resources.
   *
   * Step 4 deletes `/theta/*`. Without these, nobody could log in afterwards.
   */
  await app.register(sessionsRoutes);
  await app.register(twoStepRoutes);
  await app.register(loginCodesRoutes);
  await app.register(registrationRoutes);
  await app.register(identityVerificationRoutes);
  await app.register(personalInviteLinkRoutes);
  await app.register(conversationInviteLinkRoutes);
  await app.register(welcomeRoutes);
  // Step 2, §4.2 — the group-page slice.
  await app.register(groupRoutes);
  // The numbered rule list (OSO-648); the verdicts that cite it are §2.11's.
  await app.register(groupRuleRoutes);
  await app.register(feedbackFaqRoutes);
  await app.register(thetaNewsRoutes);
  await app.register(postRoutes);
  /**
   * Step 3, §4.1 — the content domain: the home feed, poll ballots and custom
   * emoji. `feedRoutes` is the home feed (§2.6 #43); `pollRoutes` is the two
   * vote verbs (#56/#57);
   * `emojiRoutes` carries §2.7 plus `GET /me/emoji-frequencies` (#61), which
   * lives with the emoji because what it returns is decided by custom-emoji
   * visibility rather than by anything about the viewer.
   */
  await app.register(feedRoutes);
  await app.register(pollRoutes);
  await app.register(emojiRoutes);
  await app.register(linkPreviewRoutes);
  await app.register(placesRoutes);
  // OSO-883: where an address from before the random ids points now.
  await app.register(legacyIdRoutes);
  /**
   * Nyhedsfeed — ingested Danish media RSS, for the bootstrap experiment.
   *
   * Registered beside the link previews rather than with the feed, and that
   * placement is the point: it shares nothing with `GET /feed` but the browser
   * that mixes them. Ruling O-23 keeps the home feed one stream on one id
   * space; see the header of `news.ts`.
   */
  await app.register(newsRoutes);
  await app.register(groupChatRoutes);
  await app.register(messengerImportRoutes);
  // OSO-1655: calls in DMs, experiment `calls`.
  await app.register(callRoutes);
  /**
   * Documents, uploads and media bytes (§2.9, §1.11, D16).
   *
   * `uploadRoutes` registers `@fastify/multipart` INSIDE ITS OWN SCOPE rather
   * than here: `POST /uploads` is the only operation in the surface with a
   * non-JSON body, and a parser forty routes do not need should not be
   * reachable from them. Do not also register it at this level — the two
   * registrations collide on the decorator.
   */
  /**
   * Users and profiles (§2.2). Registered with the reads rather than with the
   * session slice: `GET /me` is the VIEWER, and these are OTHER PEOPLE — a
   * different visibility question, answered by a different guard.
   */
  await app.register(userRoutes);
  await app.register(organisationRoutes);
  await app.register(organisationVouchRoutes);
  await app.register(dataExportRoutes);
  /**
   * Direct messages (§2.10).
   *
   * Three modules rather than one because the resource tree genuinely forks:
   * a conversation is addressed on its own, a message hangs off one, and a DM
   * report is GROUP-scoped (a group's moderators triage reports about their
   * members), which is a different visibility question from either.
   */
  await app.register(conversationRoutes);
  await app.register(messageRoutes);
  await app.register(dmReportRoutes);
  await app.register(groupReportRoutes);
  await app.register(contentReportRoutes);
  await app.register(staffGroupRoutes);
  await app.register(groupFollowRoutes);
  /**
   * Moderation (§2.11) — the queue, the three named verdicts and the
   * wordlist. Registered after the group and post domains because every one of
   * its routes reads through them: a flag names a post, a verdict acts on one,
   * and the queue embeds a card assembled by `modules/content/assemble.ts`.
   */
  await app.register(moderationRoutes);
  /**
   * Events and RSVPs (§2.8). Registered after the content domain because the
   * event discussion embeds the same `PostCard` and assembles it with
   * `modules/content/assemble.ts`.
   */
  await app.register(eventRoutes);
  // OSO-1228: co-editors and the per-person mute.
  await app.register(eventOrganizerRoutes);
  // OSO-785: the anonymous sign-up form on a public event, and its mail's redeem.
  await app.register(eventSignupRoutes);
  await app.register(groupCreationRequestRoutes);
  await app.register(signupRequestRoutes);
  await app.register(eventAttendanceRoutes);
  await app.register(documentRoutes);
  await app.register(uploadRoutes);
  // OSO-1450: our own resumable video upload. Its own scope for its body parser.
  await app.register(uploadTusRoutes);
  await app.register(mediaRoutes);
  await app.register(bunnyMediaRoutes);
  /**
   * Notifications and push (§2.12). Registered last only because it was built
   * last; it depends on nothing here. `GET /notifications` is unprefixed and
   * viewer-scoped by construction — the bell is the caller's own — so it needs
   * no guard beyond `authenticated`.
   */
  await app.register(notificationRoutes);
  // OSO-924: the signed footer link and RFC 8058's one-click target.
  await app.register(emailPreferencesRoutes);
  /**
   * External verification (contracts §6). Behind `THETA_INTEROP`: with the
   * flag off these paths are the scope's ordinary 404.
   */
  if (isInteropEnabled()) await app.register(verificationRoutes);
  /**
   * Connected apps (contracts §4–§5), behind the same flag: the App API under
   * `/app` (an app's token, bare JSON — see app.ts), and the person's side —
   * a card's buttons and Indstillinger → Forbundne apps.
   */
  if (isInteropEnabled()) {
    await app.register(appApiRoutes, { prefix: "/app" });
    await app.register(cardActionRoutes);
  }
}
