-- The pictures, videos and files of reported posts, for Theta's staff queue on
-- /admin/reports. A site admin holds no seat in a private group, so RLS on
-- post_attachments and uploads hides them; this reads them for a platform
-- admin only, as app_staff_post_states (0182) does for the post's state.
-- Ready uploads only, and none of a deleted post or of a comment in a deleted
-- thread: deletion is soft (deleted_at), and Theta must not keep serving what
-- was removed. Nothing is copied.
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
     AND app_is_platform_admin()
   ORDER BY a.post_id, a.position
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_post_attachments(bigint[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_post_attachments(bigint[]) TO theta_app;
