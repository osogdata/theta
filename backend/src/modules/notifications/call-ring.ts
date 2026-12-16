import type { DataContext } from "../../data/context.ts";
import type { CallMedia, CallRow } from "../../data/calls.ts";
import { callsRepo, dmsRepo, notificationsRepo, producersRepo } from "../../data/index.ts";
import { CALL_RING_SECONDS } from "../../experiments/calls/constants.ts";
import { settle } from "../../experiments/calls/effects.ts";
import { deleteRoom, sendCallSignal } from "../../experiments/calls/livekit.ts";
import { t, withLocale } from "../../lib/i18n.ts";
import notificationMessages from "../../messages/notifications.ts";
import { serializeConversation } from "../dms/serialize.ts";
import { appUrl } from "../mail/templates.ts";
import { displayName } from "../users/display-name.ts";
import { sendApnsVoip } from "./apns-voip.ts";
import { writeCallItem } from "./call-items.ts";
import { clip, conversationTitle, NAME_LIMIT } from "./dm-push.ts";
import { sendExpoData } from "./expo.ts";
import { notifyBatch } from "./service.ts";
import { NOTIFICATION_TYPES } from "./types.ts";
import { sendWebPush } from "./webpush.ts";

/**
 * RINGING A CALL (OSO-1655, spec §5.2). Straight after the call is created,
 * not through pg-boss and without the DM's 5 s hold: every call-capable device
 * of every callee who may be rung.
 *
 *   - iPhone: an APNs VoIP push (`apns-voip.ts`), to every PushKit token.
 *   - Android: an Expo data-only push, to builds that said `calls`. An
 *     iPhone's Expo token is never rung: a ring there is PushKit's.
 *   - Web: a Web Push to every browser, live for 60 s.
 *
 * Nobody is rung who blocked the caller (§3.1 "Blocks stay silent") or has
 * muted the conversation (§5.4): `dmRecipients`, the DM push's own list. Nor
 * is anybody without the `calls` experiment (§11). Their seat stays `invited`
 * and the call ends unanswered for them. Somebody in another live call is
 * `busy` (§8.4).
 *
 * THE SEATS ARE WRITTEN IN ONE TRANSACTION, the call row locked first (as
 * `callsRepo.answer` locks it), and the sends go out after it commits: no
 * transaction is held open across APNs, Expo or a push service.
 */

/** The ring push, the same on every platform (§5.2). Holds no sealed text. */
export type CallRingPayload = {
  type: "call_ring";
  call_id: number;
  conversation_id: number;
  media: CallMedia;
  is_group: boolean;
  caller: { id: number; name: string; avatar: string | null };
  group: { name: string | null; avatar: string | null; member_count: number } | null;
  expires_at: string;
};

export interface RingSummary {
  ringing: number[];
  busy: number[];
  skipped: number[];
}

/** The three senders, replaced by tests (`setRingTransportsForTest`). */
interface RingTransports {
  apns: typeof sendApnsVoip;
  expo: typeof sendExpoData;
  web: typeof sendWebPush;
}

const REAL: RingTransports = { apns: sendApnsVoip, expo: sendExpoData, web: sendWebPush };
let transports: RingTransports = REAL;

export function setRingTransportsForTest(fake: RingTransports | null): void {
  transports = fake ?? REAL;
}

const canRingOnAndroid = (t: { platform: string | null; capabilities: string[] }) =>
  t.platform === "android" && t.capabilities.includes("calls");

/** What one ringing callee's devices get. */
interface CalleeRing {
  payload: CallRingPayload;
  web: { title: string; body: string; tag: string };
  voip: { id: number; token: string; env: string; bundleId: string | null }[];
  android: string[];
  browsers: { id: number; endpoint: string; p256dhKey: string; authKey: string }[];
}

export async function ringCall(callId: number): Promise<RingSummary> {
  const { summary, send } = await planRing(callId);
  await send();
  return summary;
}

/**
 * `ringCall` in its two halves: the seats, committed when this resolves (who
 * is `ringing`, who is `busy`, a busy 1:1 call ended), and `send`, the
 * network half. `POST /conversations/{id}/calls` waits for the first, so its
 * answer already shows a busy call as ended, and leaves the second running.
 */
export async function planRing(callId: number): Promise<{ summary: RingSummary; send: () => Promise<void> }> {
  const summary: RingSummary = { ringing: [], busy: [], skipped: [] };
  const planned = await notificationsRepo.withSystemData(async (ctx) => {
    const call = await callsRepo.lockCallForJob(ctx, callId);
    if (!call || call.state !== "ringing" || call.createdBy == null) return null;
    const callerId = call.createdBy;
    const invited = call.participants.filter((p) => p.userId !== callerId && p.state === "invited");
    if (invited.length === 0) return null;

    // Not blocked, not muted, still seated and accepted, the experiment on (spec §11).
    const callsOn = await callsRepo.callsOnForJob(ctx, invited.map((p) => p.userId));
    const reachable = new Set(
      (await producersRepo.dmRecipients(ctx, call.conversationId, callerId))
        .filter((r) => !r.gated && callsOn.has(r.userId))
        .map((r) => r.userId),
    );
    const rings: CalleeRing[] = [];
    for (const { userId } of invited) {
      if (!reachable.has(userId)) {
        summary.skipped.push(userId);
        continue;
      }
      if (await callsRepo.isJoinedInLiveCallForJob(ctx, userId)) {
        await callsRepo.setParticipantState(ctx, callId, userId, "busy");
        summary.busy.push(userId);
        continue;
      }
      const ring = await calleeRing(ctx, call, userId);
      if (!ring) {
        summary.skipped.push(userId);
        continue;
      }
      await callsRepo.setParticipantState(ctx, callId, userId, "ringing");
      summary.ringing.push(userId);
      rings.push(ring);
    }

    // A direct call to somebody already in a call ends here (§8.4).
    const endedBusy =
      call.kind === "direct" && summary.busy.length > 0 && (await callsRepo.endCall(ctx, callId, "busy"));
    return { rings, endedBusy, expiresAt: new Date(call.createdAt.getTime() + CALL_RING_SECONDS * 1000) };
  });
  if (!planned) return { summary, send: async () => {} };
  return { summary, send: () => sendRings(callId, planned) };
}

async function sendRings(
  callId: number,
  planned: { rings: CalleeRing[]; endedBusy: boolean; expiresAt: Date },
): Promise<void> {
  if (planned.endedBusy) {
    await settle("busy signal", () => sendCallSignal(callId, { type: "busy" }));
    await settle("room delete", () => deleteRoom(callId));
    await settle("call item", () => writeCallItem(callId));
  }

  const gone = { voip: [] as number[], expo: [] as string[], web: [] as number[] };
  await Promise.all(
    planned.rings.map(async (ring) => {
      await Promise.all([
        ...ring.voip.map(async (v) => {
          const result = await transports.apns(v.token, ring.payload, {
            expiresAt: planned.expiresAt,
            topic: v.bundleId ? `${v.bundleId}.voip` : undefined,
            env: v.env === "sandbox" ? "sandbox" : "production",
          });
          if (result.gone) gone.voip.push(v.id);
        }),
        (async () => {
          if (ring.android.length === 0) return;
          const outcomes = await transports.expo(ring.android, ring.payload, { ttlSeconds: CALL_RING_SECONDS });
          gone.expo.push(...outcomes.filter((o) => o.unregistered).map((o) => o.expoToken));
        })(),
        ...ring.browsers.map(async (b) => {
          const result = await transports
            .web(
              { endpoint: b.endpoint, p256dh: b.p256dhKey, auth: b.authKey },
              JSON.stringify({ ...ring.payload, ...ring.web }),
              { ttlSeconds: CALL_RING_SECONDS, urgency: "high" },
            )
            .catch((err: unknown) => {
              console.error("[call-ring] web push failed", err instanceof Error ? err.message : err);
              return { status: 0, gone: false };
            });
          if (result.gone) gone.web.push(b.id);
        }),
      ]);
    }),
  );
  await prune(gone);
}

/**
 * The callee's ring: the payload as they see the conversation (its title and
 * face are per viewer, as in their inbox), in their language, and their
 * devices. `null` when the conversation is not theirs to see.
 */
async function calleeRing(ctx: DataContext, call: CallRow, userId: number): Promise<CalleeRing | null> {
  const view = await dmsRepo.findConversationV1({ ...ctx, viewer: { id: userId, isStaff: false } }, call.conversationId);
  if (!view) return null;
  const targets = await notificationsRepo.pushTargetsForJob(ctx, userId);
  const voip = await callsRepo.voipTokensForJob(ctx, userId);
  return withLocale(targets.locale, () => {
    const conversation = serializeConversation(view, userId);
    const caller = [...conversation.participants, ...conversation.formerParticipants].find(
      (p) => p.user.id === call.createdBy,
    )?.user;
    const callerName = clip(caller?.name ?? displayName({ id: call.createdBy!, name: null }), NAME_LIMIT);
    const m = t(notificationMessages);
    return {
      payload: {
        type: "call_ring",
        call_id: call.id,
        conversation_id: call.conversationId,
        media: call.media,
        is_group: call.kind === "group",
        caller: { id: call.createdBy!, name: callerName, avatar: caller ? appUrl(caller.avatar.large) : null },
        group:
          call.kind === "group"
            ? {
                name: clip(conversationTitle(conversation), 100),
                avatar: appUrl(conversation.avatar.large),
                member_count: conversation.participantCount,
              }
            : null,
        expires_at: new Date(call.createdAt.getTime() + CALL_RING_SECONDS * 1000).toISOString(),
      },
      // Its own tag: the service worker's default one would replace (or be replaced by) a DM notification.
      web: {
        title: m.callRinging(callerName),
        body: call.media === "video" ? m.callVideo : m.callAudio,
        tag: `call-${call.id}`,
      },
      voip,
      android: targets.expo.filter(canRingOnAndroid).map((e) => e.expoToken),
      browsers: targets.web,
    };
  });
}

/**
 * The ring is over for these callees before they answered (the caller hung
 * up, or another device answered): their Android phones stop ringing. An
 * iPhone and a browser learn it from their own poll (§2.1): a VoIP push must
 * always report a NEW call.
 */
export async function cancelRing(callId: number, userIds: number[]): Promise<void> {
  if (userIds.length === 0) return;
  const tokens = await notificationsRepo.withSystemData(async (ctx) => {
    const out: string[] = [];
    for (const userId of userIds) {
      const { expo } = await notificationsRepo.pushTargetsForJob(ctx, userId);
      out.push(...expo.filter(canRingOnAndroid).map((e) => e.expoToken));
    }
    return out;
  });
  if (tokens.length === 0) return;
  const outcomes = await transports.expo(
    tokens,
    { type: "call_cancel", call_id: callId },
    { ttlSeconds: CALL_RING_SECONDS },
  );
  await prune({ voip: [], expo: outcomes.filter((o) => o.unregistered).map((o) => o.expoToken), web: [] });
}

/**
 * A GROUP CALL TOO BIG TO RING (`notify` mode, §7.2): one ordinary DM push per
 * member, "Mette startede et opkald", which opens the thread. The audience and
 * its rules are `notifyConversationMembership`'s: `dmRecipients` (not left,
 * not muted, not blocking the caller, no bots), and nobody behind the accept
 * gate. And only people with the `calls` experiment on (spec §11): nobody is
 * told about a call they cannot join.
 */
export async function notifyCallStarted(ctx: DataContext, callId: number): Promise<void> {
  const call = await callsRepo.getCall(ctx, callId);
  if (!call || call.createdBy == null) return;
  const caller = await producersRepo.actorRef(ctx, call.createdBy);
  if (!caller) return;
  const accepted = (await producersRepo.dmRecipients(ctx, call.conversationId, caller.id)).filter((r) => !r.gated);
  const callsOn = await callsRepo.callsOnForJob(ctx, accepted.map((r) => r.userId));
  const recipients = accepted.filter((r) => callsOn.has(r.userId));
  if (recipients.length === 0) return;
  const participantCount = await producersRepo.dmParticipantCount(ctx, call.conversationId);
  await notifyBatch(
    ctx,
    recipients
      .map((r) => ({
        userId: r.userId,
        actorId: caller.id,
        notificationType: NOTIFICATION_TYPES.directMessage,
        data: {
          display_name: displayName(caller),
          conversation_id: call.conversationId,
          participant_count: participantCount,
          is_group: true,
          call_started: call.media,
          excerpt: "",
          gated: false,
        },
      })),
  );
}

/** `notifyCallStarted` as a job: opens its own system context. */
export function notifyCallStartedForJob(callId: number): Promise<void> {
  return notificationsRepo.withSystemData((ctx) => notifyCallStarted(ctx, callId));
}

/** A room that could not be made: end the call `failed`. True when it was live. */
export async function failCallForRoomError(callId: number): Promise<boolean> {
  return notificationsRepo.withSystemData(async (ctx) => {
    await callsRepo.lockCallForJob(ctx, callId);
    return callsRepo.endCall(ctx, callId, "failed");
  });
}

/** Devices the push services said are gone for good. */
async function prune(gone: { voip: number[]; expo: string[]; web: number[] }): Promise<void> {
  if (gone.voip.length + gone.expo.length + gone.web.length === 0) return;
  await notificationsRepo.withSystemData(async (ctx) => {
    for (const id of gone.voip) await callsRepo.deleteVoipTokenForJob(ctx, id);
    for (const token of gone.expo) await notificationsRepo.deleteExpoPushSubscriptionForJob(ctx, token);
    for (const id of gone.web) await notificationsRepo.deleteWebPushSubscriptionForJob(ctx, id);
  });
}
