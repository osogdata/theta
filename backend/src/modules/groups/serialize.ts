import type { GroupAccessRow, GroupRow, MemberStatus } from "../../data/groups.ts";
import type { JoinRequirement } from "../interop/verification/rules.ts";
import { mediaUrlV1VariantOrNull } from "../media/sign-url.ts";
import { renderBody, type ResolvedMention } from "../../lib/markdown.ts";
import { contentRepo, groupsRepo, organisationsRepo, type DataContext } from "../../data/index.ts";
import { mentionIdsInText } from "../content/mention-text.ts";
import { COVER_VARIANT, SQUARE_VARIANT, SQUARE_VARIANT_2X } from "../media/variants.ts";
import type { Group, GroupStats, GroupSummary } from "../../schemas/groups.ts";
import type { GroupRule } from "../../schemas/group-rules.ts";
import type { GroupRuleRow } from "../../data/group-rules.ts";
import { cardKind, type GroupSidebarCard } from "../../lib/group-sidebar-card.ts";
import { canAdminister, contentRuleAllows, currentUserMembership, groupCapabilities, staffPeekActive } from "./access.ts";

/**
 * THE /api/v1 GROUP — spec §2.3
 *
 * `./serialize.ts` is the `/theta/*` wire format and stays byte-for-byte as it
 * is until §4.1 step 4 deletes those routes. This is the new one, and the two
 * are deliberately separate files rather than one function with a flag: they
 * disagree about casing, about which fields exist, about `null` versus absent,
 * and about who may see the privileged counters. A shared serializer with a
 * mode switch is how those disagreements become conditionals nobody can read.
 *
 * WHAT IS NOT HERE, AND WHY.
 *
 *  - `member_avatars`. Twelve embedded user stanzas on every group read, to
 *    draw a facepile. It is a paginated region of its own
 *    (`GET /groups/{ref}/members`), which is D9's rule: a resource embeds what
 *    it cannot be understood WITHOUT.
 *  - `source_member_count`. One `memberCount`, and since OSO-401 it is the
 *    number of active membership rows and nothing else. The old API shipped
 *    two numbers and made every label in the frontend reconcile them, and
 *    `?sort=largest` used the other one, so the label and the ordering
 *    disagreed. `memberCountBasis` survives on the wire as a constant
 *    `"live"`, deprecated — see the schema.
 *  - A write. `GET /theta/groups/by-slug/:slug` stamps `last_visited_at` on
 *    the way past, which is how a group's unread badge clears. §1.6 states
 *    that no GET in this surface has a side effect — the CSRF design leans on
 *    it — so this read does not do it, and clearing the badge needs an
 *    explicit act: `PATCH /groups/{ref}/membership {hasVisited: true}`
 *    (routes/v1/memberships.ts).
 */

/**
 * THE ONLY WAY A GROUP IS EMBEDDED. `slug` is the id as a string (OSO-883,
 * deprecated — clients route with it), derived here so no caller selects it.
 */
export function groupSummary(row: { id: number; name: string }): GroupSummary {
  return { id: row.id, slug: String(row.id), name: row.name };
}

/**
 * WHO A GROUP'S DESCRIPTION AND CARDS MENTION (OSO-1487), for every row of a
 * page in ONE read: the same lookup a post's `@[id]` takes
 * (`contentRepo.lookupUserIds`, a live account by id), but on read, because
 * the description and the cards are rendered on read. An id that does not
 * resolve stays the literal `@[id]`, as it does in a post. `@[alle]` stays
 * literal: nothing in a description fans out to the members.
 */
export async function groupMentions(
  ctx: DataContext,
  rows: readonly { description: string | null; sidebarCards?: readonly GroupSidebarCard[] }[],
): Promise<ResolvedMention[]> {
  const texts = rows.flatMap((r) => [r.description, ...(r.sidebarCards ?? []).map((c) => c.body ?? null)]);
  return contentRepo.lookupUserIds(ctx, mentionIdsInText(texts));
}

/** What a group's on-read rendering needs beyond its row, batched for a page by `groupRender`. */
export interface GroupRender {
  /** From `groupMentions`. */
  mentions: readonly ResolvedMention[];
  /** The groups the page's list cards may name (OSO-1510), only those the viewer may see. */
  cardGroups: readonly { id: number; name: string; parentId: number | null }[];
  /** "Drevet af": the verified organisations that are an admin of each row (drizzle/0216). */
  runBy: ReadonlyMap<number, readonly { id: number; name: string }[]>;
}

/**
 * EVERYTHING `serializeGroup` RENDERS ON READ, for every row of a page in at
 * most two reads: the mentions, and (only when a row has a list card) the
 * groups those cards name, through `listSidebarCardGroups`, which applies the
 * viewer's visibility.
 */
export async function groupRender(
  ctx: DataContext,
  rows: readonly { id: number; description: string | null; sidebarCards: readonly GroupSidebarCard[] }[],
): Promise<GroupRender> {
  const ids = new Set<number>();
  const parentIds = new Set<number>();
  for (const row of rows) {
    for (const card of row.sidebarCards) {
      if (cardKind(card) === "subgroups") parentIds.add(row.id);
      if (cardKind(card) === "groups") for (const id of card.groupIds ?? []) ids.add(id);
    }
  }
  // One transaction, one connection: in turn, not in parallel. No list card, no read.
  const mentions = await groupMentions(ctx, rows);
  const cardGroups = await groupsRepo.listSidebarCardGroups(ctx, { ids: [...ids], parentIds: [...parentIds] });
  const runBy = await organisationsRepo.runByForGroups(ctx, rows.map((r) => r.id));
  return { mentions, cardGroups, runBy };
}

/**
 * A group's sidebar cards (OSO-594), ON READ like the description, so they
 * never go stale against the renderer. Every group row carries them, list rows
 * too: clients seed one group's document from a list row, and a document
 * without its cards would save them away. Mentions from `groupMentions`.
 */
function renderSidebarCards(
  groupId: number,
  cards: GroupSidebarCard[],
  render: GroupRender,
  /** The group's administrators: they get `groupIds`, and a list card with nothing in it, to edit. */
  admin: boolean,
): Group["sidebarCards"] {
  return cards.flatMap((card): Group["sidebarCards"] => {
    const kind = cardKind(card);
    if (kind === "text") {
      const body = card.body ?? "";
      return [{ kind, title: card.title, body, ...renderBody(body, { mentions: render.mentions }) }];
    }
    // OSO-1510: a list, as links, of what THIS viewer may see (`groupRender`).
    const listed =
      kind === "subgroups"
        ? render.cardGroups.filter((g) => g.parentId === groupId)
        : (card.groupIds ?? []).flatMap((id) => render.cardGroups.filter((g) => g.id === id));
    if (listed.length === 0 && !admin) return [];
    const markdown = listed.map((g) => `- [${escapeMarkdown(g.name)}](/grupper/${g.id})`).join("\n");
    return [
      {
        kind,
        title: card.title,
        body: "",
        ...renderBody(markdown),
        groups: listed.map(groupSummary),
        ...(admin && kind === "groups" ? { groupIds: card.groupIds ?? [] } : {}),
      },
    ];
  });
}

/** A group's name is text, not markup: `*`, `_`, `[` and friends stay literal. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>#~|]/g, (c) => `\\${c}`);
}

/**
 * A group's description as HTML and blocks (OSO-1226), ON READ: no column, no
 * backfill, so the descriptions written as plain text render as markdown the
 * moment this deploys. It costs a markdown parse per group served, measured
 * at 0.16 ms for a 300-character description, so ~8 ms for a directory page
 * of fifty; a stored column (rendered on write, like an event's) is the move
 * if that page ever shows up in a profile.
 */
export function renderDescription(
  description: string | null,
  /** From `groupMentions`; without them an `@[id]` stays literal. */
  mentions: readonly ResolvedMention[],
): Pick<Group, "descriptionHtml" | "descriptionBlocks"> {
  if (!description?.trim()) return { descriptionHtml: null, descriptionBlocks: null };
  const { bodyHtml, bodyBlocks } = renderBody(description, { mentions });
  return { descriptionHtml: bodyHtml, descriptionBlocks: bodyBlocks };
}

/**
 * `status` is cast because `currentUserMembership` predates the schema and
 * types it as a plain string; the value comes from `memberships.status`, whose
 * only possible values are the enum's. Casting here rather than widening the
 * schema keeps the contract closed.
 */
function viewerMembership(
  row: GroupRow,
  access: GroupAccessRow,
): Group["viewerMembership"] {
  const membership = currentUserMembership(access);
  if (!membership) return null;
  // OSO-1353: an `invited` row whose invitation is gone (an open-link signup
  // after the link was revoked) is no invitation: the page offers a plain join.
  if (membership.status === "invited" && !row.viewerInvited) return null;
  return {
    status: membership.status as MemberStatus,
    role: membership.role,
    ...(membership.isInherited ? { isInherited: true } : {}),
    isFavourite: row.isFavourite,
    hiddenFromFeed: row.hiddenFromFeed,
    /**
     * STRAIGHT OFF THE ROW. The predicate is `showWelcomeExpr` in
     * `src/data/groups.ts` and it is evaluated in SQL, against columns
     * (`groups.created_at`, `joined_at`, `welcome_dismissed_at`) that are
     * deliberately not on the wire. Re-deriving any part of it here would be
     * the same rule in a second place, and the second place is always the one
     * that goes stale.
     */
    showWelcome: row.showWelcome,
    suspendedUntil: access.suspendedUntil?.toISOString() ?? null,
    suspensionReason: access.suspensionReason,
  };
}

/**
 * THE COVER IMAGE — v1-prefixed, and signed exactly when the tier says so
 *
 * `coverImageUrl` was `mediaUrlOrNull()`: `/theta/media/<id>`, which §2.14
 * deletes at Step 4, and unsigned whatever the group is. `mediaUrlV1OrNull`
 * fixes both, and takes the tier as an ARGUMENT.
 *
 * WHERE THE ARGUMENT MUST NOT COME FROM: `row.privacyLevel`, which this
 * function is already holding. The tier for a group cover is `groupExists()`
 * evaluated for the anonymous viewer — the SHELL rule, so a PRIVATE group's
 * cover is public tier, and since OSO-932 a Skjult group's too (see the table
 * in `src/data/media.ts`). Rewriting that here would be a second statement of
 * the predicate, it would be wrong the moment the shell rule moves, and the
 * same upload can be referenced by something other than this group. The
 * caller resolves it through `modules/media/tier.ts#publicTierSet`, batched
 * for the page.
 */
export function serializeGroup(
  row: GroupRow,
  access: GroupAccessRow,
  viewerId: number | null,
  /** From `publicTierSet`. Decides signed vs plain, and nothing else. */
  coverIsPublic: boolean,
  /**
   * Contracts §6, from `joinRequirementsFor` (modules/interop/verification/
   * rules.ts), batched by the caller like `coverIsPublic`. `null`: none.
   */
  joinRequirement: JoinRequirement | null,
  /** From `groupRender` (mentions OSO-1487, list cards OSO-1510), batched by the caller like the rest. */
  render: GroupRender,
): Group {
  /**
   * THE CAPABILITY, not `canModerate(access)` directly — the two disagree for
   * platform staff on a group they cannot see the content of, and every field
   * below that reads `moderator` is a moderator SURFACE rather than an authorization decision
   * (OSO-452). A phantom badge is the same bug as a phantom menu.
   */
  const can = groupCapabilities(access, viewerId);
  const moderator = can.moderate;

  return {
    id: row.id,
    slug: String(row.id),
    name: row.name,
    description: row.description,
    ...renderDescription(row.description, render.mentions),
    runBy: [...(render.runBy.get(row.id) ?? [])],
    staff: access.viewerIsStaff
      ? {
          canPeek: !contentRuleAllows(access),
          peekingUntil: staffPeekActive(access) ? (access.staffPeekUntil?.toISOString() ?? null) : null,
          canDelete: true,
        }
      : null,
    // On the shell rule, as `description` is (OSO-594): the cards sit under "Om".
    sidebarCards: renderSidebarCards(row.id, row.sidebarCards, render, can.administer),
    privacyLevel: row.privacyLevel,
    /**
     * ALREADY RESOLVED — `welcomeGreetingExpr` in `src/data/groups.ts` trimmed
     * the group's `description` to null-or-text in SQL, because `showWelcome`
     * is computed from the same expression and the two must not be able to
     * disagree. Nothing here re-derives it.
     *
     * A MEMBERS' SURFACE, so it follows `can.readContent` rather than the
     * shell rule the rest of this block is under — which is why it is not simply
     * `description` above, whose visibility is the shell's. A stranger
     * deciding whether to apply reads `description`; the greeting is addressed
     * to people who are in.
     */
    welcomeGreeting: can.readContent ? row.welcomeGreeting : null,
    requiresApproval: row.requiresApproval,
    applicationQuestions: row.applicationQuestions,

    memberCount: row.memberCount,
    memberCountBasis: "live",

    // `cover`, not `full`: with no dimension cap at upload, `full` is whatever
    // the member sent — see COVER_VARIANT in `modules/media/variants.ts`.
    coverImageUrl: mediaUrlV1VariantOrNull(
      row.coverImageId,
      COVER_VARIANT,
      coverIsPublic,
    ),
    coverThumbUrl: mediaUrlV1VariantOrNull(row.coverImageId, "s96", coverIsPublic),
    coverThumbUrl2x: mediaUrlV1VariantOrNull(row.coverImageId, "s240", coverIsPublic),
    coverSquareUrl: mediaUrlV1VariantOrNull(row.coverImageId, SQUARE_VARIANT, coverIsPublic),
    coverSquareUrl2x: mediaUrlV1VariantOrNull(row.coverImageId, SQUARE_VARIANT_2X, coverIsPublic),
    baseLocation: row.baseLocation,
    point:
      row.locationLat != null && row.locationLng != null
        ? { lat: row.locationLat, lng: row.locationLng }
        : null,

    parentGroup:
      row.parentId != null && row.parentName != null
        ? groupSummary({ id: row.parentId, name: row.parentName })
        : null,
    ancestors: row.ancestors.map((a) => ({ ...groupSummary(a), depth: a.depth })),
    depth: row.depth,
    audience: row.parentId == null ? null : row.audience,
    subGroupCount: row.subGroupCount,

    moderationMode: row.moderationMode,
    allowAnonymousPosts: row.allowAnonymousPosts,
    allowPublicPosts: row.allowPublicPosts,
    sharePostsInChat: row.sharePostsInChat,
    shareEventsInChat: row.shareEventsInChat,
    customEmojisEnabled: row.customEmojisEnabled,
    customEmojisWhoCanAdd: row.customEmojisWhoCanAdd,
    documentsWhoCanUpload: row.documentsWhoCanUpload,
    whoCanInvite: row.whoCanInvite,
    documentCount: row.documentCount,
    customEmojiCount: row.customEmojiCount,

    isFavourite: row.isFavourite,
    isFollowing: row.isFollowing,
    unreadCount: row.unreadCount,
    /**
     * FOR EVERY VIEWER, not only moderators (OSO-837). Hiding a tab hides it
     * for everyone — that was always the intent (OSO-307) — and the clients
     * can only honour it if they are told. It names tabs; nothing secret.
     */
    hiddenTabs: row.hiddenTabs,

    viewerMembership: viewerMembership(row, access),
    can,

    /**
     * The queues, and only for the viewers who can open them — all three on
     * the MODERATOR rule, because that is the rule the routes behind them
     * apply: `GET /groups/{ref}/members?status=pending` gates on
     * `canModerate` and `POST …/approve` admits a moderator (§2.4, ruling
     * O-20a). `requests` was admin-only here on the since-falsified grounds
     * that approving was admin-gated, which left a moderator with seven
     * applications waiting and no badge to tell them so — a counter withheld
     * from the one viewer who can act on it.
     *
     * The COUNT is not the queue: `applicationAnswers` stay admin-only
     * (divergence SG1), and the list itself still decides for itself.
     */
    pendingCounts: moderator
      ? {
          requests: row.pendingRequestsCount,
          flags: row.pendingFlagsCount,
          spamReports: row.pendingSpamReportsCount,
        }
      : null,

    joinRequirement,

    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * GROUP STATISTICS — an ADMINISTRATIVE aggregate (§1.9 carve-out 2)
 * Four repository reads, one document. The numbers come from the SECURITY
 * DEFINER aggregates in drizzle/0005 (`app_group_stat_*`), which count across
 * a parent's sub-groups whether or not the reader is inside each one — that is
 * the carve-out, and it is DECLARED twice: `x-theta-aggregate-scope:
 * administrative` on the operation, `meta.scope: "administrative"` on the
 * response.
 *
 * `groupId`, never `category_id`: the Discourse name does not survive the port
 * (D2), and this is the last place it was still on the wire.
 */
export function serializeGroupStats(input: {
  groupId: number;
  totals: {
    isParent: boolean;
    groupCount: number;
    currentMembers: number;
    activeMembers: number;
    postCount: number;
    commentCount: number;
  };
  members: { date: string; members: number }[];
  activity: { date: string; posts: number; comments: number }[];
  subGroups: {
    id: number;
    name: string;
    members: number;
    postCount: number;
  }[];
}): GroupStats {
  return {
    groupId: input.groupId,
    isParent: input.totals.isParent,
    groupCount: input.totals.groupCount,
    currentMembers: input.totals.currentMembers,
    activeMembers: input.totals.activeMembers,
    postCount: input.totals.postCount,
    commentCount: input.totals.commentCount,
    members: input.members,
    activity: input.activity,
    subGroups: input.subGroups.map((sub) => ({
      group: groupSummary(sub),
      members: sub.members,
      postCount: sub.postCount,
    })),
  };
}

/**
 * A synthetic `GroupAccessRow` for a row of a LISTING.
 *
 * Every group in a page needs one, because `serializeGroup` computes `can`
 * and `viewerMembership` from it — and asking `loadGroupAccess` per row would
 * be a round trip per group. `columnsFor` already selects the three viewer
 * facts an access row is made of (`viewerStatus`, `viewerRole`,
 * `viewerParentAdmin`), so this is a projection and not a second read. The
 * legacy `groupsPayload` does exactly the same thing.
 *
 * IT LIVES HERE AND NOT IN `src/data/groups.ts` because it touches no table:
 * `test/chokepoint.test.ts` requires every exported function in the repository
 * layer to take `ctx: DataContext` first, which is what makes "forgetting the
 * viewer" unrepresentable there. A pure projection with no viewer to forget
 * would have to fake the parameter to satisfy the rule, and a rule with a fake
 * in it stops meaning anything.
 */
export function accessRowFromGroupRow(row: GroupRow): GroupAccessRow {
  return {
    groupId: row.id,
    parentId: row.parentId,
    privacyLevel: row.privacyLevel,
    name: row.name,
    requiresApproval: row.requiresApproval,
    applicationQuestions: row.applicationQuestions,
    moderationMode: row.moderationMode,
    documentsWhoCanUpload: row.documentsWhoCanUpload,
    whoCanInvite: row.whoCanInvite,
    audience: row.audience,
    depth: row.depth,
    viewerInParent: row.viewerInParent,
    viewerIsStaff: row.viewerIsStaff,
    staffPeekUntil: row.viewerStaffPeekUntil,
    status: row.viewerStatus,
    role: row.viewerRole,
    parentAdmin: row.viewerParentAdmin,
    suspendedUntil: row.viewerSuspendedUntil,
    suspensionReason: row.viewerSuspensionReason,
  };
}

/**
 * One numbered rule (OSO-648). `can` follows the ADMIN line — rules are
 * settings, same predicate as `PATCH /groups/{ref}` — and D11 binds it to the
 * checks `routes/v1/group-rules.ts` enforces.
 */
export function serializeGroupRule(
  row: GroupRuleRow,
  access: GroupAccessRow,
): GroupRule {
  const admin = canAdminister(access);
  return {
    id: row.id,
    position: row.position,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    can: { edit: admin, delete: admin },
  };
}
