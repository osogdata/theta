import type { CallRow } from "../../data/calls.ts";
import { callsRepo, dmsRepo, notificationsRepo } from "../../data/index.ts";
import type { CallItemCode } from "../../data/dms.ts";
import { notifyMissedCall } from "./producers.ts";

/**
 * A CALL'S THREAD ITEM (OSO-1655, spec §8.1): the `system` message a call
 * leaves in its conversation. It holds the call's id and no text; the client
 * draws it from the call (`Message.call`), and the caller and the callee read
 * the same row differently ("Ubesvaret taleopkald" / "Mistet taleopkald").
 *
 * Called after every end that `endCall` reported (the routes, the webhook,
 * the busy ring, the sweeper). Written at most once: the call row is locked
 * and an existing item ends it.
 *
 *   - GROUP: the item (`call_group`) is written when the call starts, by
 *     `POST /conversations/{id}/calls` in its own transaction. Nothing is
 *     written here; the item shows the call ended.
 *   - DIRECT, by `end_reason` (`itemFor`). Not at all when the callee has
 *     blocked the caller (spec §3.1 "Blocks stay silent"): decided from
 *     `dm_blocks`, because the blocker's seat reads `invited` exactly as a
 *     muted callee's does, and a muted callee still gets the item (muting
 *     silences the push, as for a message).
 *
 * A missed call also notifies the callee (`notifyMissedCall`).
 */
export async function writeCallItem(callId: number): Promise<void> {
  await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call || call.state !== "ended" || call.kind !== "direct" || call.createdBy == null) return;
    if (await dmsRepo.callItemExists(ctx, callId)) return;
    const callerId = call.createdBy;
    const callee = call.participants.find((p) => p.userId !== callerId);
    if (!callee) return;
    if ((await dmsRepo.blockedByIds(ctx, callerId, [callee.userId])).length > 0) return;

    const actionCode = itemFor(call);
    if (!actionCode) return;
    const messageId = await dmsRepo.appendCallItem(ctx, {
      conversationId: call.conversationId,
      callId,
      createdBy: callerId,
      actionCode,
    });
    if (actionCode === "call_missed") {
      await notifyMissedCall(ctx, {
        conversationId: call.conversationId,
        messageId,
        callId,
        media: call.media,
        callerId,
      });
    }
  });
}

/**
 * A 1:1 call's item, by how it ended:
 *
 *   completed                             call_ended
 *   declined                              call_declined
 *   missed, unanswered, busy, cancelled   call_missed
 *   failed                                none (the room never opened)
 *
 * A CANCELLED call is missed whether or not the callee's phone rang: a muted
 * callee is never rung and still gets the missed item (spec §5.4); the mute
 * only silences the push. The one callee with no item is a blocker, decided
 * above.
 */
function itemFor(call: CallRow): CallItemCode | null {
  switch (call.endReason) {
    case "completed":
      return "call_ended";
    case "declined":
      return "call_declined";
    case "missed":
    case "unanswered":
    case "busy":
    case "cancelled":
      return "call_missed";
    default:
      return null;
  }
}
