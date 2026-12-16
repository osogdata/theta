-- ===========================================================================
-- A DELETED FILE'S LINK STOPS WORKING (GHSA-wccx-7mpp-r2gp)
-- ===========================================================================
--
-- A signed media URL lives one to two hours, and nothing asked whether the
-- message or post it was minted for still exists: a link copied before the
-- delete kept opening the file until it expired.
--
-- `detached_at` says the file HAS been on something and was taken off it. A
-- file with no reference is not enough to refuse on: the composer previews an
-- upload through a signed URL before anything points at it. It is a mark to
-- look closer, not the verdict. An edit rewrites a post's attachment rows
-- (delete, then insert), and a file can hang off two things, so the route
-- asks `app_upload_in_use` too.
--
-- No backfill: links to files deleted before this expire within two hours.
-- Safe during the rolling deploy: the previous build never reads the column.

-- Every lock up front, so there is no upgrade to deadlock on (0205).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
LOCK TABLE "posts", "post_attachments", "message_attachments", "documents", "uploads" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint

ALTER TABLE "uploads" ADD COLUMN "detached_at" timestamp with time zone;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_mark_upload_detached()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE uploads SET detached_at = now() WHERE id = OLD.upload_id;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mark_upload_detached() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER post_attachments_mark_detached
  AFTER DELETE ON post_attachments
  FOR EACH ROW EXECUTE FUNCTION app_mark_upload_detached();--> statement-breakpoint
CREATE TRIGGER message_attachments_mark_detached
  AFTER DELETE ON message_attachments
  FOR EACH ROW EXECUTE FUNCTION app_mark_upload_detached();--> statement-breakpoint
CREATE TRIGGER documents_mark_detached
  AFTER DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION app_mark_upload_detached();--> statement-breakpoint

-- A post a moderator removes keeps its attachment rows (OSO-696), so no
-- DELETE fires for it.
CREATE OR REPLACE FUNCTION app_mark_deleted_post_uploads()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE uploads SET detached_at = now()
   WHERE id IN (SELECT upload_id FROM post_attachments WHERE post_id = NEW.id);
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mark_deleted_post_uploads() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER posts_mark_deleted_uploads
  AFTER UPDATE OF deleted_at ON posts
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION app_mark_deleted_post_uploads();--> statement-breakpoint

-- Does anything that is not deleted still use the file? The reaper's
-- `referencedSql` (src/data/uploads.ts) with one difference: a deleted post or
-- message does not count. A new reference to `uploads` is added to both.
-- SECURITY DEFINER because a signed URL is fetched with no session, and RLS
-- would hide every private reference. It answers one boolean, and only a
-- request that already holds a valid signature gets to ask.
CREATE OR REPLACE FUNCTION app_upload_in_use(p_upload_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM post_attachments a JOIN posts p ON p.id = a.post_id
                  WHERE a.upload_id = p_upload_id AND p.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM message_attachments a JOIN messages m ON m.id = a.message_id
                  WHERE a.upload_id = p_upload_id AND m.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM documents WHERE upload_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM users WHERE avatar_upload_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM user_profiles WHERE cover_image_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM groups WHERE cover_image_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM events WHERE cover_image_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM custom_emojis WHERE upload_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM feedback_uploads WHERE upload_id = p_upload_id)
      OR EXISTS (SELECT 1 FROM feedbacks f JOIN uploads u ON u.id = p_upload_id
                  WHERE f.voice_upload_id = u.id OR f.voice_url = u.url OR u.url = ANY (f.image_urls))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_upload_in_use(bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_upload_in_use(bigint) TO theta_app;
