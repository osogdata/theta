-- ===========================================================================
-- GROUP CHATS ARE OPT-IN: KEEP THE WRITERS, TELL THE REST — THE TOOL FOR IT
-- ===========================================================================
--
-- 0193 made a group's chat opt-in, but left alone the seats the old rule
-- (0097) gave every active member. Those are trimmed once: a seat is kept only
-- if that member has EVER written a regular message in that chat — a message
-- since deleted still counts, a system line (`user_left`, `user_rejoined`, a
-- post card) does not. No exception for the group's admins or the chat's
-- creator: who never wrote is in a room they never chose, whatever their role.
--
-- THIS MIGRATION DOES NOT TRIM. It takes milliseconds: it records the cutoff,
-- creates the functions below and the preview's policies. The trim itself is
-- `tools/group-chat-opt-in-trim.ts`, run once in prod AFTER the deploy (see
-- the tool's header for the command). Done inside the deploy's migration it
-- took ~100 s at ~680k seats in a worst-case local timing, holding row locks
-- on most of them, and deadlocked against the serving build: a member marking
-- the chat read waited on a seat the trim had locked while holding the lock
-- the policies below then needed, and Postgres killed the migration. The tool
-- instead calls `app_group_chat_keep_writers` per chat, a batch at a time, each
-- in its own short transaction, so a write to a seat waits for one batch at
-- most and the preview's policies are long committed.
--
-- THE CUTOFF GUARD. Between the deploy and the tool's run, members press
-- "Deltag" (`app_join_group_chat`) and take seats they have not written from
-- yet. The trim must never take those. So this migration records its own
-- `now()` as `app_group_chat_opt_in_cutoff()`, and only a seat whose row was
-- created AND whose state last changed before it is a candidate:
-- `greatest(created_at, state_changed_at) < cutoff`. A fresh join inserts a
-- seat (`created_at`, `state_changed_at` = now()); a join that revives an old
-- `left` seat stamps `state_changed_at` = now(); the trigger's bot seat and
-- `app_create_group_chat`'s creator seat do the same. Either way the seat is
-- newer than the cutoff and is left alone.
--
-- Each person whose seat is taken gets ONE bell row per chat (type 1039,
-- `groupChatOptIn`): "Chatten i <gruppe> er nu frivillig. Deltag igen, når du
-- vil.", linking to the group's chat tab. Bell only: written here, never by
-- `notify()`, so nothing is pushed or mailed (`pushed_at` stays NULL, no job
-- is enqueued). It does not consult notification preferences or group
-- mutes: this is a one-time notice about a change to the product, not news.
--
-- THREE KINDS OF SEAT ARE TREATED DIFFERENTLY:
--   * a BOT's seat is kept and the bot is never told. A group's bot is seated
--     in its chat so that "Kære <navn>" reaches it (llm-bot/address.ts); it is
--     not a person in a room it did not choose, and has no bell anyway;
--   * a DELETED account's seat is taken like any other, but nobody is told:
--     there is nobody to tell (`notify()`'s recipients exclude them the same
--     way, through the fan-out lists). Nor is anyone told about the chat of a
--     soft-deleted group: the group is gone;
--   * a seat that is not `accepted` (a `left` row from before 0193) is taken
--     whether or not its member wrote, and silently: they had already left.
--     Leaving now deletes the seat, and a `left` seat would hide the chat's
--     preview from its member (`findGroupChatPreviewV1` reads a member with
--     no seat), so the Chat tab would load nothing and offer no Deltag.
--
-- THEIR UNREAD MESSAGE NOTIFICATIONS FOR THAT CHAT ARE MARKED READ (type
-- 1016, `directMessage`), as leaving any thread does (`markDmNotificationsRead`
-- in src/data/dms.ts): otherwise the hour's e-mail (`runEmailJob`) would
-- still mail "N nye beskeder" about a chat they were just told is optional.
--
-- BADGES NEED NO RECOMPUTING. The bell badge (`unreadNotificationCount`) and
-- the Beskeder badge (`unreadSummary`) are both counted on read, from these
-- rows; neither is stored. A phone's icon number is the device's own and
-- moves on its next push or badge sync, as it does after any change made
-- elsewhere.
--
-- IDEMPOTENT. A seat taken is gone, and its notice was written in the same
-- statement, so a second run (or a run resumed after a crash) finds nothing
-- more to take and tells nobody twice. Which messages count is BEST EFFORT
-- under READ COMMITTED: a member whose first message commits while their
-- batch runs may still lose the seat. They are told like everyone else, and
-- can rejoin.
--
-- NOBODY BUT THE OWNER RUNS THESE: revoked from PUBLIC and never granted to
-- `theta_app`. The tool connects as the owner (DATABASE_ADMIN_URL), as does
-- the test's admin connection.

-- The moment this migration ran, baked into a function: a seat older than
-- this was given by the old rule; a newer one was taken on purpose.
DO $$
BEGIN
  EXECUTE format(
    'CREATE OR REPLACE FUNCTION app_group_chat_opt_in_cutoff() RETURNS timestamptz
       LANGUAGE sql IMMUTABLE PARALLEL SAFE AS %L',
    format('SELECT %L::timestamptz', now()));
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_group_chat_opt_in_cutoff() FROM PUBLIC;--> statement-breakpoint

-- The seats of ONE group chat the trim would take, and whether each one's
-- member is told. The one statement of the rule: the batch below takes from
-- it, the tool's --dry-run counts it.
--
-- PER CHAT, INDEX-FRIENDLY: the chat's seats through
-- `conversation_participants_conversation_id_idx`, the chat's writers
-- through `messages_conversation_id_id_idx`, read once into a hashed set
-- (`NOT IN` over a non-null column) instead of a probe per seat.
CREATE OR REPLACE FUNCTION app_group_chat_trim_candidates(p_conversation_id bigint)
RETURNS TABLE (seat_id bigint, user_id bigint, group_id bigint, notify boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT cp.id, cp.user_id, c.group_id,
         cp.state = 'accepted' AND u.deleted_at IS NULL AND g.deleted_at IS NULL
    FROM conversations c
    JOIN conversation_participants cp ON cp.conversation_id = c.id
    JOIN users u ON u.id = cp.user_id AND NOT u.is_bot
    LEFT JOIN groups g ON g.id = c.group_id
   WHERE c.id = p_conversation_id
     AND c.group_id IS NOT NULL
     AND greatest(cp.created_at, cp.state_changed_at) < app_group_chat_opt_in_cutoff()
     AND (cp.state <> 'accepted'
          OR cp.user_id NOT IN (
            SELECT m.author_id FROM messages m
             WHERE m.conversation_id = p_conversation_id
               AND m.kind = 'regular'
               AND m.author_id IS NOT NULL))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_group_chat_trim_candidates(bigint) FROM PUBLIC;--> statement-breakpoint

-- ONE BATCH: takes at most `p_limit` seats of one group chat, tells their
-- members, marks their 1016s for the chat read, and answers how many seats it
-- took (`removed`), notices it wrote (`told`) and 1016s it marked read
-- (`dismissed`). Called until it answers 0 removed. ONE STATEMENT: the
-- DELETE's RETURNING feeds the INSERT, so a seat taken and its notice are one
-- atomic act.
--
-- SKIP LOCKED, TWICE, SO IT NEVER WAITS ON THE SERVING BUILD AND CANNOT
-- DEADLOCK WITH IT. A seat the app is writing to right now (a mark-read, a
-- mute) is left for a later batch (the tool counts again at the end and goes
-- back for any seat skipped that way). A 1016 the app has locked is left
-- alone: a mark-read (`markReadThrough`) locks the member's 1016s for the chat
-- FIRST and their seat SECOND, the opposite order to this statement, and it
-- is marking those same rows read itself. Waiting on them here, holding the
-- seat it waits for, would be a deadlock.
--
-- The cutoff is checked again on the locked row itself (`cp` below): a seat
-- revived by a join that committed after the candidates were read is re-read
-- at lock time and no longer qualifies.
CREATE OR REPLACE FUNCTION app_group_chat_keep_writers(p_conversation_id bigint, p_limit integer)
RETURNS TABLE (removed integer, told integer, dismissed integer)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH picked AS (
    SELECT cp.id, t.user_id, t.group_id, t.notify
      FROM (SELECT * FROM app_group_chat_trim_candidates(p_conversation_id)
             ORDER BY seat_id LIMIT p_limit) t
      JOIN conversation_participants cp ON cp.id = t.seat_id
     WHERE greatest(cp.created_at, cp.state_changed_at) < app_group_chat_opt_in_cutoff()
       FOR UPDATE OF cp SKIP LOCKED
  ), removed AS (
    DELETE FROM conversation_participants cp
     USING picked p
     WHERE cp.id = p.id
    RETURNING p.user_id, p.group_id, p.notify
  ), told AS (
    INSERT INTO notifications (user_id, notification_type, group_id, data, in_bell)
    SELECT r.user_id, 1039, r.group_id,
           jsonb_build_object('conversation_id', p_conversation_id), true
      FROM removed r
     WHERE r.notify
    RETURNING 1
  ), dismissed AS (
    UPDATE notifications n SET read = true
     WHERE n.id IN (
       SELECT n2.id FROM notifications n2 JOIN removed r ON n2.user_id = r.user_id
        WHERE n2.notification_type = 1016
          AND n2.read = false
          AND n2.data->>'conversation_id' = p_conversation_id::text
          FOR UPDATE OF n2 SKIP LOCKED)
    RETURNING 1
  )
  SELECT (SELECT count(*)::integer FROM removed),
         (SELECT count(*)::integer FROM told),
         (SELECT count(*)::integer FROM dismissed)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_group_chat_keep_writers(bigint, integer) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- THE PREVIEW: an active member reads a group's chat without a seat
-- ---------------------------------------------------------------------------
--
-- Every table the conversation and its thread are assembled from admitted
-- participants only (`app_is_participant`, 0001/0006). A member who has not
-- joined has no seat, so each gets a second PERMISSIVE policy, FOR SELECT
-- only: Postgres ORs permissive policies, so a seat still reads as before,
-- and `app_can_preview_group_chat` adds the group's active members.
--
-- EACH PREVIEW POLICY REPEATS ITS TABLE'S OWN SEAT CHECK FIRST. Postgres puts
-- this policy's USING ahead of the table's own in the OR it builds, and
-- neither SECURITY DEFINER function can be inlined, so a bare
-- `app_can_preview_group_chat(…)` here was called for every row every viewer
-- read — every 1:1 DM included — before the seat check: about 3x on a long
-- thread's fingerprint poll. With the seat check first, a seated reader
-- answers on its first call and only a real previewer pays for the probe.
--
-- SELECT ONLY, AND THAT IS THE WHOLE SAFETY ARGUMENT. Every write policy on
-- these tables is untouched, so a previewer can change nothing the database
-- did not already let them change. The routes refuse them first anyway: every
-- write in routes/v1/conversations.ts and routes/v1/messages.ts starts at
-- `requireSeat` / `conversationReadable`, which ask for a seat explicitly and
-- do not lean on these policies.
--
-- CREATED HERE, LAST, NOT IN 0193: each CREATE POLICY takes ACCESS EXCLUSIVE
-- on its table until the deploy's migration transaction commits, so they come
-- at the very end and are held for a moment. NOT BEHIND A QUEUE: an ACCESS
-- EXCLUSIVE request that waits (on a long chat query of the serving build)
-- makes every later read of these tables wait behind it. `lock_timeout` caps
-- that wait at 5 s; past it the statement fails, and with it the deploy's
-- whole migration transaction, cleanly (drizzle runs every pending migration
-- in ONE transaction: nothing of 0193 or 0194 is left half-applied). Deploy
-- again. Reset to the session's own value after the policies, so a later
-- migration in the same transaction is not cut short by it.
--
-- `message_reactions` and `message_attachments` carry no RLS (their readers
-- apply the conversation's predicate themselves), so they need no policy here.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DROP POLICY IF EXISTS conversations_group_chat_preview ON conversations;--> statement-breakpoint
CREATE POLICY conversations_group_chat_preview ON conversations FOR SELECT
  USING (app_is_participant(id) OR app_can_preview_group_chat(id));--> statement-breakpoint
DROP POLICY IF EXISTS messages_group_chat_preview ON messages;--> statement-breakpoint
CREATE POLICY messages_group_chat_preview ON messages FOR SELECT
  USING (app_is_participant(conversation_id) OR app_can_preview_group_chat(conversation_id));--> statement-breakpoint
DROP POLICY IF EXISTS conversation_participants_group_chat_preview ON conversation_participants;--> statement-breakpoint
CREATE POLICY conversation_participants_group_chat_preview ON conversation_participants FOR SELECT
  USING (user_id = app_current_user_id() OR app_is_participant(conversation_id)
         OR app_can_preview_group_chat(conversation_id));--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;
