import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import {
  authRepo,
  dmsRepo,
  groupsRepo,
  uploadsRepo,
  usersRepo,
} from "../../data/index.ts";
import { endSession, rereadAuthUser } from "../../auth/session.ts";
import { reportError } from "../../sentry.ts";
import { AUTHENTICATED, defineRoute, VIEWER_SCOPED } from "../../http/define-route.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
  type CursorPosition,
} from "../../http/cursor.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { canInvite, canModerate, contentRuleAllows, effectiveRole } from "../../modules/groups/access.ts";
import { buildAccountDeletedEmail, sendEmail } from "../../modules/mail/index.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { canWriteToScope, scopeAdmits } from "../../modules/uploads/scope.ts";
import { chargePeople, PEOPLE_PAGE } from "../../modules/users/people-allowance.ts";
import { messagingVerdict } from "../../modules/users/capabilities.ts";
import { isHeldBack } from "../../data/identity-verification.ts";
import {
  buildMeProfile,
  loadRelationship,
  serializeBlock,
  serializeUserProfile,
} from "../../modules/users/serialize.ts";
import { DeleteAccountBodySchema } from "../../schemas/auth.ts";
import { requireOrganizer } from "./event-attendance.ts";
import { buildMe } from "./session.ts";
import { spendAccountCode, wrongAccountCode } from "./login-codes.ts";
import { requireAccountProof } from "./sessions.ts";
import {
  AccountDeletionPreviewSchema,
  BlockSchema,
  MeSchema,
  UpdateMeBodySchema,
  UserMessagingSchema,
  SHARED_GROUPS_NAMED,
  UserProfileSchema,
  UserSearchResultSchema,
} from "../../schemas/user.ts";
import { cookieLocale } from "../../http/locale.ts";
import { DEFAULT_LOCALE, t, withLocale } from "../../lib/i18n.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import { forgetContactRequestsOfDeletedAccount } from "../../modules/notifications/producers.ts";
import { blockUser } from "../../modules/users/block.ts";
import { mailNameUndo } from "../../modules/users/name-undo.ts";
import userMessages from "../../messages/users.ts";
import sharedMessages from "../../messages/shared.ts";
import uploadMessages from "../../messages/uploads.ts";

/**
 * USERS AND PROFILES — spec §2.2 (#12, #13, #98–#102, #121, #122)
 *
 * Seven operations, and the thing worth reading before any of them is why the
 * SEARCH is here at all rather than in discovery, and why the BLOCKS are here
 * rather than in DMs.
 *
 * ONE USER SEARCH, NOT THREE. `GET /theta/users/search`,
 * `GET /theta/users/mention_candidates` and
 * `GET /theta/conversations/recipients` were three endpoints answering the
 * same question with three different identity sets — two of the three offered
 * staged invite placeholders and deactivated accounts, and none of them was
 * paged. `GET /users` is the one, with DS13's filter applied once, in
 * `usersRepo.searchUsersPage`.
 *
 * BLOCKS ARE A RELATIONSHIP BETWEEN PEOPLE, NOT A PROPERTY OF A THREAD
 * (ruling R3). The legacy write lived at `POST /theta/conversations/:id/block`
 * and refused a group conversation, which made "block this person" an
 * operation you could only perform if you happened to have a 1:1 thread open
 * with them. Here it is `PUT /me/blocks/{userId}` — a singleton at a fixed
 * address (D10b) — and `usersRepo.putBlock` is the SINGLE writer of
 * `dm_blocks`, reached only through `blockUser` (modules/users/block.ts), so
 * the DM report dialog's `{block: true}` and the profile menu cannot leave
 * different state.
 *
 * MEDIA URLS ARE ID-ADDRESSED (ruling R1, and it diverges from §2.9's
 * `/media/{sha1}/…`): every avatar and cover on this surface is
 * `/theta/media/{uploadId}[/{variant}]`, built by `src/modules/media/url.ts`.
 * A sha1-addressed URL would have to be derived at every one of the 39
 * `avatarUploadId` call sites, and the id already authorizes per request
 * (S0-13) — the hash bought obscurity, not access control.
 */

const UserIdParams = z.object({ id: z.coerce.number().int().positive() });
const BlockedUserIdParams = z.object({
  userId: z.coerce.number().int().positive(),
});

/** `?inGroup=` is a `{ref}` — a numeric id OR a slug, exactly as a path ref is (D8). */
const inGroupField = { inGroup: z.string().min(1).optional() };

export async function userRoutes(app: FastifyInstance): Promise<void> {
  /* the reads */

  defineRoute(app, {
    method: "GET",
    url: "/users",
    /**
     * §2.2 says "member or user", and the scope requirement below is what
     * makes those the same thing: every accepted scope is one only a signed-in
     * viewer can name. Declared `AUTHENTICATED` rather than `group:content`
     * because the group arrives as `?inGroup=` and `installRouteGuard` refuses
     * a `group` rule on a URL with no `:ref` — so the content rule is applied
     * in the handler, in the same shape `GET /posts/{id}` applies it.
     */
    visibility: AUTHENTICATED,
    summary: "Søg efter personer — omtaler, gruppens medlemmer, modtagere til en besked.",
    description:
      "SCOPE IS REQUIRED (§1.4): without `inGroup` or `messageableBy` this " +
      "is 400 `scopeRequired`. An unscoped list of everybody a viewer may see " +
      "is never a screen and always an accident. `page.hasMore=false` is the " +
      "'complete, filter locally' signal that replaces the old bespoke " +
      "`complete` flag and its 300-row cutoff. Staged and deactivated " +
      "accounts are excluded (DS13). `messageableBy=me` leaves the viewer " +
      "out unless `includeSelf=true`, which ranks them like anyone else, " +
      "and fills each row's `sharedGroups` (OSO-1232); every other scope " +
      "answers it `null`. `messageableBy=me` is `GET /users/{id}/messaging`'s " +
      "rule (OSO-1576): the people you share an active group with, and — " +
      "only when `q` is non-empty, so the list cannot be browsed — anybody " +
      "else you may write to (they take messages from strangers, and you " +
      "may write to strangers). Your CONTACTS are in it too, even with no " +
      "`q`, when you may write to them (OSO-2339). Contacts rank first, then " +
      "those you share a group with, then the rest. `q` matches word by word " +
      "(OSO-2363): each word the start of any word of the name, in any order, " +
      "with ø/o/oe, æ/ae and å/aa as one letter; inside each rank, the name " +
      "starting with `q`, then its first word with `q`'s, then any word. With " +
      "`q`, your contacts come first in `inGroup` too. `sharedGroupsOnly=true` keeps it to shared " +
      "groups and contacts: a group invitation by name accepts nobody else. " +
      "`isContact` is the viewer's own relation to each row, in every scope. " +
      "`notInGroup` leaves out that group's active members (OSO-2343), by " +
      "`inGroup`'s rule: a 404 for a group the viewer may not read. For " +
      "somebody who may invite there it also leaves out whoever an " +
      "invitation would refuse: invited, asked to join, banned. " +
      "`invitableToEvent` (OSO-2342) keeps only whom " +
      "`POST /events/{id}/people-invites` from the viewer would add, typed or " +
      "not: inside a closed group or a members-only event its fellow members, " +
      "and never anybody already on the event's list (one taken back is " +
      "offered again), removed from it, or the viewer. The event's " +
      "organizers only, as on that route: `403` for anybody else, `404` for " +
      "an event the viewer may not see. A block changes nothing here either. " +
      "NOT A DIRECTORY: one page and no next one (`hasMore` says there was " +
      "more, `nextCursor` is null, a `cursor` is `404`), of at most 20 people; " +
      "100 for a member listing their group without `q`, and all of the viewer's contacts (uncounted) when neither is given. Strangers are found " +
      "from a word of two letters. The people served count " +
      "against the 5,000 a day an account is shown, `429` past it. A " +
      "group's moderators and platform staff page `inGroup` as before, uncounted.",
    schema: {
      querystring: z.strictObject({
        q: z.string().optional(),
        ...inGroupField,
        /**
         * An enum with ONE member, not a boolean. `?messageableBy=me` reads as
         * a scope and leaves room for a future subject without a second
         * parameter that means almost the same thing.
         */
        messageableBy: z.enum(["me"]).optional(),
        /**
         * With `messageableBy=me`: the viewer too, ranked like anyone else —
         * "Ny besked" offers a note to yourself. Every other picker leaves it
         * off and never sees the viewer.
         */
        includeSelf: z
          .enum(["true", "false"])
          .transform((v) => v === "true")
          .optional(),
        /**
         * With `messageableBy=me`: shared groups only (OSO-1576) — the group
         * invitation pickers, whose `userId` arm refuses anybody else.
         */
        sharedGroupsOnly: z
          .enum(["true", "false"])
          .transform((v) => v === "true")
          .optional(),
        /**
         * Leave out this group's active members (OSO-2343): the group
         * invitation pickers, which must not offer people already in it.
         * Resolved by `inGroup`'s own rule, a 404 for a group the viewer may
         * not read, and it removes exactly the rows `?inGroup=` would list,
         * so it tells nobody anything `?inGroup=` does not.
         */
        notInGroup: z.string().min(1).optional(),
        /**
         * Only people "Inviter personer" on this event would add (OSO-2342,
         * Kontakter D10): `POST /events/{id}/people-invites`' own rule, so
         * the picker stops offering people the send drops. Its organizers
         * only, refused as that route refuses.
         */
        invitableToEvent: z.coerce.number().int().positive().optional(),
        ...paginationFields,
      }),
    },
    response: { collection: UserSearchResultSchema },
    handler: async (request) => {
      const query = request.query;
      if (query.inGroup === undefined && query.messageableBy === undefined) {
        throw new Problem("scopeRequired", {
          message: t(userMessages).inGroupOrMessageable,
        });
      }

      const term = query.q?.trim() ?? "";

      const result = await request.data(async (ctx) => {
        /**
         * THE GROUP REF IS RESOLVED FIRST, AND A DENIED GROUP IS A 404.
         *
         * This DIVERGES FROM LEGACY, which answered an empty list for a group
         * the viewer could not see — "deliberately indistinguishable, so the
         * endpoint cannot be used to probe for group sizes or existence"
         * (data/discovery.ts:174). D7 supersedes it: a denied read is a 404
         * byte-identical to a missing one, which is the SAME answer for the
         * same two cases and is what `GET /groups/{ref}` already does. The
         * indistinguishability the old comment wanted is preserved; only the
         * status changed.
         */
        const access = await resolveScopeGroup(ctx, query.inGroup);
        const groupId = access?.groupId ?? null;

        // The two rules of `people-allowance.ts`. Those who run the group are under neither.
        const runsGroup = access != null && (canModerate(access) || access.viewerIsStaff);
        if (!runsGroup && query.cursor) throw new Problem("notFound");
        // "Vælg alle" lists a member's whole group of up to 100.
        const wholeGroup = access != null && effectiveRole(access) !== null && term === "";
        // Nothing typed and no group: a picker opening on the viewer's contacts, who come first.
        const opening = access == null && term === "";
        const limit = runsGroup || wholeGroup || opening ? limitOf(query) : Math.min(limitOf(query), PEOPLE_PAGE);
        const notInGroup = await resolveNotInGroup(ctx, query.notInGroup);
        const eventId = query.invitableToEvent;
        if (eventId !== undefined) await requireOrganizer(ctx, eventId);

        /**
         * The fingerprint is built from the RESOLVED id, not the raw ref, so a
         * cursor minted against `?inGroup=gnf` still pages `?inGroup=1487`.
         * Everything that decides which rows come back is in it (§1.3).
         */
        const fingerprint = cursorFingerprint(
          "users",
          term,
          groupId ?? "",
          query.messageableBy ?? "",
          // Only when on, so a cursor minted before the flag still pages.
          ...(query.includeSelf ? ["self"] : []),
          // OSO-1576 changed who `messageableBy=me` finds and how it ranks
          // them, so a cursor from before cannot page it.
          // OSO-2339 ranked contacts first and added them to both sets.
          ...(query.messageableBy === "me" ? [query.sharedGroupsOnly ? "shared" : "reachable", "contacts"] : []),
          ...(notInGroup != null ? [`not:${notInGroup.groupId}:${notInGroup.statuses.length}`] : []),
          ...(eventId !== undefined ? [`ev:${eventId}`] : []),
          // OSO-2363 matched word by word and ranked contacts first in a group: an older cursor cannot page it.
          "words",
        );
        const after: CursorPosition | null = query.cursor
          ? decodeCursor(query.cursor, fingerprint)
          : null;

        const page = await usersRepo.searchUsersPage(ctx, {
          q: term === "" ? undefined : term,
          groupId: groupId ?? undefined,
          notInGroup: notInGroup ?? undefined,
          invitableToEvent: eventId,
          messageableByViewer: query.messageableBy === "me",
          includeSelf: query.includeSelf === true,
          sharedGroupsOnly: query.sharedGroupsOnly === true,
          limit,
          after,
        });
        // Every contact asked for, and others only up to the ordinary page.
        if (opening) {
          const shown = Math.max(PEOPLE_PAGE, page.rows.filter((u) => u.isContact).length);
          page.hasMore ||= page.rows.length > shown;
          page.rows = page.rows.slice(0, shown);
        }
        // The picker's "Fælles: …" line, for the whole page in one read.
        const shared =
          query.messageableBy === "me"
            ? await usersRepo.sharedGroupsPreview(ctx, page.rows.map((u) => u.id), SHARED_GROUPS_NAMED)
            : null;
        const rows = page.rows.map((user) => {
          const mine = shared?.get(user.id);
          return {
            ...user,
            sharedGroups: mine ? { groups: mine.groups.map(groupSummary), total: mine.total } : null,
          };
        });
        return { page, rows, fingerprint, limit, runsGroup, opening };
      });

      // Not the list a picker opens on: the same few people every time, with no next page, so
      // nobody is collected from it, and past the allowance the viewer's contacts are still there.
      if (!result.runsGroup && !result.opening) await chargePeople(request, result.rows.length);

      return okPage(
        result.rows,
        pageInfo({
          limit: result.limit,
          // Said on a single page too: it is how a picker knows to ask for more of the name.
          hasMore: result.page.hasMore,
          fingerprint: result.fingerprint,
          last: result.runsGroup ? result.page.last : null,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/users/:id",
    /**
     * SIGNED-IN ONLY IN SUBSTANCE — OSO-695. Anonymous used to be served a
     * "public half" (the legacy route had no login check and the profile page
     * is linked from every post), but that half was still a person — name,
     * picture, bio and the public groups they are in — on an id-addressed
     * route anybody can walk 1..N. The product owner's ruling is that an
     * anonymous caller gets no person out of Theta; a public post's author
     * line is the one exception, and it lives on the post. The CONTENT is
     * still shaped by the viewer: the counts run through `postVisible` and the
     * group list through `groupVisible`, so a stranger's profile cannot report
     * activity in groups the stranger may not read (A7).
     *
     * DECLARED `VIEWER_SCOPED` RATHER THAN `AUTHENTICATED`, SO THE REFUSAL
     * CAN COME AFTER THE ID RESOLVES. `/profil/{id}` is prerendered for the
     * crawlers `middleware.ts` lets through without a session, and a page is
     * only allowed to answer 200 for an id that names somebody: with the 401
     * thrown by the guard — before the lookup — every id in the space
     * soft-404'd (a generic 200 card for nonexistent and deleted ids alike)
     * and a deleted profile could never be de-indexed. So the handler resolves
     * the id first: an id that names nothing, a staged placeholder and a
     * DEACTIVATED account are the same 404 for the anonymous caller, and an
     * ACTIVE account is a 401 with no document behind it. The bit that leaks —
     * "an active account with this id exists" — is exactly what the pre-695
     * route already published (with the person's name, face and bio besides),
     * and it is the bit a correct 404 requires.
     */
    visibility: VIEWER_SCOPED,
    summary: "Én persons profil.",
    description:
      "SIGNED-IN ONLY (OSO-695): an anonymous caller is refused. The refusal " +
      "is `404` when the id names nothing an anonymous caller could ever see " +
      "(missing, deleted, staged or deactivated — one answer, D7) and `401` " +
      "when it names an active account, so a profile URL keeps answering " +
      "existence honestly to crawlers without serving a person. " +
      "Counts and groups are filtered to what the VIEWER may see (A7). " +
      "`location` and `website` are gone (A8), and so is `recentActivity` — " +
      "an unpaginated embedded collection (D4) with no reader. " +
      "`baseLocation`, `createdAt` and `mitIdVerifiedAt` are nullable because " +
      "they were withheld from the anonymous caller this route used to serve; " +
      "`createdAt` is always set now. A STAGED invite placeholder is a 404 " +
      "(nobody agreed to that profile: the account was created from somebody " +
      "else's invite and never signed in), and a DEACTIVATED account " +
      "resolves for a signed-in viewer, so a stored mention anchor still " +
      "renders for the members who can see it. Every refusal is the same 404 " +
      "a missing id gets (D7). " +
      "Another person's profile counts as one person on the day's allowance " +
      "that member lists and searches share; past it the answer is `429`. " +
      "The profile row is NOT created by this read (§1.6).",
    schema: {
      params: UserIdParams,
      querystring: z.strictObject({ ...inGroupField }),
    },
    response: { data: UserProfileSchema },
    handler: async (request) => {
      const subjectId = request.params.id;

      const document = await request.data(async (ctx) => {
        const groupId = (await resolveScopeGroup(ctx, request.query.inGroup))?.groupId ?? null;
        const profile = await usersRepo.findUserProfileById(ctx, subjectId);
        if (!profile) throw new Problem("notFound");

        /**
         * WHO RESOLVES, AND TO WHOM
         *
         * `findUserProfileById` filters `deleted_at` and REPORTS the rest,
         * because this is a route rule and not an identity rule — see the
         * note on `UserProfileRow`.
         *
         * A STAGED row is an invite placeholder: created from somebody
         * else's e-mail address, by somebody else, and never signed in. It
         * has no profile and there is no person who agreed to have one, so
         * it is a 404 for everybody, including staff. (`findUserSummaryById`
         * still resolves it, which is what an invite flow and a mention
         * anchor actually need — a NAME, not a profile page.)
         *
         * A DEACTIVATED account resolves for a signed-in viewer. It is a
         * real person who stopped; a member following a mention anchor in a
         * group must still see who wrote it. For the ANONYMOUS caller it is
         * a 404, as it always was — the site's dormant accounts are not a
         * directory.
         *
         * A staged row is `notFound`, the same 404 a missing id gets, so the
         * route cannot be used to tell the two apart (D7).
         */
        if (profile.staged) throw new Problem("notFound");

        /**
         * THE ANONYMOUS CALLER GETS EXISTENCE AND NOTHING ELSE — OSO-695.
         * 401 here, after the id has resolved to an active account, is what
         * lets `/profil/{id}` keep 404-ing ids that name nobody (see the
         * visibility note above). Nothing below this line runs for an
         * anonymous caller: no counts, no groups, no document.
         */
        if (ctx.viewer.id == null) {
          if (!profile.active) throw new Problem("notFound");
          throw new Problem("unauthenticated");
        }

        const rel = await loadRelationship(ctx, subjectId);
        return serializeUserProfile(ctx, profile, rel, { groupId });
      });

      // One person shown, on the day's allowance: old sequential ids still
      // resolve (`legacy_ids`), so accounts from before them can be walked 1..N.
      // Your own profile, which the feed reads too, is not somebody shown.
      if (subjectId !== request.viewer.id) await chargePeople(request, 1);
      return ok(document);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/users/:id/messaging",
    visibility: AUTHENTICATED,
    summary: "Må jeg skrive til denne person, og findes tråden allerede?",
    description:
      "YOURSELF IS `canMessage: true` — a note-to-self conversation — and " +
      "`conversationId` is then the one you already have with yourself. " +
      "`reason` is `recipient_setting` (the person's \"Hvem kan skrive til " +
      "dig\" refuses you, OSO-1341; `recipientSetting` says which level), " +
      "`no_shared_group` or " +
      "`null`, and it is NEVER `blocked`: " +
      "a blocked sender gets a 201 and a silently " +
      "declined participant row precisely so the block is not confirmed to " +
      "the person it was placed against; reporting it here would undo that.",
    schema: { params: UserIdParams },
    response: { data: UserMessagingSchema },
    handler: async (request) => {
      const subjectId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          // Unknown or deleted is a 404 — the same one a genuinely absent id
          // gets, and the only reason this route needs an identity read.
          const subject = await usersRepo.findUserSummaryById(ctx, subjectId);
          if (!subject) throw new Problem("notFound");

          const rel = await loadRelationship(ctx, subjectId);
          const verdict = messagingVerdict(rel);

          /**
           * The existing thread is reported even when `canMessage` is false:
           * losing a shared group does not delete the history, and the inbox
           * still has to be able to open it. `findDirectConversationId`
           * returns the NEWEST 1:1 — one either of you left included — and
           * deliberately skips a declined one
           * — the profile's "Send besked" button must not reopen a thread the
           * viewer declined. Asked about yourself, it answers with your
           * note-to-self conversation, so "Ny besked" opens that one again.
           */
          const existing = await dmsRepo.findDirectConversationId(ctx, subjectId);

          /**
           * Would a NEW conversation seat them `pending`? The same query
           * `createConversation` seats them with (`usersWithPriorContact`):
           * an accepted seat in a 1:1 with the viewer, a declined one they
           * wrote in, or being contacts (OSO-2339) means no. A group
           * conversation or a group's chat they share does not.
           *
           * A block declines the blocker's seat in every 1:1 with the viewer,
           * so this is `false` whenever there is a 1:1 to open or rejoin (no
           * new conversation is made, and both clients read this only when
           * there is none); the declined seat they wrote in is the query's
           * own, block or no block. A block DOES end a contact (D7), so it can
           * turn this `true` where being contacts alone made it `false`: that
           * reveals nothing the vanished contact does not already.
           */
          const viewerId = ctx.viewer.id!;
          const firstMessageIsRequest =
            subjectId !== viewerId &&
            existing == null &&
            !(await dmsRepo.usersWithPriorContact(ctx, viewerId, [subjectId])).has(subjectId);

          return {
            canMessage: verdict.canMessage,
            reason: verdict.reason,
            recipientSetting: verdict.reason === "recipient_setting" ? rel.subjectWhoCanMessage : null,
            conversationId: existing && !existing.hasLeft ? existing.id : null,
            isRequest: existing && !existing.hasLeft ? existing.isRequest : null,
            leftConversationId: existing?.hasLeft ? existing.id : null,
            firstMessageIsRequest,
            recipientReadOnly: subjectId !== viewerId && (await isHeldBack(ctx, subjectId)),
          };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/blocks",
    visibility: AUTHENTICATED,
    summary: "De personer jeg har blokeret.",
    description:
      "Cursor-paged (D4) — the old endpoint returned every row. Sorted " +
      "`createdAt DESC, id DESC`, the legacy order. A blocked account that " +
      "has since been deleted is not listed; the block row survives and " +
      "`DELETE /me/blocks/{userId}` still removes it.",
    schema: { querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: BlockSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      // One sort, one filter set, one viewer — nothing to vary, but the
      // fingerprint is not optional (§1.3) and a cursor from another
      // collection must not page this one.
      const fingerprint = cursorFingerprint("blocks");
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data((ctx) =>
        usersRepo.listBlocksPage(ctx, { limit, after }),
      );

      return okPage(
        page.rows.map(serializeBlock),
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* the writes */

  defineRoute(app, {
    method: "PATCH",
    url: "/me",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Ret din egen profil og dit profilbillede.",
    description:
      "MERGES the avatar (§2.1 #10) and the profile (§2.2 #13) into ONE " +
      "partial update — §2.14 deletes `avatar/pick.json` in favour of it. " +
      "§1.7: a key that is absent is untouched, `null` clears. The answer is " +
      "the full `Me` document, so the settings screens splice instead of " +
      "refetching. Editing SOMEBODY ELSE'S profile has no route at all: the " +
      "legacy platform-admin path is deliberately not replaced. Changing a " +
      "name the account already had spends its one free name change " +
      "(`Me.nameChangesLeft`, drizzle/0201; `422` with none left) and mails " +
      "the account a link that undoes the change and gives it back " +
      "(`POST /name-changes/undo`); naming an unnamed account does neither.",
    schema: { body: UpdateMeBodySchema },
    response: { data: MeSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const body = request.body;

      /**
       * A NEW LANGUAGE ANSWERS IN ITSELF. The request's scope resolves the
       * account's old `locale`, so without this the reply to "switch to
       * English" would refuse an attachment in Danish. `null` (clearing the
       * choice) answers in what the request falls back to: the cookie, then
       * Danish. The body schema is checked before the handler runs, so its
       * validation errors still come in the old language.
       */
      const run = <R>(fn: () => R): R =>
        body.locale === undefined
          ? fn()
          : withLocale(body.locale ?? cookieLocale(request) ?? DEFAULT_LOCALE, fn);

      return ok(
        await run(() => request.data(async (ctx) => {
          /**
           * BOTH OWNERSHIP CHECKS RUN, AND THEY REPORT TOGETHER.
           *
           * Short-circuiting on the first would make a settings form that got
           * both ids wrong take two round trips to find out, and `fields[]`
           * exists precisely so one response can name every bad input (§1.1).
           * Everything below is inside ONE transaction, so a refusal after a
           * partial write rolls the partial write back.
           */
          const fields: ProblemField[] = [];

          if (body.avatarUploadId != null) {
            await checkUploadUsable(ctx, {
              uploadId: body.avatarUploadId,
              userId: user.id,
              path: "avatarUploadId",
              scope: "avatar",
              fields,
            });
          }
          // OSO-2229: the profile cover is public like the avatar, so it gets the same check.
          if (body.coverUploadId != null) {
            await checkUploadUsable(ctx, {
              uploadId: body.coverUploadId,
              userId: user.id,
              path: "coverUploadId",
              scope: "profile_cover",
              fields,
            });
          }

          /**
           * The profile row is created HERE, not by the read.
           * `usersRepo.findUserProfileById` LEFT JOINs and defaults (§1.6: no
           * GET has side effects), so the row no longer materialises when
           * somebody opens a profile page — the first write is what creates
           * it, and `updateProfile` is an UPDATE that would otherwise touch
           * zero rows.
           */
          await authRepo.ensureProfile(ctx, user.id);

          const patch = profilePatch(body);
          // A cover refused above is not written (and not reported twice).
          if (fields.some((f) => f.path === "coverUploadId")) delete patch.coverImageId;
          if (Object.keys(patch).length > 0) {
            const applied = await authRepo.updateProfile(ctx, user.id, patch);
            if (!applied) {
              // `updateProfile` refuses a cover the caller does not own, and
              // that is the ONLY thing it refuses.
              fields.push({
                path: "coverUploadId",
                code: "notOwned",
                message: t(sharedMessages).fileNotOwned,
              });
            }
          }

          if (body.avatarUploadId !== undefined && fields.length === 0) {
            const applied = await uploadsRepo.setAvatar(
              ctx,
              user.id,
              body.avatarUploadId,
            );
            if (!applied) {
              fields.push({
                path: "avatarUploadId",
                code: "notOwned",
                message: t(sharedMessages).fileNotOwned,
              });
            }
          }

          if (body.firstName !== undefined || body.lastName !== undefined) {
            const named = await authRepo.setUserName(ctx, user.id, {
              firstName: body.firstName,
              lastName: body.lastName,
            });
            // One free change per account (`Me.nameChangesLeft`); the whole patch is refused.
            if ("noChangesLeft" in named) {
              throw new Problem("validationFailed", { message: t(userMessages).nameChangeUsed, expected: true });
            }
            if ("verifiedNameOn" in named) {
              throw new Problem("validationFailed", {
                message: t(userMessages).nameIsVerified,
                expected: true,
              });
            }
            // A real change mails its "Fortryd" link (drizzle/0200).
            if (named.previous) {
              await mailNameUndo(ctx, request.log, { userId: user.id, previous: named.previous });
            }
          }

          if (body.locale !== undefined) {
            await authRepo.setUserLocale(ctx, user.id, body.locale);
          }

          // Udseende: only what was sent is written.
          const appearance = {
            theme: body.theme,
            textSize: body.textSize,
            boldText: body.boldText,
            highContrast: body.highContrast,
          };
          if (Object.values(appearance).some((v) => v !== undefined)) {
            await authRepo.setUserAppearance(ctx, user.id, appearance);
          }

          if (fields.length > 0) {
            throw new Problem("attachmentNotOwned", { fields });
          }

          /**
           * READ THE USER BACK. `request.optionalUser()` was resolved before
           * the handler ran, so its `name` and `avatarUploadId` are the values
           * this request just replaced — answering from it would hand the
           * settings screen the state it was trying to change.
           */
          const fresh = await usersRepo.findUserById(ctx, user.id);
          if (!fresh) throw new Problem("internalError");

          /**
           * ONE `Me` BUILDER, and it is the session slice's. Building a second
           * one here is how `PATCH /me` and `GET /me` come to disagree about
           * a badge count. See the note on `MeProfileSchema` in
           * src/schemas/user.ts: until `MeSchema` and `buildMe()` gain the
           * profile stanza, the serializer drops it and this answer is
           * identity + badges only.
           */
          return buildMe(ctx, rereadAuthUser(user, fresh));
        })),
      );
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/blocks/:userId",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Blokér en person.",
    description:
      "A SINGLETON at a fixed address (D10b), so it is idempotent by " +
      "construction and needs no `Idempotency-Key` (§1.8): blocking twice is " +
      "one row and a retried request gets the same state and the same body. " +
      "SIDE EFFECT, and it is the point: blocking a person DECLINES every " +
      "live 1:1 thread with them, because the same act performed through " +
      "`POST /conversations/{id}/reports {block:true}` does, and two paths to " +
      "one outcome must not leave different state. The 1:1-only restriction " +
      "is gone — the block is on a person, not on a conversation.",
    schema: { params: BlockedUserIdParams },
    response: { data: BlockSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const targetId = request.params.userId;

      const blocked = ok(
        await request.data(async (ctx) => {
          const target = await usersRepo.findUserSummaryById(ctx, targetId);
          if (!target) throw new Problem("notFound");

          /**
           * REFUSED IN THE HANDLER, so the caller gets a Danish sentence
           * rather than a 500 from `dm_blocks_not_self`. This is also the one
           * arm `can.block === false` promises will be refused.
           */
          if (target.id === user.id) {
            throw new Problem("validationFailed", {
              message: t(userMessages).cannotBlockSelf,
            });
          }

          /**
           * The block, the contact requests' bell rows (D7) and EVERY LIVE
           * 1:1 declined, not just the newest: `dmsRepo.findDirectConversationId`
           * returns one thread, which is right for "open the conversation"
           * and wrong here — a user with two threads would keep one visible.
           */
          const block = await blockUser(ctx, user.id, target.id);

          return { user: target, createdAt: block.createdAt.toISOString() };
        }),
      );
      // The declined conversations and the read requests leave the badge (OSO-1442).
      await syncBadge(user.id);
      return blocked;
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/blocks/:userId",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Ophæv en blokering.",
    description:
      "204 with no body for EVERY id the caller may name: one that was " +
      "blocked, one that never was, one that does not exist and one that has " +
      "been deleted all answer identically, so the route is not a probe of " +
      "the user id space — the old route 404'd on an unknown username, and an " +
      "id-addressed version of that is an existence oracle a signed-in caller " +
      "can walk (D19's rate limiter does not exist yet). It reads no identity " +
      "at all: unblocking is a DELETE keyed on two ids. Only blocking " +
      "YOURSELF is refused, 422, because that is a mistake worth naming. " +
      "PUT is the asymmetric one and has to be: it answers with the person, " +
      "so an id that names nobody is a 404 there. ASYMMETRY KEPT ON PURPOSE: " +
      "unblocking does NOT undo a decline, so conversations declined while " +
      "the block was up stay gone.",
    schema: { params: BlockedUserIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const targetId = request.params.userId;

      /**
       * NO IDENTITY READ. It used to load the target to 404 an unknown id,
       * which made the route answer differently for a real account and an
       * imaginary one — an existence oracle over the whole id space, on a
       * verb that does not need to know anything about the person to do its
       * job. `removeBlock` deletes by (viewer, target) and reports nothing.
       *
       * Self is still refused: the caller knows their own id, so this leaks
       * nothing, and "you cannot unblock yourself" is a real mistake to name.
       */
      if (targetId === user.id) {
        throw new Problem("validationFailed", {
          message: t(userMessages).cannotBlockSelf,
        });
      }

      await request.data(async (ctx) => {
        await usersRepo.removeBlock(ctx, user.id, targetId);
      });
    },
  });

  /* deleting the account — OSO-692 */

  defineRoute(app, {
    method: "GET",
    url: "/me/deletion-preview",
    visibility: AUTHENTICATED,
    summary: "Hvad en sletning af min konto vil fjerne.",
    description:
      "The counts the confirmation dialog warns with, and the two things " +
      "that need the member's attention: groups the caller is the ONLY " +
      "admin of (another admin of the group, or of its parent group, keeps " +
      "it administrable), which `DELETE /me` deletes with the account once " +
      "it names them in `deleteGroupIds`, and being the last site admin, " +
      "which refuses it. The counts are what the caller can still see.",
    response: { data: AccountDeletionPreviewSchema },
    handler: async (request) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");
      const preview = await request.data((ctx) =>
        usersRepo.accountDeletionPreview(ctx, viewer.id),
      );
      return ok({ ...preview, soleAdminGroups: preview.soleAdminGroups.map(groupSummary) });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slet min konto.",
    description:
      "IMMEDIATE AND FINAL — there is no grace period and no undo. Requires " +
      "the current password, exactly as `POST /me/password` does: a wrong " +
      "one is a field-level `422` on `currentPassword`, not a 401. An " +
      "account with NO password (`Me.hasPassword` false, OSO-1081) sends " +
      "`emailCode` instead, the code `POST /me/account-code` mailed it: " +
      "a wrong, spent or expired one is a `422` on `emailCode`, and an " +
      "account with a password cannot use one. " +
      "The groups the caller is the only admin of (`soleAdminGroups` in " +
      "`GET /me/deletion-preview`) are DELETED WITH THE ACCOUNT, exactly as " +
      "`DELETE /groups/{ref}` would — but only when `deleteGroupIds` names " +
      "every one of them: one it leaves out is `409 lastAdmin` naming it, " +
      "so a group that became the caller's alone after the dialog was drawn " +
      "is never deleted unseen, and a client that does not know the field " +
      "is refused as before. A named group that has since gained another " +
      "admin is kept, and an id that is not a sole-admin group is ignored. " +
      "`409 conflict` when such a group has a sub-group that would outlive " +
      "it, and when the caller is the last site admin. Otherwise, in one " +
      "transaction: those groups are deleted, the caller's " +
      "events (not those a group organizes, which stay without a creator) " +
      "and group documents are deleted, every post, comment and " +
      "message becomes a \"slettet\" placeholder (others' replies survive), " +
      "and the account row is deleted — every session with it. Their files " +
      "are removed by the next nightly purge. The cookie is cleared, and a " +
      "receipt is mailed to the old address.",
    schema: { body: DeleteAccountBodySchema },
    response: { noContent: true },
    handler: async (request, reply) => {
      const viewer = request.optionalUser();
      if (!viewer) throw new Problem("unauthenticated");

      const code = await requireAccountProof(request, viewer, request.body);

      const outcome = await request.data(async (ctx) => {
        // RETURNED, NOT THROWN: a wrong code's count has to commit. A refusal
        // below (409) rolls the spend back, so the code still works once the
        // member has handed the group on.
        if (code !== null && !(await spendAccountCode(ctx, viewer.id, "account_proof", code))) {
          return "wrongCode" as const;
        }
        await usersRepo.lockAccountDeletions(ctx);
        const preview = await usersRepo.accountDeletionPreview(ctx, viewer.id);
        /**
         * THE SOLE-ADMIN GROUPS GO WITH THE ACCOUNT, BUT ONLY ONES THE MEMBER
         * WAS SHOWN. Decided from the preview read under the lock, never from
         * the ids sent: an id that is not one of the caller's sole-admin
         * groups deletes nothing, and one of them the client did not name
         * (it became theirs alone after the dialog was drawn) refuses.
         */
        const confirmed = new Set(request.body.deleteGroupIds ?? []);
        const unconfirmed = preview.soleAdminGroups.filter((g) => !confirmed.has(g.id));
        if (unconfirmed.length > 0) {
          throw new Problem("lastAdmin", {
            message: t(userMessages).soleGroupAdmin(unconfirmed.map((g) => g.name).join(", ")),
          });
        }
        if (preview.lastSiteAdmin) {
          throw new Problem("conflict", {
            message: t(userMessages).lastSiteAdmin,
          });
        }
        const doomed = preview.soleAdminGroups.map((g) => g.id);
        const withSubGroups = await usersRepo.groupsWithSurvivingSubGroups(ctx, doomed);
        if (withSubGroups.length > 0) {
          throw new Problem("conflict", {
            message: t(userMessages).soleAdminGroupHasSubGroups(
              withSubGroups.map((g) => g.name).join(", "),
            ),
          });
        }
        // While the caller is still their admin: RLS lets a group's admin
        // delete it, and the account deletion takes the memberships.
        for (const groupId of doomed) {
          if (!(await groupsRepo.deleteGroup(ctx, groupId))) throw new Problem("forbidden");
        }
        // Their contact requests' rows in other people's bells go once this commits.
        await forgetContactRequestsOfDeletedAccount(ctx, viewer.id);
        await usersRepo.deleteAccount(ctx, viewer.id);
        return "deleted" as const;
      });
      if (outcome === "wrongCode") throw wrongAccountCode("emailCode");

      /**
       * AFTER THE COMMIT, AND NEITHER MAY TURN IT INTO A FAILURE. The account
       * is gone; a 500 now would tell the member it is not, and a retry would
       * answer 401. So each step is caught, logged and reported, and the
       * answer is still 204. The session row went with the account, so
       * `endSession` only clears the cookie. The mail does NOT ride the
       * deletion's transaction (`sendEmailInTx` would make it part of it), on
       * purpose: a queue outage here costs the receipt, never the deletion.
       */
      const afterCommit = async (where: string, step: () => Promise<void>) => {
        try {
          await step();
        } catch (err) {
          request.log.error({ err, userId: viewer.id }, `account deletion: ${where} failed`);
          reportError(err, { requestId: request.id, where: `DELETE /me ${where}` });
        }
      };
      await afterCommit("sign-out", () =>
        request.data((ctx) => endSession(ctx, reply, request)),
      );
      await afterCommit("receipt mail", () =>
        sendEmail(
          // The stored choice, not the cookie, as for every other mail.
          withLocale(viewer.locale, () => buildAccountDeletedEmail({ to: viewer.email })),
          request.log,
        ),
      );
    },
  });
}

/* internals */

/**
 * Resolve `?inGroup=` to a group id, applying the CONTENT rule.
 *
 * `undefined` in, `null` out. Anything else — an unparseable ref, a group that
 * does not exist, a group the viewer may not read — is the SAME 404 (D7).
 * Three cases, one answer, on purpose: distinguishing them would turn this
 * parameter into a probe for the existence of secret groups.
 *
 * The content rule grants no platform-staff exception, because the database
 * does not either — see the note on `contentRuleAllows` in
 * src/modules/groups/access.ts.
 */
/**
 * `notInGroup`'s group, by `inGroup`'s rule (a 404 for a group the viewer may
 * not read), and WHICH memberships it leaves out (OSO-2343). Everybody: the
 * active members, which `?inGroup=` lists anyway. Somebody who may invite
 * there: also whoever the invitation would refuse (invited, asked to join,
 * banned; `modules/groups/invite.ts`), which its 422 tells them already, so
 * the picker stops offering a person only to refuse them.
 */
async function resolveNotInGroup(
  ctx: DataContext,
  raw: string | undefined,
): Promise<{ groupId: number; statuses: ("active" | "pending" | "invited" | "banned")[] } | null> {
  if (raw === undefined) return null;
  const ref = parseGroupRef(raw);
  if (!ref) throw new Problem("notFound");
  const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
  if (!access || !contentRuleAllows(access)) throw new Problem("notFound");
  return {
    groupId: access.groupId,
    statuses: canInvite(access) ? ["active", "pending", "invited", "banned"] : ["active"],
  };
}

async function resolveScopeGroup(
  ctx: DataContext,
  raw: string | undefined,
) {
  if (raw === undefined) return null;
  const ref = parseGroupRef(raw);
  if (!ref) throw new Problem("notFound");
  const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
  if (!access || !contentRuleAllows(access)) throw new Problem("notFound");
  return access;
}

/**
 * Is this upload the caller's, and was it uploaded for THIS purpose?
 *
 * Ownership alone is not enough (§1.11): an upload minted for a private
 * group's post must not become a world-readable avatar just because the same
 * person made it. `scopeAdmits` accepts `legacy` rows — everything that
 * predates the vocabulary — so a migrated file stays re-attachable.
 *
 * Both failures report as `notOwned` on the field. The problem vocabulary is
 * CLOSED (§1.1) and has no code for "right owner, wrong purpose"; the message
 * distinguishes them for a human and the outer 422 is the same either way.
 */
async function checkUploadUsable(
  ctx: DataContext,
  input: {
    uploadId: number;
    userId: number;
    path: string;
    scope: "avatar" | "profile_cover";
    fields: ProblemField[];
  },
): Promise<void> {
  // Ruling R6: the ONE authorization entry point for a scope. Neither scope
  // names a subject, so this is "is there a viewer at all" — asked through the
  // shared function rather than assumed, so a later tightening reaches here.
  if (!(await canWriteToScope(ctx, input.scope, null))) {
    throw new Problem("forbidden");
  }

  const upload = await uploadsRepo.findById(ctx, input.uploadId);
  if (!upload || upload.userId !== input.userId) {
    input.fields.push({
      path: input.path,
      code: "notOwned",
      message: t(sharedMessages).fileNotOwned,
    });
    return;
  }
  if (!scopeAdmits(upload, { scope: input.scope, target: null })) {
    input.fields.push({
      path: input.path,
      code: "notOwned",
      message:
        input.scope === "avatar"
          ? t(uploadMessages).notUploadedAsAvatar
          : t(sharedMessages).fileNotFoundOrNotOwned,
    });
  }
}

/**
 * The `user_profiles` half of the patch, with §1.7's three states preserved.
 *
 * A key is copied ONLY when the caller named it, so "absent" survives all the
 * way to the UPDATE and an untouched column is not rewritten with its own
 * value. `null` is copied as `null` — that is how a field is cleared, and it
 * is why the legacy `"" -> null` coercion is gone: an empty string that
 * silently meant `null` is how a bio gets erased by a form that submitted an
 * input nobody typed in.
 */
function profilePatch(body: z.infer<typeof UpdateMeBodySchema>): authRepo.ProfilePatch {
  const patch: authRepo.ProfilePatch = {};
  if ("bioText" in body) patch.bioText = body.bioText ?? null;
  if ("coverUploadId" in body) patch.coverImageId = body.coverUploadId ?? null;
  if ("baseLocation" in body) patch.baseLocation = body.baseLocation ?? null;
  if (body.links !== undefined) patch.links = body.links;
  if (body.whoCanMessage !== undefined) patch.whoCanMessage = body.whoCanMessage;
  // An installed app's two levels: `true` never turns Kun kontakter into the middle level.
  else if (body.dmSharedGroupsOnly !== undefined) patch.whoCanMessage = body.dmSharedGroupsOnly ? "restrict" : "everyone";
  return patch;
}

/** Re-exported so `buildMe()` can be given the profile stanza in one import. */
export { buildMeProfile };
