/**
 * The repository chokepoint. Everything outside `src/data` imports rows from
 * here and from nowhere else — `test/chokepoint.test.ts` enforces it.
 *
 * See src/data/README.md for the three rules and the one documented exemption.
 */
export * from "./context.ts";
export * as usersRepo from "./users.ts";
export * as authRepo from "./auth.ts";
export * as personalInvitesRepo from "./personal-invites.ts";
export * as sessionsRepo from "./sessions.ts";
export * as twoStepRepo from "./two-step.ts";
export * as identityVerificationRepo from "./identity-verification.ts";
export * as mitidCompletionsRepo from "./mitid-app-flow-completions.ts";
export * as bannedIdentitiesRepo from "./banned-identities.ts";
export * as supportActionsRepo from "./support-actions.ts";
export * as verifiedNamesRepo from "./verified-names.ts";
export * as peopleReadsRepo from "./people-reads.ts";
export * as groupsRepo from "./groups.ts";
export * as feedbackFaqRepo from "./feedback-faq.ts";
export * as groupRulesRepo from "./group-rules.ts";
export * as groupCreationRepo from "./group-creation.ts";
export * as signupRequestsRepo from "./signup-requests.ts";
export * as botsRepo from "./bots.ts";
export * as botTracesRepo from "./bot-traces.ts";
export * as groupFeaturesRepo from "./group-features.ts";
export * as userFeaturesRepo from "./user-features.ts";
export * as contentRepo from "./content.ts";
export * as postReadsRepo from "./post-reads.ts";
export * as dmsRepo from "./dms.ts";
export * as conversationInvitesRepo from "./conversation-invites.ts";
export * as callsRepo from "./calls.ts";
export * as contentReportsRepo from "./content-reports.ts";
export * as groupReportsRepo from "./group-reports.ts";
export * as groupFollowsRepo from "./group-follows.ts";
export * as groupChatRepo from "./group-chat.ts";
export * as messengerImportRepo from "./messenger-import.ts";
export * as dmKeysRepo from "./dm-keys.ts";
export * as moderationRepo from "./moderation.ts";
export * as healthRepo from "./health.ts";
export * as reactionsRepo from "./reactions.ts";
export * as eventsRepo from "./events.ts";
export * as eventOrganizersRepo from "./event-organizers.ts";
export * as eventAttendanceRepo from "./event-attendance.ts";
export * as documentsRepo from "./documents.ts";
export * as notificationsRepo from "./notifications.ts";
export * as dataExportsRepo from "./data-exports.ts";
export * as producersRepo from "./producers.ts";
/**
 * Not a domain: the ONE definition of what a thread is, shared by the content
 * repository and the notification producers so they cannot disagree about
 * which posts are in one. See src/data/thread.ts.
 */
export * as threadRepo from "./thread.ts";
export * as discoveryRepo from "./discovery.ts";
export * as dailyStatsRepo from "./daily-stats.ts";
export * as operatorDigestRepo from "./operator-digest.ts";
export * as idempotencyRepo from "./idempotency.ts";
export * as uploadsRepo from "./uploads.ts";
export * as mediaRepo from "./media.ts";
export * as newsRepo from "./news.ts";
export * as legacyIdsRepo from "./legacy-ids.ts";
export * as publicIdsRepo from "./public-ids.ts";
export * as interopRepo from "./interop.ts";
export * as oidcRepo from "./oidc.ts";
export * as verificationsRepo from "./verifications.ts";
export * as connectedAppsRepo from "./connected-apps.ts";
export * as organisationsRepo from "./organisations.ts";
export * as organisationVouchesRepo from "./organisation-vouches.ts";
export type { UploadRow } from "./uploads.ts";
export type { MediaTier, MediaVerdict, ResolvedMedia } from "./media.ts";
export * as thetaNewsRepo from "./theta-news.ts";
