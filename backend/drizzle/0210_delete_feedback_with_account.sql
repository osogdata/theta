-- ===========================================================================
-- A DELETED ACCOUNT'S FEEDBACK GOES WITH IT (OSO-2334)
-- ===========================================================================
--
-- Until now `app_delete_account` left the member's `feedbacks` rows behind:
-- the users FK nulled `user_id`, and the message, the transcript, the replies
-- staff sent and the attachments stayed. The attachments matter as much as
-- the text: `feedbacks.voice_upload_id` and `feedback_uploads.upload_id`
-- (0019) reference `uploads` with NO ACTION, and the nightly purge only takes
-- an upload nothing references, so a deleted member's voice memo and pictures
-- were kept for as long as the feedback was. The privacy policy says what a
-- deleted member wrote goes, and their files within a day.
--
-- So the function now deletes the member's feedback rows. `feedback_uploads`
-- and `feedback_replies` cascade (0019, 0132). The uploads are the member's
-- own (`uploads.user_id`), so the function's existing
-- `UPDATE uploads SET reap_after = now()` already stamps them; with nothing
-- referencing them any more, the next nightly purge removes the rows and the
-- files, as it does for every other upload of theirs. Staff screens read
-- feedback by id and treat a missing row as gone.
--
-- The function is SECURITY DEFINER and owned by the migration role, which
-- bypasses RLS, so the forced RLS on `feedbacks` (0019: no DELETE policy) does
-- not filter this DELETE.
--
-- Everything else, the guard and the signature included, is 0193's body,
-- unchanged; the grants carry over with CREATE OR REPLACE. No table locks: a
-- function replacement takes none on the tables it names.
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

  -- Their feedback (OSO-2334): the message, its transcript and the replies
  -- sent to it. `feedback_uploads` and `feedback_replies` cascade, so the
  -- voice memo and the pictures are referenced by nothing and go with the
  -- rest of their uploads (stamped below).
  DELETE FROM feedbacks WHERE user_id = p_user_id;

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
