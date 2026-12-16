import { sql, type SQL } from "drizzle-orm";
import { Problem } from "../http/problems.ts";
import type { DataContext } from "./context.ts";
import { featureOnSql } from "../db/feature-flags.ts";
import { CALL_RING_SECONDS } from "../experiments/calls/constants.ts";

/**
 * CALLS IN DIRECT MESSAGES (OSO-1655, experiment `calls`). The rows
 * (db/schema/calls.ts, drizzle/0167) and every read and write of them.
 *
 * Two kinds of caller, and the names say which:
 *
 *   - The ROUTES run as the person. `calls` and `call_participants` have RLS:
 *     a call is seen by whoever holds a seat in its conversation that they
 *     have not left, so a call nobody may see reads as `null`.
 *   - The JOBS (`…ForJob`) run on the system connection: the sweeper, the
 *     ring push and the busy check made on another person's behalf.
 *
 * `apns_voip_tokens` has NO RLS (quirk QN7, as `push_subscriptions`): every
 * read and write here names the person.
 */

export type CallMedia = "audio" | "video";
export type CallKind = "direct" | "group";
export type CallRingMode = "ring" | "notify";
export type CallState = "ringing" | "active" | "ended";
export type CallEndReason =
  | "completed"
  | "missed"
  | "declined"
  | "busy"
  | "cancelled"
  | "failed"
  | "unanswered";
export type CallParticipantState =
  | "invited"
  | "ringing"
  | "declined"
  | "busy"
  | "joined"
  | "left"
  | "missed";

/** What a client reports when it leaves a call (spec §10). */
export interface CallStats {
  rttMsP50: number | null;
  rttMsP95: number | null;
  jitterMsP95: number | null;
  lossInPct: number | null;
  lossOutPct: number | null;
  candidate: "udp" | "tcp" | "relay-tls" | null;
  platform: "ios" | "android" | "web";
  appVersion: string | null;
  /** Since 1.0.14: how the call ended for this client. */
  endCause?: "remoteEnded" | "unanswered" | "answeredElsewhere" | "declinedElsewhere" | "failed" | "hungUp" | null | undefined;
  /** Since 1.0.14: the client's event log, codes only, at most 300 entries. */
  log?: { t: number; ev: string; d?: string | undefined }[] | undefined;
}

/** "Hvordan var opkaldet?": one person's answer about one call. */
export interface CallFeedback {
  rating: "good" | "bad";
  reasons: ("audio" | "video" | "dropped" | "other")[];
  comment: string | null;
}

export interface CallParticipantRow {
  userId: number;
  state: CallParticipantState;
  answeredDevice: string | null;
  /** The latest time LiveKit saw them join. */
  joinedAt: Date | null;
  /** The latest time LiveKit saw them leave. */
  leftAt: Date | null;
  /** LiveKit's id for their latest session (`participant.sid`), once one joined. */
  livekitSid: string | null;
}

export interface CallRow {
  id: number;
  conversationId: number;
  createdBy: number | null;
  media: CallMedia;
  kind: CallKind;
  ringMode: CallRingMode;
  state: CallState;
  endReason: CallEndReason | null;
  createdAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  participants: CallParticipantRow[];
}

const dateOrNull = (v: unknown): Date | null => (v == null ? null : new Date(v as string));

const rowOf = (r: Record<string, unknown>): CallRow => ({
  id: Number(r.id),
  conversationId: Number(r.conversation_id),
  createdBy: r.created_by == null ? null : Number(r.created_by),
  media: r.media as CallMedia,
  kind: r.kind as CallKind,
  ringMode: r.ring_mode as CallRingMode,
  state: r.state as CallState,
  endReason: (r.end_reason as CallEndReason | null) ?? null,
  createdAt: new Date(r.created_at as string),
  answeredAt: dateOrNull(r.answered_at),
  endedAt: dateOrNull(r.ended_at),
  participants: (
    (typeof r.participants === "string" ? JSON.parse(r.participants) : r.participants) as {
      userId: number | string;
      state: CallParticipantState;
      answeredDevice: string | null;
      joinedAt: string | null;
      leftAt: string | null;
      livekitSid: string | null;
    }[]
  ).map((p) => ({
    userId: Number(p.userId),
    state: p.state,
    answeredDevice: p.answeredDevice,
    joinedAt: dateOrNull(p.joinedAt),
    leftAt: dateOrNull(p.leftAt),
    livekitSid: p.livekitSid ?? null,
  })),
});

/** The calls `where` picks, each with its participants. */
async function selectCalls(ctx: DataContext, where: SQL): Promise<CallRow[]> {
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT c.id, c.conversation_id, c.created_by, c.media, c.kind, c.ring_mode, c.state,
           c.end_reason, c.created_at, c.answered_at, c.ended_at,
           COALESCE((SELECT json_agg(json_build_object(
                               'userId', p.user_id, 'state', p.state,
                               'answeredDevice', p.answered_device, 'joinedAt', p.joined_at,
                               'leftAt', p.left_at, 'livekitSid', p.livekit_sid)
                             ORDER BY p.user_id)
                       FROM call_participants p WHERE p.call_id = c.id), '[]'::json) AS participants
      FROM calls c
     WHERE ${where}`);
  return [...rows].map(rowOf);
}

const idArray = (ids: number[]) => sql`${`{${ids.map((id) => Math.trunc(id)).join(",")}}`}::bigint[]`;

/* ------------------------------------------------------------ the routes */

/**
 * A new ringing call, with the caller `joined` (its `joined_at` waits for
 * LiveKit) and everybody else `invited`. A conversation that already has a
 * live call answers `callInProgress`: the partial unique index decides, with
 * no read-then-write two taps could both pass, and the transaction is not
 * aborted, so the caller can still read the live call.
 */
export async function createCall(
  ctx: DataContext,
  input: {
    conversationId: number;
    createdBy: number;
    media: CallMedia;
    kind: CallKind;
    ringMode: CallRingMode;
    participantUserIds: number[];
  },
): Promise<number> {
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    INSERT INTO calls (conversation_id, created_by, media, kind, ring_mode)
    VALUES (${input.conversationId}, ${input.createdBy}, ${input.media}, ${input.kind}, ${input.ringMode})
    ON CONFLICT (conversation_id) WHERE state <> 'ended' DO NOTHING
    RETURNING id`);
  const row = [...rows][0];
  if (!row) throw new Problem("callInProgress");
  const callId = Number(row.id);
  const userIds = [...new Set([input.createdBy, ...input.participantUserIds])];
  await ctx.tx.execute(sql`
    INSERT INTO call_participants (call_id, user_id, state)
    SELECT ${callId}, u,
           (CASE WHEN u = ${input.createdBy} THEN 'joined' ELSE 'invited' END)::call_participant_state
      FROM unnest(${idArray(userIds)}) AS u`);
  return callId;
}

/** One call, or `null` when it does not exist or the viewer may not see it. */
export async function getCall(ctx: DataContext, callId: number): Promise<CallRow | null> {
  return (await selectCalls(ctx, sql`c.id = ${callId}`))[0] ?? null;
}

/**
 * The newest call that is ringing the viewer right now: not ended, inside the
 * ring window, and their own seat `ringing`. Driven from
 * `calls_state_created_at_idx`; the seat is a primary-key lookup (no index
 * covers `ringing`, and none is needed).
 */
export async function incomingCallFor(ctx: DataContext, userId: number): Promise<CallRow | null> {
  return (
    (
      await selectCalls(
        ctx,
        sql`c.state <> 'ended'
        AND c.created_at > now() - make_interval(secs => ${CALL_RING_SECONDS})
        AND EXISTS (SELECT 1 FROM call_participants me
                     WHERE me.call_id = c.id AND me.user_id = ${userId} AND me.state = 'ringing')
      ORDER BY c.created_at DESC
      LIMIT 1`,
      )
    )[0] ?? null
  );
}

/** The conversation's ringing or active call, if it has one. */
export async function liveCallForConversation(ctx: DataContext, conversationId: number): Promise<CallRow | null> {
  return (await selectCalls(ctx, sql`c.conversation_id = ${conversationId} AND c.state <> 'ended'`))[0] ?? null;
}

/** The calls a page of thread items shows, by id. Invisible ones are left out. */
export async function callsForMessages(ctx: DataContext, callIds: number[]): Promise<Map<number, CallRow>> {
  if (callIds.length === 0) return new Map();
  const rows = await selectCalls(ctx, sql`c.id = ANY(${idArray(callIds)})`);
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * The live call a conversation row shows (`Conversation.activeCall`): what it
 * is, who started it, how many are in it now, and whether the viewer is.
 */
export interface ActiveCallView {
  id: number;
  media: CallMedia;
  kind: CallKind;
  /** Participants currently `joined`. */
  participantCount: number;
  startedBy: number | null;
  /** The viewer's own participant row is `joined`. */
  joined: boolean;
}

/**
 * The live call of each of these conversations, as the viewer sees it, in one
 * statement for a whole inbox page. A conversation without one is absent.
 * `inboxFingerprint` marks the same values, so the poll moves when any of
 * them changes.
 */
export async function activeCallsFor(
  ctx: DataContext,
  conversationIds: number[],
): Promise<Map<number, ActiveCallView>> {
  const viewer = ctx.viewer.id;
  if (viewer == null || conversationIds.length === 0) return new Map();
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT c.id, c.conversation_id, c.media, c.kind, c.created_by,
           count(p.user_id) FILTER (WHERE p.state = 'joined')::int AS joined_count,
           COALESCE(bool_or(p.user_id = ${viewer} AND p.state = 'joined'), false) AS joined
      FROM calls c
      LEFT JOIN call_participants p ON p.call_id = c.id
     WHERE c.conversation_id = ANY(${idArray(conversationIds)}) AND c.state <> 'ended'
     GROUP BY c.id`);
  return new Map(
    [...rows].map((r) => [
      Number(r.conversation_id),
      {
        id: Number(r.id),
        media: r.media as CallMedia,
        kind: r.kind as CallKind,
        participantCount: Number(r.joined_count),
        startedBy: r.created_by == null ? null : Number(r.created_by),
        joined: r.joined === true,
      },
    ]),
  );
}

/**
 * Per conversation, how many OTHER accepted people could be rung: the `calls`
 * experiment on and a call-capable device (spec §3.1 rules 4 and 5). Through
 * `app_callable_others` (drizzle/0167), because another person's experiments
 * are not the viewer's to read; it counts only in conversations the viewer
 * holds a live seat in. A conversation with nobody is absent.
 */
export async function callableOthersFor(
  ctx: DataContext,
  conversationIds: number[],
): Promise<Map<number, number>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await ctx.tx.execute<{ conv_id: number; callable: number }>(sql`
    SELECT conv_id, callable FROM app_callable_others(${idArray(conversationIds)})`);
  return new Map([...rows].map((r) => [Number(r.conv_id), Number(r.callable)]));
}

/**
 * Who a new call in this conversation is for, the caller included: its
 * accepted seats whose owner has the `calls` experiment on (spec §11). Through
 * `app_call_seats` (drizzle/0167), because another person's experiments are
 * not the viewer's to read; empty unless the viewer's own seat is accepted.
 */
export async function callSeats(ctx: DataContext, conversationId: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ user_id: number }>(sql`
    SELECT app_call_seats AS user_id FROM app_call_seats(${conversationId}::bigint)`);
  return [...rows].map((r) => Number(r.user_id));
}

/** Which of these people have the `calls` experiment on: the ring's and the notify push's audience. */
export async function callsOnForJob(ctx: DataContext, userIds: number[]): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    SELECT u AS id FROM unnest(${idArray(userIds)}) AS u WHERE ${featureOnSql(sql`u`, "calls")}`);
  return new Set([...rows].map((r) => Number(r.id)));
}

const joinedInLiveCall = async (ctx: DataContext, userId: number, exceptCallId?: number): Promise<boolean> => {
  const rows = await ctx.tx.execute<{ busy: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM call_participants p JOIN calls c ON c.id = p.call_id
       WHERE p.user_id = ${userId} AND p.state = 'joined' AND c.state <> 'ended'
         ${exceptCallId == null ? sql`` : sql`AND c.id <> ${exceptCallId}`}
    ) AS busy`);
  return Boolean([...rows][0]?.busy);
};

/**
 * Whether `userId` is in a live call (the busy check), as far as the viewer
 * can see. `exceptCallId`: in a call OTHER than this one, for a person
 * answering or joining it, whose own seat in it is not the question.
 */
export async function isJoinedInLiveCall(ctx: DataContext, userId: number, exceptCallId?: number): Promise<boolean> {
  return joinedInLiveCall(ctx, userId, exceptCallId);
}

/** The busy check, unfiltered: the callee's calls are not the caller's to see. */
export async function isJoinedInLiveCallForJob(ctx: DataContext, userId: number): Promise<boolean> {
  return joinedInLiveCall(ctx, userId);
}

/**
 * `userId` answers on `deviceId`. The call row is locked first, so two
 * devices answering at once are serialised and the second sees the first:
 *
 *   - `ok`: this device answered (again, if it already had).
 *   - `alreadyAnswered`: another of the person's devices answered, or, on a
 *     direct call, somebody else did.
 *   - `notRinging`: the call is over or not this person's to answer.
 */
export async function answer(
  ctx: DataContext,
  callId: number,
  userId: number,
  deviceId: string,
): Promise<"ok" | "alreadyAnswered" | "notRinging"> {
  const locked = [
    ...(await ctx.tx.execute<{ kind: CallKind; state: CallState; created_by: number | null }>(sql`
      SELECT kind, state, created_by FROM calls WHERE id = ${callId} FOR UPDATE`)),
  ][0];
  if (!locked || locked.state === "ended") return "notRinging";

  const seats = [
    ...(await ctx.tx.execute<{ user_id: number; state: CallParticipantState; answered_device: string | null }>(sql`
      SELECT user_id, state, answered_device FROM call_participants WHERE call_id = ${callId}`)),
  ];
  const mine = seats.find((s) => Number(s.user_id) === userId);
  if (!mine) return "notRinging";
  if (mine.answered_device === deviceId) return "ok";
  if (mine.answered_device != null) return "alreadyAnswered";
  if (
    locked.kind === "direct" &&
    seats.some((s) => Number(s.user_id) !== Number(locked.created_by) && s.answered_device != null)
  ) {
    return "alreadyAnswered";
  }
  if (mine.state !== "invited" && mine.state !== "ringing") return "notRinging";

  await ctx.tx.execute(sql`
    UPDATE call_participants SET state = 'joined', answered_device = ${deviceId}
     WHERE call_id = ${callId} AND user_id = ${userId}`);
  return "ok";
}

/**
 * The call, its row locked for the rest of the transaction, as the person
 * sees it (`null` when they may not). The routes' `lockCallForJob`: taken
 * FIRST by a route that changes seats and may end the call, in `answer`'s
 * order (`calls`, then `call_participants`).
 */
export async function lockCall(ctx: DataContext, callId: number): Promise<CallRow | null> {
  return lockCallForJob(ctx, callId);
}

/**
 * `userId` is in the call: their seat becomes `joined`, and a person seated in
 * the conversation after the call started gets one. `joined_at` waits for
 * LiveKit, as the caller's does. Lock the call first (`lockCall`).
 */
export async function joinCall(ctx: DataContext, callId: number, userId: number): Promise<void> {
  await ctx.tx.execute(sql`
    INSERT INTO call_participants (call_id, user_id, state) VALUES (${callId}, ${userId}, 'joined')
    ON CONFLICT (call_id, user_id) DO UPDATE SET state = 'joined'`);
}

/**
 * Where one person is. `at` (default now) stamps `joined_at` when they join
 * and `left_at` when they leave, each the LATEST such time (an earlier `at`
 * never moves one back): the webhook orders LiveKit's events by them. `sid`,
 * on a join, is LiveKit's session id, kept unless an earlier join brought it.
 */
export async function setParticipantState(
  ctx: DataContext,
  callId: number,
  userId: number,
  state: CallParticipantState,
  at?: Date,
  sid?: string,
): Promise<void> {
  const when = sql`${(at ?? new Date()).toISOString()}::timestamptz`;
  const newSid = state === "joined" && sid ? sid : null;
  await ctx.tx.execute(sql`
    UPDATE call_participants
       SET state = ${state}::call_participant_state,
           joined_at = CASE WHEN ${state} = 'joined' THEN GREATEST(joined_at, ${when}) ELSE joined_at END,
           left_at = CASE WHEN ${state} = 'left' THEN GREATEST(left_at, ${when}) ELSE left_at END,
           livekit_sid = CASE WHEN ${newSid}::text IS NOT NULL AND (joined_at IS NULL OR ${when} >= joined_at)
                              THEN ${newSid}::text ELSE livekit_sid END
     WHERE call_id = ${callId} AND user_id = ${userId}`);
}

/** Ends the call. `false` when it had already ended: a call never moves back. */
export async function endCall(ctx: DataContext, callId: number, reason: CallEndReason): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`
    UPDATE calls SET state = 'ended', end_reason = ${reason}::call_end_reason, ended_at = now()
     WHERE id = ${callId} AND state <> 'ended'
    RETURNING id`);
  return [...rows].length > 0;
}

/** Somebody answered: the call is `active`, from the first time only. */
export async function markAnswered(ctx: DataContext, callId: number, at: Date): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE calls SET state = 'active', answered_at = ${at.toISOString()}::timestamptz
     WHERE id = ${callId} AND answered_at IS NULL AND state <> 'ended'`);
}

/** What one person's client reported at leave. */
export async function saveStats(ctx: DataContext, callId: number, userId: number, stats: CallStats): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE call_participants SET stats = ${JSON.stringify(stats)}::jsonb
     WHERE call_id = ${callId} AND user_id = ${userId}`);
}

/** One person's feedback about a call; the last answer wins. */
export async function saveFeedback(
  ctx: DataContext,
  callId: number,
  userId: number,
  feedback: CallFeedback,
): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE call_participants SET feedback = ${JSON.stringify(feedback)}::jsonb, feedback_at = now()
     WHERE call_id = ${callId} AND user_id = ${userId}`);
}

/** A call as `/admin/opkald` lists it: every seat, with what its client reported. */
export interface AdminCallRow {
  id: number;
  kind: CallKind;
  media: CallMedia;
  state: CallState;
  endReason: CallEndReason | null;
  createdAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  /** Who sat in each seat is left out on purpose: see `listCallsForAdmin`. */
  participants: {
    seat: number;
    state: CallParticipantState;
    joinedAt: Date | null;
    leftAt: Date | null;
    stats: CallStats | null;
    feedback: CallFeedback | null;
    feedbackAt: Date | null;
  }[];
}

/**
 * The newest calls first, `limit` of them, older than the call `before` when
 * given. Ids are random (`publicPk`), so the order is `(created_at, id)`.
 * SITE ADMINS ONLY: the rows come through the `*_platform_admin_read`
 * policies (drizzle/0172); for anybody else this lists only their own calls,
 * and the route refuses them first. `next` is the last row's id when there
 * may be more.
 *
 * NO NAMES, NO USER IDS (OSO-2335). The page is for call quality, and a list
 * of who rang whom in private conversations is not. Each seat is numbered
 * within its call: 1 is the caller, and only the caller (a caller whose
 * account is gone leaves no seat, so the call starts at 2); the rest from 2 in
 * user-id order. A number names nobody, but it is not unlinkable: the same
 * pair keeps the same numbers from call to call. `users` is not read at all.
 */
export async function listCallsForAdmin(
  ctx: DataContext,
  opts: { before: number | null; limit: number },
): Promise<{ calls: AdminCallRow[]; next: number | null }> {
  const after =
    opts.before == null
      ? sql``
      : sql`AND (c.created_at, c.id) < (SELECT b.created_at, b.id FROM calls b WHERE b.id = ${opts.before})`;
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT c.id, c.kind, c.media, c.state, c.end_reason, c.created_at, c.answered_at, c.ended_at,
           COALESCE((SELECT json_agg(json_build_object(
                               'caller', p.user_id = c.created_by, 'state', p.state,
                               'joinedAt', p.joined_at, 'leftAt', p.left_at, 'stats', p.stats,
                               'feedback', p.feedback, 'feedbackAt', p.feedback_at)
                             ORDER BY p.user_id)
                       FROM call_participants p
                      WHERE p.call_id = c.id), '[]'::json) AS participants
      FROM calls c
     WHERE true ${after}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT ${opts.limit + 1}`);
  const all = [...rows];
  const page = all.slice(0, opts.limit);
  const calls = page.map((r): AdminCallRow => ({
    id: Number(r.id),
    kind: r.kind as CallKind,
    media: r.media as CallMedia,
    state: r.state as CallState,
    endReason: (r.end_reason as CallEndReason | null) ?? null,
    createdAt: new Date(r.created_at as string),
    answeredAt: dateOrNull(r.answered_at),
    endedAt: dateOrNull(r.ended_at),
    participants: adminSeats(r.participants),
  }));
  return { calls, next: all.length > opts.limit ? (calls.at(-1)?.id ?? null) : null };
}

/** The seats as `listCallsForAdmin` numbers them: the caller 1, the rest from 2 in the SQL's order. */
function adminSeats(raw: unknown): AdminCallRow["participants"] {
  const rows = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    caller: boolean | null;
    state: CallParticipantState;
    joinedAt: string | null;
    leftAt: string | null;
    stats: CallStats | null;
    feedback: CallFeedback | null;
    feedbackAt: string | null;
  }[];
  let next = 2;
  return rows
    .map((p) => ({
      seat: p.caller ? 1 : next++,
      state: p.state,
      joinedAt: dateOrNull(p.joinedAt),
      leftAt: dateOrNull(p.leftAt),
      stats: p.stats ?? null,
      feedback: p.feedback ?? null,
      feedbackAt: dateOrNull(p.feedbackAt),
    }))
    .sort((a, b) => a.seat - b.seat);
}

/**
 * The viewer's iPhone's PushKit token. A token on another account moves here
 * (no RLS stands in the way, QN7). The id, for `POST /me/push-subscriptions`
 * to read the row back by.
 */
export async function upsertVoipToken(
  ctx: DataContext,
  input: { token: string; env: "sandbox" | "production"; bundleId: string | null },
): Promise<{ id: number }> {
  const userId = ctx.viewer.id;
  if (userId == null) throw new Problem("unauthenticated");
  const [row] = await ctx.tx.execute<{ id: number }>(sql`
    INSERT INTO apns_voip_tokens (user_id, token, env, bundle_id)
    VALUES (${userId}, ${input.token}, ${input.env}, ${input.bundleId})
    ON CONFLICT (token) DO UPDATE
       SET user_id = EXCLUDED.user_id, env = EXCLUDED.env, bundle_id = EXCLUDED.bundle_id, updated_at = now()
    RETURNING id`);
  if (!row) throw new Problem("internalError");
  return { id: Number(row.id) };
}

/** `DELETE /me/push-subscriptions/voip_<id>`: the viewer's own, or nothing. */
export async function deleteVoipToken(ctx: DataContext, id: number): Promise<number> {
  const userId = ctx.viewer.id;
  if (userId == null) return 0;
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    DELETE FROM apns_voip_tokens WHERE id = ${id} AND user_id = ${userId} RETURNING id`);
  return [...rows].length;
}

/* --------------------------------------------------------------- the jobs */

/**
 * The call, its row locked for the rest of the transaction. Taken FIRST by any
 * job that changes seats and may end the call, in `answer`'s order (`calls`,
 * then `call_participants`), so the two never deadlock.
 */
export async function lockCallForJob(ctx: DataContext, callId: number): Promise<CallRow | null> {
  await ctx.tx.execute(sql`SELECT id FROM calls WHERE id = ${callId} FOR UPDATE`);
  return (await selectCalls(ctx, sql`c.id = ${callId}`))[0] ?? null;
}

/** Ringing calls older than `olderThanSeconds`, oldest first: the sweeper's. */
export async function staleRingingCallsForJob(ctx: DataContext, olderThanSeconds: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    SELECT id FROM calls
     WHERE state = 'ringing' AND created_at < now() - make_interval(secs => ${olderThanSeconds})
     ORDER BY created_at`);
  return [...rows].map((r) => Number(r.id));
}

/**
 * Active calls answered longer ago than `olderThanSeconds`, oldest first: the
 * ones the sweeper asks LiveKit about.
 */
export async function staleActiveCallsForJob(ctx: DataContext, olderThanSeconds: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    SELECT id FROM calls
     WHERE state = 'active' AND answered_at < now() - make_interval(secs => ${olderThanSeconds})
     ORDER BY answered_at`);
  return [...rows].map((r) => Number(r.id));
}

/**
 * Answered group calls older than `olderThanSeconds` that still ring somebody
 * (a seat `ringing` or `invited`): the sweeper stops their ring. Once those
 * seats are `missed` a call is no longer listed.
 */
export async function answeredGroupCallsStillRingingForJob(ctx: DataContext, olderThanSeconds: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: number }>(sql`
    SELECT c.id FROM calls c
     WHERE c.state = 'active' AND c.kind = 'group'
       AND c.created_at < now() - make_interval(secs => ${olderThanSeconds})
       AND EXISTS (SELECT 1 FROM call_participants p
                    WHERE p.call_id = c.id AND p.state IN ('ringing', 'invited'))
     ORDER BY c.created_at`);
  return [...rows].map((r) => Number(r.id));
}

export async function voipTokensForJob(
  ctx: DataContext,
  userId: number,
): Promise<{ id: number; token: string; env: string; bundleId: string | null }[]> {
  // None for an account Theta's staff suspended (OSO-1596), as `pushTargetsForJob`.
  const rows = await ctx.tx.execute<{ id: number; token: string; env: string; bundle_id: string | null }>(sql`
    SELECT t.id, t.token, t.env, t.bundle_id FROM apns_voip_tokens t
      JOIN users u ON u.id = t.user_id
     WHERE t.user_id = ${userId} AND (u.suspended_till IS NULL OR u.suspended_till < now())
     ORDER BY t.id`);
  return [...rows].map((r) => ({ id: Number(r.id), token: r.token, env: r.env, bundleId: r.bundle_id ?? null }));
}

/** A token APNs said is dead. */
export async function deleteVoipTokenForJob(ctx: DataContext, id: number): Promise<void> {
  await ctx.tx.execute(sql`DELETE FROM apns_voip_tokens WHERE id = ${id}`);
}
