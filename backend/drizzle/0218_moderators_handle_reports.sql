-- A SITE MODERATOR HANDLES THETA'S REPORT QUEUES, AND NOTHING ELSE IN /admin.
--
-- `/admin/reports` was the site admins' only, so somebody who helps with
-- moderation had to be a full admin: suspending and deleting accounts,
-- verification, feedback. `users.moderator` now opens the three queues there
-- (posts and comments reported as illegal, messages, groups). Every other
-- `/admin/*` route still asks `users.admin`.
--
-- The gate moves from `app_is_platform_admin()` to `app_is_staff()` (admin or
-- moderator, and false without a recent two-step, drizzle/0206) in:
--   * the staff policies on `group_reports` (0152) and `content_reports` (0155)
--   * the five functions behind the content queue (0182, 0183), whose bodies
--     are otherwise unchanged
-- `dm_reports` needs nothing: `app_dm_report_keys` (0157) already asks
-- `app_is_staff()`.
--
-- Safe during the rolling deploy: the previous build's routes still refuse a
-- moderator, and an admin passes both gates.

ALTER POLICY group_reports_admin ON group_reports
  USING (app_is_staff())
  WITH CHECK (app_is_staff());--> statement-breakpoint
ALTER POLICY content_reports_admin ON content_reports
  USING (app_is_staff())
  WITH CHECK (app_is_staff());--> statement-breakpoint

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
     AND app_is_staff()
$$;--> statement-breakpoint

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
  IF NOT app_is_staff() THEN
    RAISE EXCEPTION 'app_staff_remove_post: staff only' USING ERRCODE = '42501';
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

CREATE OR REPLACE FUNCTION app_staff_unhide_post(p_post_id bigint)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT app_is_staff() THEN
    RAISE EXCEPTION 'app_staff_unhide_post: staff only' USING ERRCODE = '42501';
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
     AND app_is_staff()
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_staff_post_attachments(p_post_ids bigint[])
RETURNS TABLE (
  id bigint,
  post_id bigint,
  upload_id bigint,
  "position" smallint,
  kind text,
  status text,
  host text,
  url text,
  filename text,
  extension text,
  content_type text,
  filesize bigint,
  width integer,
  height integer,
  duration_seconds integer,
  waveform smallint[],
  unplayable boolean,
  alt_text text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT a.id, a.post_id, a.upload_id, a.position, a.kind::text, u.status, u.host, u.url,
         u.original_filename, u.extension, u.content_type, u.filesize, u.width, u.height,
         u.duration_seconds, u.waveform,
         (u.wave_measured_at IS NOT NULL AND u.waveform IS NULL),
         a.alt_text
    FROM post_attachments a
    JOIN uploads u ON u.id = a.upload_id
    JOIN posts p ON p.id = a.post_id
    LEFT JOIN posts root ON root.id = p.parent_id
   WHERE a.post_id = ANY (p_post_ids)
     AND u.status = 'ready'
     AND p.deleted_at IS NULL
     AND root.deleted_at IS NULL
     AND app_is_staff()
   ORDER BY a.post_id, a.position
$$;
