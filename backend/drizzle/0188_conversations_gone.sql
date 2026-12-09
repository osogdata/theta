-- ===========================================================================
-- WHICH OF THESE CONVERSATIONS NO LONGER EXIST — OSO-1983
--
-- A DM notification names its conversation only in `data.conversation_id`
-- (no foreign key), and its excerpt is sealed under that conversation's key,
-- which lives on the conversation's row. When the row goes — a group's chat
-- deleted (OSO-1693, 0175), or any later path that removes a conversation —
-- the notifications stay and their excerpts can never open again.
--
-- That is not a crypto failure, and `theta_dm_open_failures_total` pages on
-- every one: one deleted chat with many members kept it firing for hours, as
-- the worker re-read the same unread rows on each pass. The reader
-- (`openDmExcerpts`) asks this function about the conversations it found no
-- key for, and opens a gone conversation's excerpts to no preview without
-- counting them.
--
-- SECURITY DEFINER because under a viewer's RLS a conversation they are not
-- (or no longer) in reads exactly like one that does not exist, and THAT case
-- must still count. It answers only "does a row with this id exist": no
-- participants, no names, no key. Conversation ids are random (`gen_public_id`),
-- so the answer is not an enumeration aid.
--
-- Not a cleanup of the rows: emptying a big chat's notifications inside the
-- delete would hold the admin's request for as long as the update takes.
--
-- Expand-only: a new function.
-- ===========================================================================

CREATE OR REPLACE FUNCTION app_conversations_gone(p_ids bigint[]) RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT i FROM unnest(p_ids) AS i
   WHERE NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = i)
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app_conversations_gone(bigint[]) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_conversations_gone(bigint[]) TO theta_app';
  END IF;
END $$;
