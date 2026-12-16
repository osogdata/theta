import type { CallRow } from "../../data/calls.ts";
import { callsRepo, notificationsRepo, type DataContext } from "../../data/index.ts";
import {
  CALL_RING_SECONDS,
  CALL_ROOM_CHECK_AFTER_SECONDS,
  CALL_SWEEP_GRACE_SECONDS,
} from "../../experiments/calls/constants.ts";
import { settle } from "../../experiments/calls/effects.ts";
import { deleteRoom, listRoomNames, roomName, sendCallSignal } from "../../experiments/calls/livekit.ts";
import { reportError } from "../../sentry.ts";
import { endLockedCall } from "./call-events.ts";
import { writeCallItem } from "./call-items.ts";
import { cancelRing } from "./call-ring.ts";

/**
 * THE CALL SWEEP (OSO-1655, spec §5.1), every minute (`theta.call-sweep`).
 * It works on the calls that have rung longer than `CALL_RING_SECONDS` plus
 * a grace period: whatever closes the ring on the clients (the caller's
 * timeout, the callee's `expires_at`) did not reach us, or nobody was there
 * to send it.
 *
 *   - A RINGING DIRECT call ends `unanswered`. Its unanswered seats become
 *     `missed`, and its room is told and closed.
 *   - A GROUP call only stops ringing (§7.2), whether or not somebody
 *     answered: its `ringing` and `invited` seats become `missed`, and the
 *     call stays open for anybody to join from its item. Once no seat is
 *     left ringing, the sweep has nothing more to do for it.
 *   - ROOM GONE. The still-ringing group calls, and the active calls answered
 *     over two minutes ago, end if their LiveKit room is gone: the room
 *     finished, and its `room_finished` was lost. LiveKit is asked once
 *     about all of them. An error, or no LiveKit at all, ends nothing,
 *     because not knowing is not the same as the room being gone.
 *
 * Each call runs in a transaction of its own, with the call row locked
 * first, and every end goes through the webhook's `endLockedCall`. LiveKit,
 * the ring cancel and the item run after the commit. A call that throws is
 * reported and skipped, so it cannot hold up the calls after it.
 */
export async function runCallSweep(): Promise<{ ended: number; ringsStopped: number; roomsGone: number }> {
  const ringFor = CALL_RING_SECONDS + CALL_SWEEP_GRACE_SECONDS;
  const [stale, answeredGroups] = await notificationsRepo.withSystemData(async (ctx) => [
    await callsRepo.staleRingingCallsForJob(ctx, ringFor),
    await callsRepo.answeredGroupCallsStillRingingForJob(ctx, ringFor),
  ]);
  let ended = 0;
  let ringsStopped = 0;
  const ringingGroups: number[] = [];
  for (const id of stale) {
    const outcome = await isolated(id, () => sweepRinging(id));
    if (outcome === "ended") ended += 1;
    if (outcome === "group" || outcome === "group-stopped") ringingGroups.push(id);
    if (outcome === "group-stopped") ringsStopped += 1;
  }
  for (const id of answeredGroups) if (await isolated(id, () => stopAnsweredGroupRing(id))) ringsStopped += 1;

  let roomsGone = 0;
  for (const id of await goneRooms(ringingGroups)) if (await isolated(id, () => endGone(id))) roomsGone += 1;
  return { ended, ringsStopped, roomsGone };
}

/** One call's sweep; a throw is reported and reads as nothing done. */
async function isolated<T>(callId: number, step: () => Promise<T>): Promise<T | null> {
  try {
    return await step();
  } catch (err) {
    reportError(err, { where: `calls: sweep of call ${callId}` });
    console.error(`[calls] sweep of call ${callId} failed`, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * A group call's `ringing` and `invited` seats become `missed`, in the call's
 * locked transaction. Returns the seats that were ringing (their Android
 * phones are told to stop after the commit), or `null` when none was left.
 */
async function missUnanswered(ctx: DataContext, call: CallRow): Promise<number[] | null> {
  const unanswered = call.participants.filter((p) => p.state === "invited" || p.state === "ringing");
  if (unanswered.length === 0) return null;
  const at = new Date();
  for (const p of unanswered) await callsRepo.setParticipantState(ctx, call.id, p.userId, "missed", at);
  return unanswered.filter((p) => p.state === "ringing").map((p) => p.userId);
}

/**
 * One stale ringing call. `ended`: a direct call this run ended. `group-stopped`:
 * a group call whose ring this run stopped. `group`: a group call with nobody
 * left ringing.
 */
async function sweepRinging(callId: number): Promise<"ended" | "group" | "group-stopped" | null> {
  const todo = await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call || call.state !== "ringing") return null;
    if (call.kind === "group") return { kind: "group" as const, rung: await missUnanswered(ctx, call) };
    return { kind: "direct" as const, after: await endLockedCall(ctx, call, new Date()) };
  });
  if (!todo) return null;
  if (todo.kind === "group") {
    const { rung } = todo;
    if (rung && rung.length > 0) await settle("ring cancel", () => cancelRing(callId, rung));
    return rung ? "group-stopped" : "group";
  }
  const { after } = todo;
  if (!after.ended) return null;
  // The caller is still in the room: tell them, then close it.
  await settle("expired signal", () => sendCallSignal(callId, { type: "expired" }));
  if (after.cancel.length > 0) await settle("ring cancel", () => cancelRing(callId, after.cancel));
  await settle("room delete", () => deleteRoom(callId));
  await settle("call item", () => writeCallItem(callId));
  return "ended";
}

/** An answered group call still ringing somebody: stop it, the call goes on. `true` when this run did. */
async function stopAnsweredGroupRing(callId: number): Promise<boolean> {
  const rung = await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call || call.state !== "active" || call.kind !== "group") return null;
    return missUnanswered(ctx, call);
  });
  if (!rung) return false;
  if (rung.length > 0) await settle("ring cancel", () => cancelRing(callId, rung));
  return true;
}

/**
 * Of these calls and the stale active ones, those whose room LiveKit no
 * longer has. None when LiveKit cannot say.
 */
async function goneRooms(ringingGroups: number[]): Promise<number[]> {
  const active = await notificationsRepo.withSystemData((ctx) =>
    callsRepo.staleActiveCallsForJob(ctx, CALL_ROOM_CHECK_AFTER_SECONDS),
  );
  const ids = [...ringingGroups, ...active];
  if (ids.length === 0) return [];
  try {
    const live = await listRoomNames(ids.map(roomName));
    return live ? ids.filter((id) => !live.has(roomName(id))) : [];
  } catch (err) {
    reportError(err, { where: "calls: room list" });
    console.error("[calls] room list failed", err instanceof Error ? err.message : err);
    return [];
  }
}

/**
 * The room is gone, so the call is over. It ends `completed` if anybody
 * answered it, `unanswered` if not, and whoever was in it has left. Returns
 * `true` when this run ended the call.
 */
async function endGone(callId: number): Promise<boolean> {
  const todo = await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call || call.state === "ended") return null;
    return endLockedCall(ctx, call, new Date());
  });
  if (!todo?.ended) return false;
  if (todo.cancel.length > 0) await settle("ring cancel", () => cancelRing(callId, todo.cancel));
  await settle("call item", () => writeCallItem(callId));
  return true;
}
