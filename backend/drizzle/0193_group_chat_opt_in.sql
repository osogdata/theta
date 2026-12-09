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
-- `app_delete_account` keeps a group's chat's key when its last seated person
-- goes (end of file): an opt-in chat can have one seat, or none.
--
-- Bodies only for the four existing functions — same signatures, so the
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
        -- 0179's mark of a seat somebody else ended: a revived seat is the
        -- member's own again.
        removed_at = NULL,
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
         OR app_can_preview_group_chat(conversation_id));--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- A GROUP'S CHAT OUTLIVES ITS LAST SEATED PERSON
-- ---------------------------------------------------------------------------
--
-- `app_delete_account` (0187's body, below) throws away a conversation's key
-- (`dek_wrapped`), its name and its system lines' text once no person is
-- seated in it any more: nobody is left who could read them. Under the old
-- seat rule a group's chat reached that point only when its group had no
-- other people in it. Opt-in, a chat with one person seated is ordinary —
-- its creator right after turning it on, the one member 0194 keeps for having
-- written, the last one who has not left — and deleting that account would
-- make every earlier message unreadable for the members who preview it or
-- join later. A group's chat belongs to the group, not to its seats; taking
-- it away is `app_delete_group_chat`'s job (0175). So both statements leave
-- a group's chat (`group_id IS NOT NULL`) alone. Everything else, the guard
-- and the signature included, is 0187's, unchanged; the grants carry over
-- with CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION app_delete_account(p_user_id bigint)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_root bigint;
  v_conversations bigint[];
BEGIN
  IF p_user_id IS NULL OR NOT (
       p_user_id IS NOT DISTINCT FROM app_current_user_id()
       OR (app_is_platform_admin()
           AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p_user_id AND u.admin))) THEN
    RAISE EXCEPTION 'app_delete_account: an account may only delete itself, or a platform admin an account that is not one';
  END IF;

  -- Their events go, except the ones a live GROUP organizes (OSO-1228): those
  -- are the group's, and stay with `author_id` nulled by the users FK below.
  DELETE FROM posts
   WHERE container_type = 'event'
     AND container_id IN (
       SELECT e.id FROM events e
        WHERE e.author_id = p_user_id
          AND NOT EXISTS (SELECT 1 FROM groups hg
                           WHERE hg.id = e.host_group_id AND hg.deleted_at IS NULL));
  DELETE FROM events e
   WHERE e.author_id = p_user_id
     AND NOT EXISTS (SELECT 1 FROM groups hg
                      WHERE hg.id = e.host_group_id AND hg.deleted_at IS NULL);
  -- Their own files on the shelf, including the ones somebody else filed
  -- there from their posts (OSO-1143): the document keeps the upload alive,
  -- and the nightly purge only takes what nothing references.
  DELETE FROM documents
   WHERE uploaded_by_id = p_user_id
      OR upload_id IN (SELECT id FROM uploads WHERE user_id = p_user_id);

  -- A surviving event's feed cards (posts.event_id, 0119) are written under
  -- its creator's name but are the event's: they stay up. Every events row
  -- still theirs at this point is one that survives.
  UPDATE posts
     SET deleted_at = coalesce(deleted_at, now()),
         deleted_by_id = author_id
   WHERE author_id = p_user_id
     AND (event_id IS NULL
          OR event_id NOT IN (SELECT id FROM events WHERE author_id = p_user_id));
  UPDATE moderation_flags
     SET snapshot_title = NULL,
         snapshot_body_html = NULL
   WHERE post_id IN (SELECT id FROM posts WHERE author_id = p_user_id);
  PERFORM app_scrub_author_deleted_post(id) FROM posts WHERE author_id = p_user_id;

  FOR v_root IN
    WITH RECURSIVE up AS (
      SELECT parent_id AS id FROM posts
       WHERE author_id = p_user_id AND parent_id IS NOT NULL
      UNION
      SELECT p.parent_id FROM posts p JOIN up ON p.id = up.id
       WHERE p.parent_id IS NOT NULL
    )
    SELECT up.id FROM up JOIN posts r ON r.id = up.id WHERE r.parent_id IS NULL
  LOOP
    UPDATE posts
       SET reply_count = (
         WITH RECURSIVE thread AS (
           SELECT c.id FROM posts c
            WHERE c.parent_id = v_root AND c.deleted_at IS NULL
              AND c.published_at IS NOT NULL
           UNION ALL
           SELECT c.id FROM posts c JOIN thread t ON c.parent_id = t.id
            WHERE c.deleted_at IS NULL AND c.published_at IS NOT NULL
         )
         SELECT count(*)::int FROM thread)
     WHERE id = v_root;
  END LOOP;

  UPDATE messages
     SET deleted_at = now()
   WHERE author_id = p_user_id
     AND kind = 'regular'
     AND deleted_at IS NULL;
  PERFORM app_scrub_deleted_message(id)
     FROM messages
    WHERE author_id = p_user_id AND kind = 'regular';
  UPDATE notifications
     SET data = data - 'excerpt'
   WHERE actor_id = p_user_id
     AND notification_type = 1016 -- theta_direct_message
     AND data ? 'excerpt';

  UPDATE broadcasts SET title = NULL, body_raw = '' WHERE author_id = p_user_id;

  UPDATE uploads SET reap_after = now()
   WHERE user_id = p_user_id AND reap_after IS DISTINCT FROM 'infinity';

  -- Read BEFORE the delete: the seats cascade with the users row.
  SELECT array_agg(conversation_id) INTO v_conversations
    FROM conversation_participants WHERE user_id = p_user_id;

  -- A 1:1 KEEPS THIS SEAT, NAMELESS AND LEFT: the person still in it is then
  -- talking to "Slettet bruger", who has left, not to themselves. Every other
  -- seat cascades as before.
  UPDATE conversation_participants cp
     SET user_id = NULL,
         state = 'left',
         state_changed_at = now(),
         left_at = coalesce(cp.left_at, now())
   WHERE cp.user_id = p_user_id
     AND EXISTS (SELECT 1 FROM conversations c
                  WHERE c.id = cp.conversation_id AND c.group_id IS NULL)
     AND (SELECT count(*) FROM conversation_participants s
           WHERE s.conversation_id = cp.conversation_id) = 2;

  DELETE FROM users WHERE id = p_user_id;

  UPDATE conversations c
     SET dek_wrapped = NULL, name = NULL
   WHERE c.id = ANY (coalesce(v_conversations, '{}'::bigint[]))
     AND c.group_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM conversation_participants cp JOIN users u ON u.id = cp.user_id
                      WHERE cp.conversation_id = c.id AND NOT u.is_bot);
  UPDATE messages m
     SET action_text = NULL
   WHERE m.conversation_id = ANY (coalesce(v_conversations, '{}'::bigint[]))
     AND m.action_text IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM conversations gc
                      WHERE gc.id = m.conversation_id AND gc.group_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM conversation_participants cp JOIN users u ON u.id = cp.user_id
                      WHERE cp.conversation_id = m.conversation_id AND NOT u.is_bot);
END
$$;
