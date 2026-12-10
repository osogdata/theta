-- ===========================================================================
-- GROUP CHATS ARE OPT-IN: KEEP THE WRITERS, TELL THE REST — ONE-TIME
-- ===========================================================================
--
-- 0193 made a group's chat opt-in, but left alone the seats the old rule
-- (0097) gave every active member. This trims them, once: a seat is kept only
-- if that member has EVER written a regular message in that chat — a message
-- since deleted still counts, a system line (`user_left`, `user_rejoined`, a
-- post card) does not. No exception for the group's admins or the chat's
-- creator: who never wrote is in a room they never chose, whatever their role.
--
-- Each person whose seat is taken gets ONE bell row per chat (type 1039,
-- `groupChatOptIn`): "Chatten i <gruppe> er nu frivillig. Deltag igen, når du
-- vil.", linking to the group's chat tab. Bell only: written here, never by
-- `notify()`, so nothing is pushed or mailed (`pushed_at` stays NULL, no job
-- is enqueued). It does not consult notification preferences or group
-- mutes: this is a one-time notice about a change to the product, not news.
--
-- TWO KINDS OF SEAT ARE TREATED DIFFERENTLY:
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
-- THE FUNCTION STAYS after this migration has run it — so the test can run it
-- on seeded data — but nobody can call it: revoked from PUBLIC and never
-- granted to `theta_app`. Only the migration role (the owner) and the
-- test's admin connection run it. DO NOT RUN IT AGAIN once members have
-- joined through 0193: it would take every seat whose member has not written
-- yet, and tell them again.
--
-- ONE STATEMENT: the DELETE's RETURNING feeds the INSERT, so a seat taken and
-- its notice are one atomic act. Which messages count is BEST EFFORT under
-- READ COMMITTED: the anti-join sees the messages committed when the
-- statement started, so a member whose first message commits while it runs
-- may still lose the seat. They are told like everyone else, and can rejoin.
--
-- LOCKS: TIME THIS ON STAGE BEFORE THE PROD DEPLOY. Drizzle's migrator runs
-- every pending migration in ONE transaction, and 0193 ships in the same
-- deploy. This statement takes ROW locks only, so the previous build, still
-- serving traffic, keeps reading chats while it runs; a write to a seat it
-- took (a removed member marking the chat read) waits until the transaction
-- commits. The preview's CREATE POLICY statements, which take ACCESS
-- EXCLUSIVE on `conversations`, `messages` and `conversation_participants`,
-- come LAST in this file for that reason: they are held only from there to
-- the commit. Until the commit the serving build's trigger is still 0097's, so
-- a membership that turns active while this runs is seated the old way; that
-- is a handful of seats, and they can leave. The statement is a single
-- anti-join over indexed lookups: `conversations_group_id_key` finds the group
-- chats, `conversation_participants_conversation_id_idx` their seats, and
-- `messages_author_id_idx` / `messages_conversation_id_id_idx` answer "did
-- this member ever write here". Time it on stage against production-sized
-- data before it goes to prod.

CREATE OR REPLACE FUNCTION app_group_chat_keep_writers() RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH removed AS (
    DELETE FROM conversation_participants cp
     USING conversations c, users u
     WHERE c.id = cp.conversation_id
       AND c.group_id IS NOT NULL
       AND u.id = cp.user_id
       AND NOT u.is_bot
       AND (cp.state <> 'accepted'
            OR NOT EXISTS (
              SELECT 1 FROM messages m
               WHERE m.conversation_id = cp.conversation_id
                 AND m.author_id = cp.user_id
                 AND m.kind = 'regular'))
    RETURNING cp.user_id, cp.conversation_id, c.group_id, u.deleted_at, cp.state
  ), told AS (
    INSERT INTO notifications (user_id, notification_type, group_id, data, in_bell)
    SELECT r.user_id, 1039, r.group_id,
           jsonb_build_object('conversation_id', r.conversation_id), true
      FROM removed r
      JOIN groups g ON g.id = r.group_id AND g.deleted_at IS NULL
     WHERE r.deleted_at IS NULL
       AND r.state = 'accepted'
    RETURNING 1
  ), dismissed AS (
    UPDATE notifications n SET read = true
      FROM removed r
     WHERE n.user_id = r.user_id
       AND n.notification_type = 1016
       AND n.read = false
       AND n.data->>'conversation_id' = r.conversation_id::text
    RETURNING 1
  )
  SELECT count(*)::integer FROM removed
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_group_chat_keep_writers() FROM PUBLIC;--> statement-breakpoint
SELECT app_group_chat_keep_writers();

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
-- CREATED HERE, AFTER THE CLEANUP ABOVE, NOT IN 0193: each CREATE POLICY takes
-- ACCESS EXCLUSIVE on its table until the deploy's migration transaction
-- commits. Taken last, they are held for a moment instead of for the whole
-- cleanup, which itself takes only row locks, so the serving build keeps
-- reading chats while it runs.
--
-- `message_reactions` and `message_attachments` carry no RLS (their readers
-- apply the conversation's predicate themselves), so they need no policy here.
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
