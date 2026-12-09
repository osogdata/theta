-- ===========================================================================
-- THE ADMIN DASHBOARD COUNTS DIRECT MESSAGES
-- ===========================================================================
--
-- One more figure beside users, groups, posts and the rest: the direct
-- messages people have sent, 1:1 and group DMs alike. A group's own chat
-- (`conversations.group_id`, OSO-1016) is not a DM and is left out, as are
-- system lines and post cards (`kind = 'system'`), messages brought in by a
-- Messenger import (`import_id`), deleted messages and bots' messages, the
-- same way `app_admin_stat_totals` leaves deleted and bot posts out (0074).
-- A message still held back by a transcode (`published_at IS NULL`) has not
-- been sent yet.
--
-- A NEW FUNCTION, not a seventh column on `app_admin_stat_totals`: changing
-- that one's row type breaks the statement the previous build has prepared
-- ("cached plan must not change result type") while the deploy rolls.
-- It reads counts only, never a body, so the sealed text (0092/0096) is
-- untouched. CREATE OR REPLACE, so a preview database that ran it early can
-- forget its row and run it again.
-- ===========================================================================

CREATE OR REPLACE FUNCTION app_admin_stat_dm_message_count()
  RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM app_assert_platform_admin();

  RETURN (
    SELECT count(*)::bigint
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE c.group_id IS NULL
       AND m.kind = 'regular'
       AND m.import_id IS NULL
       AND m.deleted_at IS NULL
       AND m.published_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = m.author_id AND b.is_bot)
  );
END
$$;--> statement-breakpoint

REVOKE EXECUTE ON FUNCTION app_admin_stat_dm_message_count() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_admin_stat_dm_message_count() TO theta_app;
