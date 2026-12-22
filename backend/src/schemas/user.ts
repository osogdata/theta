import { z } from "zod";
import { VerifiedNameBadgeSchema, VerifiedNameSchema } from "./verified-names.ts";
import { MeVerificationSchema } from "./verification-policy.ts";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { VerificationBadgeSchema } from "./verification-refs.ts";
import { httpUrl } from "../lib/http-url.ts";
import { LOCALES, t } from "../lib/i18n.ts";
import { TEXT_SIZES, THEMES } from "../lib/theme.ts";
import { WHO_CAN_MESSAGE } from "../lib/who-can-message.ts";
import { USER_FEATURES } from "../data/user-features.ts";
import userMessages from "../messages/users.ts";

/**
 * Users, as the API sees them.
 *
 * `GET /me` (survey operation 2) is the one hoisted composite in the whole
 * surface (§0.1.4): identity, badge counters and global capabilities in one
 * document, because every screen needs all three on first paint and because it
 * is what the three standing polls in the header collapse into.
 *
 * Signed out it answers `200 {"data": null}` — not 401, not 403 (§1.6). That
 * single decision removed the legacy `fetchCurrentUser`'s try/catch, the
 * 403/404-means-anonymous mapping, and the bug class where the always-mounted
 * header polls a signed-in-only endpoint on `/login`.
 */

/**
 * An avatar is a CONCRETE OBJECT, not a template (§1.11).
 *
 * `avatar_template` was a URL containing a literal `{size}` that ~20 client
 * call sites substituted by hand — every one a chance to substitute a size the
 * server does not serve. Three named renditions cannot be mis-substituted, and
 * the closed variant allowlist (cutover blocker F-6) is what they resolve to.
 */
export const AvatarSchema = z
  .object({
    /** 48 px. Comment rows, mention pills. */
    small: z.string(),
    /** 96 px. Feed rows, member lists. */
    medium: z.string(),
    /** 256 px. Profile headers. */
    large: z.string(),
  })
  .meta({ id: "Avatar" });

/**
 * The user stanza embedded in every other resource (a post's author, a
 * member, a DM participant). One shape, everywhere, so a client has one
 * `UserSummary` type rather than a dozen structurally-identical ones.
 *
 * This shape is frozen. Do NOT add a field to it.
 *
 * Four later surfaces have already asked for it to be wider, and each ask was
 * reasonable on its own:
 *
 *   - the DM recipient picker wants `sharedGroups` for its subtitle line
 *     (granted the way the rule below says: `UserSearchResult`, OSO-1232);
 *   - the header search wants `bio` (`useUserSearch.ts`'s `SearchUser`);
 *   - anonymous posts want an author reference that is not a person;
 *   - the profile hover card wants a `can` block.
 *
 * Granting any of them widens the stanza embedded in EVERY post, comment,
 * reactor, member, participant, notification actor and flag in the surface —
 * four extra joins on the feed to serve one subtitle, and a field that four
 * out of five call sites cannot populate and therefore send as `null`, which
 * is a `null` a client has to branch on forever.
 *
 * THE RULE: a surface that needs more `.extend()`s this schema for itself and
 * gives the result its own `.meta({ id })`, so the widening is visible in the
 * document, scoped to the one operation that pays for it, and typed as a
 * DIFFERENT type in the generated client. `ProfileGroupSchema` below is the
 * pattern, on `GroupSummary`. `UserSummary` itself does not move.
 */
export const UserSummarySchema = z
  .object({
    id: entityId("user"),
    /**
     * `name` is the only human label on the wire — ruling O-21.
     *
     * `username` is GONE, from this stanza and from every other v1 response
     * — and, since O-22, from the database too (drizzle/0023). It was a
     * Discourse artifact: signup generated
     * `SecureRandom.random_number(10**16)`, the migrated production accounts
     * carried the 5-digit variant of the same idea (`10177`), and the ~100k
     * readable handles in `theta_port` are seeded demo data. Every render site
     * in the app was `name || username` — a fallback that fires for one row in
     * 100,951. It is not renamed and not hidden; it is deleted.
     *
     * WHAT A NULL NAME RENDERS AS: `Bruger {id}`, and the SERVER writes it.
     * With the handle gone, a row whose `users.name` is NULL or blank would be
     * a person with no label at all, and "the client decides" is how three
     * clients decide differently. `displayName()` in
     * src/modules/users/display-name.ts is the one place it is decided, and
     * `usersRepo.userSummariesByIds` — THE batched identity reader — applies
     * it, so nothing this domain serializes can come back label-less.
     *
     * The type stays NULLABLE only because the other domains' serializers
     * (DMs, reactions, notifications) still build their own summaries and have
     * not adopted `displayName()` yet. When they have, this becomes
     * `z.string()` and the null goes out of the generated client.
     */
    name: z.string().nullable(),
    avatar: AvatarSchema,
    /**
     * A group's bot, not a person — `users.is_bot` (db/schema/users.ts),
     * threaded through every reader that can actually name a bot as the
     * subject (a post/comment author, a DM message author/participant).
     * Everywhere else a bot cannot be the subject in v1 (documents, events,
     * invites, feedback, broadcasts), the builder is passed `false` literally
     * rather than joining a column nothing needs yet. Drives the AI badge.
     */
    isBot: z.boolean(),
    /**
     * The person shows a confirmed name ("Navn bekræftet", drizzle/0199):
     * words of a legal name checked against MitID or an ID. `users.name_verified`,
     * threaded through every reader that names a person. Drives the blue badge.
     * The legal name itself is only on the owner's own `Me.verifiedName`.
     */
    nameVerified: z.boolean(),
    /**
     * An organisation's account (drizzle/0216), threaded like `isBot` through
     * the readers that name an author (posts, comments) and the shared
     * summary reader. Present only when TRUE: absent reads as a person, so
     * every summary that predates it keeps its shape. Drives the organisation
     * badge beside the name.
     */
    isOrganisation: z.boolean().optional(),
  })
  .meta({ id: "UserSummary" });

export type UserSummary = z.infer<typeof UserSummarySchema>;

/** How many shared groups `UserSearchResult.sharedGroups` names; the rest is `total`. */
export const SHARED_GROUPS_NAMED = 2;

/**
 * `GET /users`' row: the `UserSummary` and, for the recipient picker, the
 * groups the viewer shares with the person (OSO-1232) — the widening the note
 * above asks for, in the one operation that pays for it.
 *
 * `sharedGroups` is `null` outside `?messageableBy=me` (a mention or member
 * search does not compute it), for the viewer themself, and for anybody who
 * shares no group with the viewer (a stranger found by name, a contact).
 */
export const UserSearchResultSchema = UserSummarySchema.extend({
  sharedGroups: z
    .object({
      /**
       * At most `SHARED_GROUPS_NAMED`, in the VIEWER's own order of their
       * groups — the side menu's (`?sort=personal`: their saved order, then
       * favourites, then the order they joined). Only groups BOTH are active
       * members of, so never a group the viewer is not in.
       */
      groups: z.array(GroupSummarySchema).max(SHARED_GROUPS_NAMED),
      /** All the groups they share, named or not — "+N" is `total - groups.length`. */
      total: z.number().int().positive(),
    })
    .nullable(),
  /** One of the VIEWER's contacts (OSO-2339): their own relation, so it says nothing about anybody else's. */
  isContact: z.boolean(),
}).meta({ id: "UserSearchResult" });

/** `usersRepo.sharedGroupsPreview` on the wire — also an "Anmodninger" row's (OSO-1340). */
export const SharedGroupsPreviewSchema = UserSearchResultSchema.shape.sharedGroups;

export type UserSearchResult = z.infer<typeof UserSearchResultSchema>;

/** The badge counters the header renders. Every one of them moves `meta.state`. */
export const BadgeCountsSchema = z
  .object({
    unreadNotificationCount: z.number().int().nonnegative(),
    /** Inbox conversations with unread messages or unseen activity (OSO-847); muted ones excluded. */
    unreadConversationCount: z.number().int().nonnegative(),
    /** Messages across those conversations. */
    unreadMessageCount: z.number().int().nonnegative(),
    /**
     * A BOOLEAN AMONG THE COUNTS, AND ON PURPOSE — OSO-549/550.
     *
     * Somebody renamed one of your conversations, or reacted to a message you
     * sent, and you have not opened it since. Neither is a message, so neither
     * may be added to `unreadMessageCount`: that number counts
     * `kind = 'regular'` rows and stays the answer to "how many messages am I
     * behind". Such a conversation does count in `unreadConversationCount`
     * (OSO-847).
     *
     * It is here rather than in the bell for the reason written down at
     * `signalConversationActivity` (`data/dms.ts`). Muted conversations are
     * excluded, like the counts.
     */
    hasUnseenDmActivity: z.boolean(),
  })
  .meta({ id: "BadgeCounts" });

/**
 * D11: capabilities are computed by calling the same predicates the routes
 * enforce, never by re-deriving the rule in a serializer. These two are the
 * GLOBAL ones — anything scoped to a group rides on that group's `can` block.
 */
export const MeCapabilitiesSchema = z
  .object({
    /** Any signed-in user may start a group; `POST /groups` enforces exactly this. */
    createGroup: z.boolean(),
    /**
     * Site staff. NOT an ambient read bypass (ruling 3): it unlocks `/admin/*`,
     * where the URL says so and the access is audited. A site admin still does
     * not see a secret group they were never added to.
     */
    administerSite: z.boolean(),
    /**
     * May work Theta's report queues on `/admin/reports`: site admins and site
     * moderators. The `staff` guard those routes carry, and for a moderator the
     * only part of `/admin` there is.
     */
    handleReports: z.boolean(),
    /**
     * May make personal invitation links onto Theta (OSO-454) — every member,
     * until a Theta admin switches "Kan invitere" off. `POST /me/invite-links`
     * enforces exactly this.
     */
    invite: z.boolean(),
  })
  .meta({ id: "MeCapabilities" });

/**
 * The `Me` profile stanza — declared here, NOT yet spliced into `MeSchema`.
 *
 * `PATCH /me` answers with the full `Me` document so the settings screens
 * SPLICE instead of refetching, which is the whole reason the avatar and the
 * profile were merged into one operation. For that answer to be authoritative,
 * `Me` has to carry the profile fields the PATCH can change.
 *
 * `MeSchema` and `buildMe()` are owned by the session slice
 * (`src/routes/v1/session.ts`), and extending one without the other is a
 * SERIALIZATION FAILURE on an already-shipped endpoint: the Zod serializer
 * strips unknown keys, but a missing REQUIRED key is a hard error, so a wider
 * `MeSchema` with an unchanged `buildMe` breaks `GET /me` outright.
 *
 * So the stanza is declared here, complete, and the two edits that install it
 * are handed over together:
 *
 *   1. `MeSchema` gains `profile: MeProfileSchema`;
 *   2. `buildMe()` gains `profile: await buildMeProfile(ctx, user.id)` —
 *      `src/modules/users/serialize.ts` exports it, one repository read
 *      inside the transaction `buildMe` already has.
 *
 * Until both land, `PATCH /me` answers today's `Me` (the serializer drops the
 * stanza) and the settings screen has to refetch the profile. Nothing breaks;
 * it is simply not yet authoritative.
 */
export const MeProfileSchema = z
  .object({
    bioText: z.string().nullable(),
    coverUrl: z.string().nullable(),
    baseLocation: z.string().nullable(),
    mitIdVerifiedAt: timestamp().nullable(),
    /**
     * "Verificeret af Theta" (OSO-1577): when a platform admin verified the
     * person, in a video meeting or by a note. `null` without a live grant.
     * A client shows the MitID badge when `mitIdVerifiedAt` is set too.
     */
    thetaVerifiedAt: timestamp().nullable(),
  })
  .meta({ id: "MeProfile" });

export type MeProfile = z.infer<typeof MeProfileSchema>;

/**
 * A UI language (docs/i18n/README.md). Danish is the source and the default.
 */
export const LocaleSchema = z.enum(LOCALES).meta({ id: "Locale" });

/** A colour theme (`lib/theme.ts`). `system` follows the device's own setting. */
export const ThemeSchema = z.enum(THEMES).meta({ id: "Theme" });

/** "Hvem kan skrive til dig" (`lib/who-can-message.ts`). */
export const WhoCanMessageSchema = z.enum(WHO_CAN_MESSAGE).meta({ id: "WhoCanMessage" });

/** Udseende's Tekststørrelse (`lib/theme.ts`): 90 / 100 / 115 / 130 %. */
export const TextSizeSchema = z.enum(TEXT_SIZES).meta({ id: "TextSize" });

/** An experiment a site admin can grant to one person (`data/user-features.ts`). */
export const UserFeatureSchema = z.enum(USER_FEATURES).meta({ id: "UserFeature" });

/** "Verificeret af <organisation>" (drizzle/0217): `id` is the organisation's account, for its profile. */
export const VouchedBySchema = z
  .object({ id: entityId("user"), name: z.string() })
  .meta({ id: "VouchedBy" });

/**
 * O-21: `username` IS NOT ON `Me` EITHER. It was the one place a client could
 * still have learned its own handle, and a field that exists on exactly one
 * document is a field somebody builds a `/profil/{username}` URL out of.
 * O-22 finished the job: `UserRecord` has no handle to select and the column
 * is gone, so there is nothing left for `buildMe()` to drop.
 */
export const MeSchema = z
  .object({
    id: entityId("user"),
    name: z.string().nullable(),
    /**
     * The two stored halves of the name (OSO-430) — what the editor binds to.
     * `name` above stays the rendered label; these are the source it is
     * generated from, raw: `null` here really is "not given", no `Bruger {id}`
     * substitute.
     */
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    /**
     * How many more times the person may change a name they already have
     * (drizzle/0201): one per account. `0`: `PATCH /me` with another name,
     * and picking other words of a confirmed name, are `422` until support
     * gives another. Naming an unnamed account, and turning a confirmed name
     * on or off, are free.
     */
    nameChangesLeft: z.number().int(),
    /**
     * "Navn bekræftet" (drizzle/0199): the legal name the shown name is
     * picked from, and whose ID it was checked against. `null` when off;
     * while on, `firstName`/`lastName` change only through
     * `PUT /me/verified-name`.
     */
    verifiedName: VerifiedNameSchema.nullable(),
    email: z.string(),
    /**
     * Whether the account has a password (OSO-1081). An event sign-up makes
     * an account without one, signed into by mailed links and codes. `false`:
     * "Skift adgangskode" offers to choose one, and "Slet konto" confirms with
     * a code by mail (`POST /me/account-code`) instead of a password.
     */
    hasPassword: z.boolean(),
    avatar: AvatarSchema,
    badges: BadgeCountsSchema,
    can: MeCapabilitiesSchema,
    /**
     * The UI language this person chose; `null` = never chosen (Danish). A
     * web client whose `theta_locale` cookie differs adopts this, so a choice
     * follows the person to the next device.
     */
    locale: LocaleSchema.nullable(),
    /**
     * The colour theme this person chose; `null` = never chosen (`system`).
     * A client whose own stored theme differs adopts this, the way it adopts
     * `locale`, so a choice follows the person to the next device.
     */
    theme: ThemeSchema.nullable(),
    /**
     * The rest of Udseende, adopted the same way: Tekststørrelse (OSO-1243),
     * Ekstra tydelig tekst (OSO-1244), Høj kontrast (OSO-1245). `null` =
     * never chosen (Normal, off). The person's choice only: a device whose
     * own system setting forces a switch on does not write that here.
     */
    textSize: TextSizeSchema.nullable(),
    boldText: z.boolean().nullable(),
    highContrast: z.boolean().nullable(),
    /**
     * "Hvem kan skrive til dig" as two levels (OSO-1341), for installed apps
     * that predate `whoCanMessage`: `false` = Alle (the default), `true` =
     * either restricted level.
     */
    dmSharedGroupsOnly: z.boolean(),
    /**
     * "Hvem kan skrive til dig", three levels (Kontakter R13): `everyone`
     * (Alle, the default), `contacts_and_groups` (contacts and people I share
     * a group with), `contacts` (contacts only) may START a conversation with
     * me; one that exists stays open. Written by `PATCH /me`.
     */
    whoCanMessage: WhoCanMessageSchema,
    /**
     * The experiments a site admin has granted this person (OSO-856) —
     * granted, not switched on. Empty for almost everybody. The person's own
     * data, so it is on `Me` and on no other document.
     */
    experiments: z.array(UserFeatureSchema),
    /**
     * Of those, the ones the person has switched on themselves
     * (`PUT /me/experiments/{feature}`, OSO-1077) — on every device at once.
     * An experiment is active when it is in this list. A separate field so an
     * installed app that reads `experiments` keeps working unchanged.
     */
    enabledExperiments: z.array(UserFeatureSchema),
    /**
     * Show the welcome screen (OSO-974): a new account, never welcomed, in no
     * group. A client that shows it says so (`POST /me/welcome/seen`), so the
     * other client does not show it again.
     */
    welcome: z.boolean(),
    /**
     * Moves when somebody else posts in one of this person's groups — an
     * opaque token, only ever compared (`groupsRepo.groupActivityMarker`).
     * The groups' `unreadCount` is on `GET /groups?member=me`, which nobody
     * polls; a client that sees this change reads that list again, so the
     * counts follow the `/me` poll. `null`: no such post.
     */
    groupActivity: z.string().nullable(),
    /**
     * OSO-1577: whether this person is verified (MitID or "Verificeret af
     * Theta"), and the rule. With `enforced` and not `isVerified` the account
     * is read-only: every write but a declared few answers `403
     * identityVerificationRequired`, and a client opens its verification
     * sheet instead of sending one. A future `requiredFrom` with `enforced`
     * false is the announcement: nothing is refused yet.
     */
    verification: MeVerificationSchema,
    /**
     * OSO-2223 (D5): why this staff account's powers are off on this
     * session, or `null`. `enrol`: the account has no two-step ("Opsæt
     * totrinsbekræftelse for at bruge personaleværktøjerne"). `verify`: the
     * session has not passed it within 7 days on the web, 30 in the app
     * ("Bekræft igen"). While it is set, `can.administerSite` is false and
     * every staff route refuses, exactly as for a member.
     */
    staffLocked: z.enum(["enrol", "verify"]).nullable(),
    /**
     * Offer to turn on totrinsbekræftelse, as a step right after sign-in
     * (and last in the welcome): two-step is open to members
     * (`THETA_TWO_STEP_FROM`), the account has none, it is verified with
     * MitID, and "Ikke nu" (`POST /me/two-step/offer/dismiss`) was pressed
     * at most once, 30 days ago or more. Shown once per sign-in; false on a
     * session waiting for two-step.
     */
    twoStepOffer: z.boolean(),
    /**
     * Signed in AS an organisation (drizzle/0216), or `null` for a person.
     * `needsTwoStep`: it may not write until it sets two-step up
     * ("Slå totrinsbekræftelse til for at skrive som organisationen").
     * `ownerActive`: false while nobody verified stands behind it, which also
     * keeps it read-only. OPTIONAL on the wire for the fixtures that predate it.
     */
    organisation: z
      .object({
        id: entityId("organisation"),
        officialName: z.string(),
        cvr: z.string().nullable(),
        needsTwoStep: z.boolean(),
        ownerActive: z.boolean(),
      })
      .nullable()
      .optional(),
    /**
     * OSO-2344 (drizzle/0217): the organisations that vouch for this person.
     * With no MitID or Theta verification, `verification` reads verified with
     * no method, and the vouch counts only in the groups these organisations
     * run; everywhere else a write is `403 organisationScopeOnly`. OPTIONAL
     * on the wire, as every field after `organisation`.
     */
    vouchedBy: z.array(VouchedBySchema).optional(),
    /** The organisations this person may vouch for ("Kan verificere"): the way to its page. */
    vouching: z
      .array(z.object({ organisationId: entityId("organisation"), name: z.string() }))
      .optional(),
    /** Organisations that offered this person "Kan verificere", waiting for their answer. */
    vouchingOffers: z
      .array(z.object({ organisationId: entityId("organisation"), name: z.string() }))
      .optional(),
  })
  .meta({ id: "Me" });

export type Me = z.infer<typeof MeSchema>;

/**
 * Profiles — spec §2.2 #12 / #13.
 *
 * `GET /users/{id}` is signed-in only (OSO-695) and viewer-SHAPED: the counts and
 * the group list are filtered by the same predicates the feed uses, so a
 * stranger's profile cannot report how much somebody has written in groups the
 * stranger may not read (A7, and the old serializer counted every post in the
 * database).
 *
 * FIELDS THAT ARE GONE, and why:
 *   `location` / `website`   A8 — never populated, never rendered.
 *   `recentActivity`         an unpaginated embedded collection (D4 forbids
 *                            it), whose discriminator was `topic | comment`
 *                            (§1.2 bans Discourse names), with zero readers in
 *                            `app/` or `components/`. If it is wanted it is
 *                            `GET /users/{id}/posts`, a paged collection of its
 *                            own (D9).
 *   `username`               rulings O-21/O-22 — see the note on
 *                            `UserSummarySchema`. Profile URLs are
 *                            id-addressed; there is no username to resolve,
 *                            and no column to resolve one against.
 *   the profile ROW id       the resource id is the USER id. Two ids for one
 *                            thing is how a client ends up sending the wrong
 *                            one.
 *
 * RENAMES, all of them §1.2: `display_name`→`name`, `avatar_url`→`avatar`,
 * `cover_image_url`→`coverUrl`, `bio_text`→`bioText`, `topic_count`→
 * `postCount`, `comment_count`→`commentCount`, `member_since`→`createdAt`,
 * `verified_at`→`mitIdVerifiedAt` (§1.2 names this field explicitly — acronyms
 * are words), `category_id`/`category_name`→a group summary,
 * `group_membership`→`membershipInGroup`.
 */

/**
 * NO ANONYMOUS HALF — OSO-695.
 *
 * O-21 deleted `username`, so `/profil/{id}` is the only profile URL there is
 * and this route is walkable by construction: `1..N`. It used to answer an
 * anonymous caller anyway, with a "public half" (name, avatar, bio, cover, the
 * public groups) and `baseLocation`, `createdAt` and `mitIdVerifiedAt` nulled.
 * That half was still a person, and harvesting it across the id space is the
 * attack `GET /users` being `AUTHENTICATED` + `scopeRequired` exists to stop.
 * So the route is `AUTHENTICATED` now: the author line on a public post is
 * the only thing about a person an anonymous caller gets, and it lives on the
 * post, not here.
 *
 * The three fields stay nullable in the contract — narrowing a shipped field
 * buys a consumer nothing — but only `baseLocation` and `mitIdVerifiedAt` are
 * ever `null` now, and only because the person has not set them.
 *
 * WHO RESOLVES: a STAGED invite placeholder is a 404 — it is an account created
 * from somebody else's e-mail address, by somebody else, that never signed in,
 * so there is no person who agreed to have a profile. A DEACTIVATED account
 * resolves, because a stored mention anchor inside a group still has to render
 * for the members who can see it. The 404 is the one a missing id gets (D7).
 */

/**
 * A group on somebody's profile: the frozen `GroupSummary`, EXTENDED with the
 * one field this surface adds.
 *
 * This is the pattern the note on `UserSummarySchema` describes, applied. The
 * role badge is a fact about a membership and not about a group, so it does
 * not go on `GroupSummary`; it goes on the shape that needs it, here, with its
 * own name in the document.
 */
export const ProfileGroupSchema = GroupSummarySchema.extend({
  role: z.enum(["member", "moderator", "admin"]),
  /** The group's cover at list size (`card`), for the row's picture. `null` when unset. */
  coverImageUrl: z.string().nullable(),
}).meta({ id: "ProfileGroup" });

/**
 * The subject's membership in the group the profile was opened FROM
 * (`?inGroup=`), or `null`.
 *
 * `null` when no `inGroup` was given, when the subject is not an active member
 * of it, and when the viewer may not see that group's membership at all —
 * three different reasons, deliberately indistinguishable. "Who is a member of
 * this group" is member content (§1.9's content rule), so a non-member must
 * not learn it from somebody else's profile page.
 */
export const ProfileMembershipSchema = z
  .object({
    group: GroupSummarySchema,
    role: z.enum(["member", "moderator", "admin"]),
    /** `null` on rows migrated without one — D14, absent is `null`. */
    joinedAt: timestamp().nullable(),
  })
  .meta({ id: "ProfileMembership" });

/** D11, per person, computed by `src/modules/users/capabilities.ts`. */
export const UserProfileCapabilitiesSchema = z
  .object({
    /**
     * `PATCH /me`. SELF ONLY, and that is a deliberate deletion: the legacy
     * `PUT /theta/users/:username/profile` let a PLATFORM ADMIN edit anybody's
     * profile (`routes/auth.ts:499`, pinned by
     * `test/auth-profiles.test.ts:469`). No v1 route replaces it — §1.9's
     * "staff have no ambient bypass" applies to writing somebody's bio as much
     * as to reading a secret group, and an admin who needs to remove abusive
     * profile text has moderation tools for it.
     */
    edit: z.boolean(),
    /**
     * `GET /users/{id}/messaging`'s `canMessage`, and the exact rule
     * `POST /conversations` enforces: signed in, not yourself, and you share an
     * active group. NO STAFF EXEMPTION (OSO-357).
     */
    message: z.boolean(),
    /**
     * `PUT /me/blocks/{userId}` will succeed AND there is something to do:
     * signed in, not yourself, not already blocked.
     *
     * The "not already blocked" arm is a STATE affordance rather than a
     * permission — the route is an idempotent singleton (D10b) and answers a
     * repeat with the existing block, because a phone retrying a request it
     * never saw the answer to must not get an error. `false` here means "do
     * not draw the Block button", and only the `isSelf` arm means "the route
     * would refuse".
     */
    block: z.boolean(),
    /** `DELETE /me/blocks/{userId}`: signed in, not yourself, currently blocked. */
    unblock: z.boolean(),
    /**
     * Kontakter (OSO-2339): draw "Tilføj som kontakt". Not yourself, a bot,
     * somebody the viewer blocked, nor when either side is an organisation's
     * account or verified only by an organisation's vouch (`POST
     * /me/contact-requests` answers `404` for such a person). OPTIONAL on
     * the wire so a profile an older app build kept on disk still matches.
     */
    contact: z.boolean().optional(),
  })
  .meta({ id: "UserProfileCapabilities" });

/**
 * The most links a profile shows (OSO-1290): a short list of where else to
 * find somebody, not a link directory. The web and the app grey out "Tilføj
 * link" at the same number (next-app/lib/profileLinks.ts).
 */
export const MAX_PROFILE_LINKS = 10;
/** The longest address a link may be, as stored (`URL.href`). */
export const PROFILE_LINK_URL_MAX = 500;

/** One link on a profile (OSO-1290). `label` is the person's own title for it, `null` for none. */
export const ProfileLinkSchema = z
  .object({
    /** An http(s) address, as `src/lib/http-url.ts` stores it. */
    url: z.string(),
    label: z.string().nullable(),
  })
  .meta({ id: "ProfileLink" });

/**
 * The caller and one person (Kontakter, OSO-2339, D12): `contact`, a request
 * of the caller's `outgoing` (a silently declined one too: it still reads
 * "Anmodning sendt"), a pending one from the person `incoming`, or `none`.
 */
export const ContactStateSchema = z
  .enum(["none", "outgoing", "incoming", "contact"])
  .meta({ id: "ContactState" });

export const OrganisationMethodSchema = z.enum(["mitidErhverv", "theta"]).meta({ id: "OrganisationMethod" });

/**
 * What everybody may know about the organisation behind an account: the
 * registered name and CVR number (both public in the CVR register) and how
 * Theta knows. On the profile and the hover card.
 */
export const OrganisationFactsSchema = z
  .object({
    officialName: z.string(),
    cvr: z.string().nullable(),
    verifiedBy: OrganisationMethodSchema,
    /** False while it may not write: no two-step yet, or its owner is gone. */
    verified: z.boolean(),
  })
  .meta({ id: "OrganisationFacts" });

export const UserProfileSchema = z
  .object({
    id: entityId("user"),
    name: z.string().nullable(),
    /** The stored halves behind `name` (OSO-430); the profile editor's seed. */
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    avatar: AvatarSchema,
    /** The profile banner, through the media endpoint. `null` when unset. */
    coverUrl: z.string().nullable(),
    bioText: z.string().nullable(),
    /** A typed Danish location token: `region:1081`, `kommune:0851`. */
    baseLocation: z.string().nullable(),
    /**
     * The person's links (OSO-1290), in their order; `[]` for none. Seen by
     * whoever sees the bio. Always sent; optional on the wire so a profile an
     * older app build kept on disk still matches.
     */
    links: z.array(ProfileLinkSchema).optional(),
    /**
     * Member since. Nullable only because it was withheld from the anonymous
     * caller this route used to serve — see "NO ANONYMOUS HALF" above.
     */
    createdAt: timestamp().nullable(),
    /** MitID. `null` for an unverified account. */
    mitIdVerifiedAt: timestamp().nullable(),
    /**
     * "Verificeret af Theta" (OSO-1577): when a platform admin verified the
     * person, in a video meeting or by a note. `null` without a live grant.
     * A client shows the MitID badge when `mitIdVerifiedAt` is set too.
     */
    thetaVerifiedAt: timestamp().nullable(),
    /**
     * "Navn bekræftet" (drizzle/0199): whose check the shown name stands on
     * (MitID or Theta). `null` when off. NOT the legal name: that is the
     * owner's alone (`Me.verifiedName`).
     */
    verifiedName: VerifiedNameBadgeSchema.nullable(),
    /**
     * Contracts §6: the person's badges from external verifications, one per
     * provider that names a badge claim. Empty with `THETA_INTEROP` off;
     * optional on the wire so older builds and fixtures still match.
     */
    verificationBadges: z.array(VerificationBadgeSchema).optional(),
    /** Root posts the VIEWER may read (A7). Anonymous posts are never counted. */
    postCount: z.number().int().nonnegative(),
    commentCount: z.number().int().nonnegative(),
    /**
     * The groups the subject and the viewer are both active members of
     * (OSO-1302), by name. On your own profile: all of your groups.
     *
     * An EMBEDDED FROZEN ARRAY (D9), not a collection: it is capped server-side
     * so the document cannot grow without bound, and a profile with more groups
     * than the cap is not a screen anybody has. `hasMoreGroups` says so rather
     * than lying by omission.
     */
    groups: z.array(ProfileGroupSchema),
    hasMoreGroups: z.boolean(),
    /**
     * How many groups the array WOULD have held: the full count of the
     * groups the two share.
     *
     * It is not `groups.length`: the array is capped, and it is exactly the
     * profiles where the count matters that hit the cap. Without it a header
     * that used to say "Medlem af 40 grupper" can only say "25+".
     */
    groupCount: z.number().int().nonnegative(),
    membershipInGroup: ProfileMembershipSchema.nullable(),
    /**
     * The parent-group affiliation chip, when the profile was opened from a
     * sub-group whose parent the subject actively administers
     * (`AffiliationChip.tsx`). `null` without `?inGroup=`.
     */
    affiliation: GroupSummarySchema.nullable(),
    can: UserProfileCapabilitiesSchema,
    /** A group's bot, not a person — `users.is_bot`. Drives the AI badge here too (see `UserSummarySchema`). */
    isBot: z.boolean(),
    /**
     * Kontakter (OSO-2339): the VIEWER's own relation to this person, never
     * anybody else's. `none` on your own profile. Always sent; optional on the
     * wire so a profile an older app build kept on disk still matches.
     */
    contactState: ContactStateSchema.optional(),
    /** The request `outgoing`/`incoming` is about, to withdraw, accept or decline; `null` otherwise. */
    contactRequestId: entityId("contactRequest").nullable().optional(),
    /**
     * The organisation behind the account (drizzle/0216), or null for a
     * person. OPTIONAL on the wire so fixtures that predate it still match.
     */
    organisation: OrganisationFactsSchema.nullable().optional(),
    /**
     * The organisations that vouch for this person (drizzle/0217, OSO-2344):
     * "Verificeret af <organisation>". OPTIONAL on the wire.
     */
    vouchedBy: z.array(VouchedBySchema).optional(),
  })
  .meta({ id: "UserProfile" });

export type UserProfile = z.infer<typeof UserProfileSchema>;

/**
 * "May I message this person, and is there already a thread?" — §2.2 #102.
 *
 * IT MUST NEVER REPORT A BLOCK, and that is the whole design of the DM module
 * rather than an oversight here: a blocked sender gets a 201 and a silently
 * declined participant row, precisely so the block is never confirmed to the
 * person it was placed against (`data/dms.ts`, "A blocked recipient still gets
 * a 201"). An extra `reason: "blocked"` here would undo that in one field.
 *
 * `reason` is a lower_snake OPEN enum (D15). `recipient_setting` (OSO-1341):
 * the subject's "Hvem kan skrive til dig" refuses the viewer (which level is
 * `recipientSetting`) — the subject's own published choice, so it may be named.
 * `no_shared_group` is kept for a refusal that is about the sender.
 */
export const MESSAGING_REFUSAL_REASONS = ["no_shared_group", "recipient_setting"] as const;

export const UserMessagingSchema = z
  .object({
    canMessage: z.boolean(),
    /** `null` when `canMessage`. */
    reason: z.enum(MESSAGING_REFUSAL_REASONS).nullable(),
    /**
     * With `recipient_setting`, the level that refused (Kontakter R13), so the
     * client can say it: `contacts_and_groups` ("kontakter og folk i fælles
     * grupper") or `contacts` ("kun sine kontakter"). `null` otherwise.
     */
    recipientSetting: WhoCanMessageSchema.nullable(),
    /** The 1:1 thread these two have, the viewer's seat pending or accepted. `null` for none. */
    conversationId: entityId("conversation").nullable(),
    /** True when that thread is still a REQUEST the viewer has not accepted. */
    isRequest: z.boolean().nullable(),
    /**
     * The 1:1 the viewer LEFT, when they are in none: `POST
     * /conversations/{id}/rejoin` brings them back. A field of its own, so a
     * client from before it never opens a conversation it cannot read.
     */
    leftConversationId: entityId("conversation").nullable(),
    /**
     * A NEW conversation with them would land as a message request: they have
     * no accepted seat in any conversation with the viewer, a group chat
     * included. `false` for yourself, and when `conversationId` or
     * `leftConversationId` is set. Never reflects a block.
     */
    firstMessageIsRequest: z.boolean(),
    /**
     * OSO-1577: verification is mandatory and this person is not verified, so
     * they can read what is sent but cannot accept or answer it until they
     * are. A client says so beside the message field. Nothing private: the
     * profile already shows who is verified. `false` for yourself.
     */
    recipientReadOnly: z.boolean(),
  })
  .meta({ id: "UserMessaging" });

/** One person the viewer has blocked — §2.2 #98/#99. */
export const BlockSchema = z
  .object({
    user: UserSummarySchema,
    /** When the block was placed. Also the collection's sort key. */
    createdAt: timestamp(),
  })
  .meta({ id: "Block" });

/**
 * `GET /me/deletion-preview` — what `DELETE /me` would take, and what stops
 * it (OSO-692). The counts are what the account can still see.
 */
export const AccountDeletionPreviewSchema = z
  .object({
    /** Live posts and comments — each becomes a "slettet" placeholder. */
    posts: z.number().int(),
    /** Live DM messages — likewise. */
    messages: z.number().int(),
    /** Group documents the account uploaded — deleted. */
    documents: z.number().int(),
    /**
     * Events the account created — deleted, with everybody's RSVPs. Not the
     * ones a group organizes (OSO-1228): those stay, without a creator.
     */
    events: z.number().int(),
    /**
     * Groups the account is the only admin of. `DELETE /me` deletes them with
     * the account when its `deleteGroupIds` names them all; `409` otherwise.
     */
    soleAdminGroups: z.array(
      z.object({
        id: entityId("group"),
        name: z.string(),
        /** DEPRECATED (OSO-883): the id as a string — see `GroupSummary.slug`. */
        slug: z.string(),
      }),
    ),
    /** The account is the platform's last site admin. True = `409`. */
    lastSiteAdmin: z.boolean(),
  })
  .meta({ id: "AccountDeletionPreview" });

/**
 * `POST /me/data-exports`. Which files go in (OSO-814): photos, videos and
 * everything else can each be left out, and a video comes as the compressed
 * MP4 that is played on the site unless `videoOriginals` asks for the upload
 * as it was sent, which can be many times larger. The JSON always goes in, and
 * `filer.json` lists every file, including the ones left out. Every field is
 * optional, and so is the body: the default is every file, videos compressed.
 */
export const CreateDataExportBodySchema = z
  .strictObject({
    include: z
      .strictObject({
        images: z.boolean(),
        videos: z.boolean(),
        /** Everything that is neither a photo nor a video: PDFs, documents, sound. */
        files: z.boolean(),
        /** The full original of each video. Ignored without `videos`. */
        videoOriginals: z.boolean(),
      })
      .partial()
      .optional(),
  })
  .meta({ id: "CreateDataExportBody" });

/**
 * One "Download dine data" export (OSO-693). `ready` has a file to fetch from
 * `GET /me/data-exports/{id}/download` until `expiresAt`; `failed` and
 * `expired` have none, and a new one can be asked for.
 */
export const DataExportSchema = z
  .object({
    id: entityId("dataExport"),
    status: z.enum(["pending", "ready", "failed", "expired"]),
    /** Bytes, once ready. */
    filesize: z.number().int().nullable(),
    requestedAt: timestamp(),
    completedAt: timestamp().nullable(),
    expiresAt: timestamp().nullable(),
  })
  .meta({ id: "DataExport" });

export type DataExport = z.infer<typeof DataExportSchema>;

export type Block = z.infer<typeof BlockSchema>;
export type UserMessaging = z.infer<typeof UserMessagingSchema>;

/**
 * `PATCH /me` — §2.2 #13 MERGED WITH §2.1 #10.
 *
 * §2.14 deleted `PUT /u/:username/preferences/avatar/pick.json` in favour of
 * `PATCH /me {avatarUploadId}`, so the avatar and the profile are ONE partial
 * update rather than two round trips that can half-fail. The old path
 * addressed a person by handle; there is no handle any more (O-22).
 *
 * §1.7 semantics, exactly: a key that is ABSENT is untouched, a key set to
 * `null` CLEARS the field. The legacy `"" -> null` coercion is dropped —
 * `strictObject` plus an explicit `null` is the v1 way to clear, and an empty
 * string that silently meant `null` is how a bio gets erased by a form that
 * submitted an untouched input.
 *
 * SERVER-OWNED KEYS ARE REFUSED, NOT IGNORED. `email`, `verifiedAt`,
 * `mitIdVerifiedAt`, `createdAt` are not in this object, and it
 * is `strictObject`, so naming one is a 400 with the offending path in
 * `error.fields` (§1.4 / §1.7).
 */
/**
 * The `user_profiles_base_location_format` CHECK, in the schema.
 *
 * Duplicated from the constraint on purpose: a value that violates it must be
 * a 422 naming the field, not a 500 from a raised CHECK, and the database
 * still has the last word.
 */
export const BASE_LOCATION_PATTERN = /^(land|region|kommune|postnummer):[a-z0-9]+$/;

export const UpdateMeBodySchema = z
  .strictObject({
    /**
     * The name, in its two stored halves (OSO-430). §1.7 per half: absent is
     * untouched, `null` CLEARS. Both cleared, the generated `users.name`
     * collapses to NULL and the wire carries the server-built `Bruger {id}`
     * label (O-21) — there is no handle to fall back to any more. There is no
     * `name` key: the label is generated and nothing may write it.
     */
    firstName: z.string().trim().min(1).max(255).nullable().optional(),
    lastName: z.string().trim().min(1).max(255).nullable().optional(),
    bioText: z.string().max(3000).nullable().optional(),
    /** An upload the caller owns, uploaded under the `avatar` scope. */
    avatarUploadId: entityId("upload").nullable().optional(),
    /** An upload the caller owns, uploaded under the `cover` scope. */
    coverUploadId: entityId("upload").nullable().optional(),
    baseLocation: z
      .string()
      .regex(BASE_LOCATION_PATTERN, { error: () => t(userMessages).invalidLocation })
      .nullable()
      .optional(),
    /**
     * The profile's links (OSO-1290), written whole: present replaces the
     * list, `[]` clears it. A bare host gets `https://`; any other scheme is
     * refused (src/lib/http-url.ts). At most 500 characters as stored. A
     * blank title is no title.
     */
    links: z
      .array(
        z
          .strictObject({
            // The cap is on the address AS STORED: `URL` percent-encodes
            // æøå and spaces and punycodes a non-ASCII host, so a short
            // address typed can be a long one stored. Checked on the typed
            // form only, such a link saved once would make every later save
            // of the list a 422. The typed form's own cap only bounds the
            // parse.
            url: z
              .string()
              .trim()
              .max(2000)
              .refine((url) => httpUrl(url) !== null, { error: () => t(userMessages).invalidLink })
              .transform((url) => httpUrl(url)!)
              .pipe(
                z.string().max(PROFILE_LINK_URL_MAX, {
                  error: () => t(userMessages).linkTooLong(PROFILE_LINK_URL_MAX),
                }),
              ),
            label: z
              .string()
              .trim()
              .max(60)
              .nullable()
              .optional()
              .transform((label) => label || null),
          })
          .meta({ id: "ProfileLinkBody" }),
      )
      .max(MAX_PROFILE_LINKS, { error: () => t(userMessages).tooManyLinks(MAX_PROFILE_LINKS) })
      .optional(),
    /**
     * "Hvem kan skrive til dig" as two levels, for installed apps (OSO-1341):
     * `false` sets Alle; `true` sets `contacts_and_groups` from Alle and
     * leaves either restricted level as it is. `whoCanMessage` wins when both
     * are sent.
     */
    dmSharedGroupsOnly: z.boolean().optional(),
    /** "Hvem kan skrive til dig", three levels (Kontakter R13; `Me.whoCanMessage`). */
    whoCanMessage: WhoCanMessageSchema.optional(),
    /** The UI language. `null` clears the choice (back to Danish). */
    locale: LocaleSchema.nullable().optional(),
    /** The colour theme. `null` clears the choice (back to `system`). */
    theme: ThemeSchema.nullable().optional(),
    /** The rest of Udseende (`Me`). `null` clears a choice (Normal, off). */
    textSize: TextSizeSchema.nullable().optional(),
    boldText: z.boolean().nullable().optional(),
    highContrast: z.boolean().nullable().optional(),
  })
  .meta({ id: "UpdateMeBody" });
