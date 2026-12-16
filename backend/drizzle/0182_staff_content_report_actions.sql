-- THETA'S STAFF ACT ON A POST OR COMMENT REPORTED AS ILLEGAL (OSO-1595).
--
-- Until now `/admin/reports` could only list a content report (0155). The staff
-- may now hide it, delete it or dismiss the report. Four things here:
--
-- 1. `posts.staff_hidden_at`: a hide by Theta. It sets `hidden_at` as every
--    hide does, so every reader that withholds a hidden post withholds this
--    one too, and marks the row as Theta's, so the read rule stops admitting
--    the group's moderators (`heldPostVisible`, `heldPostReadable`) and the
--    group's "Vis igen" refuses it. Only the staff undo it.
--
-- 2. A COPY OF WHAT WAS REPORTED on the report row, taken when the report is
--    filed (as `moderation_flags` does since 0054), so neither an edit, a
--    delete nor the author's account erasure takes the evidence with it.
--    `app_delete_account` does not touch `content_reports`, so the copy
--    outlives the account on purpose (decided 2026-12-07); the nightly purge
--    empties it 90 days after the report closes, as the privacy policy says
--    of every report copy (`clearClosedSnapshotsForJob`). Reports filed
--    before this migration get the copy now, where the content still exists.
--    `outcome` records which removal closed the report.
--
-- 3. SECURITY DEFINER functions for the staff's writes and reads. A site admin
--    holds no seat in a private group, so `posts_all` admits none of these
--    rows to them; each function opens with `app_is_platform_admin()`, as
--    `app_admin_stat_*` do, and touches only the row it is given (and, for a
--    root, its thread's flags).
--
-- 4. The group's own pending flags (`moderation_flags`) on the content, and in
--    its thread for a root, are closed by Theta's removal, so the group's
--    queue does not offer a restore that the read rule now refuses.

ALTER TABLE "posts" ADD COLUMN "staff_hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_reports" ADD COLUMN "snapshot_title" text;--> statement-breakpoint
ALTER TABLE "content_reports" ADD COLUMN "snapshot_body_html" text;--> statement-breakpoint
ALTER TABLE "content_reports" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_outcome_check" CHECK ("content_reports"."outcome" IN ('hidden', 'deleted'));--> statement-breakpoint

-- The copy for the reports already filed.
UPDATE content_reports r
   SET snapshot_title = p.title,
       snapshot_body_html = p.body_html
  FROM posts p
 WHERE p.id = r.post_id
   AND r.snapshot_body_html IS NULL;--> statement-breakpoint

-- What the staff queue needs to know of each reported post: whether it is
-- still there and in which state, and the parts the notices quote.
CREATE OR REPLACE FUNCTION app_staff_post_states(p_post_ids bigint[])
RETURNS TABLE (
  post_id bigint,
  author_id bigint,
  parent_id bigint,
  group_id bigint,
  title text,
  body_raw text,
  hidden_at timestamptz,
  staff_hidden_at timestamptz,
  deleted_at timestamptz,
  is_anonymous boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.author_id, p.parent_id, p.group_id, p.title, p.body_raw,
         p.hidden_at, p.staff_hidden_at, p.deleted_at, p.is_anonymous
    FROM posts p
   WHERE p.id = ANY (p_post_ids)
     AND app_is_platform_admin()
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_post_states(bigint[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_post_states(bigint[]) TO theta_app;--> statement-breakpoint

-- Hide or delete, as Theta. `p_action` is 'hidden' or 'deleted'. True when
-- this call changed the row; false when it was already removed by Theta or
-- deleted (the route answers 409). Closes the group's pending flags on the
-- content and, for a root, on its whole thread.
CREATE OR REPLACE FUNCTION app_staff_remove_post(p_post_id bigint, p_action text, p_reason text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor bigint := nullif(current_setting('app.user_id', true), '')::bigint;
  v_parent bigint;
  v_root bigint;
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_staff_remove_post: platform admins only' USING ERRCODE = '42501';
  END IF;
  IF p_action NOT IN ('hidden', 'deleted') THEN
    RAISE EXCEPTION 'app_staff_remove_post: unknown action %', p_action;
  END IF;

  IF p_action = 'hidden' THEN
    UPDATE posts
       SET hidden_at = coalesce(hidden_at, now()),
           staff_hidden_at = now(),
           hidden_reason = p_reason,
           pinned_at = NULL
     WHERE id = p_post_id
       AND deleted_at IS NULL
       AND staff_hidden_at IS NULL
     RETURNING parent_id INTO v_parent;
  ELSE
    -- `deleted_by_id` is the staff member, never the author, so the author's
    -- own scrub (`app_scrub_author_deleted_post`) does not run: the row keeps
    -- its words for the staff, like a moderator's delete.
    UPDATE posts
       SET deleted_at = now(),
           deleted_by_id = v_actor,
           pinned_at = NULL
     WHERE id = p_post_id
       AND deleted_at IS NULL
     RETURNING parent_id INTO v_parent;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- The thread's root, walked up (a reply to a comment has a comment as parent).
  WITH RECURSIVE up AS (
    SELECT id, parent_id FROM posts WHERE id = p_post_id
    UNION ALL
    SELECT p.id, p.parent_id FROM posts p JOIN up ON p.id = up.parent_id
  )
  SELECT id INTO v_root FROM up WHERE parent_id IS NULL;

  -- A deleted comment leaves its thread's count (`refreshThreadCounters`).
  IF p_action = 'deleted' AND v_parent IS NOT NULL AND v_root IS NOT NULL THEN
    WITH RECURSIVE thread AS (
      SELECT c.id FROM posts c
       WHERE c.parent_id = v_root AND c.deleted_at IS NULL AND c.published_at IS NOT NULL
      UNION ALL
      SELECT c.id FROM posts c JOIN thread t ON c.parent_id = t.id
       WHERE c.deleted_at IS NULL AND c.published_at IS NOT NULL
    )
    UPDATE posts SET reply_count = (SELECT count(*)::int FROM thread) WHERE id = v_root;
  END IF;

  -- The group's own pending flags: on this content, and for a root on every
  -- comment under it, which the thread rule withdraws with it.
  WITH RECURSIVE covered AS (
    SELECT p_post_id AS id
    UNION ALL
    SELECT c.id FROM posts c JOIN covered ON c.parent_id = covered.id
     WHERE v_parent IS NULL
  )
  UPDATE moderation_flags f
     SET status = CASE WHEN p_action = 'hidden' THEN 'post_hidden' ELSE 'post_deleted' END::moderation_flag_status,
         reviewed_by_id = v_actor,
         reviewed_at = now(),
         updated_at = now()
   WHERE f.post_id IN (SELECT id FROM covered)
     AND f.status = 'pending';

  RETURN true;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_remove_post(bigint, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_remove_post(bigint, text, text) TO theta_app;--> statement-breakpoint

-- Undo Theta's hide. True when it was Theta's to undo. A hide the group made
-- before Theta's goes too: Theta's verdict replaced it.
CREATE OR REPLACE FUNCTION app_staff_unhide_post(p_post_id bigint)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_staff_unhide_post: platform admins only' USING ERRCODE = '42501';
  END IF;
  UPDATE posts
     SET hidden_at = NULL,
         staff_hidden_at = NULL,
         hidden_reason = NULL
   WHERE id = p_post_id
     AND deleted_at IS NULL
     AND staff_hidden_at IS NOT NULL;
  RETURN FOUND;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_unhide_post(bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_unhide_post(bigint) TO theta_app;
--> statement-breakpoint

-- Who is told that Theta removed something in their group: its admins and
-- moderators, parent-group admins included (`effective_memberships`), which a
-- site admin outside a private group cannot read under RLS.
CREATE OR REPLACE FUNCTION app_staff_group_moderator_ids(p_group_id bigint)
RETURNS SETOF bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT em.user_id
    FROM effective_memberships em
   WHERE em.group_id = p_group_id
     AND em.effective_role IN ('admin', 'moderator')
     AND app_is_platform_admin()
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_group_moderator_ids(bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_group_moderator_ids(bigint) TO theta_app;
