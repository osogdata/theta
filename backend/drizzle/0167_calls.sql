-- ===========================================================================
-- OSO-1655: AUDIO AND VIDEO CALLS IN DIRECT MESSAGES (experiment `calls`)
-- ===========================================================================
-- (theta-internal/plans/superpowers/specs/2026-11-27-calls-ringing-design.md §4)
--
-- 1. `calls`: one row per call, in one conversation. `id` is a public id and
--    also names the LiveKit room (`call_<id>`). `state` goes ringing ->
--    active -> ended, or ringing -> ended, and never back.
--    `calls_one_live_per_conversation` is the rule "at most one live call per
--    conversation": two people pressing "Ring" at once get one call, and the
--    other gets `callInProgress`.
--
-- 2. `call_participants`: who a call is for and where each of them is. The
--    `(user_id) WHERE state = 'joined'` index answers the busy check.
--    `livekit_sid` is the LiveKit session that joined last, so a leave from a
--    session a reconnect replaced is told apart from the person leaving.
--
-- 3. RLS on both: a call is seen by whoever holds a seat in its conversation
--    that they have not left, the same people who read its thread. A person
--    who left the conversation no longer sees its calls.
--
-- 4. `apns_voip_tokens`: an iPhone's PushKit token, which rings through
--    CallKit. NO RLS, the `push_subscriptions` / `expo_push_subscriptions`
--    precedent (drizzle/0004, quirk QN7): a token moves to whoever signs in
--    on the phone, which means overwriting a row the new owner may not read,
--    and no policy expresses that. `src/data/calls.ts` filters every read
--    and write by the person. `bundle_id` is the app that registered it:
--    the VoIP topic is `<bundle_id>.voip`, and the dev build and the store
--    build have different ones.
--
-- 5. `messages.call_id`: the call a call item in the thread shows. The row
--    is `kind = 'system'` with no sealed text (`messages_call_is_system`);
--    the item renders from the call. One per call (`messages_call_id_key`).
--
-- 6. `app_callable_others(conversation ids)`: per conversation, how many
--    OTHER accepted seats belong to somebody with the `calls` experiment on
--    (granted and opted in) and a device that can ring: an Android Expo
--    subscription that said `calls`, a VoIP token, or any web push
--    subscription. SECURITY DEFINER because `user_features` is readable only
--    by its owner and staff (0068); it answers a count, never who, and only
--    for conversations the caller holds a live seat in. `can.call` is built
--    from it (src/modules/dms/capabilities.ts).
--
-- 7. `app_call_seats(conversation id)`: who a new call in this conversation
--    is for, the caller included: the accepted seats whose owner has the
--    `calls` experiment on (spec §11; a member without it is never seated,
--    rung or told). SECURITY DEFINER for the same reason as 6, and only for
--    a caller who holds an accepted seat in the conversation themselves.
--
-- Expand-only: new types, tables, two functions and a nullable column with a
-- CHECK no existing row can fail. The previous build never reads any of them.

CREATE TYPE "public"."call_media" AS ENUM('audio', 'video');--> statement-breakpoint
CREATE TYPE "public"."call_kind" AS ENUM('direct', 'group');--> statement-breakpoint
CREATE TYPE "public"."call_ring_mode" AS ENUM('ring', 'notify');--> statement-breakpoint
CREATE TYPE "public"."call_state" AS ENUM('ringing', 'active', 'ended');--> statement-breakpoint
CREATE TYPE "public"."call_end_reason" AS ENUM('completed', 'missed', 'declined', 'busy', 'cancelled', 'failed', 'unanswered');--> statement-breakpoint
CREATE TYPE "public"."call_participant_state" AS ENUM('invited', 'ringing', 'declined', 'busy', 'joined', 'left', 'missed');--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "calls" (
	"id" bigint PRIMARY KEY DEFAULT gen_public_id('calls'::regclass) NOT NULL,
	"conversation_id" bigint NOT NULL
		CONSTRAINT "calls_conversation_id_conversations_id_fk" REFERENCES "public"."conversations"("id") ON DELETE cascade,
	"created_by" bigint
		CONSTRAINT "calls_created_by_users_id_fk" REFERENCES "public"."users"("id") ON DELETE set null,
	"media" "call_media" NOT NULL,
	"kind" "call_kind" NOT NULL,
	"ring_mode" "call_ring_mode" NOT NULL,
	"state" "call_state" DEFAULT 'ringing' NOT NULL,
	"end_reason" "call_end_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calls_one_live_per_conversation" ON "calls" USING btree ("conversation_id") WHERE "calls"."state" <> 'ended';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calls_conversation_id_idx" ON "calls" USING btree ("conversation_id");--> statement-breakpoint
-- The sweeper: ringing calls older than the ring timeout.
CREATE INDEX IF NOT EXISTS "calls_state_created_at_idx" ON "calls" USING btree ("state","created_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "call_participants" (
	"call_id" bigint NOT NULL
		CONSTRAINT "call_participants_call_id_calls_id_fk" REFERENCES "public"."calls"("id") ON DELETE cascade,
	"user_id" bigint NOT NULL
		CONSTRAINT "call_participants_user_id_users_id_fk" REFERENCES "public"."users"("id") ON DELETE cascade,
	"state" "call_participant_state" DEFAULT 'invited' NOT NULL,
	"answered_device" text,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"livekit_sid" text,
	"stats" jsonb,
	CONSTRAINT "call_participants_call_id_user_id_pk" PRIMARY KEY("call_id","user_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_participants_user_id_joined_idx" ON "call_participants" USING btree ("user_id") WHERE "call_participants"."state" = 'joined';--> statement-breakpoint

ALTER TABLE calls ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE calls FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS calls_participant ON calls;--> statement-breakpoint
CREATE POLICY calls_participant ON calls FOR ALL
  USING (EXISTS (SELECT 1 FROM conversation_participants cp
                  WHERE cp.conversation_id = calls.conversation_id
                    AND cp.user_id = app_current_user_id()
                    AND cp.state <> 'left'))
  WITH CHECK (EXISTS (SELECT 1 FROM conversation_participants cp
                       WHERE cp.conversation_id = calls.conversation_id
                         AND cp.user_id = app_current_user_id()
                         AND cp.state <> 'left'));--> statement-breakpoint

ALTER TABLE call_participants ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE call_participants FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS call_participants_participant ON call_participants;--> statement-breakpoint
CREATE POLICY call_participants_participant ON call_participants FOR ALL
  USING (EXISTS (SELECT 1 FROM calls c
                   JOIN conversation_participants cp ON cp.conversation_id = c.conversation_id
                  WHERE c.id = call_participants.call_id
                    AND cp.user_id = app_current_user_id()
                    AND cp.state <> 'left'))
  WITH CHECK (EXISTS (SELECT 1 FROM calls c
                        JOIN conversation_participants cp ON cp.conversation_id = c.conversation_id
                       WHERE c.id = call_participants.call_id
                         AND cp.user_id = app_current_user_id()
                         AND cp.state <> 'left'));--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "apns_voip_tokens" (
	"id" bigint PRIMARY KEY GENERATED BY DEFAULT AS IDENTITY (sequence name "apns_voip_tokens_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL
		CONSTRAINT "apns_voip_tokens_user_id_users_id_fk" REFERENCES "public"."users"("id") ON DELETE cascade,
	"token" text NOT NULL,
	"env" text NOT NULL,
	"bundle_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apns_voip_tokens_env_check" CHECK ("apns_voip_tokens"."env" IN ('sandbox', 'production'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "apns_voip_tokens_token_key" ON "apns_voip_tokens" USING btree ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "apns_voip_tokens_user_id_idx" ON "apns_voip_tokens" USING btree ("user_id");--> statement-breakpoint

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS call_id bigint
    CONSTRAINT messages_call_id_calls_id_fk REFERENCES calls(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_call_is_system;--> statement-breakpoint
ALTER TABLE messages
  ADD CONSTRAINT messages_call_is_system CHECK (call_id IS NULL OR kind = 'system');--> statement-breakpoint
-- One item per call, found again when the call ends (a group call's is
-- written when it starts and updated in place).
CREATE UNIQUE INDEX IF NOT EXISTS messages_call_id_key
  ON messages (call_id) WHERE call_id IS NOT NULL;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_callable_others(p_conversation_ids bigint[])
  RETURNS TABLE (conv_id bigint, callable integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT o.conversation_id, count(*)::int
    FROM conversation_participants me
    JOIN conversation_participants o
      ON o.conversation_id = me.conversation_id
     AND o.user_id <> me.user_id
     AND o.state = 'accepted'
    JOIN user_features f
      ON f.user_id = o.user_id AND f.feature = 'calls' AND f.enabled AND f.opted_in
   WHERE me.user_id = app_current_user_id()
     AND me.state <> 'left'
     AND me.conversation_id = ANY (p_conversation_ids)
     AND (EXISTS (SELECT 1 FROM expo_push_subscriptions e
                   WHERE e.user_id = o.user_id AND e.platform = 'android' AND 'calls' = ANY (e.capabilities))
          OR EXISTS (SELECT 1 FROM apns_voip_tokens v WHERE v.user_id = o.user_id)
          OR EXISTS (SELECT 1 FROM push_subscriptions w WHERE w.user_id = o.user_id))
   GROUP BY o.conversation_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_callable_others(bigint[]) FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_call_seats(p_conversation_id bigint)
  RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT o.user_id
    FROM conversation_participants me
    JOIN conversation_participants o
      ON o.conversation_id = me.conversation_id
     AND o.state = 'accepted'
    JOIN user_features f
      ON f.user_id = o.user_id AND f.feature = 'calls' AND f.enabled AND f.opted_in
   WHERE me.user_id = app_current_user_id()
     AND me.state = 'accepted'
     AND me.conversation_id = p_conversation_id
   ORDER BY o.user_id
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_seats(bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_callable_others(bigint[]) TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_call_seats(bigint) TO theta_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON calls TO theta_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON call_participants TO theta_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON apns_voip_tokens TO theta_app';
    EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE apns_voip_tokens_id_seq TO theta_app';
  END IF;
END $$;--> statement-breakpoint
