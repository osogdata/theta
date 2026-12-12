import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { afterCommit } from "../../db/after-commit.ts";
import type { CallKind, CallRingMode, CallRow } from "../../data/calls.ts";
import { callsRepo, dmsRepo, type DataContext } from "../../data/index.ts";
import { AUTHENTICATED, defineRoute, STAFF } from "../../http/define-route.ts";
import { ok, unchanged } from "../../http/envelope.ts";
import { once, optionalIdempotencyKey, requestFingerprint } from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { stateHit, stateOfPayload } from "../../http/state.ts";
import { canCall } from "../../modules/dms/capabilities.ts";
import { viewerOf } from "../../modules/dms/serialize.ts";
import { cancelRing, failCallForRoomError, notifyCallStartedForJob, planRing } from "../../modules/notifications/call-ring.ts";
import { writeCallItem } from "../../modules/notifications/call-items.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { reportError } from "../../sentry.ts";
import { CALL_AUTO_MUTE_AT, CALL_MAX_PARTICIPANTS, CALL_RING_SECONDS, GROUP_RING_MAX_MEMBERS } from "./constants.ts";
import { settle } from "./effects.ts";
import { requireCallsEnabled } from "./eligibility.ts";
import { createRoom, deleteRoom, mintCallToken, requireLivekit, roomName, sendCallSignal } from "./livekit.ts";
import {
  AdminCallsPageSchema,
  AdminCallsQuerySchema,
  CallDeviceBodySchema,
  CallFeedbackSchema,
  CallJoinSchema,
  CallQuerySchema,
  CallSchema,
  CallStatsSchema,
  CreateCallBodySchema,
} from "./schemas.ts";

/**
 * CALLS IN DIRECT MESSAGES (OSO-1655, experiment `calls`). Spec:
 * theta-internal/plans/superpowers/specs/2026-11-27-calls-ringing-design.md.
 *
 *   POST /conversations/{id}/calls  start one: the room, the caller's token, the ring
 *   GET  /calls/{id}                the call, polled every second while it rings
 *   POST /calls/{id}/answer         this device answers: its token
 *   POST /calls/{id}/decline        a callee says no; a 1:1 call ends there
 *   POST /calls/{id}/cancel         the caller hangs up before anyone answered
 *   POST /calls/{id}/join           into a group call, or back into your own
 *   POST /calls/{id}/stats          what the client measured, at leave, and its event log
 *   POST /calls/{id}/feedback       "Hvordan var opkaldet?"
 *   GET  /admin/calls               the newest calls with every seat's stats and feedback
 *
 * Every route asks for the experiment first. A call is the business of the
 * people seated in it (`call_participants`): anybody else gets 404, as a
 * conversation they are not in does. A call seats only accepted members with
 * the experiment on (`callSeats`, spec §11); nobody without it is rung or
 * told. Joining a GROUP call is open to every accepted member with the
 * experiment, a seat being made for one who arrived after it started.
 *
 * WHAT THE CALLER CAN NOT SEE. A callee who blocked the caller, or muted the
 * conversation, is never rung and stays `invited` (`ringCall`); one who was
 * rung is `ringing`. `serializeCall` shows everybody else's `invited` as
 * `ringing`, so the two read the same (spec §3.1 "Blocks stay silent").
 *
 * LOCK ORDER. A write that changes seats and may answer or end the call takes
 * the `calls` row first (`callsRepo.answer`, `callsRepo.lockCall`), as the
 * jobs do. LiveKit and the push services are called after the commit.
 */

const IdParams = z.object({ id: z.coerce.number().int().positive() });

/** The ringing callee's poll (spec §2.1). */
const CALL_POLL_AFTER_MS = 1_000;

type CallDoc = z.infer<typeof CallSchema>;

function requireUser(request: { optionalUser: () => { id: number; name: string | null } | null }) {
  const user = request.optionalUser();
  if (!user) throw new Problem("unauthenticated");
  return user;
}

/** The call as `viewerId` sees it from `deviceId`. */
export function serializeCall(call: CallRow, viewerId: number, deviceId: string | null): CallDoc {
  const mine = call.participants.find((p) => p.userId === viewerId);
  return {
    id: call.id,
    conversationId: call.conversationId,
    kind: call.kind,
    media: call.media,
    ringMode: call.ringMode,
    state: call.state,
    endReason: call.endReason,
    createdBy: call.createdBy,
    createdAt: call.createdAt.toISOString(),
    answeredAt: call.answeredAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    expiresAt: new Date(call.createdAt.getTime() + CALL_RING_SECONDS * 1000).toISOString(),
    participants: call.participants.map((p) => ({
      userId: p.userId,
      state: p.userId !== viewerId && p.state === "invited" ? "ringing" : p.state,
    })),
    you: {
      state: mine?.state ?? "invited",
      answeredHere: deviceId != null && mine?.answeredDevice === deviceId,
    },
    autoMuteAt: CALL_AUTO_MUTE_AT,
  };
}

/** A call the viewer has a seat in, else 404 (as one that does not exist). */
function seatedIn(call: CallRow | null, viewerId: number): CallRow {
  if (!call || !call.participants.some((p) => p.userId === viewerId)) throw new Problem("notFound");
  return call;
}

/**
 * Answering or joining needs the viewer's CONVERSATION seat to be accepted,
 * now: the RLS shows a call to any seat that has not left, and a call seat
 * outlives a conversation seat moved to `declined` after the call started.
 */
async function requireAcceptedSeat(ctx: DataContext, conversationId: number): Promise<void> {
  const seat = await dmsRepo.viewerParticipation(ctx, conversationId);
  if (seat?.state !== "accepted") throw new Problem("notFound");
}

/**
 * Into a live call the row of which is locked (`lockCall`): `/join`, and a
 * group call `/answer`ed after its ring stopped. Somebody already `joined`
 * is let back in; anybody else only into a group call with room, and only
 * when not in another call.
 */
async function joinLocked(
  ctx: DataContext,
  call: CallRow,
  user: { id: number; name: string | null },
): Promise<z.infer<typeof CallJoinSchema>> {
  const mine = call.participants.find((p) => p.userId === user.id);
  if (mine?.state !== "joined") {
    if (call.kind !== "group") throw new Problem("forbidden");
    const inIt = call.participants.filter((p) => p.state === "joined").length;
    if (inIt >= CALL_MAX_PARTICIPANTS) throw new Problem("callFull");
    if (await callsRepo.isJoinedInLiveCall(ctx, user.id, call.id)) throw new Problem("alreadyInCall");
    await callsRepo.joinCall(ctx, call.id, user.id);
    if (call.createdBy !== user.id) await callsRepo.markAnswered(ctx, call.id, new Date());
  }
  return joinAnswer(ctx, call.id, user);
}

/**
 * The call, as the viewer sees it, with their token for its room. NO TOKEN
 * FOR A CALL THAT IS OVER: LiveKit creates a room on first join, so a token
 * for `call_<id>` after the room was closed would open it again, without the
 * limits `createRoom` sets.
 */
async function joinAnswer(
  ctx: DataContext,
  callId: number,
  user: { id: number; name: string | null },
  deviceId: string | null = null,
): Promise<z.infer<typeof CallJoinSchema>> {
  const call = seatedIn(await callsRepo.getCall(ctx, callId), user.id);
  const document = serializeCall(call, user.id, deviceId);
  if (call.state === "ended") return { call: document, connection: null };
  const token = await mintCallToken({
    callId,
    userPublicId: String(user.id),
    name: displayName(user),
    roomName: roomName(callId),
  });
  return { call: document, connection: { url: requireLivekit().publicUrl, token } };
}

/**
 * After the commit, `fn`. Every route transaction registers one
 * (`withViewer`), so a refusal here is a bug, and a send must never run
 * inside a transaction instead.
 */
function whenCommitted(ctx: DataContext, fn: () => Promise<void>): void {
  if (!afterCommit(ctx.tx, fn)) throw new Problem("internalError");
}

/**
 * WORK THE ANSWER DOES NOT WAIT FOR: the ring pushes and the "started a call"
 * push. Reported, never thrown: the call exists either way, and the sweeper
 * ends one nobody answered.
 */
const detached = new Set<Promise<void>>();

function detach(what: string, work: () => Promise<void>): void {
  const running: Promise<void> = work()
    .catch((err: unknown) => {
      // Never throws itself: nothing awaits this promise outside the tests.
      try {
        reportError(err, { where: `calls: ${what}` });
        console.error(`[calls] ${what} failed`, err instanceof Error ? err.message : err);
      } catch {
        /* the report failed too; there is nobody left to tell */
      }
    })
    .finally(() => detached.delete(running));
  detached.add(running);
}

/** Tests: resolves once every detached ring or push has finished. */
export async function settleDetachedForTest(): Promise<void> {
  while (detached.size > 0) await Promise.all([...detached]);
}

/** The call ended here: tell the room, close it, leave the item. */
async function afterEnd(callId: number, signal: "declined" | null): Promise<void> {
  if (signal) await settle("signal", () => sendCallSignal(callId, { type: signal }));
  await settle("room delete", () => deleteRoom(callId));
  await settle("call item", () => writeCallItem(callId));
}

/**
 * The room, then the ring (or, for a big group, the "started a call" push).
 * A room that cannot be made ends the call `failed`, and nobody is rung for it.
 *
 * The room and the ring's SEATS are waited for (`planRing`: who is ringing,
 * a busy 1:1 call ended), so the caller's answer is true and its token opens
 * a room that exists. The pushes themselves run on without the request.
 */
async function openAndRing(callId: number, kind: CallKind, ringMode: CallRingMode): Promise<void> {
  try {
    await createRoom(callId, kind);
  } catch (err) {
    reportError(err, { where: "calls: room create" });
    const ended = await failCallForRoomError(callId);
    if (ended) await settle("call item", () => writeCallItem(callId));
    return;
  }
  if (ringMode === "notify") {
    detach("notify", () => notifyCallStartedForJob(callId));
    return;
  }
  let plan: Awaited<ReturnType<typeof planRing>>;
  try {
    plan = await planRing(callId);
  } catch (err) {
    reportError(err, { where: "calls: ring" });
    console.error("[calls] ring failed", err instanceof Error ? err.message : err);
    return;
  }
  detach("ring", plan.send);
}

export async function callRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/calls",
    visibility: AUTHENTICATED,
    tier: "beta",
    status: 201,
    summary: "Ring op i en samtale.",
    description:
      "Experiment `calls` (OSO-1655). Starts a call in a DM where `can.call` " +
      "is true (else 403) and answers the call with the caller's LiveKit " +
      "token. A 1:1 call, or a group DM of at most 8 accepted members, rings " +
      "every other accepted member; a bigger group gets a push instead " +
      "(`ringMode: notify`); `ring: false` on a group DM does the same at any " +
      "size (the lobby's bell) and is ignored on a 1:1 call. More than 16 accepted members is `callFull`. A " +
      "caller already in a call gets `alreadyInCall`; a conversation that " +
      "already has a live call gets `callInProgress`, whose `error.callId` " +
      "names it. `Idempotency-Key` is accepted: a repeat answers the same " +
      "call, with a fresh token, and rings nobody again.",
    schema: { params: IdParams, body: CreateCallBodySchema },
    response: { data: CallJoinSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const key = optionalIdempotencyKey(request);

      const started = await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);

        const create = async (): Promise<{ callId: number }> => {
          if (!(await dmsRepo.viewerParticipation(ctx, conversationId))) throw new Problem("notFound");
          const view = await dmsRepo.findConversationV1(ctx, conversationId);
          if (!view) throw new Problem("notFound");
          if (!canCall(viewerOf(view, user.id))) throw new Problem("forbidden");
          requireLivekit();
          if (await callsRepo.isJoinedInLiveCall(ctx, user.id)) throw new Problem("alreadyInCall");

          // Who is in it is the conversation's, never the request's: its
          // accepted seats, and only people with the experiment (spec §11),
          // so the ring threshold and `callFull` count who can take part.
          const accepted = await callsRepo.callSeats(ctx, conversationId);
          if (accepted.length > CALL_MAX_PARTICIPANTS) throw new Problem("callFull");
          const kind: CallKind = view.isGroup ? "group" : "direct";
          const ringMode: CallRingMode =
            kind === "group" && (request.body.ring === false || accepted.length > GROUP_RING_MAX_MEMBERS)
              ? "notify"
              : "ring";

          let callId: number;
          try {
            callId = await callsRepo.createCall(ctx, {
              conversationId,
              createdBy: user.id,
              media: request.body.media,
              kind,
              ringMode,
              participantUserIds: accepted.filter((id) => id !== user.id),
            });
          } catch (err) {
            if (!(err instanceof Problem && err.code === "callInProgress")) throw err;
            // `createCall` did not abort the transaction: the live call is readable.
            const live = await callsRepo.liveCallForConversation(ctx, conversationId);
            throw new Problem("callInProgress", live ? { callId: live.id } : {});
          }
          // A group call's item is there from the start, with the call
          // (spec §8.1); a 1:1 call's is written when it ends (`writeCallItem`).
          if (kind === "group") {
            await dmsRepo.appendCallItem(ctx, { conversationId, callId, createdBy: user.id, actionCode: "call_group" });
          }
          whenCommitted(ctx, () => openAndRing(callId, kind, ringMode));
          return { callId };
        };

        if (key == null) return { replay: false, result: await create() };
        return once(ctx, { userId: user.id, key, requestHash: requestFingerprint(request), status: 201 }, create);
      });

      const answer = await request.data((ctx) => joinAnswer(ctx, started.result.callId, user));
      return ok(answer, started.replay ? { idempotentReplay: true } : {});
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/calls/:id",
    visibility: AUTHENTICATED,
    tier: "beta",
    pollable: true,
    summary: "Et opkald.",
    description:
      "Experiment `calls` (OSO-1655). The call as the viewer sees it; 404 to " +
      "anyone not in it. Pollable (`?ifChanged=`): a ringing device polls it " +
      "every second to learn that the call was answered elsewhere, declined, " +
      "cancelled or expired. `?deviceId=` is this device's own id, for " +
      "`you.answeredHere`.",
    schema: { params: IdParams, querystring: CallQuerySchema },
    // `.nullable()` for `unchanged()`'s `{data: null}`, as `GET /posts/{id}` explains.
    response: { data: CallSchema.nullable() },
    handler: async (request) => {
      const user = requireUser(request);
      const document = await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        const call = seatedIn(await callsRepo.getCall(ctx, request.params.id), user.id);
        return serializeCall(call, user.id, request.query.deviceId ?? null);
      });
      const state = stateOfPayload(document);
      if (stateHit(request.query.ifChanged, state)) {
        return unchanged(request.query.ifChanged as string, CALL_POLL_AFTER_MS);
      }
      return ok(document, { state, pollAfterMs: CALL_POLL_AFTER_MS });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/incoming-call",
    visibility: AUTHENTICATED,
    tier: "beta",
    pollable: true,
    summary: "Opkaldet, der ringer hos mig.",
    description:
      "Experiment `calls` (OSO-1656). The newest call ringing the viewer " +
      "right now (their seat is `ringing`, the call is under 60 s old), or " +
      "`null`. A web page polls it (`?ifChanged=`) to ring in the browser. " +
      "`?deviceId=` is this device's own id, for `you.answeredHere`.",
    schema: { querystring: CallQuerySchema },
    response: { data: CallSchema.nullable() },
    handler: async (request) => {
      const user = requireUser(request);
      const document = await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        const call = await callsRepo.incomingCallFor(ctx, user.id);
        return call ? serializeCall(call, user.id, request.query.deviceId ?? null) : null;
      });
      const state = stateOfPayload(document);
      if (stateHit(request.query.ifChanged, state)) {
        return unchanged(request.query.ifChanged as string, CALL_POLL_AFTER_MS);
      }
      return ok(document, { state, pollAfterMs: CALL_POLL_AFTER_MS });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/answer",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Besvar et opkald på denne enhed.",
    description:
      "Experiment `calls` (OSO-1655). This device answers: the call becomes " +
      "`active` and the answer carries this person's LiveKit token. Another " +
      "of the person's devices that answered first makes this " +
      "`callAlreadyAnswered`; a call that is over is `callEnded`. Answering " +
      "again from the same device answers the same. A live group call whose " +
      "ring is over for this person (missed, busy, declined) is joined, as " +
      "`POST /calls/{id}/join` does, with its `callFull` and `alreadyInCall`. " +
      "A conversation seat that is no longer accepted is 404.",
    schema: { params: IdParams, body: CallDeviceBodySchema },
    response: { data: CallJoinSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      return ok(
        await request.data(async (ctx) => {
          await requireCallsEnabled(ctx, user.id);
          /**
           * LOCK FIRST, THEN DECIDE. Two of the person's devices answer at
           * once: whatever is read before the `calls` row is locked can be
           * stale by the time it is used, and the loser then saw its own
           * device's win as "in another call" (`alreadyInCall` instead of
           * `callAlreadyAnswered`). Every read below waits for the winner.
           */
          const call = seatedIn(await callsRepo.lockCall(ctx, callId), user.id);
          await requireAcceptedSeat(ctx, call.conversationId);
          if (call.createdBy === user.id) throw new Problem("forbidden");
          // No call waiting (spec §8.4): one live call at a time, this one aside.
          if (await callsRepo.isJoinedInLiveCall(ctx, user.id, callId)) throw new Problem("alreadyInCall");
          const outcome = await callsRepo.answer(ctx, callId, user.id, request.body.deviceId);
          if (outcome === "alreadyAnswered") throw new Problem("callAlreadyAnswered");
          if (outcome === "notRinging") {
            // A group call goes on after its ring: a seat that was missed,
            // busy or declined answers by joining it, as `/join` would.
            if (call.kind === "group" && call.state !== "ended") return joinLocked(ctx, call, user);
            throw new Problem("callEnded");
          }
          await callsRepo.markAnswered(ctx, callId, new Date());
          return joinAnswer(ctx, callId, user, request.body.deviceId);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/decline",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Afvis et opkald.",
    description:
      "Experiment `calls` (OSO-1655). 204. A callee says no: their seat is " +
      "`declined`, and a 1:1 call ends `declined` (the caller hears it from " +
      "the room). Declining twice is the same. A call that is over is " +
      "`callEnded`; one answered on another device is `callAlreadyAnswered`.",
    schema: { params: IdParams, body: CallDeviceBodySchema },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        const call = seatedIn(await callsRepo.lockCall(ctx, callId), user.id);
        if (call.createdBy === user.id) throw new Problem("forbidden");
        const mine = call.participants.find((p) => p.userId === user.id)!;
        if (mine.state === "declined") return;
        if (call.state === "ended") throw new Problem("callEnded");
        if (mine.state !== "invited" && mine.state !== "ringing") throw new Problem("callAlreadyAnswered");

        await callsRepo.setParticipantState(ctx, callId, user.id, "declined");
        if (call.kind === "direct" && (await callsRepo.endCall(ctx, callId, "declined"))) {
          whenCommitted(ctx, () => afterEnd(callId, "declined"));
        }
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/cancel",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Læg på, før nogen har svaret.",
    description:
      "Experiment `calls` (OSO-1655). 204. The caller hangs up while the call " +
      "still rings: it ends `cancelled` and the callees' phones stop. Only " +
      "the caller (else 403). A call somebody answered is " +
      "`callAlreadyAnswered` (leave the room instead); one that is over is " +
      "`callEnded`.",
    schema: { params: IdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        const call = seatedIn(await callsRepo.lockCall(ctx, callId), user.id);
        if (call.createdBy !== user.id) throw new Problem("forbidden");
        if (call.state === "ended") throw new Problem("callEnded");
        if (call.state !== "ringing") throw new Problem("callAlreadyAnswered");

        const rung = call.participants.filter((p) => p.state === "ringing").map((p) => p.userId);
        if (await callsRepo.endCall(ctx, callId, "cancelled")) {
          whenCommitted(ctx, async () => {
            await settle("ring cancel", () => cancelRing(callId, rung));
            await afterEnd(callId, null);
          });
        }
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/join",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Gå ind i et opkald.",
    description:
      "Experiment `calls` (OSO-1655). Into a group call, by any accepted " +
      "member of the conversation, or back into a call you are already in " +
      "(after the app was closed): the call and your LiveKit token. A 1:1 " +
      "call is answered, not joined (403). A call that is over is " +
      "`callEnded`; one with 16 people in it is `callFull`; a person in " +
      "another call is `alreadyInCall`.",
    schema: { params: IdParams },
    response: { data: CallJoinSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      return ok(
        await request.data(async (ctx) => {
          await requireCallsEnabled(ctx, user.id);
          const call = await callsRepo.lockCall(ctx, callId);
          if (!call) throw new Problem("notFound");
          await requireAcceptedSeat(ctx, call.conversationId);
          // A member seated after the call started has no row yet: only a group call.
          if (!call.participants.some((p) => p.userId === user.id) && call.kind !== "group") {
            throw new Problem("notFound");
          }
          if (call.state === "ended") throw new Problem("callEnded");
          return joinLocked(ctx, call, user);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/stats",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Opkaldets målinger fra denne enhed.",
    description:
      "Experiment `calls` (OSO-1655). 204. What the client measured, sent " +
      "once when it leaves the call (spec §10). The last report wins.",
    schema: { params: IdParams, body: CallStatsSchema },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        seatedIn(await callsRepo.getCall(ctx, callId), user.id);
        await callsRepo.saveStats(ctx, callId, user.id, request.body);
      });
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/calls/:id/feedback",
    visibility: AUTHENTICATED,
    tier: "beta",
    summary: "Hvordan var opkaldet?",
    description:
      "Experiment `calls` (1.0.14). 204. The person's answer after a call: " +
      "`good` or `bad`, with reasons only for `bad` (each once) and an " +
      "optional comment (trimmed, a blank one is `null`). Only somebody " +
      "seated in the call (else 404). The last answer wins.",
    schema: { params: IdParams, body: CallFeedbackSchema },
    response: { noContent: true },
    handler: async (request) => {
      const user = requireUser(request);
      const callId = request.params.id;
      const { rating, reasons, comment } = request.body;
      await request.data(async (ctx) => {
        await requireCallsEnabled(ctx, user.id);
        seatedIn(await callsRepo.getCall(ctx, callId), user.id);
        await callsRepo.saveFeedback(ctx, callId, user.id, { rating, reasons, comment: comment || null });
      });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/calls",
    visibility: STAFF,
    tier: "internal",
    summary: "De nyeste opkald med målinger, log og feedback.",
    description:
      "Site admins only (`users.admin`). Experiment `calls`: the newest " +
      "calls first, each with every seat, what its client reported at leave " +
      "(`CallStats`, with the event log since 1.0.14) and its feedback, to " +
      "diagnose a failed call afterwards. A seat is a number within its call " +
      "(1 is the caller, and missing when the caller's account is gone), never a name or a user id. `?before=` takes `next` from the " +
      "previous page; `?limit=` is 1 to 100, 50 by default.",
    schema: { querystring: AdminCallsQuerySchema },
    response: { data: AdminCallsPageSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const page = await request.data((ctx) =>
        callsRepo.listCallsForAdmin(ctx, { before: request.query.before ?? null, limit: request.query.limit }),
      );
      return ok({
        calls: page.calls.map((c) => ({
          id: c.id,
          kind: c.kind,
          media: c.media,
          state: c.state,
          endReason: c.endReason,
          createdAt: c.createdAt.toISOString(),
          answeredAt: c.answeredAt?.toISOString() ?? null,
          endedAt: c.endedAt?.toISOString() ?? null,
          participants: c.participants.map((p) => ({
            seat: p.seat,
            state: p.state,
            joinedAt: p.joinedAt?.toISOString() ?? null,
            leftAt: p.leftAt?.toISOString() ?? null,
            stats: p.stats,
            feedback: p.feedback,
            feedbackAt: p.feedbackAt?.toISOString() ?? null,
          })),
        })),
        next: page.next,
      });
    },
  });
}
