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
-- Each person whose seat is taken gets ONE bell row per chat (type 1038,
-- `groupChatOptIn`): "Chatten i <gruppe> er nu frivillig — deltag igen, når du
-- vil", linking to the group's chat tab. Bell only: written here, never by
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
--     way, through the fan-out lists).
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
-- test's admin connection run it. Running it again is harmless: the seats
-- it would take are gone, so nobody is told twice.
--
-- ONE STATEMENT: the DELETE's RETURNING feeds the INSERT, so a seat taken and
-- its notice are one atomic act. Which messages count is BEST EFFORT under
-- READ COMMITTED: the anti-join sees the messages committed when the
-- statement started, so a member whose first message commits while it runs
-- may still lose the seat. They are told like everyone else, and can rejoin.
--
-- LOCKS — TIME THIS ON STAGE BEFORE THE PROD DEPLOY. Drizzle's migrator runs
-- every pending migration in ONE transaction, and 0193 ships in the same
-- deploy. Its CREATE POLICY statements on `conversations`, `messages` and
-- `conversation_participants` take ACCESS EXCLUSIVE on those tables until
-- that transaction commits, so this statement runs while they are held. The
-- whole time it runs, the previous build still serving traffic cannot read
-- any chat: the inbox, threads and the unread badge (`GET /me`) all block. The
-- statement is a single anti-join over indexed lookups:
-- `conversations_group_id_key` finds the group chats,
-- `conversation_participants_conversation_id_idx` their seats, and
-- `messages_author_id_idx` / `messages_conversation_id_id_idx` answer "did
-- this member ever write here". It must be timed on stage against
-- production-sized data before it goes to prod. If that time is not
-- acceptable as a read stall, ship this migration in a deploy of its own.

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
       AND NOT EXISTS (
         SELECT 1 FROM messages m
          WHERE m.conversation_id = cp.conversation_id
            AND m.author_id = cp.user_id
            AND m.kind = 'regular')
    RETURNING cp.user_id, cp.conversation_id, c.group_id, u.deleted_at
  ), told AS (
    INSERT INTO notifications (user_id, notification_type, group_id, data, in_bell)
    SELECT r.user_id, 1038, r.group_id,
           jsonb_build_object('conversation_id', r.conversation_id), true
      FROM removed r
     WHERE r.deleted_at IS NULL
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
