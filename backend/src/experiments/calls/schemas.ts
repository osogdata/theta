import { z } from "zod";
import { entityId, timestamp } from "../../schemas/common.ts";
import { CALL_AUTO_MUTE_AT } from "./constants.ts";

/** The wire shapes of the call routes (OSO-1655, experiment `calls`). */

const CallMedia = z.enum(["audio", "video"]);
const CallParticipantState = z.enum(["invited", "ringing", "declined", "busy", "joined", "left", "missed"]);

export const CallParticipantSchema = z
  .object({
    userId: entityId("user"),
    /**
     * Where this person is. Somebody else's `invited` reads `ringing`: a
     * callee who blocked the caller or muted the conversation is never rung
     * and stays `invited`, and the caller must not be able to tell (spec §3.1
     * "Blocks stay silent").
     */
    state: CallParticipantState,
  })
  .meta({ id: "CallParticipant" });

export const CallSchema = z
  .object({
    id: entityId("call"),
    conversationId: entityId("conversation"),
    kind: z.enum(["direct", "group"]),
    media: CallMedia,
    /** A group of more than 8 accepted members is told, not rung. */
    ringMode: z.enum(["ring", "notify"]),
    state: z.enum(["ringing", "active", "ended"]),
    endReason: z
      .enum(["completed", "missed", "declined", "busy", "cancelled", "failed", "unanswered"])
      .nullable(),
    createdBy: entityId("user").nullable(),
    createdAt: timestamp(),
    answeredAt: timestamp().nullable(),
    endedAt: timestamp().nullable(),
    /** When the ring stops: a device that learns of the call later does not ring. */
    expiresAt: timestamp(),
    participants: z.array(CallParticipantSchema),
    you: z
      .object({
        /** The viewer's own seat, as it is. */
        state: CallParticipantState,
        /** This device (`?deviceId=`) is the one that answered. */
        answeredHere: z.boolean(),
      })
      .meta({ id: "CallViewer" }),
    /** The mic starts muted when the call already has this many people in it. */
    autoMuteAt: z.literal(CALL_AUTO_MUTE_AT),
  })
  .meta({ id: "Call" });

/** Where to join the call's LiveKit room, and the token that lets this person in. */
export const CallConnectionSchema = z
  .object({ url: z.string(), token: z.string() })
  .meta({ id: "CallConnection" });

/** `connection` is `null` when the call is already over: there is no room to join. */
export const CallJoinSchema = z
  .object({ call: CallSchema, connection: CallConnectionSchema.nullable() })
  .meta({ id: "CallJoin" });

export const CreateCallBodySchema = z
  .strictObject({
    media: CallMedia,
    /** `false` on a group DM: notify instead of ringing, whatever its size. Ignored on a 1:1 call. */
    ring: z.boolean().optional(),
  })
  .meta({ id: "CreateCallBody" });

/** The device's own opaque id: which of the person's devices answered. */
const deviceId = z.string().trim().min(1).max(255);

export const CallDeviceBodySchema = z.strictObject({ deviceId }).meta({ id: "CallDeviceBody" });

export const CallQuerySchema = z.strictObject({
  /** The token from a previous read. A stale or unknown one simply misses. */
  ifChanged: z.string().optional(),
  /** This device's id, for `you.answeredHere`. */
  deviceId: deviceId.optional(),
});

const ms = () => z.number().min(0).max(60_000).nullable();
const pct = () => z.number().min(0).max(100).nullable();

/** At most this many log entries per call; the client keeps the newest. */
export const CALL_LOG_MAX = 300;

/**
 * One entry of a call's event log (1.0.14): codes only. `t` is milliseconds
 * since the client's call controller opened; `ev` an event code such as
 * `phase:active` or `api:answer:409`; `d` a detail (an SDK reason, an
 * exception class). Never a name, a message, a token or an address.
 */
export const CallLogEntrySchema = z
  .strictObject({
    t: z.number().int().min(0),
    ev: z.string().regex(/^[a-z][a-z0-9_.:-]{0,47}$/),
    d: z.string().max(160).optional(),
  })
  .meta({ id: "CallLogEntry" });

/** How the call ended for this client, as the app saw it. */
const CallEndCause = z.enum(["remoteEnded", "unanswered", "answeredElsewhere", "declinedElsewhere", "failed", "hungUp"]);

/**
 * What a client reports when it leaves a call (spec §10). `endCause` and
 * `log` came with 1.0.14 and are optional, so an older app's report is
 * still taken.
 */
export const CallStatsSchema = z
  .strictObject({
    rttMsP50: ms(),
    rttMsP95: ms(),
    jitterMsP95: ms(),
    lossInPct: pct(),
    lossOutPct: pct(),
    candidate: z.enum(["udp", "tcp", "relay-tls"]).nullable(),
    platform: z.enum(["ios", "android", "web"]),
    appVersion: z.string().max(64).nullable(),
    endCause: CallEndCause.nullable().optional(),
    log: z.array(CallLogEntrySchema).max(CALL_LOG_MAX).optional(),
  })
  .meta({ id: "CallStats" });

const CallFeedbackReason = z.enum(["audio", "video", "dropped", "other"]);

/**
 * "Hvordan var opkaldet?" after a call. `reasons` only with `bad`, each at
 * most once; a blank `comment` is stored as `null`.
 */
export const CallFeedbackSchema = z
  .strictObject({
    rating: z.enum(["good", "bad"]),
    reasons: z.array(CallFeedbackReason).max(4),
    comment: z.string().trim().max(1000).nullable(),
  })
  .refine((f) => new Set(f.reasons).size === f.reasons.length, { message: "Each reason once.", path: ["reasons"] })
  .refine((f) => f.rating === "bad" || f.reasons.length === 0, { message: "Reasons only with `bad`.", path: ["reasons"] })
  .meta({ id: "CallFeedback" });

export const AdminCallsQuerySchema = z.strictObject({
  /** A call id from `next`: the calls older than that one. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const AdminCallSeatSchema = z
  .object({
    /**
     * The seat's number within this call, in place of a name or a user id
     * (OSO-2335). 1 is the caller and nobody else: a call whose caller's
     * account is gone starts at 2. A number names nobody, but the same pair
     * keeps the same numbers from call to call.
     */
    seat: z.number().int().min(1),
    state: CallParticipantState,
    joinedAt: timestamp().nullable(),
    leftAt: timestamp().nullable(),
    /** As the client posted it (`CallStats`), or `null` when it never did. */
    stats: CallStatsSchema.nullable(),
    feedback: z
      .object({ rating: z.enum(["good", "bad"]), reasons: z.array(CallFeedbackReason), comment: z.string().nullable() })
      .nullable(),
    feedbackAt: timestamp().nullable(),
  })
  .meta({ id: "AdminCallSeat" });

export const AdminCallsPageSchema = z
  .object({
    calls: z.array(
      z
        .object({
          id: entityId("call"),
          kind: z.enum(["direct", "group"]),
          media: CallMedia,
          state: z.enum(["ringing", "active", "ended"]),
          endReason: z
            .enum(["completed", "missed", "declined", "busy", "cancelled", "failed", "unanswered"])
            .nullable(),
          createdAt: timestamp(),
          answeredAt: timestamp().nullable(),
          endedAt: timestamp().nullable(),
          participants: z.array(AdminCallSeatSchema),
        })
        .meta({ id: "AdminCall" }),
    ),
    /** `?before=` for the next page, or `null` on the last. */
    next: entityId("call").nullable(),
  })
  .meta({ id: "AdminCallsPage" });
