import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../../config.ts";
import type { DataContext } from "../../data/context.ts";
import { bannedIdentitiesRepo, identityVerificationRepo, supportActionsRepo, usersRepo, verifiedNamesRepo } from "../../data/index.ts";
import { AUTHENTICATED, defineRoute, STAFF } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { recordStaffAction, requireFreshTwoStep } from "../../modules/two-step/service.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import adminMessages from "../../messages/admin.ts";
import userMessages from "../../messages/users.ts";
import authMessages from "../../messages/auth.ts";
import { buildVerificationReplyEmail, emailsEnabled, sendEmailInTx } from "../../modules/mail/index.ts";
import { once, requestFingerprint, requireIdempotencyKey } from "../../http/idempotency.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { enqueue, QUEUES } from "../../modules/notifications/queue.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { notifyThetaVerified } from "../../modules/verification/alert.ts";
import { verificationPolicy } from "../../modules/verification/policy.ts";
import { isAdultByCpr } from "../../modules/auth/age.ts";
import {
  AdminUserVerificationSchema,
  AdminVerificationRequestSchema,
  AdminVerificationStatusSchema,
  CreateVerificationRequestBodySchema,
  GrantThetaVerificationBodySchema,
  MyIdentityVerificationSchema,
  SetVerificationRequestTagBodySchema,
  SupportActionBodySchema,
  VerificationAnnouncementSchema,
  VerificationCompletedSchema,
  VerificationReplyBodySchema,
  VerificationReplyTemplateSchema,
  VerificationRequestSchema,
  VerificationRequestTagSchema,
} from "../../schemas/identity-verification.ts";
import { AdminVerifiedNameBodySchema } from "../../schemas/verified-names.ts";
import { reportError } from "../../sentry.ts";
import { completeHeld } from "./verification-completion.ts";
import { defaultPick, legalNameWords } from "../../modules/users/legal-name.ts";

/**
 * MANDATORY VERIFICATION (OSO-1577): a person's own standing, the request for
 * the meeting, and the admin's side of "Verificeret af Theta".
 *
 * THE FALLBACK FOR PEOPLE WITHOUT MITID is a video meeting with us. The person
 * asks here (`POST /me/verification-request`: a reason, and their consent to
 * the CPR handling), the operator is told in the weekday morning mail and
 * arranges a time, and in the meeting the person holds a photo ID carrying the CPR number up to the
 * camera. The admin then types the number into `PUT /admin/users/{id}/
 * theta-verification`, which stores an HMAC of it and nothing else. The same
 * route, with a note and no number, verifies an account that has no CPR: a
 * test account, an App Store review account.
 *
 * THE CPR NUMBER IS NEVER STORED OR LOGGED. It arrives in a request body (the
 * access log carries no bodies, and Sentry's scrub deletes them:
 * src/sentry.ts), is normalised and hashed in the handler, and the plaintext
 * goes out of scope there. A malformed number is refused by the handler with
 * a sentence that does not repeat it, not by the schema, whose refusal would.
 *
 * THE ADMIN ROUTES ARE OPEN TO AN UNVERIFIED ADMIN (`unverified: "allowed"`),
 * the one place staff are excepted from the write gate: somebody has to be
 * able to grant the first verification on a deployment that has no MitID
 * (stage), and an admin who may verify anybody gains nothing by being allowed
 * to verify themselves.
 */

/** `users.admin` only, never the staff fold: a moderator does not handle CPR numbers. */
function requireAdmin(request: FastifyRequest): { id: number } {
  requireSiteAdmin(request);
  return request.requireUser();
}

/** Digits only. Null for anything that is not ten digits with a plausible date. */
export function normaliseCpr(input: string): string | null {
  const digits = input.replace(/[\s-]/g, "");
  if (!/^\d{10}$/.test(digits)) return null;
  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  return digits;
}

/**
 * A CPR NUMBER SOMEWHERE IN A TEXT, however it was typed: `0101901234`,
 * `010190-1234`, `010190 - 1234`, `01 01 90 1234`, `01.01.90-1234`, with a
 * hyphen or an en or em dash. The separators between digits are taken out
 * first; then it is ten digits standing alone (not part of a longer number,
 * so a fifteen-digit id is not one) whose first four are a day and a month.
 * That date test is what keeps a phone number with its country code out.
 */
export function looksLikeCpr(text: string): boolean {
  const squeezed = text.replace(/(?<=\d)[\s.\-\u2010-\u2015]+(?=\d)/g, "");
  for (const [, day, month] of squeezed.matchAll(/(?<!\d)(\d{2})(\d{2})\d{6}(?!\d)/g)) {
    const d = Number(day);
    const m = Number(month);
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) return true;
  }
  return false;
}

export function cprHash(secret: string, cpr: string): string {
  return createHmac("sha256", secret).update(cpr).digest("hex");
}

const iso = (d: Date | null): string | null => (d == null ? null : d.toISOString());

function wireRequest(row: { id: number; reason: string; createdAt: Date }) {
  return { id: row.id, reason: row.reason, createdAt: row.createdAt.toISOString() };
}

/** The `verification` stanza of the admin's person card (`GET /admin/users/lookup`). */
export async function adminUserVerification(
  ctx: DataContext,
  userId: number,
): Promise<z.infer<typeof AdminUserVerificationSchema>> {
  const [mitIdVerifiedAt, grant, request, support, verifiedName, mitidHash] = await Promise.all([
    identityVerificationRepo.mitIdVerifiedAt(ctx, userId),
    identityVerificationRepo.findLiveGrant(ctx, userId),
    identityVerificationRepo.findOpenRequest(ctx, userId),
    supportActionsRepo.supportStateOf(ctx, userId),
    verifiedNamesRepo.verifiedNameOf(ctx, userId),
    supportActionsRepo.mitidHashHeldBy(ctx, userId),
  ]);
  const granter =
    grant?.grantedById == null ? null : await usersRepo.findUserById(ctx, grant.grantedById);
  const mitidBanned = mitidHash != null && (await bannedIdentitiesRepo.isIdentityBanned(ctx, "mitid", mitidHash));
  // A handful of staff at most (the last 20 actions).
  const staffIds = [...new Set(support.log.flatMap((r) => (r.byId == null ? [] : [r.byId])))];
  const staff = new Map(
    (await Promise.all(staffIds.map((id) => usersRepo.findUserById(ctx, id))))
      .flatMap((u) => (u ? [[u.id, u] as const] : [])),
  );
  return {
    mitIdVerifiedAt: iso(mitIdVerifiedAt),
    theta: grant
      ? {
          grantedAt: grant.grantedAt.toISOString(),
          grantedBy: granter ? { id: granter.id, name: displayName(granter) } : null,
          note: grant.note,
          hasCpr: grant.cprHash != null,
        }
      : null,
    request: request ? wireRequest(request) : null,
    verifiedName: verifiedName ? { legalName: verifiedName.legalName, source: verifiedName.source } : null,
    nameChangesLeft: support.nameChangesLeft,
    mitidBanned,
    mitidReleasable: mitidHash != null && !mitidBanned,
    supportLog: support.log.map((r) => {
      const by = r.byId == null ? undefined : staff.get(r.byId);
      return {
        kind: r.kind,
        note: r.note,
        by: by ? { id: by.id, name: displayName(by) } : null,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

const AdminUserIdParams = z.object({
  id: z.coerce.number().int().positive().meta({ description: "User id" }),
});

/** A mail's text is stored as written, so a CPR number in it is refused, as in a note; without repeating it. */
function refuseCprIn(mail: { subject: string; body: string }): void {
  const fields = (["subject", "body"] as const)
    .filter((path) => looksLikeCpr(mail[path]))
    .map((path) => ({ path, code: "validationFailed" as const, message: t(adminMessages).verificationReplyHasCpr }));
  if (fields.length > 0) throw new Problem("validationFailed", { fields });
}

const RequestIdParams = z.object({ id: z.coerce.number().int().positive() });

export async function identityVerificationRoutes(app: FastifyInstance): Promise<void> {
  /* the person's own side */

  defineRoute(app, {
    method: "GET",
    url: "/me/verification",
    visibility: AUTHENTICATED,
    summary: "Din verificering, og hvad der venter på den.",
    description:
      "OSO-1577. Whether the caller is verified and how (`mitid` wins over " +
      "`theta`), the rule (`requiredFrom`, `enforced`, as on `Me.verification`), " +
      "their open request for the meeting, and what is kept until they are " +
      "verified: the joins (`heldJoins`, a Skjult group they hold a link to " +
      "included), the launch page's groups (`heldGroupCreations`) and the " +
      "group conversations whose invite link they followed " +
      "(`heldConversationJoins`, OSO-1713).",
    response: { data: MyIdentityVerificationSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      const result = await request.data(async (ctx) => {
        const [method, mitIdVerifiedAt, grant, open, joins, creations, conversationJoins] = await Promise.all([
          identityVerificationRepo.methodOf(ctx, viewer.id),
          identityVerificationRepo.mitIdVerifiedAt(ctx, viewer.id),
          identityVerificationRepo.findLiveGrant(ctx, viewer.id),
          identityVerificationRepo.findOpenRequest(ctx, viewer.id),
          identityVerificationRepo.listOwnHeldJoins(ctx),
          identityVerificationRepo.listHeldGroupCreations(ctx, viewer.id),
          identityVerificationRepo.listOwnHeldConversationJoins(ctx),
        ]);
        return {
          isVerified: method !== null,
          // A bot's, and an organisation's vouch (drizzle/0217): verified, no person badge.
          method: method === "mitid" || method === "theta" ? method : null,
          ...verificationPolicy(),
          mitIdVerifiedAt: iso(mitIdVerifiedAt),
          thetaVerifiedAt: iso(grant?.grantedAt ?? null),
          request: open ? wireRequest(open) : null,
          heldJoins: joins.map((h) => ({
            group: groupSummary({ id: h.groupId, name: h.groupName }),
            createdAt: h.createdAt.toISOString(),
          })),
          heldGroupCreations: creations.map((c) => ({ id: c.id, groupName: c.groupName })),
          heldConversationJoins: conversationJoins.map((h) => ({
            conversation: { id: h.conversationId, name: h.name },
            createdAt: h.createdAt.toISOString(),
          })),
        };
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/verification-request",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Bed om et videomøde for at blive verificeret af Theta.",
    description:
      "OSO-1577: for somebody without MitID. `reason` says why; `consent` " +
      "must be `true` (Theta sees the CPR number in the meeting and stores " +
      "only a one-way code of it) and its time is recorded. The operator is " +
      "told in the weekday morning mail and arranges the meeting by e-mail. One open request per " +
      "account: a second is `409 conflict`, as is asking when already verified.",
    schema: { body: CreateVerificationRequestBodySchema },
    response: { data: VerificationRequestSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      const created = await request.data(async (ctx) => {
        // An organisation's vouch (drizzle/0217) is no reason not to meet Theta.
        const method = await identityVerificationRepo.methodOf(ctx, viewer.id);
        if (method !== null && method !== "organisation") {
          throw new Problem("conflict", { message: t(authMessages).alreadyVerified });
        }
        /**
         * The reason is stored and mailed to the operator as written, so a
         * CPR number in it would be both. We see the number in the meeting
         * and nowhere before; refused kindly, without repeating it.
         */
        if (looksLikeCpr(request.body.reason)) {
          throw new Problem("validationFailed", {
            fields: [
              { path: "reason", code: "validationFailed", message: t(authMessages).verificationReasonHasCpr },
            ],
          });
        }
        const row = await identityVerificationRepo.createRequest(ctx, {
          userId: viewer.id,
          reason: request.body.reason,
        });
        if (!row) throw new Problem("conflict", { message: t(authMessages).verificationRequestOpen });
        return row;
      });
      // The operator hears in the weekday morning mail (`notifications/operator-digest.ts`).
      return ok(wireRequest(created));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/verification/complete-held",
    visibility: AUTHENTICATED,
    // Their own; what runs for a vouch is its groups' joins only (`completeHeld`).
    vouched: "anywhere",
    summary: "Gennemfør det, der ventede på din verificering.",
    description:
      "OSO-1577. Being verified runs the kept joins and group creations at " +
      "once; this runs whatever is still kept, for a client that finds some " +
      "on `GET /me/verification` while no longer held back: verified (the " +
      "first run was interrupted), or the rule is not enforced (the date was " +
      "cleared or moved). A held-back caller gets the write gate's `403 " +
      "identityVerificationRequired`. Answers what it did.",
    response: { data: VerificationCompletedSchema },
    handler: async (request) => {
      const viewer = request.requireUser();
      // Not while they are held back. With the rule off (the date cleared or
      // moved forward) nobody is, and what was kept is theirs to run.
      if (await request.data((ctx) => identityVerificationRepo.isHeldBack(ctx, viewer.id))) {
        throw new Problem("identityVerificationRequired");
      }
      return ok(await completeHeld(viewer.id, request.log));
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/held-group-creations/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fortryd et fællesskab, der venter på din verificering.",
    description:
      "OSO-1577. A group asked for on the launch page while unverified is " +
      "kept and made on verification; this drops it instead (`id` from " +
      "`GET /me/verification`'s `heldGroupCreations`). The caller's own " +
      "only; anything else is `404`. A kept JOIN is dropped by leaving: " +
      "`DELETE /groups/{ref}/membership`.",
    schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    response: { noContent: true },
    handler: async (request) => {
      const viewer = request.requireUser();
      const dropped = await request.data((ctx) =>
        identityVerificationRepo.deleteOwnHeldGroupCreation(ctx, viewer.id, request.params.id),
      );
      if (!dropped) throw new Problem("notFound");
    },
  });

  /* the admin's side */

  defineRoute(app, {
    method: "GET",
    url: "/admin/verification",
    visibility: STAFF,
    tier: "internal",
    summary: "Status for obligatorisk verificering.",
    description:
      "Site admins only (OSO-1577). The rule as configured, whether a grant " +
      "may carry a CPR number, how many people are not verified, and the " +
      "announcement mail for the current date once it has been sent.",
    response: { data: AdminVerificationStatusSchema },
    handler: async (request) => {
      requireAdmin(request);
      const policy = verificationPolicy();
      const result = await request.data(async (ctx) => {
        const [unverifiedCount, announcementRecipientCount, sent] = await Promise.all([
          identityVerificationRepo.countUnverified(ctx),
          identityVerificationRepo.countAnnouncementRecipients(ctx),
          policy.requiredFrom == null
            ? null
            : identityVerificationRepo.findAnnouncement(ctx, policy.requiredFrom),
        ]);
        return {
          ...policy,
          cprConfigured: config().verificationCprHmacSecret != null,
          unverifiedCount,
          announcementRecipientCount,
          announcement: sent
            ? {
                requiredFrom: sent.requiredFrom,
                sentAt: sent.sentAt.toISOString(),
                recipientCount: sent.recipientCount,
              }
            : null,
        };
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/verification-requests",
    visibility: STAFF,
    tier: "internal",
    summary: "Åbne anmodninger om et verificeringsmøde.",
    description:
      "Site admins only (OSO-1577). Every open request, oldest first, with " +
      "who asks, their address (the meeting is arranged by e-mail) and their " +
      "reason, how it is sorted (`tag`) and what has been answered " +
      "(`replies`). A request closes when the person is granted, verifies with " +
      "MitID, or the request is dismissed.",
    response: { data: z.array(AdminVerificationRequestSchema) },
    handler: async (request) => {
      requireAdmin(request);
      const { rows, replies } = await request.data(async (ctx) => ({
        rows: await identityVerificationRepo.listOpenRequests(ctx),
        replies: await identityVerificationRepo.listRepliesToOpenRequests(ctx),
      }));
      const repliesOf = new Map<number, typeof replies>();
      for (const r of replies) repliesOf.set(r.requestId, [...(repliesOf.get(r.requestId) ?? []), r]);
      return ok(
        rows.map((r) => ({
          id: r.id,
          user: { id: r.userId, name: displayName({ id: r.userId, name: r.name }), email: r.email },
          reason: r.reason,
          consentAt: r.consentAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
          tag: r.tag,
          replies: (repliesOf.get(r.id) ?? []).map((reply) => ({
            id: reply.id,
            subject: reply.subject,
            body: reply.body,
            sentAt: reply.createdAt.toISOString(),
            repliedBy:
              reply.byId == null ? null : { id: reply.byId, name: displayName({ id: reply.byId, name: reply.byName }) },
          })),
        })),
      );
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/verification-requests/:id/tag",
    visibility: STAFF,
    tier: "internal",
    summary: "Sortér en anmodning om et verificeringsmøde.",
    description:
      "Site admins only. What stands in the way of MitID for this person, or " +
      "`null` to take the tag off. The person is not told. 404 for an unknown " +
      "or closed request.",
    schema: { params: RequestIdParams, body: SetVerificationRequestTagBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      requireAdmin(request);
      const found = await request.data((ctx) =>
        identityVerificationRepo.setRequestTag(ctx, request.params.id, request.body.tag),
      );
      if (!found) throw new Problem("notFound");
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/verification-requests/:id/reply",
    visibility: STAFF,
    tier: "internal",
    summary: "Svar på en anmodning om et verificeringsmøde.",
    description:
      "Site admins only. Mails `subject` and `body` to the person, quoting " +
      "their reason, and keeps the reply on the request. The request STAYS " +
      "OPEN: a reply verifies nobody. Their answer goes to Theta's shared " +
      "inbox, not to the admin. Queued in the same transaction, so a kept " +
      "reply is a mail on its way. `Idempotency-Key` is required. 404 for an " +
      "unknown or closed request, `422 emailDisabled` while mail is off.",
    schema: { params: RequestIdParams, body: VerificationReplyBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const admin = requireAdmin(request);
      const id = request.params.id;
      const { subject, body } = request.body;
      refuseCprIn(request.body);
      const key = requireIdempotencyKey(request);
      await request.data((ctx) =>
        once(ctx, { userId: admin.id, key, requestHash: requestFingerprint(request), status: 204 }, async () => {
          const to = await identityVerificationRepo.findOpenRequestForReply(ctx, id);
          if (!to) throw new Problem("notFound");
          if (!emailsEnabled()) throw new Problem("emailDisabled");
          await sendEmailInTx(
            ctx,
            withLocale(to.locale, () =>
              buildVerificationReplyEmail({
                to: to.email,
                recipientName: to.name?.trim() || null,
                subject,
                body,
                original: to.reason,
                replyTo: config().THETA_EMAIL_REPLY_TO,
              }),
            ),
            request.log,
          );
          await identityVerificationRepo.addRequestReply(ctx, { requestId: id, subject, body, repliedById: admin.id });
          return null;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/verification-reply-templates",
    visibility: STAFF,
    tier: "internal",
    summary: "Standardsvarene på anmodninger om et verificeringsmøde.",
    description: "Site admins only. One standard reply per tag.",
    response: { data: z.array(VerificationReplyTemplateSchema) },
    handler: async (request) => {
      requireAdmin(request);
      return ok(await request.data((ctx) => identityVerificationRepo.listReplyTemplates(ctx)));
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/verification-reply-templates/:tag",
    visibility: STAFF,
    tier: "internal",
    summary: "Ret et standardsvar.",
    description: "Site admins only. The new text is what every admin starts from; replies already sent keep theirs.",
    schema: { params: z.object({ tag: VerificationRequestTagSchema }), body: VerificationReplyBodySchema },
    response: { data: VerificationReplyTemplateSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      refuseCprIn(request.body);
      const saved = await request.data((ctx) =>
        identityVerificationRepo.saveReplyTemplate(ctx, {
          tag: request.params.tag,
          ...request.body,
          updatedById: admin.id,
        }),
      );
      return ok(saved);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/verification-requests/:id/dismiss",
    unverified: "allowed",
    visibility: STAFF,
    tier: "internal",
    summary: "Afvis en anmodning om et verificeringsmøde.",
    description:
      "Site admins only (OSO-1577). Closes the request without verifying " +
      "anybody: the person never came, or it was not a real request. They " +
      "may ask again. 404 for an unknown or already closed request.",
    schema: { params: RequestIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const admin = requireAdmin(request);
      const closed = await request.data((ctx) =>
        identityVerificationRepo.dismissRequest(ctx, request.params.id, admin.id),
      );
      if (!closed) throw new Problem("notFound");
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/theta-verification",
    unverified: "allowed",
    visibility: STAFF,
    tier: "internal",
    summary: "Giv en bruger \"Verificeret af Theta\".",
    description:
      "Site admins only (OSO-1577). `cpr`: the CPR number read off the " +
      "person's photo ID in the meeting; an HMAC of it is stored, never the " +
      "number, and a number that already verifies ANOTHER account is `409 " +
      "cprAlreadyBound`, naming that account. Without `cpr`, a `note` is " +
      "required and says why (a test account, an App Store review account, " +
      "somebody with no Danish CPR). Theta is 18+: an under-18 CPR is `422`, and " +
      "without a CPR that holds a birthdate `confirmedAdult` must be true. " +
      "Either way the grant records who gave " +
      "it and when, never expires, and closes the person's open request. " +
      "What was kept for them (joins, launch-page groups) is run at once. " +
      "`409 conflict` when they already hold a grant; `422 " +
      "integrationNotConfigured` for a `cpr` on a deployment without " +
      "`THETA_VERIFICATION_CPR_HMAC_SECRET`. Answers the person's " +
      "verification as `GET /admin/users/lookup` shows it.",
    schema: { params: AdminUserIdParams, body: GrantThetaVerificationBodySchema },
    response: { data: AdminUserVerificationSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      requireFreshTwoStep(request);
      const userId = request.params.id;
      const note = request.body.note?.trim() || null;

      let hash: string | null = null;
      let adultByCpr: boolean | null = null;
      if (request.body.cpr !== undefined && request.body.cpr.trim() !== "") {
        const secret = config().verificationCprHmacSecret;
        if (secret == null) {
          throw new Problem("integrationNotConfigured", {
            message: t(adminMessages).verificationCprNotConfigured,
          });
        }
        const cpr = normaliseCpr(request.body.cpr);
        if (cpr == null) {
          throw new Problem("validationFailed", {
            fields: [
              { path: "cpr", code: "validationFailed", message: t(adminMessages).verificationCprInvalid },
            ],
          });
        }
        // Theta is 18+ (vilkår for brug): read from the CPR's birthdate.
        adultByCpr = isAdultByCpr(cpr);
        if (adultByCpr === false) {
          throw new Problem("validationFailed", {
            fields: [{ path: "cpr", code: "validationFailed", message: t(adminMessages).verificationUnderage }],
          });
        }
        hash = cprHash(secret, cpr);
      }
      /**
       * THE NOTE IS STORED AS WRITTEN, so a CPR number typed into it (the
       * wrong field, or "cpr 010190-1234 set i møde") would sit in the
       * database in plaintext. Refused, without repeating it.
       */
      if (note != null && looksLikeCpr(note)) {
        throw new Problem("validationFailed", {
          fields: [
            { path: "note", code: "validationFailed", message: t(adminMessages).verificationNoteHasCpr },
          ],
        });
      }
      if (hash == null && note == null) {
        throw new Problem("validationFailed", {
          fields: [
            { path: "note", code: "validationFailed", message: t(adminMessages).verificationNoteRequired },
          ],
        });
      }
      // No date to read (no CPR, or a replacement number): the admin vouches.
      if (adultByCpr !== true && request.body.confirmedAdult !== true) {
        throw new Problem("validationFailed", {
          fields: [
            { path: "confirmedAdult", code: "validationFailed", message: t(adminMessages).verificationConfirmAdult },
          ],
        });
      }

      await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, userId);
        if (!user) throw new Problem("notFound");
        if (await identityVerificationRepo.findLiveGrant(ctx, userId)) {
          throw new Problem("conflict", { message: t(adminMessages).verificationAlreadyGranted });
        }
        // A person Theta's staff suspended or deleted (drizzle/0187). Staff
        // are told why; the person is not in the room to read it.
        if (hash != null && (await bannedIdentitiesRepo.isIdentityBanned(ctx, "cpr", hash))) {
          throw new Problem("conflict", { message: t(adminMessages).verificationCprBanned });
        }
        if (hash != null) {
          const holder = await identityVerificationRepo.findLiveGrantByCprHash(ctx, hash);
          if (holder) {
            const other = await usersRepo.findUserById(ctx, holder.userId);
            throw new Problem("cprAlreadyBound", {
              message: t(adminMessages).verificationCprTaken(
                other ? `${displayName(other)} (${other.email})` : `#${holder.userId}`,
              ),
            });
          }
        }
        const granted = await identityVerificationRepo.insertGrant(ctx, {
          userId,
          cprHash: hash,
          note,
          grantedById: admin.id,
        });
        // Lost a race with another admin's grant, of this person or of this CPR.
        if (!granted) throw new Problem("conflict", { message: t(adminMessages).verificationAlreadyGranted });
        await identityVerificationRepo.closeOpenRequest(ctx, userId, "granted", admin.id);
        await recordStaffAction(ctx, request, userId, "theta_verification_granted", { cpr: hash != null });
      });

      // After the commit, as the person: what they asked for while unverified.
      const completed = await completeHeld(userId, request.log);
      // And they are told: the meeting was days ago and they are not at the screen.
      await notifyThetaVerified(userId, completed, request.log);
      return ok(await request.data((ctx) => adminUserVerification(ctx, userId)));
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/users/:id/name-changes",
    visibility: STAFF,
    tier: "internal",
    status: 201,
    summary: "Giv en bruger et ekstra navneskift.",
    description:
      "Site admins only (drizzle/0201). Each account may change a name it " +
      "already has once, for free (`Me.nameChangesLeft`); this gives one " +
      "more. `note` (optional) says why and is kept with who did it, in the " +
      "person card's `supportLog`. Answers the person's verification as " +
      "`GET /admin/users/lookup` shows it.",
    schema: { params: AdminUserIdParams, body: SupportActionBodySchema },
    response: { data: AdminUserVerificationSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      requireFreshTwoStep(request);
      const userId = request.params.id;
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, userId);
        if (!user) throw new Problem("notFound");
        await supportActionsRepo.grantNameChange(ctx, {
          userId,
          note: request.body.note?.trim() || null,
          byId: admin.id,
        });
        await recordStaffAction(ctx, request, userId, "name_change_granted");
        return adminUserVerification(ctx, userId);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/users/:id/mitid-release",
    visibility: STAFF,
    tier: "internal",
    status: 201,
    summary: "Frigiv en brugers MitID, så det kan bruges på en anden konto.",
    description:
      "Site admins only (drizzle/0201). A MitID never moves between " +
      "accounts by itself; this is support's way to free one, when a person " +
      "asks to have it on another account. The account loses its MitID " +
      "verification and, with it, a confirmed name from MitID, and the " +
      "identity's binding is deleted, so it may verify another account at " +
      "once. `note` (optional) is kept with who did it, in the person card's " +
      "`supportLog`. `404` when the account holds no MitID; `409 conflict` " +
      "for an identity Theta's staff barred by suspending or deleting the " +
      "person. Answers the person's verification as `GET /admin/users/lookup` " +
      "shows it.",
    schema: { params: AdminUserIdParams, body: SupportActionBodySchema },
    response: { data: AdminUserVerificationSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      requireFreshTwoStep(request);
      const userId = request.params.id;
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, userId);
        if (!user) throw new Problem("notFound");
        const hash = await supportActionsRepo.mitidHashHeldBy(ctx, userId);
        if (hash == null) throw new Problem("notFound", { message: t(adminMessages).mitidNothingToRelease });
        if (await bannedIdentitiesRepo.isIdentityBanned(ctx, "mitid", hash)) {
          throw new Problem("conflict", { message: t(adminMessages).mitidReleaseBanned, expected: true });
        }
        const released = await supportActionsRepo.releaseMitid(ctx, {
          userId,
          cprHash: hash,
          note: request.body.note?.trim() || null,
          byId: admin.id,
        });
        if (!released) throw new Problem("notFound", { message: t(adminMessages).mitidNothingToRelease });
        await recordStaffAction(ctx, request, userId, "mitid_released");
        return adminUserVerification(ctx, userId);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/verified-name",
    visibility: STAFF,
    tier: "internal",
    summary: "Bekræft navnet på en person, Theta har verificeret.",
    description:
      "Site admins only (drizzle/0199). For a person verified by Theta in a " +
      "meeting who asked for a confirmed name: `legalName` as it is on the " +
      "ID shown, at least two words. Turns the confirmed name on at once, " +
      "showing the first and the last word; the person can pick other words " +
      "in their settings. Free: it spends none of the person's name changes. " +
      "A MitID-verified person turns it on themself. " +
      "Answers the person's verification as `GET /admin/users/lookup` shows it.",
    schema: { params: AdminUserIdParams, body: AdminVerifiedNameBodySchema },
    response: { data: AdminUserVerificationSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      requireFreshTwoStep(request);
      const userId = request.params.id;
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, userId);
        if (!user) throw new Problem("notFound");
        if (!(await identityVerificationRepo.findLiveGrant(ctx, userId))) {
          throw new Problem("validationFailed", { message: t(userMessages).verifiedNameNotThetaVerified, expected: true });
        }
        const words = legalNameWords(request.body.legalName);
        const keep = defaultPick(words);
        if (!keep) {
          throw new Problem("validationFailed", {
            message: t(userMessages).verifiedNameLegalNameInvalid,
            fields: [{ path: "legalName", code: "validationFailed", message: t(userMessages).verifiedNameLegalNameInvalid }],
          });
        }
        await verifiedNamesRepo.turnOnVerifiedName(ctx, {
          userId,
          legalName: request.body.legalName,
          source: "theta",
          setById: admin.id,
          keep,
        });
        await recordStaffAction(ctx, request, userId, "verified_name_set");
        return adminUserVerification(ctx, userId);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/admin/users/:id/theta-verification",
    unverified: "allowed",
    visibility: STAFF,
    tier: "internal",
    summary: "Tilbagekald en brugers \"Verificeret af Theta\".",
    description:
      "Site admins only (OSO-1577). The grant is kept as revoked, with who " +
      "revoked it and when, but WITHOUT its CPR hash, which is erased; the " +
      "number is free to verify an account again. The person is unverified from the next request on (read-only, " +
      "once verification is mandatory) unless they are verified with MitID. " +
      "Their memberships are left as they are. 404 when they hold no grant.",
    schema: { params: AdminUserIdParams },
    response: { data: AdminUserVerificationSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      requireFreshTwoStep(request);
      const userId = request.params.id;
      const result = await request.data(async (ctx) => {
        if (!(await identityVerificationRepo.revokeGrant(ctx, userId, admin.id))) {
          throw new Problem("notFound");
        }
        await recordStaffAction(ctx, request, userId, "theta_verification_revoked");
        return adminUserVerification(ctx, userId);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/verification/announcement",
    unverified: "allowed",
    visibility: STAFF,
    tier: "internal",
    status: 202,
    summary: "Send varslingsmailen til alle uverificerede.",
    description:
      "Site admins only (OSO-1577). ONE mail to every live, activated " +
      "person who is not verified, in their language: the date, how to " +
      "verify, the meeting for people without MitID, and a paragraph for " +
      "group admins. A service mail: it goes whatever their notification " +
      "settings say. Sent ONCE per `requiredFrom`: again is `409 conflict` " +
      "(moving the date allows one more). `409 conflict` with no date set; " +
      "`422 emailDisabled` while the mail kill switch is off, so the one " +
      "send is not spent on mail that would be dropped.",
    response: { data: VerificationAnnouncementSchema },
    handler: async (request) => {
      const admin = requireAdmin(request);
      const { requiredFrom } = verificationPolicy();
      if (requiredFrom == null) {
        throw new Problem("conflict", { message: t(adminMessages).verificationNoDate });
      }
      if (!emailsEnabled()) throw new Problem("emailDisabled");

      const claimed = await request.data(async (ctx) =>
        identityVerificationRepo.claimAnnouncement(ctx, {
          requiredFrom,
          sentById: admin.id,
          recipientCount: await identityVerificationRepo.countAnnouncementRecipients(ctx),
        }),
      );
      if (!claimed) {
        throw new Problem("conflict", { message: t(adminMessages).verificationAlreadyAnnounced });
      }
      try {
        // After the commit. `retryLimit: 0`: a rerun would mail people twice.
        await enqueue(
          QUEUES.verificationAnnouncement,
          { requiredFrom },
          { retryLimit: 0, singletonKey: `verification-announcement-${requiredFrom}` },
        );
      } catch (error) {
        // No job, no mail: give the send back rather than leave a button that is spent for nothing.
        reportError(error, { requestId: request.id, where: "verification-announcement-enqueue" });
        await request.data((ctx) => identityVerificationRepo.releaseAnnouncement(ctx, claimed.id));
        throw new Problem("internalError");
      }
      return ok({
        requiredFrom: claimed.requiredFrom,
        sentAt: claimed.sentAt.toISOString(),
        recipientCount: claimed.recipientCount,
      });
    },
  });
}
