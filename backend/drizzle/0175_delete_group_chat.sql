-- ===========================================================================
-- A GROUP'S CHAT CAN BE DELETED AGAIN (OSO-1693)
-- ===========================================================================
--
-- Until now a group's chat (OSO-1016, 0097) was on for good once on. A member
-- who ticked "Gruppechat" while creating a group by mistake had no way back.
-- `app_delete_group_chat` deletes the conversation; messages, seats, calls and
-- a Messenger import go with it by their ON DELETE CASCADE, and the pictures'
-- uploads, unreferenced, are reaped by the usual sweep. Turning the chat on
-- again later makes a new, empty one, so the two share switches (0161) go
-- back off with it: a new chat starts as quiet as the first did.
--
-- WHO: the same as `app_create_group_chat` — a group admin with an active
-- membership. The route checks this too; it is repeated here because the
-- function is SECURITY DEFINER.
--
-- A REPORT OUTLIVES THE CHAT, pending or handled, as it outlives the
-- accounts it names (0157): otherwise whoever was reported could make the case
-- go away, and a moderator waiting on it would lose it. It does not stop the
-- delete either, which would tell the admin a report exists, an illegal-content
-- one to Theta about themselves included. A report's snapshot is sealed under
-- the conversation's key, which lives on the conversation's row (`dek_wrapped`,
-- read through `app_dm_report_keys`), so with a report on it the row stays:
-- detached from the group (which frees `group_id` for a new chat) and emptied
-- of seats, calls, imports and messages. With no seats nobody can open it; the
-- report can still be read. Without a report the row goes too.
--
-- The chat's row is locked FOR UPDATE before the reports are looked at: a
-- report being filed holds a KEY SHARE lock on it (its foreign key) until it
-- commits, so the look waits for it and sees it, and a report filed after
-- fails on the missing chat rather than vanishing in the cascade.
--
-- NOT DURING A CALL. `calls` cascades as well, and a call still ringing or
-- running would lose its row while its room and the people in it stay up,
-- never told it ended.
--
-- Answers 'deleted', 'none' (there was no chat) or 'in_call'. The
-- same advisory lock as creating, so a delete and a create take turns.
--
-- Expand-only: a new function.

CREATE OR REPLACE FUNCTION app_delete_group_chat(p_group_id bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  chat bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('group_chat:' || p_group_id::text, 0));

  PERFORM app_assert_group_admin(p_group_id);
  IF NOT EXISTS (SELECT 1 FROM memberships m
                  WHERE m.group_id = p_group_id AND m.user_id = app_current_user_id()
                    AND m.status = 'active') THEN
    RAISE EXCEPTION 'app_delete_group_chat: not a member' USING ERRCODE = '42501';
  END IF;

  SELECT c.id INTO chat FROM conversations c WHERE c.group_id = p_group_id FOR UPDATE;
  IF chat IS NULL THEN
    RETURN 'none';
  END IF;
  IF EXISTS (SELECT 1 FROM calls k WHERE k.conversation_id = chat AND k.state <> 'ended') THEN
    RETURN 'in_call';
  END IF;

  IF EXISTS (SELECT 1 FROM dm_reports r WHERE r.conversation_id = chat) THEN
    -- Detached first: the seat sync (0097) follows `group_id`.
    UPDATE conversations SET group_id = NULL, updated_at = now() WHERE id = chat;
    -- Seats before messages: a card's step-back trigger (0156) has none to move.
    DELETE FROM conversation_participants WHERE conversation_id = chat;
    DELETE FROM calls WHERE conversation_id = chat;
    DELETE FROM messenger_imports WHERE conversation_id = chat;
    DELETE FROM messages WHERE conversation_id = chat;
  ELSE
    DELETE FROM conversations WHERE id = chat;
  END IF;
  UPDATE groups SET share_posts_in_chat = false, share_events_in_chat = false
   WHERE id = p_group_id;
  RETURN 'deleted';
END
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app_delete_group_chat(bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_delete_group_chat(bigint) TO theta_app';
  END IF;
END $$;
