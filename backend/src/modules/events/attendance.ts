import { afterCommit } from "../../db/after-commit.ts";
import type { DataContext } from "../../data/context.ts";
import { eventAttendanceRepo, eventsRepo, groupsRepo, LockScope, lockActor, withData } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";
import { reportError } from "../../sentry.ts";
import { joinGroup } from "../groups/join.ts";
import {
  notifyEventAttendanceDecided,
  notifyEventAttendanceRequested,
  notifyEventInvitation,
  withdrawEventAttendanceRequested,
  withdrawEventRsvp,
} from "../notifications/producers.ts";

/**
 * INVITE-ONLY EVENTS — requests, decisions and the invite list
 * (theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md).
 *
 * The callers decide WHO may act (`can.requestAttendance`,
 * `can.manageAttendance`); this decides what happens, under the same row lock
 * as every RSVP (`lockEventForRsvp`), so a seat counted here is a seat nobody
 * else is taking at the same instant. A pending request holds no seat;
 * reaching `going` — by approval, by being added to the list, by the setting
 * being switched off — is subject to capacity like any other `going`.
 */

type Approved = { userId: number; joinGroupId: number | null };

/**
 * OSO-2342: invites by name per organizer per rolling day. To STRANGERS (no
 * shared group, not a contact) as many as new conversations a day
 * (`modules/dms/limits.ts`): both reach a person who has only said they take
 * messages from anybody. And ALL named invites, 200: joining a big public
 * group makes its members fellow members, not strangers, and without a total
 * that is a way round the first cap. Fellow members stay out of the first
 * one, or a group's own admins could not invite their members.
 */
export const STRANGER_INVITES_PER_DAY = 30;
export const NAMED_INVITES_PER_DAY = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Past a cap: a send that could never fit is a 422 (send fewer); one that
 * fits once older invites have aged out of the day is a 429 for that long.
 */
function refuseOverCap(input: {
  used: number;
  inSend: number;
  cap: number;
  oldest: Date | null;
  now: number;
  message: string;
}): void {
  if (input.used <= input.cap) return;
  if (input.inSend > input.cap) {
    throw new Problem("validationFailed", {
      fields: [{ path: "userIds", code: "validationFailed", message: input.message }],
    });
  }
  throw new Problem("rateLimited", {
    message: input.message,
    retryAfter: input.oldest
      ? Math.max(1, Math.ceil((input.oldest.getTime() + DAY_MS - input.now) / 1000))
      : DAY_MS / 1000,
  });
}

/** Seats left on the locked event; Infinity when it is unlimited. */
function seatsLeft(state: eventsRepo.CapacityState): number {
  return state.capacity == null ? Infinity : Math.max(0, state.capacity - state.goingCount);
}

/**
 * ASK TO ATTEND. A first request tells the editors; asking again while it is
 * pending only rewrites the note (idempotent, silent). The caller has made
 * sure the event is invite-only and the viewer may ask at all.
 */
export async function requestAttendance(
  ctx: DataContext,
  input: { eventId: number; userId: number; note: string | null; joinGroupId: number | null },
): Promise<void> {
  const before = await eventsRepo.lockEventForRsvp(ctx, input.eventId, input.userId);
  if (!before) throw new Problem("notFound");
  // OSO-1643 (D8): a removed person asks for nothing either.
  if (await eventsRepo.isRemovedFromEvent(ctx, input.eventId, input.userId)) {
    throw new Problem("forbidden", { message: t(eventMessages).removedFromEvent });
  }
  // Re-read UNDER the lock: an editor may have approved or declined between
  // the route's check and here, and rewriting that row as `requested` would
  // take an approved seat away or erase a decline.
  const settled = before.viewerStatus;
  if (settled === "going" || settled === "interested" || settled === "declined") {
    throw new Problem("conflict");
  }
  await eventAttendanceRepo.putAttendanceRequest(ctx, input);
  if (before.viewerStatus !== "requested") {
    await notifyEventAttendanceRequested(ctx, { eventId: input.eventId, actorId: input.userId });
  }
}

/**
 * APPROVE OR DECLINE, in bulk. Works on anybody with a row on the event:
 *
 *   approve   requested/declined -> `going`, ALL OR NOTHING against capacity
 *             (`409 eventAtCapacity` when the batch does not fit);
 *   decline   requested/going/interested -> `declined` — which is also how
 *             an editor removes an attendee, and beats the invite list.
 *
 * Somebody already where the decision puts them is left alone and not
 * counted, and only the people whose state CHANGED are notified — which is
 * what makes a decline's message go out on the first decline only.
 */
export async function decideAttendance(
  ctx: DataContext,
  input: {
    eventId: number;
    deciderId: number;
    userIds: number[];
    decision: "approve" | "decline";
    message: string | null;
  },
): Promise<{ approved: number; declined: number }> {
  const locked = await eventsRepo.lockEventForRsvp(ctx, input.eventId, input.deciderId);
  if (!locked) throw new Problem("notFound");
  const rows = await eventAttendanceRepo.attendanceRowsFor(ctx, input.eventId, [
    ...new Set(input.userIds),
  ]);

  if (input.decision === "approve") {
    const targets = rows.filter((r) => r.status === "requested" || r.status === "declined");
    if (targets.length > seatsLeft(locked)) throw new Problem("eventAtCapacity");
    await approve(ctx, input.eventId, input.deciderId, targets);
    return { approved: targets.length, declined: 0 };
  }

  const targets = rows.filter(
    (r) => r.status === "requested" || r.status === "going" || r.status === "interested",
  );
  const userIds = targets.map((r) => r.userId);
  await eventAttendanceRepo.decide(ctx, {
    eventId: input.eventId,
    userIds,
    status: "declined",
    deciderId: input.deciderId,
    message: input.message,
  });
  await notifyEventAttendanceDecided(ctx, {
    eventId: input.eventId,
    actorId: input.deciderId,
    userIds,
    decision: "decline",
    message: input.message,
  });
  await withdrawEventAttendanceRequested(ctx, { eventId: input.eventId, requesterIds: userIds });
  // A declined attendee who was going is no longer "deltager" either.
  await withdrawEventRsvp(ctx, { eventId: input.eventId, userIds });
  return { approved: 0, declined: targets.length };
}

/**
 * REPLACE THE INVITE LIST, and let in whoever it newly names: the pending
 * requests of the added addresses are approved, oldest first, while seats
 * last; the overflow stays pending. Removing an address removes nobody.
 */
export async function replaceInviteList(
  ctx: DataContext,
  input: { eventId: number; editorId: number; emails: string[] },
): Promise<{ added: number; removed: number; autoApproved: number }> {
  const locked = await eventsRepo.lockEventForRsvp(ctx, input.eventId, input.editorId);
  if (!locked) throw new Problem("notFound");
  const emails = [...new Set(input.emails.map((e) => e.trim().toLowerCase()))];
  const { added, removed } = await eventAttendanceRepo.replaceInvitees(ctx, input.eventId, emails);
  const pending = await eventAttendanceRepo.pendingRequesters(ctx, input.eventId, added);
  const approved = pending.slice(0, Math.min(pending.length, seatsLeft(locked)));
  await approve(ctx, input.eventId, input.editorId, approved);
  return { added: added.length, removed, autoApproved: approved.length };
}

/**
 * INVITE BY NAME (OSO-2342, Kontakter D10), on any event; the caller has
 * checked the viewer organizes it. The people NEW on the list are handled as
 * a newly listed address is (`replaceInviteList`): a pending request is
 * approved, oldest first, while seats last. Of the rest, those who have not
 * answered yes and were not declined are told, once — a re-invite adds no row
 * and so tells nobody. Somebody whose invite was taken back comes back on the
 * list and counts in `added` (a pending request approved as for anybody new),
 * but is neither counted under the caps again nor told again: their row was.
 */
export async function inviteByName(
  ctx: DataContext,
  input: { eventId: number; organizerId: number; userIds: number[] },
): Promise<{ added: number; autoApproved: number }> {
  // The organizer first, so two sends at once cannot both count under the cap.
  await lockActor(ctx, LockScope.strangerInvites, input.organizerId);
  const locked = await eventsRepo.lockEventForRsvp(ctx, input.eventId, input.organizerId);
  if (!locked) throw new Problem("notFound");
  const inserted = await eventAttendanceRepo.addNamedInvitees(ctx, input.eventId, input.userIds);
  const added = inserted.map((r) => r.userId);
  const fresh = inserted.filter((r) => r.fresh);
  // Counted after the write, which the refusal rolls back: the whole send or none of it.
  const now = Date.now();
  const used = await eventAttendanceRepo.namedInvitesSince(ctx, input.organizerId, new Date(now - DAY_MS));
  const m = t(eventMessages);
  refuseOverCap({
    used: used.strangers,
    inSend: fresh.filter((r) => r.stranger).length,
    cap: STRANGER_INVITES_PER_DAY,
    oldest: used.oldestStranger,
    now,
    message: m.strangerInvitesPerDay(STRANGER_INVITES_PER_DAY),
  });
  refuseOverCap({
    used: used.total,
    inSend: fresh.length,
    cap: NAMED_INVITES_PER_DAY,
    oldest: used.oldest,
    now,
    message: m.namedInvitesPerDay(NAMED_INVITES_PER_DAY),
  });
  const rows = await eventAttendanceRepo.attendanceRowsFor(ctx, input.eventId, added);
  const pending = rows.filter((r) => r.status === "requested");
  const approved = pending.slice(0, Math.min(pending.length, seatsLeft(locked)));
  await approve(ctx, input.eventId, input.organizerId, approved);
  const answered = new Set(rows.filter((r) => r.status !== "not_going").map((r) => r.userId));
  await notifyEventInvitation(ctx, {
    eventId: input.eventId,
    actorId: input.organizerId,
    userIds: fresh.map((r) => r.userId).filter((id) => !answered.has(id)),
  });
  return { added: added.length, autoApproved: approved.length };
}

/**
 * `inviteOnly` WAS SWITCHED OFF. Nobody is left waiting on a decision that no
 * longer exists: the pending requests become `going` while seats last, oldest
 * first, and `interested` after that. A decline stays a decline. Only the
 * people who got a seat are told they were approved; the rest find
 * themselves interested, which is what the event now offers them.
 */
export async function settleRequestsWhenOpened(
  ctx: DataContext,
  input: { eventId: number; editorId: number },
): Promise<void> {
  const locked = await eventsRepo.lockEventForRsvp(ctx, input.eventId, input.editorId);
  if (!locked) return;
  const pending = await eventAttendanceRepo.pendingRequesters(ctx, input.eventId, null);
  if (pending.length === 0) return;
  const seats = Math.min(pending.length, seatsLeft(locked));
  await approve(ctx, input.eventId, input.editorId, pending.slice(0, seats));
  const interested = pending.slice(seats).map((p) => p.userId);
  await eventAttendanceRepo.decide(ctx, {
    eventId: input.eventId,
    userIds: interested,
    status: "interested",
    deciderId: input.editorId,
    message: null,
  });
  await withdrawEventAttendanceRequested(ctx, { eventId: input.eventId, requesterIds: interested });
}

async function approve(
  ctx: DataContext,
  eventId: number,
  deciderId: number,
  approved: Approved[],
): Promise<void> {
  if (approved.length === 0) return;
  const userIds = approved.map((a) => a.userId);
  await eventAttendanceRepo.decide(ctx, {
    eventId,
    userIds,
    status: "going",
    deciderId,
    message: null,
  });
  await notifyEventAttendanceDecided(ctx, {
    eventId,
    actorId: deciderId,
    userIds,
    decision: "approve",
    message: null,
  });
  await withdrawEventAttendanceRequested(ctx, { eventId, requesterIds: userIds });
  await joinOnApproval(ctx, eventId, approved);
}

/**
 * "BLIV OGSÅ MEDLEM AF <GRUPPE>", ASKED WITH THE REQUEST, HONOURED ON `going`.
 *
 * The join is the PERSON's act (`joinGroup` decides from their own
 * verification and writes their own membership row, which the editor's RLS
 * could not), so it runs as them, once the decision has committed, through
 * the same door `answerEvent` uses — and only while the group they asked for
 * is still the event's sign-up group in force, and they hold no row there and
 * are a member of none of the event's groups. A failure is reported and
 * leaves the approval standing, as a declined membership request leaves an
 * RSVP standing.
 */
async function joinOnApproval(ctx: DataContext, eventId: number, approved: Approved[]): Promise<void> {
  const asked = approved.filter((a) => a.joinGroupId != null);
  if (asked.length === 0) return;
  const event = await eventsRepo.findEventForDiscussionPage(ctx, eventId);
  if (!event || !event.openSignup || event.signupGroupId == null) return;
  const groupId = event.signupGroupId;
  const joiners = asked.filter((a) => a.joinGroupId === groupId).map((a) => a.userId);
  if (joiners.length === 0) return;

  const run = async () => {
    for (const userId of joiners) {
      try {
        await withData({ id: userId, isStaff: false }, async (own) => {
          const facts = (await eventsRepo.eventViewerFactsFor(own, [eventId])).get(eventId);
          if (facts?.isMember) return;
          const access = await groupsRepo.loadGroupAccess(own, groupId);
          if (access && access.status === null) {
            await joinGroup(own, access, userId, { applicationAnswers: null, viaEventId: eventId });
          }
        });
      } catch (err) {
        reportError(err, { where: "event-approval-join" });
      }
    }
  };
  // Outside the transaction there is nothing to wait for; a test handle runs it inline.
  if (!afterCommit(ctx.tx, run)) await run();
}
