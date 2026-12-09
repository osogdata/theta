-- ===========================================================================
-- A GROUP'S CHAT IS OPT-IN: MEMBERS JOIN IT, NOTHING SEATS THEM
-- ===========================================================================
--
-- Until now a group's chat (0097) seated every active member of the group,
-- wanted or not, and a seat could not be left without leaving the group. In a
-- large group that is a room nobody chose to be in, notifying everyone of
-- everything. The chat becomes a chat room instead: a member of the group goes
-- in when they want to, stays as long as they like and leaves when they want.
--
-- So, from here:
--   * creating the chat seats only the person who turned it on — and the
--     group's bot, if it has one (below);
--   * a membership created, updated or reactivated seats nobody but a bot —
--     the seat trigger keeps its UNSEAT half for everyone: ending a membership
--     (status away from active, a moved row, a DELETE) still takes the seat,
--     since the chat is for the group's members only;
--   * `app_join_group_chat` is how an active member takes a seat;
--   * `app_can_preview_group_chat` says who may look in without one — the
--     group's active members, never a public group's outsiders.
--
-- `app_messenger_claim` relied on the trigger to seat its claimant: it makes
-- them a member, and a claimant has written in the chat by definition. It now
-- joins them itself (below), in the same transaction as the claim.
--
-- A GROUP'S BOT IS STILL SEATED AUTOMATICALLY. It answers only in a room it
-- holds a seat in (`seatedParticipantsForBot`), so "Kære <navn>" reaches it in
-- the group's chat only while it is seated there — and a bot cannot press
-- "Deltag". It is not a person in a room it did not choose. So the chat's
-- creation seats the group's active bot members, and the trigger seats a bot
-- whose membership becomes active in a group that already has a chat (a bot
-- created after its group's chat was turned on: `bots/lifecycle.ts` makes it
-- a member and nothing else). 0194 keeps bot seats for the same reason.
--
-- The seats members already have, given to them by the old rule, are not
-- touched here: 0194 trims them, one-time.
--
-- Bodies only for the three existing functions — same signatures, so the
-- previous build, serving while this deploys, is unaffected.

CREATE OR REPLACE FUNCTION app_sync_group_chat_seat() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  chat bigint;
BEGIN
  -- Unseat anyone whose membership ends. Joining is a person's own act
  -- (`app_join_group_chat`); only a bot is seated here (below).
  IF TG_OP <> 'INSERT' AND (
       TG_OP = 'DELETE' OR NEW.status <> 'active'
       OR NEW.user_id <> OLD.user_id OR NEW.group_id <> OLD.group_id) THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('group_chat:' || OLD.group_id::text, 0));
    SELECT c.id INTO chat FROM conversations c WHERE c.group_id = OLD.group_id;
    IF chat IS NOT NULL THEN
      DELETE FROM conversation_participants
       WHERE conversation_id = chat AND user_id = OLD.user_id;
    END IF;
  END IF;

  -- A bot becoming an active member is seated in its group's chat, as 0098
  -- seated everybody: it cannot join by itself.
  IF TG_OP <> 'DELETE' AND NEW.status = 'active'
     AND EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.is_bot) THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('group_chat:' || NEW.group_id::text, 0));
    SELECT c.id INTO chat FROM conversations c WHERE c.group_id = NEW.group_id;
    IF chat IS NOT NULL THEN
      INSERT INTO conversation_participants
        (conversation_id, user_id, state, state_changed_at, last_read_message_id)
      VALUES (chat, NEW.user_id, 'accepted', now(),
              (SELECT max(m.id) FROM messages m WHERE m.conversation_id = chat))
      ON CONFLICT (conversation_id, user_id) DO UPDATE
        SET state = 'accepted', left_at = NULL, state_changed_at = now();
    END IF;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_create_group_chat(p_group_id bigint) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  chat bigint;
BEGIN
  -- First, so the checks below also read after a concurrent expulsion.
  PERFORM pg_advisory_xact_lock(hashtextextended('group_chat:' || p_group_id::text, 0));

  PERFORM app_assert_group_admin(p_group_id);
  IF NOT EXISTS (SELECT 1 FROM memberships m
                  WHERE m.group_id = p_group_id AND m.user_id = app_current_user_id()
                    AND m.status = 'active') THEN
    RAISE EXCEPTION 'app_create_group_chat: not a member' USING ERRCODE = '42501';
  END IF;

  -- NO NAME OF ITS OWN: the group's name is its title (the serializer's
  -- `name ?? group.name`), so a renamed group retitles its chat, and nothing
  -- here is DM text a sealed-names release (0092) would have to seal.
  INSERT INTO conversations (created_by_id, group_id)
  SELECT app_current_user_id(), g.id
    FROM groups g WHERE g.id = p_group_id AND g.deleted_at IS NULL
  ON CONFLICT (group_id) WHERE group_id IS NOT NULL DO NOTHING
  RETURNING id INTO chat;

  IF chat IS NULL THEN
    SELECT c.id INTO chat FROM conversations c WHERE c.group_id = p_group_id;
    RETURN chat;
  END IF;

  -- The one who turned it on, and no other person: the others join if they
  -- want. The group's active bot members are seated too — a bot cannot join.
  INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
  VALUES (chat, app_current_user_id(), 'accepted', now())
  ON CONFLICT (conversation_id, user_id) DO NOTHING;
  INSERT INTO conversation_participants (conversation_id, user_id, state, state_changed_at)
  SELECT chat, m.user_id, 'accepted', now()
    FROM memberships m JOIN users u ON u.id = m.user_id AND u.is_bot
   WHERE m.group_id = p_group_id AND m.status = 'active'
  ON CONFLICT (conversation_id, user_id) DO NOTHING;
  RETURN chat;
END
$$;--> statement-breakpoint

-- The viewer takes a seat in a group's chat: accepted, not muted, and caught
-- up (read pointer at the latest message), so joining a busy chat does not
-- open on a wall of unread. Answers the seat's id. Idempotent: a seat already
-- there is answered as it is, unchanged — a muted seat stays muted. A seat
-- that is there but not `accepted` (a `left` row from before 0193: leaving
-- now deletes the seat) is made over as a fresh join, not kept dead.
--
-- Only an ACTIVE member of the chat's group, the same audience the unseat
-- trigger keeps it to (42501 for anyone else, P0002 for a conversation that
-- is not a group's chat). The membership row is read FOR SHARE so an
-- expulsion cannot slip between the check and the INSERT: the expelling
-- UPDATE (or DELETE) waits for this transaction, and its trigger's DELETE then
-- sees the new seat and takes it; an expulsion that came first makes the
-- locked re-read find no active row.
CREATE OR REPLACE FUNCTION app_join_group_chat(p_conversation_id bigint) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  me bigint := app_current_user_id();
  g bigint;
  seat bigint;
BEGIN
  SELECT c.group_id INTO g FROM conversations c
   WHERE c.id = p_conversation_id AND c.group_id IS NOT NULL;
  IF g IS NULL THEN
    RAISE EXCEPTION 'app_join_group_chat: not a group chat' USING ERRCODE = 'P0002';
  END IF;

  -- A soft-deleted group's chat is nobody's to join, as it is nobody's to
  -- create (`app_create_group_chat`): refused like a non-member.
  PERFORM 1 FROM memberships m
    JOIN groups gr ON gr.id = m.group_id AND gr.deleted_at IS NULL
    WHERE m.group_id = g AND m.user_id = me AND m.status = 'active'
    FOR SHARE OF m;
  IF me IS NULL OR NOT FOUND THEN
    RAISE EXCEPTION 'app_join_group_chat: not a member' USING ERRCODE = '42501';
  END IF;

  INSERT INTO conversation_participants
    (conversation_id, user_id, state, state_changed_at, muted, last_read_message_id)
  VALUES (p_conversation_id, me, 'accepted', now(), false,
          (SELECT max(m.id) FROM messages m WHERE m.conversation_id = p_conversation_id))
  ON CONFLICT (conversation_id, user_id) DO UPDATE
    SET state = 'accepted', state_changed_at = now(), left_at = NULL,
        muted = false, muted_until = NULL, has_unseen_activity = false,
        last_read_message_id = EXCLUDED.last_read_message_id
    WHERE conversation_participants.state <> 'accepted'
  RETURNING id INTO seat;

  IF seat IS NULL THEN
    SELECT p.id INTO seat FROM conversation_participants p
     WHERE p.conversation_id = p_conversation_id AND p.user_id = me;
  END IF;
  RETURN seat;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_join_group_chat(bigint) FROM PUBLIC;--> statement-breakpoint

-- May the viewer look into this group's chat without a seat? An active member
-- of its group may, while the group is not soft-deleted. Never
-- `can.readContent`: a public group's posts are open to outsiders, its chat
-- is not. `conversationPreviewable` (src/db/visibility.ts) is its TS twin.
CREATE OR REPLACE FUNCTION app_can_preview_group_chat(p_conversation_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM conversations c
      JOIN groups g ON g.id = c.group_id AND g.deleted_at IS NULL
      JOIN memberships m ON m.group_id = c.group_id
     WHERE c.id = p_conversation_id
       AND c.group_id IS NOT NULL
       AND m.user_id = app_current_user_id()
       AND m.status = 'active')
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_preview_group_chat(bigint) FROM PUBLIC;--> statement-breakpoint

-- 0097's claim, joining its claimant to the group's chat: the trigger used to
-- seat them when the claim made them a member, and no longer does.
CREATE OR REPLACE FUNCTION app_messenger_claim(p_token_hash text)
RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  me bigint := app_current_user_id();
  a_id bigint;
  g bigint;
  st membership_status;
  chat bigint;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'app_messenger_claim: not signed in' USING ERRCODE = '42501';
  END IF;
  SELECT a.id, i.group_id INTO a_id, g
    FROM messenger_import_authors a
    JOIN messenger_imports i ON i.id = a.import_id AND i.status = 'done'
    JOIN groups gr ON gr.id = i.group_id AND gr.deleted_at IS NULL
   WHERE a.claim_token_hash = p_token_hash AND a.claimed_at IS NULL
   FOR UPDATE OF a;
  IF a_id IS NULL THEN
    RAISE EXCEPTION 'app_messenger_claim: no such link' USING ERRCODE = 'P0002';
  END IF;

  SELECT m.status INTO st FROM memberships m WHERE m.group_id = g AND m.user_id = me;
  IF st IN ('banned', 'expelled') THEN
    RAISE EXCEPTION 'app_messenger_claim: banned or expelled' USING ERRCODE = '42501';
  ELSIF st IS NULL THEN
    INSERT INTO memberships (user_id, group_id, role, status, joined_at)
    VALUES (me, g, 'member', 'active', now());
  ELSIF st <> 'active' THEN
    UPDATE memberships SET status = 'active', joined_at = now()
     WHERE group_id = g AND user_id = me;
  END IF;

  PERFORM app_messenger_reassign(a_id, me);
  UPDATE messenger_import_authors SET claimed_at = now() WHERE id = a_id;

  -- A claimant has written in the chat by definition: they are in it.
  SELECT c.id INTO chat FROM conversations c WHERE c.group_id = g;
  IF chat IS NOT NULL THEN
    PERFORM app_join_group_chat(chat);
  END IF;
  RETURN g;
END
$$;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_join_group_chat(bigint) TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_can_preview_group_chat(bigint) TO theta_app';
  END IF;
END $$;--> statement-breakpoint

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
-- `message_reactions` and `message_attachments` carry no RLS (their readers
-- apply the conversation's predicate themselves), so they need no policy here.
CREATE POLICY conversations_group_chat_preview ON conversations FOR SELECT
  USING (app_is_participant(id) OR app_can_preview_group_chat(id));--> statement-breakpoint
CREATE POLICY messages_group_chat_preview ON messages FOR SELECT
  USING (app_is_participant(conversation_id) OR app_can_preview_group_chat(conversation_id));--> statement-breakpoint
CREATE POLICY conversation_participants_group_chat_preview ON conversation_participants FOR SELECT
  USING (user_id = app_current_user_id() OR app_is_participant(conversation_id)
         OR app_can_preview_group_chat(conversation_id));
