import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { fk, nowDefault, pk, publicPk, timestamps, ts } from "./_shared.ts";
import { conversations } from "./conversations.ts";
import {
  callEndReason,
  callKind,
  callMedia,
  callParticipantState,
  callRingMode,
  callState,
} from "./enums.ts";
import { users } from "./users.ts";

/**
 * CALLS IN DIRECT MESSAGES (OSO-1655, experiment `calls`, drizzle/0167).
 *
 * One row per call, in one conversation. `id` is a public id and also names
 * the LiveKit room (`call_<id>`).
 *
 *   ringing -> active -> ended      (somebody answered)
 *   ringing -> ended                (missed, declined, busy, cancelled, …)
 *
 * AT MOST ONE LIVE CALL PER CONVERSATION: the partial unique index is the
 * rule, so two people pressing "Ring" at once get one call and one
 * `callInProgress`. A call never leaves `ended`.
 *
 * RLS (hand-written in the migration): a call and its participants are seen
 * by whoever holds a seat in the conversation they have not left.
 */
export const calls = pgTable(
  "calls",
  {
    id: publicPk("calls"),
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    createdBy: fk().references(() => users.id, { onDelete: "set null" }),
    /** What the caller started with: the icon, and the callee's default. */
    media: callMedia().notNull(),
    kind: callKind().notNull(),
    ringMode: callRingMode().notNull(),
    state: callState().notNull().default("ringing"),
    /** How a one-to-one call ended; group calls end `completed`. NULL while live. */
    endReason: callEndReason(),
    createdAt: ts().notNull().default(nowDefault),
    answeredAt: ts(),
    endedAt: ts(),
  },
  (t) => [
    uniqueIndex("calls_one_live_per_conversation")
      .on(t.conversationId)
      .where(sql`${t.state} <> 'ended'`),
    index("calls_conversation_id_idx").on(t.conversationId),
    // The sweeper: ringing calls older than the ring timeout.
    index("calls_state_created_at_idx").on(t.state, t.createdAt),
  ],
);

/**
 * Who a call is for, and where each of them is. The caller's row is `joined`
 * from the start; `joined_at` is set when LiveKit says they are in the room.
 * `answered_device` is the device that answered (a push subscription id or
 * `web`), so the person's other devices stop ringing.
 */
export const callParticipants = pgTable(
  "call_participants",
  {
    callId: bigint({ mode: "number" })
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: callParticipantState().notNull().default("invited"),
    answeredDevice: text(),
    joinedAt: ts(),
    leftAt: ts(),
    /**
     * LiveKit's id for the session that joined last (`participant.sid`). A
     * `participant_left` for an older session (a reconnect replaced it) is
     * not this person leaving.
     */
    livekitSid: text(),
    /**
     * What the client reported at leave: round trip, jitter, loss, transport,
     * and since 1.0.14 how the call ended and its event log (codes only).
     */
    stats: jsonb(),
    /** How the call went, in the person's words (`POST /calls/{id}/feedback`, drizzle/0172). Last answer wins. */
    feedback: jsonb(),
    feedbackAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.callId, t.userId] }),
    // The busy check: is this person in a call right now?
    index("call_participants_user_id_joined_idx")
      .on(t.userId)
      .where(sql`${t.state} = 'joined'`),
  ],
);

/**
 * An iPhone's PushKit (VoIP) token, which rings through CallKit.
 *
 * NO RLS, the `push_subscriptions` / `expo_push_subscriptions` precedent
 * (drizzle/0004, quirk QN7): a token moves to whoever signs in on the phone,
 * which means overwriting a row the new owner may not read, and no policy
 * expresses that. Ownership is enforced in `src/data/calls.ts`.
 */
export const apnsVoipTokens = pgTable(
  "apns_voip_tokens",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text().notNull(),
    env: text().notNull(),
    /** The app that registered it: the APNs topic is `<bundle_id>.voip` (dev and store builds differ). */
    bundleId: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("apns_voip_tokens_token_key").on(t.token),
    index("apns_voip_tokens_user_id_idx").on(t.userId),
    check("apns_voip_tokens_env_check", sql`${t.env} IN ('sandbox', 'production')`),
  ],
);
