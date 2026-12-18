import { z } from "zod";
import { BodyBlockSchema } from "./body-blocks.ts";
import { JoinRequirementSchema } from "./verification-refs.ts";
import { entityId, timestamp } from "./common.ts";
import { PointSchema } from "./places.ts";
import { CreateGroupRuleBodySchema, MAX_GROUP_RULES } from "./group-rules.ts";
import { t } from "../lib/i18n.ts";
import { MAX_SIDEBAR_CARD_GROUPS, SIDEBAR_CARD_KINDS } from "../lib/group-sidebar-card.ts";
import groupMessages from "../messages/groups.ts";

/**
 * Groups, on the wire — spec §2.3.
 *
 * `GET /groups/{ref}` is the *existence* rule (§1.9): a private group's shell
 * is 200 for a stranger — that is how they discover it and apply — and a
 * secret group is 404 throughout. Everything BENEATH `/groups/{ref}/` is the
 * *content* rule, which is why a private group answers 200 here and 404 on its
 * posts. That asymmetry is not an accident of two handlers; it is one
 * declaration per route (`groupExists` / `groupVisible`) and it is visible in
 * `openapi.json` as `x-theta-visibility`.
 */

/**
 * A group as it is EMBEDDED in something else — a post's group, a parent
 * group, the broadcast a post came from.
 *
 * D9: a resource embeds what it cannot be understood without, as a FROZEN
 * summary. Frozen means this shape never grows a field because one screen
 * wanted it: a screen that needs more asks `GET /groups/{ref}`. Three fields,
 * everywhere, so the client has one `GroupSummary` type rather than five
 * structurally-identical ones.
 */
export const GroupSummarySchema = z
  .object({
    id: entityId("group"),
    /**
     * The group's id as a string, always (OSO-883). It was a stored,
     * name-derived address; the address is the id now (`/grupper/{id}`), and
     * this stays because every client routes and calls `/groups/{ref}` with
     * it. Prefer `id` in new code.
     */
    slug: z.string(),
    name: z.string(),
  })
  .meta({ id: "GroupSummary" });

export type GroupSummary = z.infer<typeof GroupSummarySchema>;

/**
 * WHO A SUB-GROUP IS FOR — OSO-1452 (spec D1).
 *
 *  - `members_only`: "Kun medlemmer af <overgruppe>". Only the DIRECT parent's
 *    effective members may find it, read it or join it; Offentlig, Privat and
 *    Skjult then mean what they always mean, with "everyone" read as "the
 *    parent's members" (D4).
 *  - `open`: "Alle". Its own community that happens to sit under the parent.
 *
 * A top-level group has no audience: `Group.audience` is `null` there.
 */
export const GROUP_AUDIENCES = ["open", "members_only"] as const;
export type GroupAudience = (typeof GROUP_AUDIENCES)[number];
export const GroupAudienceSchema = z.enum(GROUP_AUDIENCES).meta({ id: "GroupAudience" });

/**
 * ONE ANCESTOR OF A GROUP, as the path chip draws it (D12): the frozen
 * `GroupSummary` fields plus that ancestor's OWN depth (1 for a top-level
 * group), so a client can tell which entry is the direct parent:
 * `ancestors.find(a => a.depth === group.depth - 1)`. Its own schema rather
 * than a grown `GroupSummary`, which stays frozen.
 */
export const GroupAncestorSchema = z
  .object({
    ...GroupSummarySchema.shape,
    depth: z.number().int().positive(),
  })
  .meta({ id: "GroupAncestor" });

export type GroupAncestor = z.infer<typeof GroupAncestorSchema>;

export const PRIVACY_LEVELS = [
  "public_group",
  "private_group",
  "secret_group",
] as const;

/**
 * The viewer's own relationship to the group, or `null` for a stranger and for
 * anonymous.
 *
 * `role` is the EFFECTIVE role — elevated to `admin` for the admin of a parent
 * group, who holds no membership row here at all and whose entry is therefore
 * wholly virtual (`currentUserMembership` in src/modules/groups/access.ts).
 * That is the same rule `effective_memberships` gives the RLS policies, so the
 * badge the UI draws and the rows the database returns cannot disagree
 * (quirk G4/QR5).
 */
export const ViewerMembershipSchema = z
  .object({
    status: z.enum(["active", "pending", "invited", "banned", "expelled"]),
    role: z.enum(["member", "moderator", "admin"]),
    /**
     * OSO-1508: `true` on the entry an admin of a group above gets with no
     * membership row here (`status: "active"`, `role: "admin"`). They
     * administer the group but are not in it, so `can.join` may be true and
     * the client offers it; joining makes a plain member row, straight in.
     * Absent on a real membership.
     */
    isInherited: z.literal(true).optional(),
    isFavourite: z.boolean(),
    /**
     * The member took this group out of their home feed (the bell's "Vis i
     * mit feed"; `PATCH /groups/{ref}/membership`). The group's own page and
     * its notifications are unchanged. Optional only for the clients'
     * fixtures; this server always sends it.
     */
    hiddenFromFeed: z.boolean().optional(),
    /**
     * DRAW THE GROUP'S WELCOME GREETING FOR THIS MEMBER — OSO-347.
     *
     * A whole predicate, shipped as one boolean, for the same reason
     * `can.readContent` is: the rule is "the group has a greeting, you joined
     * after it started existing, and you have not closed it yet", and a client
     * cannot evaluate the middle clause at all — `joinedAt` and the group's
     * `createdAt` cutoff are not on the wire and are not going to be, because
     * the only question anybody has about them is this one.
     *
     * It goes FALSE by `PATCH /groups/{ref}/membership {welcomeDismissed:
     * true}` and never comes back.
     */
    showWelcome: z.boolean(),
    /**
     * OSO-1105: the viewer is suspended here until then — still a member
     * (`status: "active"`), who reads but may not post, comment or react
     * (`can.*` says so). `null` when not suspended.
     */
    suspendedUntil: timestamp().nullable(),
    /** Why — the moderator's note, shown to the member themselves only. */
    suspensionReason: z.string().nullable(),
  })
  .meta({ id: "ViewerMembership" });

/**
 * D11 — capabilities, computed by calling the SAME predicates the routes
 * enforce (`src/modules/groups/access.ts`), never re-derived in a serializer.
 *
 * This is what deletes the frontend's `isMember`/`isPending`/`isPrivate`
 * arithmetic: `can.createPost` is one boolean and it is the boolean
 * `POST /groups/{ref}/posts` itself checks. `test/api-v1-group-slice.test.ts`
 * asserts the correspondence in both directions per principal — false implies
 * the operation is refused, true implies it succeeds — which is what turns
 * "the server allows it, the UI just never offered it" (C21) from a latent
 * hole into a failing test.
 */
export const GroupCapabilitiesSchema = z
  .object({
    /**
     * See this group's CONTENT — its posts, its media, its members. The shell
     * is readable under the weaker *existence* rule, so a viewer can hold this
     * group and NOT be able to read a single post in it. Shipping the answer
     * means the client renders the "private group" panel from one boolean
     * instead of recomputing `privacy_level === "private" && !member` — the
     * same rule, in a second language, in a place that cannot enforce it.
     */
    readContent: z.boolean(),
    /** Write a post here. An ACTIVE membership row; inheritance is not enough. */
    createPost: z.boolean(),
    /** Comment on a post here. Ruling 4: membership, in a public group too. */
    comment: z.boolean(),
    /** React to a post here. §2.6 gives reactions the `member` rule. */
    react: z.boolean(),
    /** Ask to join — or join outright, where the group does not gate it. */
    join: z.boolean(),
    /** End an ACTIVE membership. Not the last-admin rule — that is a 409. */
    leave: z.boolean(),
    /**
     * Take a PENDING application back. Same route as `leave` (`DELETE
     * /groups/{ref}/membership`), separate boolean: the client must not have
     * to infer "pending" to decide whether the way out exists (OSO-478).
     */
    withdraw: z.boolean(),
    /** Review flags, hide posts, work the queue. */
    /**
     * PUT A FILE IN THE DOCUMENT TAB — OSO-717, and it needs its own boolean
     * because it is the one capability here that a GROUP SETTING can change.
     * `createPost` used to stand in for it, and that was only ever right while
     * every active member could upload.
     */
    uploadDocument: z.boolean(),
    /**
     * INVITE SOMEBODY, OR MAKE OR COPY THE OPEN LINK (drizzle/0177). Every
     * member of a public group; in a private or hidden one, whoever
     * `whoCanInvite` names. The group page's Inviter button follows this.
     */
    invite: z.boolean(),
    moderate: z.boolean(),
    /** Settings, membership roles, invitations. */
    administer: z.boolean(),
    /**
     * Make a sub-group under this one (OSO-1375): `administer` and the group
     * sits above the deepest level (`depth < maxGroupDepth`). The Undergrupper
     * admin page and "Opret undergruppe" follow this.
     */
    createSubGroup: z.boolean(),
    /**
     * Detach this group or attach it under another (OSO-1361):
     * `administer`, or platform staff. Attaching also needs `administer` on
     * the new parent, which `GET /groups/{ref}/move-targets` lists.
     */
    move: z.boolean(),
  })
  .meta({ id: "GroupCapabilities" });

/**
 * The three moderator queues' depths. The whole block is `null` for anyone who
 * cannot open them — D14 says an absent optional is `null`, and "you may not
 * see these" is a different statement from "they are all zero".
 *
 * All three are on ONE rule, the MODERATOR rule, because that is the rule the
 * routes behind them apply (`?status=pending` gates on `canModerate`, and a
 * moderator approves — §2.4, ruling O-20a). `requests` used to be nullable
 * inside the block so it could be withheld from a moderator; it no longer is,
 * because a badge a viewer cannot see is a queue they only find by guessing.
 */
export const PendingCountsSchema = z
  .object({
    /** Applications awaiting approval. */
    requests: z.number().int().nonnegative(),
    /** Posts and comments with an open report: several reports of one count once, as the queue shows them. */
    flags: z.number().int().nonnegative(),
    spamReports: z.number().int().nonnegative(),
  })
  .meta({ id: "PendingCounts" });

/** One of a group's own cards under "Om" (OSO-594), rendered as `description` is. */
export const GroupSidebarCardSchema = z
  .object({
    /**
     * OSO-1510. `text` is the admin's markdown. `subgroups` (the group's own
     * sub-groups) and `groups` (groups an admin picked) are lists the server
     * renders on read into `bodyHtml`/`bodyBlocks` as links, for THIS viewer:
     * a group they may not see is left out, and a list card with nothing left
     * is not on the wire at all. A client that only knows `text` draws them
     * as it draws any card.
     */
    kind: z.enum(SIDEBAR_CARD_KINDS),
    title: z.string(),
    /** Markdown, as `description` is. `""` on a list card: there is no text to edit. */
    body: z.string(),
    /** `body` rendered like `descriptionHtml`. */
    bodyHtml: z.string(),
    /** The same parse as data, like `descriptionBlocks`. */
    bodyBlocks: z.array(BodyBlockSchema),
    /** A list card's groups as this viewer sees them, in the card's order. */
    groups: z.array(GroupSummarySchema).optional(),
    /**
     * A `groups` card's picks as stored, for the group's administrators only:
     * the list is written whole, so an editor sends these back, the ones it
     * cannot name included.
     */
    groupIds: z.array(entityId("group")).optional(),
  })
  .meta({ id: "GroupSidebarCard" });

export const GroupSchema = z
  .object({
    id: entityId("group"),
    /**
     * The group's id as a string, always (OSO-883). It was a stored,
     * name-derived address; the address is the id now (`/grupper/{id}`), and
     * this stays because every client routes and calls `/groups/{ref}` with
     * it. Prefer `id` in new code.
     */
    slug: z.string(),
    name: z.string(),
    /** The markdown the group wrote. Never draw it as text: use the two below. */
    description: z.string().nullable(),
    /**
     * `description` rendered to sanitized HTML by the post pipeline (OSO-1226),
     * so a heading, a list or a link draws as one. Rendered on READ, not
     * stored: every description written before markdown renders at once, and
     * markdown-it keeps their single line breaks (`breaks: true`), so a plain
     * one reads as it did. `@[id]` is not resolved here (a group mentions
     * nobody) and stays literal. `null` exactly when `description` is empty.
     * Where a plain line is wanted (a card, a meta description) take the text
     * of this, never the markdown.
     */
    descriptionHtml: z.string().nullable(),
    /** The same parse as `descriptionHtml`, as data, for the app (the `bodyBlocks` shape). */
    descriptionBlocks: z.array(BodyBlockSchema).nullable(),
    /**
     * OSO-594: the admin's own cards under "Om" ("Nyttige links", "FAQ"), in
     * their order; `[]` for none. Seen by whoever sees `description`. On
     * every group, list and search rows too.
     */
    sidebarCards: z.array(GroupSidebarCardSchema),
    privacyLevel: z.enum(PRIVACY_LEVELS),
    /**
     * The greeting a new member is shown (OSO-347): the group's
     * `description`, trimmed, and `null` when the group has not written one.
     * There is no second source — OSO-561 removed the `welcomeText` override a
     * group could write in Gruppeindstillinger, on the grounds that a group
     * already says what it is once and should not have to say it twice.
     *
     * WHETHER TO DRAW IT is `viewerMembership.showWelcome`, never this field
     * being non-null: an admin reading the group's own page holds the greeting
     * long after their own is dismissed.
     *
     * ITS OWN FIELD RATHER THAN A TRIM OF `description` IN THE CLIENT, because
     * the same expression is half of `showWelcome`'s predicate, evaluated in
     * SQL. A client that re-derived it would be the one thing that can make
     * the card and the decision to draw the card disagree — and it would have
     * to do it against a `description` that is `null` for a viewer who cannot
     * read the group, which is a second rule to get wrong.
     *
     * A MEMBERS' surface, unlike `description` above: `null` for a viewer who
     * cannot read the group's content.
     */
    welcomeGreeting: z.string().nullable(),
    requiresApproval: z.boolean(),
    /** The questions an applicant answers. Empty array, never null. */
    applicationQuestions: z.array(z.string()),

    /**
     * ONE member count, and it counts PEOPLE WHO ARE IN THE GROUP: rows in
     * `memberships` with `status = 'active'`, and nothing else.
     *
     * It used to be `max(live, groups.fb_member_count)` — the imported
     * figure won wherever it existed, because an imported group's
     * live membership was just the admins who came across. On the migrated
     * corpus that meant "208 medlemmer" over a roster of 13 (OSO-401). The
     * product owner's ruling is the honest number, and it is now the only
     * number: the label, `?sort=largest`, the group stats header, the
     * per-sub-group breakdown and the monthly snapshot all count those same
     * rows by the same rule.
     *
     * ONE EXCEPTION, KNOWN-OPEN AND NOT THIS FIELD'S: a PARENT group's stats
     * header counts a different SET, because `app_group_stat_scope` replaces a
     * parent with its children (so the parent's own members are excluded and
     * anyone in two sub-groups is counted twice). That is the stats surface's
     * declared `meta.scope: "administrative"` reach, not a second member-count
     * rule, and what a parent group's statistics should mean is its own
     * question. `memberCount` here is always the group's own rows.
     *
     * `groups.fb_member_count` still holds the imported figure — no reader is
     * left, and dropping the column would be an irreversible migration for a
     * fact somebody may yet want to show as "208 i den oprindelige gruppe".
     */
    memberCount: z.number().int().nonnegative(),
    /**
     * DEPRECATED (OSO-401): always `"live"`.
     *
     * It existed so a UI could say "ca." over a figure that came from the
     * group import. No figure comes from the import any more, so the field
     * is a constant. It stays on the wire because removing a response field is
     * a break under §3.5 gate 3, and §1.13 says a field leaves through
     * deprecation rather than through a deploy. Nothing in `next-app/` reads
     * it.
     */
    memberCountBasis: z.enum(["live", "imported"]),

    coverImageUrl: z.string().nullable(),
    /**
     * The same cover, small: `s96` for a 32 px picture in a list row, and
     * `s240` for a 2x screen. A list of groups loaded the full cover for each
     * row before, to draw it 32 px wide. Covers are 3:1 and a variant is
     * measured on its long side, so 96 is a 32 px-tall picture.
     */
    coverThumbUrl: z.string().nullable(),
    coverThumbUrl2x: z.string().nullable(),
    /**
     * The cover's SQUARE (OSO-1429): 96 px, and 192 px for a 2x screen. The
     * slice the uploader dragged into place in the cover editor, or the
     * middle of the picture when nobody did. For every small square picture
     * of the group: the sidebar, Mine grupper, a list row. New fields rather
     * than a new meaning for `coverThumbUrl`, which an installed app still
     * draws 3:1.
     */
    coverSquareUrl: z.string().nullable(),
    coverSquareUrl2x: z.string().nullable(),
    baseLocation: z.string().nullable(),
    /** The group's precise pin, public to everyone who can see the group. */
    point: PointSchema.nullable(),

    /**
     * The direct parent, when it is LISTED to the viewer; `null` for a
     * top-level group and for a parent the viewer may not list.
     *
     * Deprecated: read `ancestors`; kept for installed apps. It never meant
     * "is a sub-group" (a Skjult parent the viewer is not in makes it `null`
     * on a sub-group): that is `depth > 1`.
     */
    parentGroup: GroupSummarySchema.nullable(),
    /**
     * OSO-1452 (D12): the group's ancestors that are LISTED to the viewer,
     * ROOT FIRST and the nearest last. An ancestor the viewer may not list is
     * left out, so this may be shorter than `depth - 1`. Empty for a
     * top-level group. The path chip is `ancestors.map(a => a.name)` joined
     * with " › ".
     */
    ancestors: z.array(GroupAncestorSchema),
    /**
     * How deep the group sits: 1 for a top-level group, at most
     * `maxGroupDepth` (`GET /meta`). It says THAT a group has a parent, never
     * which. `depth > 1` is "is a sub-group".
     */
    depth: z.number().int().positive(),
    /** Who the sub-group is for (D1). `null` exactly when `depth === 1`. */
    audience: GroupAudienceSchema.nullable(),
    subGroupCount: z.number().int().nonnegative(),

    moderationMode: z.enum(["flag_mode", "approval_mode"]),
    allowAnonymousPosts: z.boolean(),
    /**
     * OSO-931. Authors may make a single post public in this private or Skjult
     * group. Off: every such post is members-only again until it is back on.
     */
    allowPublicPosts: z.boolean(),
    /**
     * "Nye opslag" on the Gruppechat admin page (OSO-1610, OSO-1634): each new
     * post gets a card in the group's chat. Off by default; off stops new
     * cards and leaves the old ones. Means nothing until the group has a chat.
     * A member can still share one post by hand (`POST /posts/{id}/share-in-chat`).
     */
    sharePostsInChat: z.boolean(),
    /** The same for new events (OSO-1634). */
    shareEventsInChat: z.boolean(),
    customEmojisEnabled: z.boolean(),
    customEmojisWhoCanAdd: z.enum(["members", "admins_only"]),
    /**
     * WHO MAY PUT A FILE IN THE DOCUMENT TAB — OSO-717. `moderators_only` is
     * the default and covers moderators AND admins, the pair `can.moderate`
     * means everywhere else. It is here for the SETTINGS screen, which has to
     * show the switch's position; a client deciding whether to draw the upload
     * button reads `can.uploadDocument` instead, which is the predicate the
     * route actually applies (D11).
     */
    documentsWhoCanUpload: z.enum(["members", "moderators_only"]),
    /**
     * WHO MAY INVITE to a private or hidden group (drizzle/0177); a public
     * group lets every member, whatever this says. For the settings screen:
     * whether to draw the Inviter button is `can.invite`.
     */
    whoCanInvite: z.enum(["members", "moderators", "admins"]),
    documentCount: z.number().int().nonnegative(),
    customEmojiCount: z.number().int().nonnegative(),

    isFavourite: z.boolean(),
    /**
     * THE VIEWER FOLLOWS THIS PUBLIC GROUP (OSO-1524): its posts come into
     * their home feed, and nothing else. Never anybody else's follow, and no
     * count: nobody can see who follows a group. Optional only for the
     * clients' fixtures; this server always sends it.
     */
    isFollowing: z.boolean().optional(),
    /**
     * Top-level posts BY SOMEBODY ELSE since the viewer last opened it. The
     * viewer's own posts never count (OSO-429). 0 for somebody who neither is
     * a member nor follows it (OSO-1524: a follower's own count, which no
     * total or badge adds up).
     */
    unreadCount: z.number().int().nonnegative(),
    /**
     * Tabs the group's admins have switched off, for EVERY viewer (OSO-837):
     * a hidden tab is hidden for everyone. Empty array when none are. It was
     * `null` for non-moderators until then; it is never `null` now, but stays
     * nullable on the wire so installed app builds that type it so keep
     * compiling against the contract.
     */
    hiddenTabs: z.array(z.string()).nullable(),

    viewerMembership: ViewerMembershipSchema.nullable(),
    can: GroupCapabilitiesSchema,
    pendingCounts: PendingCountsSchema.nullable(),

    /**
     * Contracts §6: the external verification joining this group requires,
     * and whether the viewer has it — `null` when the group requires none
     * (always, with `THETA_INTEROP` off). OPTIONAL on the wire, not only
     * nullable, so the app builds and fixtures that predate it still match.
     */
    joinRequirement: JoinRequirementSchema.nullable().optional(),

    /**
     * "DREVET AF" (drizzle/0216): the verified organisations that are an
     * active admin of the group, by name. Empty for most groups. OPTIONAL on
     * the wire, as `joinRequirement`, so fixtures that predate it still match.
     */
    runBy: z.array(z.object({ id: entityId("user"), name: z.string() })).optional(),

    /**
     * THETA'S STAFF ON THIS GROUP (drizzle/0220): `null` for everybody who is
     * not staff right now (admin or moderator with a recent two-step).
     * `peekingUntil` is when the viewer's read-only peek ends, `null` when
     * they hold none; `canPeek` is whether "Åbn gruppen som Theta-moderator"
     * applies (they cannot already read it as a member); `canDelete` is
     * whether "Slet gruppen" may be offered (`DELETE /admin/groups/{ref}`;
     * a group with sub-groups is still `422`). OPTIONAL on the wire, so
     * fixtures and app builds that predate it still match.
     */
    staff: z
      .object({
        canPeek: z.boolean(),
        peekingUntil: timestamp().nullable(),
        canDelete: z.boolean(),
      })
      .meta({ id: "GroupStaffAccess" })
      .nullable()
      .optional(),

    createdAt: timestamp(),
  })
  .meta({ id: "Group" });

export type Group = z.infer<typeof GroupSchema>;

/**
 * `GET /groups?sort=` — FOUR legacy listings collapsed into one (§2.14).
 *
 *  - `recent_activity` (the wire default when `?sort=` is absent) is
 *    `GET /theta/groups`' ordering: public groups first, then the most
 *    recently posted-in. The /grupper clients send `recommended`; this stays
 *    the default for callers that say nothing.
 *  - `recommended` is "Anbefalet" (OSO-1430), the /grupper default: the
 *    viewer's own groups last, then (with `?q=`) the match tier, then a score
 *    — a stored global half (size, active people, joins, dormancy; hourly)
 *    times a subgroup penalty, plus nearness to the profile area and people
 *    you know in public groups. The weights and the formula are published in
 *    `GET /meta` as `policy.groupRank` (src/modules/groups/rank.ts).
 *  - `largest` orders by `memberCount` — the live active-membership count, the
 *    same number every label shows. Quirk G1 was that the legacy sort used the
 *    live count while every label used `GREATEST(live, imported)`; OSO-401
 *    removed the imported figure from both sides rather than reconciling them.
 *  - `newest` is the group's own `createdAt`.
 *  - `favourite` is a DEPRECATED ALIAS of `recommended` since OSO-1430, kept
 *    in the enum because installed 1.0.x apps send it by default and old links
 *    carry it. It was favourites first, then the latest post ("Mest aktive",
 *    which the clients no longer offer); a cursor minted under that order is
 *    a `400 cursorMismatch`, not a page of the new one.
 *  - `personal` is the viewer's own order, the side menu's: the order they
 *    saved with `PUT /me/group-order`, then groups they have not placed —
 *    favourites first, then by when they joined. Nothing the viewer did not
 *    do moves a group. Meant for `?member=me`.
 *
 * UNLIKE THE LEGACY PARAMETER, AN UNKNOWN VALUE IS A 400. The legacy route
 * `.catch()`es it into the default (contract bug C1) because the frontend sent
 * a value the enum did not have; here `recent_activity` IS in the enum, so the
 * reason for the catch is gone and §1.4's rule applies — a mistyped filter must
 * not silently mean something else.
 */
export const GROUP_SORTS = [
  "recent_activity",
  "largest",
  "newest",
  "favourite",
  "personal",
  "recommended",
] as const;

/**
 * The tabs a group's admins may hide, as a CLOSED list on the wire.
 *
 * The legacy write DROPPED an unknown tab silently (divergence SG4) rather
 * than refusing the save, on the argument that a tab this build does not know
 * about is a tab it cannot hide and 422-ing the whole settings form over it
 * loses the admin's other changes. That argument does not survive a typed
 * contract: with the list published in `openapi.json` a client cannot send an
 * unknown tab by accident, and silently discarding a field a caller set is the
 * failure §1.4 is written against. So the enum refuses it, by name.
 */
export const HIDEABLE_TABS = [
  "begivenheder",
  "medlemmer",
  "medier",
  "dokumenter",
  "undergrupper",
] as const;

const MODERATION_MODES = ["flag_mode", "approval_mode"] as const;
const EMOJI_POLICIES = ["members", "admins_only"] as const;
const DOCUMENT_UPLOAD_POLICIES = ["members", "moderators_only"] as const;
const INVITE_POLICIES = ["members", "moderators", "admins"] as const;

/**
 * A Danish typed location token, matching the `groups_base_location_format`
 * CHECK constraint. Validated here so a bad value is a 422 naming the field
 * rather than a constraint violation surfacing as a 500.
 */
const BASE_LOCATION_RE = /^(land|region|kommune|postnummer):[a-z0-9]+$/;

const baseLocationField = z
  .string()
  .refine((v) => BASE_LOCATION_RE.test(v), {
    error: () => t(groupMessages).locationFormat,
  })
  .meta({ description: "fx `kommune:0101`" });

/**
 * The same token, as a QUERY parameter (`?location=` on `GET /groups`).
 *
 * Exported rather than re-spelled so the drill-down cannot accept a shape the
 * column refuses: a filter whose vocabulary drifts from the field it filters
 * silently returns nothing, which looks like "no groups here" rather than like
 * a bad request.
 */
export const locationTokenField = baseLocationField;

/**
 * ONE ROW OF THE LOCATION FACET — `GET /group-locations`, the v1 answer to
 * `GET /theta/groups/locations` (§2.14 retires that route as "filters on
 * `/groups`", and `?hasLocation=` is a boolean, not this).
 *
 * The collection PARTITIONS the groups the viewer may know exist by the place
 * they declared, so the parts sum to the whole and `location: null` is the
 * part that declared none — the caption `GroupExploreMap` renders and the only
 * one of the legacy `meta` counts that had a reader. It is always on page one:
 * the keyset's leading flag is `location IS NOT NULL`, ascending.
 *
 * THERE IS NO `can` BLOCK, and that is not an omission. §1.9's rule is that a
 * representation carries the capabilities of the OPERATIONS on it, from the
 * same predicate the route enforces; a facet has no operations. The one thing
 * a client does with a row — `GET /groups?location=<token>` — is `PUBLIC` and
 * answers 200 with whatever that caller may see, so a `can.listGroups` would
 * be the constant `true` for every principal. `EmojiUse` and `Reactor` are the
 * same shape for the same reason.
 *
 * NO COORDINATES AND NO LABEL. The token resolves against the vendored DAWA
 * dataset the client already ships (`next-app/lib/locations.ts`, 1,194 places,
 * explicitly NOT deleted by §5.1) — the backend has no location table, and
 * inventing one so the server could echo "Aalborg Kommune" would be a second
 * copy of a dataset that is already correct in the one place that draws maps.
 */
/**
 * A group as the map draws it: enough to place its point and say its name.
 * The pictures are the cover's centre at the point's size — `s120` for a
 * 40 px circle, `s240` for a 2x screen. Covers are 3:1 and a variant is
 * measured on its long side, so `thumb` (128) would be 43 px tall: blurred.
 */
export const GroupMapPointSchema = z
  .object({
    ...GroupSummarySchema.shape,
    imageUrl: z.string().nullable(),
    imageUrl2x: z.string().nullable(),
    /**
     * The point's card draws the cover 240 px wide: `imageUrl2x` is its 1x,
     * this (`s512`) its 2x. Loaded only when the card is opened.
     */
    cardImageUrl2x: z.string().nullable(),
  })
  .meta({ id: "GroupMapPoint" });

/** A pinned group as the map draws it: the single-group marker plus where it is. */
export const GroupPointSchema = z
  .object({ ...GroupMapPointSchema.shape, point: PointSchema })
  .meta({ id: "GroupPoint" });

export const GroupLocationSchema = z
  .object({
    /**
     * The DAWA token — `kommune:0101`, `region:1081`, `postnummer:9000`,
     * `land:dk`. `null` is the "no location declared" part of the partition.
     */
    location: z.string().nullable(),
    /**
     * How many groups are LISTED to the viewer at this place.
     *
     * It is the same `groupListed` predicate `GET /groups` runs, so this is
     * exactly the number of rows `GET /groups?location=<token>` returns to the
     * same caller. No `meta.scope: "administrative"`: nothing here counts
     * content the viewer may not read, and saying otherwise would be a false
     * statement about the number.
     */
    groupCount: z.number().int().nonnegative(),
    /**
     * THE GROUP, when the place has exactly one — a place with one group is
     * drawn as that group's point, with its picture in the circle. `null` for
     * any other count: groups at one place share one coordinate, so two or
     * more are a numbered place, opened as a list via `?location=`.
     */
    group: GroupMapPointSchema.nullable(),
    /**
     * THERE IS NO `memberCount` HERE, AND THAT IS THE FIX, NOT AN OMISSION.
     * It shipped as `SUM(GREATEST(app_group_member_count(id),
     * fb_member_count))` and cost 500 ms of an 800 ms PUBLIC, unauthenticated
     * request against the real corpus — 47,514 SECURITY DEFINER calls per
     * request, measured with EXPLAIN ANALYZE.
     *
     * Nothing read it. `GroupExploreMapInner` draws the map from the legacy
     * `/theta/groups/locations` shape, and a marker's hover card takes
     * `memberCount` from the DRILL-DOWN (`GET /groups?location=<token>`),
     * where it is the same live active-membership count every other label
     * shows — so a marker sized from the drill-down cannot disagree with the
     * labels on the groups behind it.
     *
     * §2.14's "no reader outside tests" rule retired three legacy `meta`
     * counts for exactly this reason. It applies to a count this port
     * invented as much as to one it inherited: the answer to an expensive
     * field nobody reads is to delete it, not to make it faster.
     */
  })
  .meta({ id: "GroupLocation" });

export type GroupLocation = z.infer<typeof GroupLocationSchema>;

/** `GET /group-count`: how many groups the search finds, and how many of them have no place. */
export const GroupCountSchema = z
  .object({
    total: z.number().int().nonnegative(),
    /** Of `total`, the groups with no place — the `null` row of `/group-locations`. */
    withoutLocation: z.number().int().nonnegative(),
  })
  .meta({ id: "GroupCount" });

/** `GET /groups/near`: the "Nærmest" sort's two sections (OSO-1342). */
export const NearbyGroupsSchema = z
  .object({
    /** Where distances are measured from; `null` when there is none, and both lists are then empty. */
    origin: z.object({ point: PointSchema, approximate: z.boolean() }).nullable(),
    /** "Nær dig": pinned groups, nearest first. */
    near: z.array(z.object({ group: GroupSchema, distanceM: z.number().nonnegative() })),
    /** "I dit område": area-only groups whose area contains the origin, smallest area first. */
    inYourArea: z.array(GroupSchema),
  })
  .meta({ id: "NearbyGroups" });

/** How many sub-groups `POST /groups` makes alongside the group (OSO-1034). */
export const MAX_CREATED_SUB_GROUPS = 10;

/**
 * The description is markdown rendered on EVERY read of a group (OSO-1226),
 * the directory list included, so its length is bounded where it is written:
 * four megabytes took 2.7 s of the event loop per read.
 */
export const MAX_GROUP_DESCRIPTION = 10_000;
const descriptionField = z
  .string()
  .max(MAX_GROUP_DESCRIPTION, { error: () => t(groupMessages).descriptionTooLong(MAX_GROUP_DESCRIPTION) })
  .nullable()
  .optional();

/** A product cap, as the rules' is: cards a reader scans under "Om". The web and app grey "Tilføj" out at it. */
export const MAX_GROUP_SIDEBAR_CARDS = 10;

/**
 * Written whole: present replaces the list, `[]` clears it. The rendering is the server's.
 * OSO-1510: `kind` absent is `text` (what every older client sends); a `text`
 * card needs its `body`, a `groups` card its `groupIds`, a `subgroups` card
 * neither.
 */
const sidebarCardsField = z
  .array(
    z
      .strictObject({
        kind: z.enum(SIDEBAR_CARD_KINDS).optional(),
        title: z.string().trim().min(1, { error: () => t(groupMessages).sidebarCardTitleRequired }).max(80),
        /** Markdown, as `description` is, and bounded the same. A `text` card's only. */
        body: z
          .string()
          .trim()
          .max(MAX_GROUP_DESCRIPTION, { error: () => t(groupMessages).descriptionTooLong(MAX_GROUP_DESCRIPTION) })
          .optional(),
        /** A `groups` card's picks, in order. */
        groupIds: z.array(entityId("group")).max(MAX_SIDEBAR_CARD_GROUPS).optional(),
      })
      .superRefine((card, ctx) => {
        const kind = card.kind ?? "text";
        if (kind === "text" && !card.body) {
          ctx.addIssue({ code: "custom", path: ["body"], message: t(groupMessages).sidebarCardBodyRequired });
        }
        if (kind === "groups" && !card.groupIds?.length) {
          ctx.addIssue({ code: "custom", path: ["groupIds"], message: t(groupMessages).sidebarCardGroupsRequired });
        }
      })
      .meta({ id: "GroupSidebarCardBody" }),
  )
  .max(MAX_GROUP_SIDEBAR_CARDS);

/** At most five, and each one non-empty — the plugin's `.first(5)` rule. */
const applicationQuestionsField = z.array(z.string().trim().min(1)).max(5);

export const CreateGroupBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(255),
    description: descriptionField,
    privacyLevel: z.enum(PRIVACY_LEVELS).optional(),
    /** Forced TRUE for any non-public group — see the route. */
    requiresApproval: z.boolean().optional(),
    coverImageUploadId: entityId("upload").nullable().optional(),
    applicationQuestions: applicationQuestionsField.optional(),
    /**
     * D2: named after what it is, not after the Discourse table it used to
     * live in (`parent_category_id`). Only an (effective) ADMIN of the parent
     * may hang a sub-group off it, and the tree is at most `maxGroupDepth`
     * levels deep (`GET /meta`): a parent at the deepest level is
     * `422 groupTooDeep`.
     */
    parentGroupId: entityId("group").nullable().optional(),
    /**
     * Who the sub-group is for (OSO-1452, D1). With `parentGroupId`: absent
     * means `members_only` (D5). Without one it is refused, `422` on
     * `audience`: a top-level group has no audience.
     */
    audience: GroupAudienceSchema.optional(),
    moderationMode: z.enum(MODERATION_MODES).optional(),
    allowAnonymousPosts: z.boolean().optional(),
    /** OSO-1174, the create page's step 6; absent = on (it only means something in a Privat or Skjult group). */
    allowPublicPosts: z.boolean().optional(),
    hiddenTabs: z.array(z.enum(HIDEABLE_TABS)).optional(),
    baseLocation: baseLocationField.nullable().optional(),
    point: PointSchema.nullable().optional(),
    documentsWhoCanUpload: z.enum(DOCUMENT_UPLOAD_POLICIES).optional(),
    /** The Emojier tab, ticked or not on the create page's Faner (OSO-1174); absent = on. */
    customEmojisEnabled: z.boolean().optional(),
    /** Who adds the group's own emoji (OSO-1174, under Faner); absent = admins only. */
    customEmojisWhoCanAdd: z.enum(EMOJI_POLICIES).optional(),
    /**
     * OSO-1034: what the create page proposes, made in the SAME transaction as
     * the group — a group is never left without the Bestyrelsen or the chat its
     * creator ticked because the third of four calls failed. The chat is the one
     * `PUT /groups/{ref}/chat` turns on; the rules are `POST /groups/{ref}/rules`'s.
     */
    chat: z.boolean().optional(),
    rules: z.array(CreateGroupRuleBodySchema).max(MAX_GROUP_RULES).optional(),
    /**
     * Sub-groups made with the group, while the new group sits above the
     * deepest level (top-level, or under a top-level parent); deeper is
     * `422 groupTooDeep` on `subGroups`. Each takes the privacy it asks for
     * (D7: a sub-group may be more open than its parent) and is
     * `members_only` unless it says `open` (D5). The creator is its admin.
     */
    subGroups: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1).max(255),
          privacyLevel: z.enum(PRIVACY_LEVELS),
          audience: GroupAudienceSchema.optional(),
        }),
      )
      .max(MAX_CREATED_SUB_GROUPS)
      .optional(),
  })
  .meta({ id: "CreateGroupBody" });

/**
 * §1.7: absent = untouched, present = set, explicit `null` = clear.
 *
 * SERVER-OWNED FIELDS ARE DECLARED SO THEY CAN BE REFUSED BY NAME. A settings
 * form that echoes back the document it was given deserves
 * `400 readOnlyField` naming the field, not `strictObject`'s "unknown key"
 * (which says something was wrong without saying what) and certainly not a
 * silent drop.
 *
 * NO `parentGroupId` AND NO `slug`. Reparenting changes who administers every
 * post in the group and is not a settings toggle; renaming the slug would
 * strand every shared link, and §1.5's 301-on-a-stale-slug arm is unbuilt
 * precisely because nothing can create one yet.
 *
 * NO `activityPubEnabled` EITHER — ruling O-23 removed the fediverse feature.
 * It is no longer on the READ either (OSO-418): a representation that named it
 * advertised a capability this service does not have, and `activityPubAvailable`
 * was computed as "is the group public", so it was TRUE on every public group.
 * It stays in the list below anyway, so that a client still holding the old
 * document gets `400 readOnlyField` naming the field rather than
 * `strictObject`'s "unknown key". The COLUMN also still exists, which is why
 * `routes/v1/groups.ts` still forces it to false on a privacy change.
 */
export const READ_ONLY_GROUP_FIELDS = [
  "id",
  "slug",
  "memberCount",
  "memberCountBasis",
  "pendingCounts",
  "subGroupCount",
  "documentCount",
  "customEmojiCount",
  "unreadCount",
  "isFollowing",
  "createdAt",
  "can",
  "viewerMembership",
  // The group's `description`, trimmed; setting it would be setting that, by
  // a name that is not it.
  "welcomeGreeting",
  "parentGroup",
  "parentGroupId",
  // OSO-1452: where the group sits is server-owned; moving is
  // `POST /groups/{ref}/move`.
  "depth",
  "ancestors",
  "activityPubEnabled",
  /**
   * OSO-648 replaced the free-text blob with the `group_rules` table behind
   * `/groups/{ref}/rules`; drizzle/0050 moved every non-empty text into a
   * rule and dropped the column. Listed here on `activityPubEnabled`'s
   * precedent: a stale settings form still sending it gets `400
   * readOnlyField` naming the field, not strictObject's anonymous
   * "unknown key".
   */
  "rulesText",
] as const;

export const UpdateGroupBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(255).optional(),
    description: descriptionField,
    privacyLevel: z.enum(PRIVACY_LEVELS).optional(),
    requiresApproval: z.boolean().optional(),
    coverImageUploadId: entityId("upload").nullable().optional(),
    applicationQuestions: applicationQuestionsField.optional(),
    sidebarCards: sidebarCardsField.optional(),
    moderationMode: z.enum(MODERATION_MODES).optional(),
    allowAnonymousPosts: z.boolean().optional(),
    allowPublicPosts: z.boolean().optional(),
    sharePostsInChat: z.boolean().optional(),
    shareEventsInChat: z.boolean().optional(),
    customEmojisEnabled: z.boolean().optional(),
    customEmojisWhoCanAdd: z.enum(EMOJI_POLICIES).optional(),
    documentsWhoCanUpload: z.enum(DOCUMENT_UPLOAD_POLICIES).optional(),
    /** Who may invite (drizzle/0177). Stored for a public group too; read only once it is private or hidden. */
    whoCanInvite: z.enum(INVITE_POLICIES).optional(),
    hiddenTabs: z.array(z.enum(HIDEABLE_TABS)).optional(),
    baseLocation: baseLocationField.nullable().optional(),
    point: PointSchema.nullable().optional(),
    /**
     * Who the sub-group is for (OSO-1452, D1). On a top-level group:
     * `422 validationFailed` on `audience`. `open` -> `members_only` removes
     * everybody who is not a member of the parent and withdraws open email
     * invitations to them, so it needs `confirmRemovals: true` once `GET
     * /groups/{ref}/audience-preview` is not empty, `withdrawnInviteCount`
     * included (`409 audienceChangeRemovesMembers` otherwise). An admin who is
     * not a parent member cannot make the change at all (`403
     * parentMembershipRequired`): it would remove them.
     */
    audience: GroupAudienceSchema.optional(),
    /** "Yes, remove the people the preview listed and withdraw its invitations." Only read with `audience`. */
    confirmRemovals: z.boolean().optional(),

    /** Declared so they can be REFUSED by name (§1.7). Never applied. */
    id: z.unknown().optional(),
    slug: z.unknown().optional(),
    memberCount: z.unknown().optional(),
    memberCountBasis: z.unknown().optional(),
    pendingCounts: z.unknown().optional(),
    subGroupCount: z.unknown().optional(),
    documentCount: z.unknown().optional(),
    customEmojiCount: z.unknown().optional(),
    unreadCount: z.unknown().optional(),
    createdAt: z.unknown().optional(),
    can: z.unknown().optional(),
    viewerMembership: z.unknown().optional(),
    welcomeGreeting: z.unknown().optional(),
    parentGroup: z.unknown().optional(),
    parentGroupId: z.unknown().optional(),
    depth: z.unknown().optional(),
    ancestors: z.unknown().optional(),
    /** Off the representation since OSO-418; refused by name for old clients. */
    activityPubEnabled: z.unknown().optional(),
    /**
     * Removed with the whole free-text field (OSO-648) — declared, like
     * `activityPubEnabled` above, ONLY so the read-only check can refuse it
     * BY NAME: `strictObject` would answer an anonymous "unknown key" before
     * `READ_ONLY_GROUP_FIELDS` ever ran.
     */
    rulesText: z.unknown().optional(),
  })
  .meta({ id: "UpdateGroupBody" });

/**
 * Group statistics — an ADMINISTRATIVE aggregate (§1.9 carve-out 2).
 * These numbers count content the reader may not be able to open row by row
 * (a sub-group's posts, a departed member's activity), which §1.9 allows only
 * when the response SAYS SO: the route carries
 * `x-theta-aggregate-scope: administrative` in the document and the handler
 * emits `meta.scope: "administrative"` on the wire.
 *
 * `groupId`, not `category_id`: nothing in this contract is named after
 * Discourse (D2).
 */
export const GroupStatsSchema = z
  .object({
    groupId: entityId("group"),
    /** True when this group has sub-groups; the totals then span all of them. */
    isParent: z.boolean(),
    /** Groups covered by the totals: 1, or the parent plus its sub-groups. */
    groupCount: z.number().int().nonnegative(),
    currentMembers: z.number().int().nonnegative(),
    /** Members who posted or commented in the last 30 days. */
    activeMembers: z.number().int().nonnegative(),
    postCount: z.number().int().nonnegative(),
    commentCount: z.number().int().nonnegative(),
    /** Membership over time, one point per day, oldest first. */
    members: z.array(
      z.object({
        /** `YYYY-MM-DD`. A DATE, not a timestamp: these are buckets. */
        date: z.string(),
        members: z.number().int().nonnegative(),
      }),
    ),
    /** Posting over time, one point per month, oldest first. */
    activity: z.array(
      z.object({
        /** `YYYY-MM-DD`, the first of the month. */
        date: z.string(),
        posts: z.number().int().nonnegative(),
        comments: z.number().int().nonnegative(),
      }),
    ),
    /** Per-sub-group breakdown. Empty for a group that has none. */
    subGroups: z.array(
      z.object({
        group: GroupSummarySchema,
        members: z.number().int().nonnegative(),
        postCount: z.number().int().nonnegative(),
      }),
    ),
  })
  .meta({ id: "GroupStats" });

export type GroupStats = z.infer<typeof GroupStatsSchema>;

/**
 * `GET /groups/{ref}/membership/leave-preview` and
 * `GET /groups/{ref}/members/{userId}/removal-preview` (OSO-1452, D8): the
 * members-only sub-groups the person also leaves, parent before child. Only
 * groups the viewer may list are named.
 */
export const LeavePreviewSchema = z
  .object({ alsoLeaves: z.array(GroupSummarySchema) })
  .meta({ id: "LeavePreview" });

export type LeavePreview = z.infer<typeof LeavePreviewSchema>;

/**
 * `POST /groups/{ref}/move` (OSO-1361, D13). `parentGroupId: null` detaches
 * the group (it becomes top-level, and `privacyLevel` is then required: the
 * dialog asks). Otherwise the group, with its own sub-groups, moves under
 * that parent; `privacyLevel` is applied when given.
 */
export const MoveGroupBodySchema = z
  .strictObject({
    parentGroupId: entityId("group").nullable(),
    privacyLevel: z.enum(PRIVACY_LEVELS).optional(),
  })
  .meta({ id: "MoveGroupBody" });

/**
 * `GET /groups/{ref}/move-targets` (OSO-1361, OSO-1572): a group the moved
 * group could go under, as `Group`, with why it cannot when it cannot.
 * `unavailableReason`: `tooDeep` (the moved tree would pass the depth cap),
 * `null` (pickable). An open enum: a client shows any non-null value it does
 * not know as not pickable.
 */
export const MoveTargetSchema = GroupSchema.extend({
  unavailableReason: z
    .enum(["tooDeep"])
    .nullable()
    .meta({ "x-theta-open-enum": true }),
}).meta({ id: "MoveTarget" });

/** `GET /groups/{ref}/move-preview`: what the move would do, before it is confirmed. */
export const MovePreviewSchema = z
  .object({
    /**
     * What the group becomes: `members_only` when everybody in it is a member
     * of the new parent, else `open` (D13 mirrors D5). `null` on a detach:
     * it is then top-level.
     */
    audience: GroupAudienceSchema.nullable(),
    /** Membership rows the move removes anywhere in the moved tree (D15). A count. */
    removedCount: z.number().int().nonnegative(),
    /** The acting person loses a row of their own. */
    actorRemoved: z.boolean(),
  })
  .meta({ id: "MovePreview" });

export type MovePreview = z.infer<typeof MovePreviewSchema>;
