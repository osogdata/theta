import type { CallRow } from "../../data/calls.ts";
import { callsRepo, notificationsRepo, type DataContext } from "../../data/index.ts";
import { deleteRoom } from "../../experiments/calls/livekit.ts";
import { settle } from "../../experiments/calls/effects.ts";
import { writeCallItem } from "./call-items.ts";
import { cancelRing } from "./call-ring.ts";

/**
 * WHAT LIVEKIT SAYS HAPPENED IN A CALL'S ROOM (OSO-1655, spec §2.1): the
 * source of truth for joined, left and ended. `routes/webhooks/livekit.ts`
 * verifies the event and hands it here.
 *
 * IDEMPOTENT AND NEVER BACKWARDS. LiveKit may deliver an event twice or out
 * of order, so each one is read against the row as it stands:
 *
 *   - an ended call stays ended, and nobody joins it;
 *   - `left` moves only a seat that is `joined`, so a `left` before its
 *     `joined` moves nothing;
 *   - a seat is ordered by LiveKit's own event times against its
 *     `joined_at` / `left_at` (each the latest): a `joined` older than the
 *     seat's last leave, or a `left` older than its last join, is stale and
 *     moves nothing. After a rejoin a late `left` neither takes the person out
 *     nor, on a direct call, ends the call;
 *   - A FULL RECONNECT keeps the identity: LiveKit drops the old session
 *     (`DUPLICATE_IDENTITY`) and sends its `left`, often in the same second
 *     as the new `joined`, so the times cannot order the two. A `left` that
 *     says it was replaced, or names a session other than the seat's latest
 *     (`livekit_sid`), is not the person leaving and moves nothing;
 *   - `endCall` ends a call once; the item is written only then.
 *
 * THE SEATS THE CALLER CAN NOT TELL APART. A blocker's or a muted callee's
 * seat stays `invited` where anybody else's is `ringing`, and the caller sees
 * both as `ringing` (`serializeCall`). Every end here moves the two alike:
 * an unanswered call makes both `missed`; an answered one leaves both.
 *
 * LOCK ORDER as the routes and jobs: the `calls` row first, then the seats,
 * all in one transaction. LiveKit and the push services are called after the
 * commit, each step on its own.
 */

export type CallEventKind = "participant_joined" | "participant_left" | "room_finished";

export interface CallEvent {
  kind: CallEventKind;
  callId: number;
  /** The LiveKit identity: the person's public id (`mintCallToken`). */
  userPublicId?: string;
  /** LiveKit's id for this session of theirs (`participant.sid`). */
  participantSid?: string;
  /** A `left` whose session was replaced by a new one with the same identity (`DUPLICATE_IDENTITY`). */
  replaced?: boolean;
  at: Date;
}

/** What to do once the transaction committed. */
export interface AfterCommit {
  /** Whose Android phones stop ringing. */
  cancel: number[];
  deleteRoom: boolean;
  /** `endCall` ended it now: the item is due. */
  ended: boolean;
}

const NOTHING: AfterCommit = { cancel: [], deleteRoom: false, ended: false };

/** The person the identity names. Public ids are the user ids (OSO-883). */
function userIdOf(identity: string | undefined): number | null {
  if (identity == null || !/^[1-9]\d*$/.test(identity)) return null;
  const id = Number(identity);
  return Number.isSafeInteger(id) ? id : null;
}

export async function applyCallEvent(event: CallEvent): Promise<void> {
  const { callId } = event;
  const todo = await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call) return NOTHING;
    if (event.kind === "room_finished") return call.state === "ended" ? NOTHING : endLockedCall(ctx, call, event.at);

    const userId = userIdOf(event.userPublicId);
    const seat = call.participants.find((p) => p.userId === userId);
    if (userId == null || !seat) return NOTHING;

    if (event.kind === "participant_joined") {
      if (call.state === "ended") return NOTHING;
      if (seat.leftAt && event.at < seat.leftAt) return NOTHING;
      await callsRepo.setParticipantState(ctx, callId, userId, "joined", event.at, event.participantSid);
      if (userId === call.createdBy) return NOTHING;
      await callsRepo.markAnswered(ctx, callId, event.at);
      // The callee's other devices stop ringing; the one that answered knows.
      return call.kind === "direct" ? { ...NOTHING, cancel: [userId] } : NOTHING;
    }

    if (seat.state !== "joined") return NOTHING;
    if (seat.joinedAt && event.at < seat.joinedAt) return NOTHING;
    if (event.replaced) return NOTHING;
    if (event.participantSid && seat.livekitSid && event.participantSid !== seat.livekitSid) return NOTHING;
    await callsRepo.setParticipantState(ctx, callId, userId, "left", event.at);
    if (call.state === "ended") return NOTHING;
    if (call.kind === "direct") return { ...(await endLockedCall(ctx, call, event.at)), deleteRoom: true };
    const stillIn = call.participants.some((p) => p.userId !== userId && p.state === "joined");
    return stillIn ? NOTHING : endLockedCall(ctx, call, event.at);
  });

  if (todo.cancel.length > 0) await settle("ring cancel", () => cancelRing(callId, todo.cancel));
  if (todo.deleteRoom) await settle("room delete", () => deleteRoom(callId));
  if (todo.ended) await settle("call item", () => writeCallItem(callId));
}

/**
 * The call is over: `completed` if anybody answered it, else `unanswered`.
 * Its unanswered seats become `missed`, `invited` and `ringing` alike, and
 * whoever is still in it has left. `call` is the locked row (`lockCallForJob`)
 * as this event found it (a seat the event moved to `left` is set to `left`
 * again, at the same time). Also the sweeper's end (`call-sweep.ts`), so a
 * lost webhook ends a call exactly as a delivered one would.
 */
export async function endLockedCall(ctx: DataContext, call: CallRow, at: Date): Promise<AfterCommit> {
  const answered = call.answeredAt != null;
  if (!(await callsRepo.endCall(ctx, call.id, answered ? "completed" : "unanswered"))) return NOTHING;
  for (const p of call.participants) {
    if (!answered && (p.state === "invited" || p.state === "ringing")) {
      await callsRepo.setParticipantState(ctx, call.id, p.userId, "missed", at);
    } else if (p.state === "joined") {
      await callsRepo.setParticipantState(ctx, call.id, p.userId, "left", at);
    }
  }
  const rung = call.participants.filter((p) => p.state === "ringing").map((p) => p.userId);
  return { cancel: rung, deleteRoom: false, ended: true };
}
