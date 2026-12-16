import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authRepo, groupsRepo, identityVerificationRepo, organisationsRepo, peopleReadsRepo } from "../../data/index.ts";
import type { MembershipRow } from "../../data/groups.ts";
import { withData, type DataContext } from "../../data/context.ts";
import { slugify } from "../../modules/groups/slug.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupExists,
  groupPeople,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { requireGroupScope, type GroupScope } from "../../http/group-scope.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { joinGroup } from "../../modules/groups/join.ts";
import { leaveGroup } from "../../modules/groups/leave.ts";
import { groupsLost } from "../../modules/groups/tree.ts";
import { onMembershipChanged } from "../../modules/interop/verification/membership-changed.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import {
  canActOnMembership,
  canAdminister,
  canApprove,
  canBan,
  canChangeRole,
  canExpel,
  canLiftSuspension,
  canModerate,
  effectiveRole,
  canReadApplicationAnswers,
  canReject,
  audienceAdmits,
  joinNeedsApproval,
} from "../../modules/groups/access.ts";
import {
  serializeInheritedAdmin,
  serializeMembership,
} from "../../modules/groups/serialize-membership.ts";
import {
  notifyInviteAccepted,
  notifyMembershipApproved,
  notifyMembershipRequested,
  notifyMembershipSuspended,
  notifyMembershipSuspensionEnded,
} from "../../modules/notifications/producers.ts";
import { formatSuspensionEnd } from "../../modules/groups/suspension.ts";
import {
  BanMemberBodySchema,
  ExpelMemberBodySchema,
  GroupOrderBodySchema,
  JoinGroupBodySchema,
  MEMBER_ROLES,
  MEMBER_STATUSES,
  MembershipSchema,
  RejectMemberBodySchema,
  UpdateMemberBodySchema,
  UpdateMembershipBodySchema,
} from "../../schemas/memberships.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import organisationMessages from "../../messages/organisations.ts";
import interopMessages from "../../messages/interop.ts";
import { joinRequirementsFor } from "../../modules/interop/verification/rules.ts";

/**
 * MEMBERSHIP — spec §2.4
 *
 * Who is in a group, who is waiting to be, and who is not allowed back.
 *
 * THE TWO RULES THIS FILE PINS, BOTH DECIDED BEFORE A SCHEMA WAS WRITTEN
 *
 * 1. A MODERATOR-GATED READ IS A 404, FOR EVERY PRINCIPAL BELOW THE GATE.
 *
 *    `?status=pending` asked for by a plain member is a read of rows they must
 *    not know exist, and D7 gives that ONE answer: `404`, byte-identical to a
 *    group that does not exist — same code, same Danish sentence, same body.
 *    Not 403, and not a 200 with the filter quietly ignored (§1.4's failure).
 *
 *    A 404 on a collection whose UNFILTERED form the same viewer may read is
 *    admittedly odd, and 403 is what a reviewer expects. It is answered this
 *    way because the alternative leaks: `403` on `?status=pending` and `200`
 *    on `?status=active` tells a stranger that a pending queue exists here and
 *    that they are merely not allowed to see it, which is precisely the
 *    difference D7 exists to erase. The same answer is given by the invite
 *    list, the member export and the group stats, per principal, and
 *    `test/api-v1-memberships.test.ts` pins all four together so the rule
 *    cannot drift one route at a time.
 *
 *    A denied WRITE is still a 403 (§1.5): the caller can already see the
 *    group, and inventing a secret out of it would be worse — but it must be
 *    ONE 403, decided from the caller alone and BEFORE the target row is
 *    read, or the refusal becomes the same disclosure by another road. See
 *    `gateOr403` at the foot of this file: that ordering is what stops
 *    `POST …/approve` enumerating the queue this rule hides.
 *
 * 2. MODERATORS REALLY CAN WRITE — ruling O-20a, drizzle/0017.
 *
 *    §2.4 gives approve / reject / ban / expel to a moderator. Until 0017 the
 *    `memberships_update` policy admitted only the row's owner, a group ADMIN
 *    and platform staff, so a moderator's ban updated ZERO ROWS while
 *    `can.moderate` advertised it. The migration adds the arm
 *    `role = 'member' AND app_is_group_moderator(group_id)` — a moderator may
 *    act on a plain member's row and may not touch an admin's or another
 *    moderator's, and may not promote anyone, because the arm is tested
 *    against the new row too. `canActOnMembership` in access.ts says the same
 *    thing one layer up, and every write below checks whether the row actually
 *    changed rather than assuming.
 *
 * Reject returns a membership, and the row survives. The legacy handler DELETED
 * the row and answered `{success: true}`; §2.4 says `{reason?} → Membership`. A
 * deleted row is not a returnable resource, and `membership_status` has no
 * `rejected` label. So a rejection writes `status = 'expelled'` with the reason
 * — which returns a real Membership, keeps the audit trail, and lands in the
 * state a rejected applicant is already in: `expelled` MEANS "not a member, may
 * apply again" (§2.4 #35), which is exactly what the delete produced by another
 * road. See the note on `MembershipSchema`.
 */

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const MemberParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
  /** O-21a: a person is addressed by ID. There is no handle to route on. */
  userId: z.coerce.number().int().positive(),
});

const MemberListQuery = z.strictObject({
  /** Anything but `active` is moderator-gated — see rule 1 above. */
  status: z.enum([...MEMBER_STATUSES, "all"]).optional(),
  role: z.enum(MEMBER_ROLES).optional(),
  /**
   * Matches the person's NAME. The legacy search was `username ILIKE` only,
   * and migrated accounts carried opaque numeric usernames (Q14) — so the
   * member search box matched nothing a human could have typed. O-22 deleted
   * `username` from the system; `name` is the only human label there is.
   */
  q: z.string().trim().min(1).max(100).optional(),
  /**
   * Prepend the parent group's admins, who administer this group without
   * holding a row in it. Page one only: they are VIRTUAL rows with no cursor
   * key, so they cannot be paged past.
   */
  includeInherited: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  /**
   * `avatarFirst`: people with a profile picture first, then the default
   * order — for the group header's row of faces (OSO-765), not the list.
   * Absent is the default order; it has no name, because no client sends one.
   */
  sort: z.enum(["avatarFirst"]).optional(),
  /**
   * The group's bot. `exclude` (the default) lists people only, the set
   * `memberCount` counts; `only` is the bot alone, for the member list's own
   * spot for it; `include` is both, for the admin page.
   */
  bots: z.enum(["include", "exclude", "only"]).optional(),
  ...paginationFields,
});

/** The Danish role labels the CSV export has always used. */
const ROLE_LABELS: Record<string, string> = {
  member: "Medlem",
  moderator: "Moderator",
  admin: "Admin",
};

/**
 * One CSV cell, quoted, with the spreadsheet-formula prefixes defused
 * (quirk G12).
 *
 * A member whose display name starts with `=` is a formula in Excel, Numbers
 * and Sheets — `=HYPERLINK(...)` in a name field is a real phishing technique
 * against whoever opens the export. The apostrophe prefix is what those
 * programs read as "this is text". Kept verbatim from the legacy exporter,
 * including the tab and carriage-return cases.
 */
function csvCell(value: string | null): string {
  const raw = value ?? "";
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

/**
 * `403 verificationRequired` naming the provider, when the group has a
 * `require` rule the viewer does not meet. Nothing with `THETA_INTEROP` off.
 */
async function requireVerification(ctx: DataContext, groupId: number): Promise<void> {
  const requirement = (await joinRequirementsFor(ctx, [groupId])).get(groupId);
  if (!requirement || requirement.satisfied) return;
  const { slug, name, verifyLabel, signupLabel } = requirement.provider;
  throw new Problem("verificationRequired", {
    message: t(interopMessages).verificationRequired(name),
    provider: { slug, name, verifyLabel, signupLabel },
  });
}

/**
 * WHAT A MEMBER LIST SHOWS SOMEBODY WHO DOES NOT RUN THE GROUP (2026-12-12).
 *
 * On 2026-12-11 one signed-in account read 90,504 memberships of 15 large
 * groups through this route, and published an analysis of who is in which
 * group. Names here are real and often MitID-confirmed, and which groups a
 * person is in can say their politics, health or faith. Three limits, for
 * everybody but the group's moderators and admins and platform staff:
 *
 *  - NOT A MEMBER: the first `NON_MEMBER_PAGE` rows and no next page. A
 *    search (`?q=`) still finds a person by name. The admin and moderator
 *    lists (`?role=`) are whole: a public group's staff are public.
 *  - `joinedAt` is the viewer's own and nobody else's: the day each person
 *    joined is an activity record, and the analysis charted it day by day.
 *  - `PEOPLE_ROWS_PER_DAY` people a day across all member lists, counted in
 *    the database (drizzle/0204), refused with 429 past it.
 */
export const NON_MEMBER_PAGE = 20;
export const PEOPLE_ROWS_PER_DAY = 2000;
/**
 * The group page's facepile (web and app ask for 8): a first page this small,
 * with no search, is not counted, or browsing 250 groups would spend the day.
 * It cannot be paged without a cursor, and a cursor is counted.
 */
export const PREVIEW_ROWS = 8;

export async function membershipRoutes(app: FastifyInstance): Promise<void> {
  /* the members */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/members",
    visibility: groupPeople,
    summary: "Gruppens medlemmer — og, for moderatorer, køerne.",
    description:
      "SIGNED-IN ONLY, public group or not (OSO-695): anonymous is `401` " +
      "before the group is resolved. " +
      "Admins first, then moderators, then members; inside each, " +
      "cursor-paged on `(joinedAt DESC NULLS LAST, id DESC)`. Under " +
      "`?sort=avatarFirst` a has-no-picture flag leads instead of the role. `?status=` " +
      "anything but `active` is MODERATOR-gated and answers `404` for " +
      "everyone below that — byte-identical to a group that does not exist " +
      "(D7). `applicationAnswers` is ADMIN-gated separately and is `null` for " +
      "everyone else: a queue you can act on and a form somebody filled in " +
      "about themselves are different disclosures (SG1). " +
      "`?includeInherited=true` prepends the parent group's admins on the " +
      "FIRST page only. The group's bot is left out unless `?bots=include` " +
      "or `?bots=only` asks for it, so the list is the set `memberCount` counts. " +
      "Below the group's moderators (and platform staff): `joinedAt` is null on " +
      "every row but the viewer's own; a viewer who is not a member gets the " +
      "first 20 rows and no next page (`?role=admin|moderator` is whole), and a " +
      "`cursor` from them is `404`; and member-list rows count against " +
      "2,000 people a day per account (a first page of 8 or fewer without " +
      "`q` is not counted), `429` past it.",
    schema: { params: RefParams, querystring: MemberListQuery },
    response: { collection: MembershipSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;
      const query = request.query;
      const limit = limitOf(query);

      // RULE 1. Not a 403: below the gate, this filter does not exist.
      const wantsQueue = query.status !== undefined && query.status !== "active";
      if (wantsQueue && !canModerate(access)) throw new Problem("notFound");

      const showAnswers = canReadApplicationAnswers(access);
      const bots = query.bots ?? "exclude";

      // See `NON_MEMBER_PAGE` above. The staff lists and the bot are not
      // lists of the group's people, so neither is capped nor counted.
      const runsGroup = canModerate(access) || access.viewerIsStaff;
      const peopleList = query.role !== "admin" && query.role !== "moderator" && bots !== "only";
      const capped = !runsGroup && peopleList && effectiveRole(access) === null;
      if (capped && query.cursor) throw new Problem("notFound");
      const pageLimit = capped ? Math.min(limit, NON_MEMBER_PAGE) : limit;

      const fingerprint = cursorFingerprint(
        "groupMembers",
        access.groupId,
        query.status ?? "active",
        query.role ?? "",
        query.q ?? "",
        // `rank`: the cursor carries the leading rank since admins first, so
        // one minted before that is refused rather than paging the new order.
        query.sort === "avatarFirst" ? "avatarFirst:rank" : "rank",
        ...(bots !== "exclude" ? [`bots:${bots}`] : []),
      );
      const after = query.cursor ? decodeCursor(query.cursor, fingerprint) : null;

      const page = await request.data(async (ctx) => {
        const result = await groupsRepo.listMembersPage(
          ctx,
          access.groupId,
          {
            ...(query.status !== undefined ? { status: query.status } : {}),
            ...(query.role !== undefined ? { role: query.role } : {}),
            ...(query.q !== undefined ? { search: query.q } : {}),
            avatarFirst: query.sort === "avatarFirst",
            bots,
          },
          { limit: pageLimit, after },
        );

        /**
         * THE VIRTUAL ROWS, and every condition on them is load-bearing.
         *
         * They have no membership id, so they have no cursor key: emitting
         * them on page two would repeat them, and letting them into the
         * keyset is impossible. They are also meaningless under a filter —
         * an inherited admin is neither pending nor banned nor searchable by
         * a `?q=` the query never ran against them.
         */
        const wantsInherited =
          query.includeInherited === true &&
          bots !== "only" &&
          after === null &&
          access.depth > 1 &&
          (query.status === undefined || query.status === "active") &&
          query.q === undefined &&
          (query.role === undefined || query.role === "admin");

        const virtual = wantsInherited
          ? (
              await groupsRepo.listInheritedAdmins(ctx, access.groupId)
            ).map((row) =>
              serializeInheritedAdmin(row, access.groupId, access, viewerId),
            )
          : [];

        return {
          rows: [
            ...virtual,
            ...result.rows.map((row) =>
              serializeMembership(row, access, viewerId, showAnswers),
            ),
          ].map((row) =>
            runsGroup || row.user.id === viewerId ? row : { ...row, joinedAt: null },
          ),
          people: result.rows.length,
          hasMore: capped ? false : result.hasMore,
          last: result.last,
        };
      });

      const preview = !query.cursor && query.q === undefined && pageLimit <= PREVIEW_ROWS;
      if (!runsGroup && peopleList && !preview && page.people > 0) {
        // On the primary, in a transaction of its own: see `chargePeopleRows`.
        const today = await withData(request.viewer, (ctx) =>
          peopleReadsRepo.chargePeopleRows(ctx, page.people),
        );
        if (today > PEOPLE_ROWS_PER_DAY) {
          request.log.warn(
            { userId: viewerId, groupId: access.groupId, today },
            "member list allowance exceeded",
          );
          throw new Problem("rateLimited", {
            message: t(groupMessages).memberListsPerDay(PEOPLE_ROWS_PER_DAY),
          });
        }
      }

      return okPage(
        page.rows,
        pageInfo({ limit: pageLimit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* the export */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/members/export",
    visibility: groupPeople,
    summary: "Hele medlemslisten som CSV.",
    description:
      "`text/csv`, unpaginated — the one collection in the surface that is " +
      "not cursor-paged, because a spreadsheet is a document and half a " +
      "spreadsheet is not one. ADMINS only; anonymous is `401` and every " +
      "other caller gets the same `404` every other admin-gated read in " +
      "this domain gives. Every cell " +
      "is quoted and a leading `=`, `+`, `-`, `@`, TAB or CR is prefixed with " +
      "an apostrophe (quirk G12): a display name is not a formula.",
    schema: { params: RefParams },
    response: { raw: "text/csv; charset=utf-8" },
    handler: async (request, reply) => {
      const { access } = requireGroupScope(request);
      if (!canAdminister(access)) throw new Problem("notFound");

      const rows = await request.data((ctx) =>
        groupsRepo.listAllActiveMembers(ctx, access.groupId),
      );

      /**
       * THE ID COLUMN REPLACES `Brugernavn`. O-22 deleted `username` from
       * the system — a Discourse artifact, generated at signup and shown to
       * nobody — and an export whose only identifier is a non-unique display
       * name cannot be reconciled with anything. `users.id` IS the identifier
       * (O-22's table), so it is what the spreadsheet carries.
       */
      const lines = [
        ["Id", "Navn", "Rolle", "Medlem siden"].map(csvCell).join(","),
        ...rows.map((m) =>
          [
            csvCell(String(m.userId)),
            csvCell(m.name),
            csvCell(ROLE_LABELS[m.role] ?? m.role),
            csvCell(m.joinedAt ? m.joinedAt.toISOString().slice(0, 10) : null),
          ].join(","),
        ),
      ];

      // Per-request, so the file lands in the reader's downloads under the
      // group's own name rather than under a constant.
      void reply.header(
        "content-disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(`${slugify(access.name)}-medlemmer.csv`)}`,
      );
      return `${lines.join("\r\n")}\r\n`;
    },
  });

  /* one of them */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/members/:userId",
    visibility: groupPeople,
    summary: "Ét medlemskab.",
    description:
      "Signed-in only, like the list (OSO-695). " +
      "The row, or `404`. `memberships_select` does the filtering, so a " +
      "membership the viewer may not see is absent rather than refused — " +
      "which is the same 404 a user who was never in this group gets.",
    schema: { params: MemberParams },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const viewerId = request.viewer.id;

      const membership = await request.data(async (ctx) => {
        const row = await groupsRepo.findMembership(
          ctx,
          access.groupId,
          request.params.userId,
        );
        if (!row) throw new Problem("notFound");
        /**
         * A PENDING or BANNED row is queue data: the same rule the list's
         * `?status=` filter applies, applied to the single read, or the gate
         * would be one URL wide.
         */
        if (row.status !== "active" && !canModerate(access) && row.userId !== viewerId) {
          throw new Problem("notFound");
        }
        return serializeMembership(
          row,
          access,
          viewerId,
          canReadApplicationAnswers(access),
        );
      });

      return ok(membership);
    },
  });

  /* joining */

  defineRoute(app, {
    method: "PUT",
    url: "/groups/:ref/membership",
    unverified: "allowed",
    // An organisation's vouch joins only the groups it runs (drizzle/0216).
    vouched: "subject",
    /**
     * THE PAGE RULE: applying to a private or Skjult group from its shell is
     * the product (§1.9, OSO-932).
     */
    visibility: groupExists,
    status: 201,
    summary: "Bliv medlem — eller ansøg, hvis gruppen godkender medlemmer.",
    description:
      "D10(b): the viewer's membership is a singleton at a fixed address, so " +
      "this is a PUT and carries no `Idempotency-Key` — a second identical " +
      "call has nothing to duplicate and answers `201` with the same row. " +
      "A group that requires approval (every non-public one does) produces a " +
      "PENDING membership, which grants nothing at all. An INVITED person " +
      "joins straight in: no approval, no questions, no verification. An EXPIRED temporary " +
      "ban heals here, on the next attempt; a live one is `403`. Every " +
      "question the group asks must be answered.",
    schema: { params: RefParams, body: JoinGroupBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      // An organisation joins only as an admin, by a group admin's invitation (drizzle/0215).
      if (user.isOrganisation) throw new Problem("forbidden", { message: t(organisationMessages).adminOnly });
      const { access } = requireGroupScope(request);
      const body = request.body;

      /**
       * OSO-1577: an unverified person's join is KEPT, not made. Committed
       * first, in its own transaction: the refusal below would roll it back.
       * A press that changes nothing (already a member, already applied) and
       * a live ban go on to the ordinary path, which answers them as it does.
       */
      const held = await request.data(async (ctx) => {
        if (!(await isHeldBack(ctx, user.id))) return false;
        // What the join itself would refuse is refused now, by the same
        // checks, and the questions are asked exactly when it would ask them.
        const { admitting, needsAnswers } = await admission(ctx, access, user.id);
        if (!admitting) return false;
        await identityVerificationRepo.holdJoin(ctx, {
          userId: user.id,
          groupId: access.groupId,
          kind: "join",
          applicationAnswers: needsAnswers ? answersFor(access, body.applicationAnswers) : null,
        });
        return true;
      });
      if (held) throw new Problem("joinHeld");

      const membership = await request.data((ctx) =>
        requestMembership(ctx, access, user.id, body.applicationAnswers),
      );

      return ok(membership);
    },
  });

  /* leaving */

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref/membership",
    unverified: "allowed",
    visibility: groupExists,
    summary: "Forlad gruppen.",
    description:
      "204. A PENDING application is withdrawn the same way, and so is a " +
      "join kept until the caller is verified (OSO-1577): then ONLY the kept " +
      "join is dropped, `204`, and an invitation beside it stays pending. The LAST " +
      "ADMIN cannot leave: `409 lastAdmin`, which is the guard G11 put on " +
      "role changes and never put here — the legacy route let an admin walk " +
      "out of their own group and strand it with no way back short of a " +
      "database console. A BANNED member cannot leave (`403`): deleting the " +
      "row was a way back in. An EXPELLED person (a rejected applicant too) " +
      "has nothing to leave: `204`, their application answers are removed and " +
      "the row stays, because the invite link refuses on it (OSO-1194). " +
      "A SUSPENDED member may leave, and cannot rejoin until the suspension " +
      "ends (OSO-1105). An INVITED person declines the invitation here " +
      "(OSO-1505): the row goes and the invitation is declined.",
    schema: { params: RefParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);

      await request.data(async (ctx) => {
        const membership = await groupsRepo.findMembership(
          ctx,
          access.groupId,
          user.id,
        );
        /**
         * OSO-1577: a join KEPT for an unverified person is withdrawn here
         * (otherwise leaving, then verifying, would walk them back in), AND
         * IT IS ALL THAT IS WITHDRAWN: the clients' "Fortryd" undoes the wish,
         * so an invitation that sits beside it (its `invited` row) stays
         * pending. Declining that is a second press, with nothing kept.
         */
        if (await identityVerificationRepo.deleteHeldJoinFor(ctx, user.id, access.groupId)) return;
        if (!membership) throw new Problem("notFound");

        /**
         * The rules — G11's last-admin guard (an inherited parent admin can
         * still administer the group, so their departure strands nothing),
         * the ban that IS the row (OSO-1105), and leaving while suspended —
         * live in `modules/groups/leave.ts`, which the verification rules use
         * too (contracts §6).
         */
        // OSO-1452 (D8): leaving also leaves every members-only group below,
        // which the database does (drizzle/0135). Read before and after, so
        // the connected apps hear of each membership that ended.
        const before = await groupsRepo.memberRowsInSubtree(ctx, user.id, access.groupId);
        const outcome = await leaveGroup(ctx, membership, { parentAdmin: access.parentAdmin });
        // OSO-1505: Afvis in the side menu. The row went; the invitation is declined too.
        if (membership.status === "invited" && outcome === "left") {
          await authRepo.declinePendingInvitesForUser(ctx, access.groupId, user.id);
        }
        if (outcome === "lastAdmin") throw new Problem("lastAdmin");
        if (outcome === "banned") {
          throw new Problem("forbidden", { message: t(groupMessages).bannedFromGroup });
        }
        if (outcome === "notFound") throw new Problem("notFound");
        // A member left (not an application withdrawn): contracts §5.
        if (membership.status === "active") {
          await onMembershipChanged(ctx, {
            groupId: access.groupId,
            userId: user.id,
            change: "left",
            source: "manual",
          });
        }
        const after = await groupsRepo.memberRowsInSubtree(ctx, user.id, access.groupId);
        for (const groupId of groupsLost(before, after, { onlyActive: true })) {
          if (groupId === access.groupId) continue;
          await onMembershipChanged(ctx, { groupId, userId: user.id, change: "left", source: "manual" });
        }
      });
    },
  });

  /* preferences */

  defineRoute(app, {
    method: "PATCH",
    url: "/groups/:ref/membership",
    unverified: "allowed",
    visibility: groupExists,
    summary:
      "Mine indstillinger for gruppen: favorit, i mit feed, flag-notifikationer, besøgt, velkomsthilsen.",
    description:
      "Three legacy verbs merge here (§2.14): `PUT …/favourite` (a TOGGLE " +
      "with no body — two tabs toggling twice left it in whichever state the " +
      "race decided), `GET …/moderation/notify` and `PUT …/moderation/notify`. " +
      "ONE conditional UPDATE with `status = 'active'` in the WHERE clause " +
      "(quirk SG6/S4), so a pending applicant, a banned member and an " +
      "inherited parent admin with no row of their own all get `404`. " +
      "`hasVisited: true` is what CLEARS THE UNREAD BADGE — §1.6 forbids a " +
      "GET with side effects, so the stamp the old by-slug read did on the " +
      "way past is an explicit act here. `welcomeDismissed: true` closes the " +
      "group's welcome greeting, which is what turns " +
      "`Group.viewerMembership.showWelcome` false; there is no verb that " +
      "opens it again.",
    schema: { params: RefParams, body: UpdateMembershipBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const body = request.body;

      /**
       * The moderation mailbox is a moderator's. A denied WRITE on a group
       * the caller can see is a 403 (§1.5) — and it is the same predicate
       * `Group.can.moderate` publishes, so a client that renders the switch
       * from that boolean cannot reach this.
       */
      if (body.notifyOnFlags !== undefined && !canModerate(access)) {
        throw new Problem("forbidden", {
          message: t(groupMessages).onlyModeratorsFlagNotifications,
        });
      }

      const membership = await request.data(async (ctx) => {
        const row = await groupsRepo.setMembershipPreferences(
          ctx,
          access.groupId,
          user.id,
          {
            ...(body.isFavourite !== undefined ? { isFavourite: body.isFavourite } : {}),
            ...(body.hiddenFromFeed !== undefined ? { hiddenFromFeed: body.hiddenFromFeed } : {}),
            ...(body.notifyOnFlags !== undefined
              ? { notifyOnFlags: body.notifyOnFlags }
              : {}),
            ...(body.hasVisited ? { visitedNow: true } : {}),
            ...(body.welcomeDismissed ? { welcomeDismissedNow: true } : {}),
          },
        );
        if (!row) throw new Problem("notFound");
        return serializeMembership(row, access, user.id, true);
      });

      return ok(membership);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/group-order",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Gem rækkefølgen af mine grupper i menuen.",
    description:
      "The WHOLE order, top first — `GET /groups?member=me&sort=personal` " +
      "reads it back. Groups left out, and groups joined later, follow the " +
      "listed ones (favourites first, then by when they were joined). An id " +
      "the viewer is not an active member of is ignored rather than refused: " +
      "a group left in another tab must not make the save fail.",
    schema: { body: GroupOrderBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      await request.data((ctx) => groupsRepo.setGroupOrder(ctx, user.id, request.body.groupIds));
    },
  });

  /* the four verbs */

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/members/:userId/approve",
    visibility: groupExists,
    summary: "Godkend en ansøgning.",
    description:
      "MODERATORS and up (§2.4) — and the write really lands, because " +
      "drizzle/0017 gave the policy a moderator arm (ruling O-20a). The " +
      "applicant is notified. No pending application: `404`. Below the gate " +
      "the answer is ONE `403`, decided before the row is read — see " +
      "`gateOr403`.",
    schema: { params: MemberParams },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;

      // CAPABILITY BEFORE STATE — see `gateOr403` below. A caller who does
      // not moderate here is refused before the row is read.
      gateOr403(canModerate(access));

      const membership = await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        if (!canActOnMembership(access, target)) throw refuse();
        if (!canApprove(access, target)) throw new Problem("notFound");

        const changed = await groupsRepo.updateMembership(ctx, target.id!, {
          status: "active",
          joinedAt: new Date(),
        });
        // The row is there and the UPDATE touched nothing: RLS refused. Say
        // so, rather than reading back a stale row and reporting success.
        if (!changed) throw new Problem("forbidden");

        await notifyMembershipApproved(ctx, {
          groupId: access.groupId,
          userId,
          actorId: actor.id,
        });
        return reread(ctx, access, userId, actor.id);
      });

      return ok(membership);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/members/:userId/reject",
    visibility: groupExists,
    summary: "Afvis en ansøgning.",
    description:
      "MODERATORS and up. The row is NOT deleted (the legacy handler deleted " +
      "it and answered `{success:true}`): it becomes `expelled` with the " +
      "reason, which is a real Membership to return, an audit trail, and the " +
      "state a rejected applicant is already in — `expelled` means 'not a " +
      "member, may apply again'. See the note on `MembershipSchema`. Below the " +
      "gate: one `403`, whatever the target's state.",
    schema: { params: MemberParams, body: RejectMemberBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;

      gateOr403(canModerate(access));

      const membership = await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        if (!canActOnMembership(access, target)) throw refuse();
        if (!canReject(access, target)) throw new Problem("notFound");

        const changed = await groupsRepo.updateMembership(ctx, target.id!, {
          status: "expelled",
          // As the ban and the expulsion (OSO-1194): a removal leaves no role.
          role: "member",
          joinedAt: null,
          banReason: request.body.reason ?? null,
        });
        if (!changed) throw new Problem("forbidden");
        return reread(ctx, access, userId, actor.id);
      });

      return ok(membership);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/members/:userId/ban",
    visibility: groupExists,
    summary: "Udeluk et medlem permanent — eller suspendér dem i et antal dage.",
    description:
      "THE MERGE (§4, settles SQ 15): `POST …/ban` and `POST …/temp_ban` " +
      "were two routes calling one implementation, differing only in whether " +
      "the duration was required. `untilDays` absent or null means a " +
      "PERMANENT ban. With `untilDays` it is a SUSPENSION (OSO-1105): the " +
      "member stays `active` — listed, reading, signing up for events — and " +
      "may not post, comment, react or vote until `suspendedUntil`. Only an " +
      "active plain member can be suspended (`can.suspend`); anybody else is " +
      "`422`, a moderator or admin with the instruction to change the role " +
      "first. The member is notified. You cannot ban yourself (`422`). Below " +
      "the gate: one `403`, whatever the target's state.",
    schema: { params: MemberParams, body: BanMemberBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;
      const body = request.body;

      gateOr403(canModerate(access));
      // Self-refusal comes second and reads nothing: it is a property of the
      // CALLER, so it cannot say anything about the target either.
      if (userId === actor.id) {
        throw new Problem("validationFailed", {
          message: t(groupMessages).cannotBanSelf,
        });
      }

      const membership = await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        if (!canBan(access, target, actor.id)) throw refuse();

        if (body.untilDays != null) {
          if (target.status !== "active") {
            throw new Problem("validationFailed", {
              message: t(groupMessages).suspendOnlyActive,
            });
          }
          if (target.role !== "member") {
            throw new Problem("validationFailed", {
              message: t(groupMessages).cannotSuspendStaff,
            });
          }
          const until = new Date(Date.now() + body.untilDays * 24 * 60 * 60 * 1000);
          const changed = await groupsRepo.updateMembership(ctx, target.id!, {
            suspendedUntil: until,
            suspensionReason: body.reason,
          });
          if (!changed) throw new Problem("forbidden");
          await notifyMembershipSuspended(ctx, {
            groupId: access.groupId,
            userId,
            until,
            reason: body.reason,
          });
          return reread(ctx, access, userId, actor.id);
        }

        const changed = await groupsRepo.updateMembership(ctx, target.id!, {
          status: "banned",
          // A ban takes the role with it (OSO-1194, drizzle/0118), so no way
          // back to `active` (rejoining, approval, an invitation, a healed
          // temp ban) hands one back. An admin gives it again on purpose.
          role: "member",
          bannedUntil: null,
          banReason: body.reason,
          suspendedUntil: null,
          suspensionReason: null,
        });
        if (!changed) throw new Problem("forbidden");
        return reread(ctx, access, userId, actor.id);
      });

      return ok(membership);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref/members/:userId/suspension",
    visibility: groupExists,
    summary: "Ophæv en suspension før tid.",
    description:
      "OSO-1105. The same people who may suspend (`can.liftSuspension`). The " +
      "member is told they can take part again. On the row of somebody who " +
      "LEFT while suspended it removes the row, so they may join again now. " +
      "No suspension in force: `409`. Below the gate: one `403`.",
    schema: { params: MemberParams },
    response: { noContent: true },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;

      gateOr403(canModerate(access));

      await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        if (!canActOnMembership(access, target)) throw refuse();
        if (!canLiftSuspension(access, target)) {
          throw new Problem("conflict", { message: t(groupMessages).notSuspended });
        }

        if (target.leftWhileSuspended) {
          if (!(await groupsRepo.deleteMembership(ctx, target.id))) {
            throw new Problem("forbidden");
          }
          // They may join again now — which is the news.
          await notifyMembershipSuspensionEnded(ctx, { groupId: access.groupId, userId, rejoin: true });
          return;
        }

        const changed = await groupsRepo.updateMembership(ctx, target.id, {
          suspendedUntil: null,
          suspensionReason: null,
        });
        if (!changed) throw new Problem("forbidden");
        await notifyMembershipSuspensionEnded(ctx, { groupId: access.groupId, userId });
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/members/:userId/expel",
    visibility: groupExists,
    summary: "Bortvis et medlem. De må ansøge igen.",
    description:
      "MODERATORS and up. The reason is REQUIRED here (§2.4) where the " +
      "legacy body had it optional — an expulsion with no stated reason is " +
      "the support ticket nobody can answer. You cannot expel yourself " +
      "(`422`). Below the gate: one `403`, whatever the target's state.",
    schema: { params: MemberParams, body: ExpelMemberBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;

      gateOr403(canModerate(access));
      if (userId === actor.id) {
        throw new Problem("validationFailed", {
          message: t(groupMessages).cannotExpelSelf,
        });
      }

      const membership = await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        if (!canExpel(access, target, actor.id)) throw refuse();

        const changed = await groupsRepo.updateMembership(ctx, target.id!, {
          status: "expelled",
          // So does an expulsion (OSO-1194): see the ban route.
          role: "member",
          joinedAt: null,
          bannedUntil: null,
          banReason: request.body.reason,
          suspendedUntil: null,
          suspensionReason: null,
        });
        if (!changed) throw new Problem("forbidden");
        return reread(ctx, access, userId, actor.id);
      });

      return ok(membership);
    },
  });

  /* the role */

  defineRoute(app, {
    method: "PATCH",
    url: "/groups/:ref/members/:userId",
    visibility: groupExists,
    summary: "Skift et medlems rolle.",
    description:
      "A named POST (`…/role`) becomes a PATCH on the membership (spec row " +
      "36). ADMINS ONLY — the one membership operation §2.4 withholds from " +
      "moderators, and drizzle/0017's policy agrees: a moderator's write " +
      "must leave the row a plain member's. Demoting the LAST admin is " +
      "`409 lastAdmin` (G11). Below the gate — a moderator included — the " +
      "answer is one `403`, whatever the target's state.",
    schema: { params: MemberParams, body: UpdateMemberBodySchema },
    response: { data: MembershipSchema },
    handler: async (request) => {
      const actor = request.optionalUser();
      if (!actor) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const userId = request.params.userId;
      const role = request.body.role;

      // ADMINS ONLY, and decided before the row is read — a moderator must not
      // learn from the 403/404 split whether a user id has a row here.
      gateOr403(canAdminister(access));

      const membership = await request.data(async (ctx) => {
        const target = await loadTarget(ctx, access.groupId, userId);
        // OSO-1105: a moderator cannot be suspended, so a suspended member
        // cannot be made one — lift the suspension first.
        if (target.status === "active" && target.suspendedUntil != null) {
          throw new Problem("validationFailed", {
            message: t(groupMessages).cannotPromoteSuspended,
          });
        }
        if (!canChangeRole(access, target)) throw new Problem("notFound");
        // An organisation is only ever a group's admin (drizzle/0215): remove it instead.
        if (role !== "admin" && (await organisationsRepo.isOrganisationAccount(ctx, userId))) {
          throw new Problem("validationFailed", { message: t(organisationMessages).adminOnly });
        }

        /**
         * G11, KEPT VERBATIM AND GENERALISED. The legacy guard fired only when
         * an admin demoted THEMSELVES; demoting the OTHER last admin strands
         * the group just as thoroughly, so the guard is on the count and not
         * on who is holding the mouse. An inherited parent admin keeps the
         * group administrable, which is why `parentAdmin` is consulted.
         */
        if (role !== "admin" && target.role === "admin") {
          const admins = await groupsRepo.countActiveAdmins(ctx, access.groupId);
          if (admins <= 1 && !access.parentAdmin) throw new Problem("lastAdmin");
        }

        const changed = await groupsRepo.updateMembership(ctx, target.id!, { role });
        if (!changed) throw new Problem("forbidden");
        return reread(ctx, access, userId, actor.id);
      });

      return ok(membership);
    },
  });
}

// Shared by the five write handlers

/**
 * The membership being acted on, or the 404 that says there is nothing here.
 *
 * `memberships_select` already hides the rows of a group the viewer may not
 * see, so "no such row" and "not yours to see" arrive as the same absence —
 * which is what D7 wants of them.
 */
async function loadTarget(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<MembershipRow> {
  const row = await groupsRepo.findMembership(ctx, groupId, userId);
  if (!row) throw new Problem("notFound");
  return row;
}

/**
 * A refused WRITE. 403, never 404 (§1.5): the caller is looking at a group
 * they can see — the guard let them past the EXISTENCE rule — and answering
 * 404 would invent a secret out of a group in front of them. It covers both
 * refusals the capabilities can produce ("you do not moderate here" and "a
 * moderator may not touch an admin's row"), because the reader's next step is
 * the same either way: ask an admin.
 */
function refuse(): Problem {
  return new Problem("forbidden", {
    message: t(groupMessages).cannotChangeMembership,
  });
}

/**
 * THE CAPABILITY GATE, RUN BEFORE THE TARGET ROW IS READ.
 *
 * This exists because of a leak, and the leak is worth stating so nobody
 * reorders these lines back. `approve` used to check the TARGET'S STATE first
 * (`status !== 'pending'` → 404) and the CALLER'S CAPABILITY second (→ 403).
 * `memberships_select` shows a PUBLIC group's pending and banned rows to any
 * viewer at all — that is why the single-member GET above carries its own
 * explicit guard — so a signed-in stranger could POST `…/approve` at one user
 * id after another and read the 403-vs-404 split off as "this person has an
 * application in". That is precisely the list `?status=pending` refuses those
 * same principals with a byte-identical 404 (rule 1 at the top of this file):
 * the gate, reopened one URL along.
 *
 * So the ORDER IS THE FIX, and it is the same order on all five named writes:
 *
 *   1. the caller's standing in the GROUP — nothing to do with the target;
 *   2. the caller's standing in the group is `false` → 403, always the same
 *      403, whether the target is pending, active, banned, or has no row and
 *      is not even a user;
 *   3. only then read the row, and only then let its state be visible.
 *
 * 403 rather than 404 because §1.5 keeps a denied WRITE a refusal: the guard
 * already let this caller see the group, and a 404 would invent a secret out
 * of something in front of them. What matters is not which code it is — it is
 * that it is ONE code, carrying nothing about the target. `canActOnMembership`
 * runs again inside, against the row, for the narrower half of the rule (a
 * moderator may not act on an admin's row); by then the caller moderates here,
 * and the roles in this group are already theirs to read.
 *
 * test/api-v1-memberships.test.ts, "one answer below the gate, whatever the
 * target is", asserts the whole matrix — five actions x six principals x four
 * target states — on the status AND the body.
 */
function gateOr403(allowed: boolean): void {
  if (!allowed) throw refuse();
}

/** The row as it is now, serialized for the actor who just changed it. */
async function reread(
  ctx: DataContext,
  access: Parameters<typeof serializeMembership>[1],
  userId: number,
  actorId: number,
) {
  const fresh = await groupsRepo.findMembership(ctx, access.groupId, userId);
  if (!fresh) throw new Problem("internalError");
  return serializeMembership(
    fresh,
    access,
    actorId,
    canReadApplicationAnswers(access),
  );
}

/**
 * WHO IS ASKING, AND EVERYTHING THAT REFUSES THEM BEFORE ANYTHING IS WRITTEN:
 * the group's own verification rule, a members-only sub-group whose parent
 * they are outside, a suspension still running. One function since OSO-1577,
 * because two callers need exactly this: the join itself
 * (`requestMembership`), and the route when it KEEPS an unverified person's
 * join, which must refuse now what the join would refuse later and ask for
 * answers exactly when the join would (`needsAnswers`).
 */
async function admission(ctx: DataContext, access: GroupScope["access"], userId: number) {
  // A double click: the second waits here and then replays (201, same row).
  await groupsRepo.lockMembershipJoin(ctx, access.groupId, userId);
  const wantsApproval = joinNeedsApproval(access);
  const existing = await groupsRepo.findMembership(ctx, access.groupId, userId);
  // Every branch below but a replay is a way in — an `invited`
  // placeholder, an expulsion, an expired ban — not only a first join.
  if (existing?.status !== "active" && existing?.status !== "pending") {
    await refuseReviewAccount(ctx, userId);
  }

  /**
   * A VERIFICATION THE GROUP REQUIRES (contracts §6) — checked wherever
   * this PUT would let somebody in: a first join, coming back after
   * leaving or being expelled, accepting an invitation, an expired ban
   * healing. Not for a row that is already active or pending (an
   * existing member is not re-examined by pressing the button again)
   * and not for a live ban, which refuses below on its own terms.
   *
   * OSO-1353: INVITED means a pending invitation bound to this account,
   * not the `invited` row alone: an open-link signup whose link was
   * revoked before activation keeps its row and was never invited.
   */
  const invite =
    existing?.status === "invited" && !existing.leftWhileSuspended
      ? await authRepo.findPendingInviteForUser(ctx, access.groupId, userId)
      : null;
  const admitting =
    existing == null ||
    existing.leftWhileSuspended ||
    existing.status === "expelled" ||
    existing.status === "invited" ||
    (existing.status === "banned" &&
      existing.bannedUntil != null &&
      existing.bannedUntil <= new Date());
  // An invitation is deliberately not gated, here (OSO-1353) or where
  // it is redeemed by token: the admin chose this person (see
  // modules/groups/join.ts and src/modules/interop/README.md).
  if (admitting && !invite) await requireVerification(ctx, access.groupId);
  /**
   * OSO-1452 (D4): a members-only sub-group admits its parent's members
   * only. The guard (drizzle/0135) would refuse the row anyway; this
   * says why. Only platform staff can reach the page from outside.
   */
  if (admitting && !audienceAdmits(access)) {
    throw new Problem("parentMembershipRequired");
  }

  /**
   * SOMEBODY WHO LEFT WHILE SUSPENDED (OSO-1105, drizzle/0107). Until the
   * suspension runs out they cannot come back — that is what stops
   * leave-and-rejoin from cutting it short. After it, they are just
   * somebody who left, and join the way anybody who left joins: the row
   * goes, and approval applies again.
   */
  if (existing?.leftWhileSuspended && existing.suspendedUntil != null) {
    throw new Problem("forbidden", {
      message: t(groupMessages).rejoinAfterSuspension(formatSuspensionEnd(existing.suspendedUntil)),
    });
  }
  /**
   * The questions are for an APPLICATION. An invitation lets them straight
   * in, and so does an expired ban on somebody the group had admitted
   * (`joinedAt`); neither is asked anything below.
   */
  const needsAnswers =
    admitting &&
    wantsApproval &&
    !invite &&
    !(existing?.status === "banned" && existing.joinedAt != null && !existing.leftWhileSuspended);
  return { existing, invite, admitting, wantsApproval, needsAnswers };
}

/**
 * THE JOIN BUTTON: `PUT /groups/{ref}/membership` for `userId`, who is the
 * transaction's viewer. A function since OSO-1577 so that a join kept for an
 * unverified person runs through exactly this once they are verified
 * (`verification-completion.ts`).
 */
export async function requestMembership(
  ctx: DataContext,
  access: GroupScope["access"],
  userId: number,
  applicationAnswers: Record<string, string> | undefined,
): Promise<z.infer<typeof MembershipSchema>> {
  const { existing, invite, admitting, wantsApproval } = await admission(ctx, access, userId);
  // OSO-1577: the route keeps an unverified person's join before it gets
  // here; this is the backstop for any other caller, and for the branches
  // below that change an existing row rather than insert one.
  if (admitting) await identityVerificationRepo.refuseHeldBack(ctx, userId);

  if (existing?.leftWhileSuspended) {
    // Their suspension has run out (`admission` refused otherwise): they are
    // somebody who left, and the row goes so that approval applies again.
    await groupsRepo.deleteMembership(ctx, existing.id);
  } else if (existing) {
    const before = existing.status;

    if (
      existing.status === "banned" &&
      existing.bannedUntil != null &&
      existing.bannedUntil <= new Date()
    ) {
      /**
       * An expired temporary ban restores itself on the next attempt.
       * Deliberately here and not on a sweep: nothing else asks.
       *
       * IT RESTORES; IT DOES NOT ADMIT. `canBan` has no status
       * precondition, on purpose — a PENDING applicant and an `invited`
       * placeholder are as bannable as a member — so healing every
       * banned row to `active` would make a moderator's temporary ban a
       * way THROUGH the approval queue: apply, get temp-banned, come
       * back a day later a full member of a private group nobody
       * approved you for. `joined_at` is the only admission this table
       * records (set on a join and on an approval, never on a pending
       * row, and cleared by expel and reject), so it is what decides.
       * Someone the group never admitted goes back to the queue —
       * questions and all — exactly as the `expelled`/`invited` branch
       * below already does.
       */
      const admit = existing.joinedAt != null || !wantsApproval;
      await groupsRepo.updateMembership(ctx, existing.id, {
        status: admit ? "active" : "pending",
        bannedUntil: null,
        banReason: null,
        // A restored member keeps the date they actually joined.
        joinedAt: admit ? (existing.joinedAt ?? new Date()) : null,
        ...(admit
          ? {}
          : { applicationAnswers: answersFor(access, applicationAnswers) }),
      });
    } else if (existing.status === "banned") {
      throw new Problem("forbidden", {
        message: t(groupMessages).bannedFromGroup,
      });
    } else if (invite) {
      // OSO-1353: an invitation lets them straight in, with no questions
      // and no approval, as accepting it by token does.
      await groupsRepo.updateMembership(ctx, existing.id, {
        status: "active",
        joinedAt: new Date(),
      });
      await authRepo.setInviteAccepted(ctx, invite.id, userId);
      await notifyInviteAccepted(ctx, {
        groupId: access.groupId,
        inviterId: invite.invitedById,
        accepterId: userId,
      });
    } else if (existing.status === "expelled" || existing.status === "invited") {
      await groupsRepo.updateMembership(ctx, existing.id, {
        status: wantsApproval ? "pending" : "active",
        joinedAt: wantsApproval ? null : new Date(),
        banReason: null,
        ...(wantsApproval
          ? { applicationAnswers: answersFor(access, applicationAnswers) }
          : {}),
      });
    }

    const fresh = await groupsRepo.findMembership(ctx, access.groupId, userId);
    if (!fresh) throw new Problem("internalError");
    /**
     * The admins hear about it EXACTLY ONCE, and only when the row
     * actually became pending — re-applying after an expulsion is a new
     * application, replaying the PUT is not (blocker F-2 / quirk S0-7:
     * the applicant cannot see the admins inside their own transaction,
     * which is why the producer does its own privileged lookup).
     */
    if (before !== "pending" && fresh.status === "pending") {
      await notifyMembershipRequested(ctx, {
        groupId: access.groupId,
        applicantId: userId,
      });
    }
    // Back in (an expired ban healed, an invitation or an expulsion
    // turned into a membership): the group's apps hear it (contracts §5).
    if (before !== "active" && fresh.status === "active") {
      await onMembershipChanged(ctx, {
        groupId: access.groupId,
        userId: userId,
        change: "joined",
        source: "manual",
      });
    }
    return serializeMembership(fresh, access, userId, true);
  }

  const joined = await joinGroup(ctx, access, userId, {
    applicationAnswers: wantsApproval
      ? answersFor(access, applicationAnswers)
      : null,
  });
  // Checked above already (`admitting`); joinGroup holds the line too.
  if (joined === "verificationRequired") await requireVerification(ctx, access.groupId);

  const fresh = await groupsRepo.findMembership(ctx, access.groupId, userId);
  if (!fresh) throw new Problem("internalError");
  return serializeMembership(fresh, access, userId, true);
}

/**
 * The application answers, checked against the questions the group actually
 * asks.
 *
 * ALL of them must be answered, non-empty — the legacy rule — and the refusal
 * names the MISSING QUESTIONS one field at a time rather than answering with
 * one sentence, so a form can mark them. Answers to questions the group does
 * not ask are dropped rather than stored: the questions are the schema.
 */
function answersFor(
  access: { applicationQuestions: string[] },
  given: Record<string, string> | undefined,
): Record<string, string> | null {
  const questions = access.applicationQuestions;
  if (questions.length === 0) return null;

  const answers = given ?? {};
  const missing: ProblemField[] = questions
    .map((question, index) => ({ question, index }))
    .filter(({ question }) => (answers[question] ?? "").trim() === "")
    .map(({ index }) => ({
      path: `applicationAnswers.${index}`,
      code: "validationFailed" as const,
      message: t(groupMessages).answerQuestion,
    }));
  if (missing.length > 0) {
    throw new Problem("validationFailed", {
      message: t(groupMessages).answerAllQuestions,
      fields: missing,
    });
  }

  return Object.fromEntries(questions.map((q) => [q, answers[q] ?? ""]));
}
