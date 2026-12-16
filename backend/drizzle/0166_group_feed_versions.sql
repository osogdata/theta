-- ===========================================================================
-- ONE COUNTER PER GROUP FEED — OSO-1668 step 1
--
-- The group feed's `?ifChanged=` token came from `groupFeedFingerprint`: ~25
-- aggregates over the group's posts, comments, reactions, polls, bookmarks,
-- attachments and RSVPs, each through RLS, on EVERY poll whether anything had
-- changed or not. The launch load test (2026-12-01) saturated the Postgres
-- primary on it at ~50 polling members: ~100 ms alone, over 1 s under load.
--
-- Now every write to a table that fingerprint read bumps one row here, and the
-- poll reads that row by primary key (`groupFeedVersion` in
-- src/data/content.ts).
--
-- WHY TRIGGERS, NOT CALLS IN THE REPOSITORIES. The token's one rule (spec
-- §1.10, src/http/state.ts) is that anything the page renders must move it; a
-- write path that forgot to bump would freeze every polling screen on that
-- group, silently. A trigger cannot be forgotten by a new write path, and it
-- catches the worker's writes (transcodes publishing, uploads changing
-- status) and cascades too.
--
-- A SUPERSET OF THE FINGERPRINT, by construction: every table it read is
-- watched below, on every row of the group whatever the viewer, so whenever a
-- mark could have moved, the version has. The other direction (the version
-- moving when no mark did, e.g. a reaction on a post this viewer cannot see)
-- costs one full read, which is what the fingerprint era cost on every poll.
--
-- DEADLOCKS, accepted: counter rows are locked at commit in row-event order,
-- so two transactions each writing to SEVERAL groups in opposite order can
-- deadlock and one gets 40P01 (a broadcast into sub-groups, an event shared
-- across groups, an account deletion). A single-group write — nearly all of
-- them — cannot be part of the cycle, and the loser fails rather than
-- freezing anything.
--
-- DEFERRED TO COMMIT (constraint triggers, INITIALLY DEFERRED): the row lock
-- on the counter is taken at the very end of the writing transaction, not
-- while it goes on to fan out notifications or enqueue jobs, so two members
-- posting in one group do not queue behind each other's whole request. And it
-- is committed atomically with the write: a poller that reads the new version
-- sees the new rows.
--
-- `poll_closes`: a poll crossing `close_at` changes its card (status,
-- can.vote) with nothing written. The poll counts the deadlines in this array
-- that have passed, so the token moves the moment one does.
--
-- Expand-only: a new table, functions and triggers. The previous build keeps
-- computing its fingerprint and never reads this table.
-- ===========================================================================

CREATE TABLE "group_feed_versions" (
	"group_id" bigint PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"poll_closes" timestamp with time zone[] DEFAULT '{}' NOT NULL
);--> statement-breakpoint

-- The version is an activity signal: polling it would tell an outsider when a
-- secret group is busy. Readable for the groups whose content the viewer may
-- see, and for a group that shows public posts to outsiders (OSO-931: a
-- non-member reading a private group's public posts polls this feed too, and
-- a row hidden from them would read as version 0 forever — a frozen page).
-- One row per poll, so the policy functions run once.
ALTER TABLE group_feed_versions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE group_feed_versions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS group_feed_versions_select ON group_feed_versions;--> statement-breakpoint
CREATE POLICY group_feed_versions_select ON group_feed_versions FOR SELECT
  USING (app_can_see_group_content(group_id)
         OR EXISTS (SELECT 1 FROM groups g
                     WHERE g.id = group_id
                       AND g.allow_public_posts
                       AND g.deleted_at IS NULL));--> statement-breakpoint

-- SELECT only: the row is written by the SECURITY DEFINER functions below.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT ON group_feed_versions TO theta_app';
  END IF;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_bump_group_feed_version(p_group_id bigint)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  INSERT INTO group_feed_versions AS v (group_id, version)
  SELECT p_group_id, 1
   WHERE p_group_id IS NOT NULL
  ON CONFLICT (group_id) DO UPDATE SET version = v.version + 1
$$;--> statement-breakpoint

-- Every group a post id belongs to (one, or none once it is gone).
CREATE OR REPLACE FUNCTION app_bump_group_feed_version_for_post(p_post_id bigint)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_bump_group_feed_version(p.group_id)
    FROM posts p
   WHERE p.id = p_post_id
     AND p.group_id IS NOT NULL
     AND p.container_type = 'group'
$$;--> statement-breakpoint

-- Every group with a card for an event (`syncEventAnnouncements` posts one per
-- group it is shared in).
CREATE OR REPLACE FUNCTION app_bump_group_feed_version_for_event(p_event_id bigint)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_bump_group_feed_version(g.group_id)
    FROM (SELECT DISTINCT p.group_id FROM posts p
           WHERE p.event_id = p_event_id
            AND p.group_id IS NOT NULL
            AND p.container_type = 'group'
          ORDER BY 1) g
$$;--> statement-breakpoint

-- The deadlines of the group's timed polls, recomputed whenever one changes.
--
-- LOCK FIRST, THEN READ — two statements, on purpose. A single
-- INSERT … SELECT array_agg(…) ON CONFLICT DO UPDATE computes the array from
-- a snapshot taken BEFORE it waits for the row lock, so two transactions
-- adding timed polls to one group at once could each write an array missing
-- the other's deadline (reproduced in review). The bump takes the row lock;
-- the UPDATE after it is a new statement, so under READ COMMITTED it reads a
-- snapshot taken after any concurrent writer has committed.
CREATE OR REPLACE FUNCTION app_refresh_group_poll_closes(p_group_id bigint)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_bump_group_feed_version(p_group_id);
  UPDATE group_feed_versions v
     SET poll_closes = coalesce((
           SELECT array_agg(pl.close_at ORDER BY pl.close_at)
             FROM polls pl JOIN posts pp ON pp.id = pl.post_id
            WHERE pp.group_id = p_group_id
              AND pp.deleted_at IS NULL
              AND pp.container_type = 'group'
              AND pl.close_at IS NOT NULL), '{}')
   WHERE v.group_id = p_group_id;
$$;--> statement-breakpoint

-- GROUP-CONTAINER POSTS ONLY, everywhere below, as the fingerprint was
-- (`feedContainerSql`): a private event's discussion carries its group's id,
-- and a token that moved for it would tell every member who was NOT invited
-- that something happened inside it (test/api-v1-posts.test.ts, "does not
-- watch a private event's discussion").
--
-- One trigger function for every watched table: it knows, per table, how a
-- row leads to its group(s). OLD and NEW both, so a row MOVING between groups
-- (or a comment's post being re-parented) bumps both sides.
CREATE OR REPLACE FUNCTION app_group_feed_version_trigger()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  FOREACH r IN ARRAY (
    CASE TG_OP WHEN 'INSERT' THEN ARRAY[NEW]
               WHEN 'DELETE' THEN ARRAY[OLD]
               ELSE ARRAY[OLD, NEW] END)
  LOOP
    CASE TG_TABLE_NAME
      WHEN 'posts' THEN
        IF r.container_type = 'group' THEN
          -- A post coming into or leaving the set the deadlines are taken
          -- from (deleted, restored, moved) takes its polls' deadlines with
          -- it; the refresh bumps as well.
          IF TG_OP = 'UPDATE'
             AND (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
                  OR OLD.group_id IS DISTINCT FROM NEW.group_id
                  OR OLD.container_type IS DISTINCT FROM NEW.container_type) THEN
            PERFORM app_refresh_group_poll_closes(r.group_id);
          ELSE
            PERFORM app_bump_group_feed_version(r.group_id);
          END IF;
        END IF;
      WHEN 'groups' THEN
        PERFORM app_bump_group_feed_version(r.id);
      WHEN 'reactions', 'post_attachments' THEN
        PERFORM app_bump_group_feed_version_for_post(r.post_id);
      WHEN 'polls' THEN
        PERFORM app_refresh_group_poll_closes(p.group_id)
           FROM posts p
          WHERE p.id = r.post_id AND p.group_id IS NOT NULL
            AND p.container_type = 'group';
      WHEN 'poll_votes' THEN
        PERFORM app_bump_group_feed_version_for_post(pl.post_id)
           FROM polls pl WHERE pl.id = r.poll_id;
      WHEN 'uploads' THEN
        PERFORM app_bump_group_feed_version(g.group_id)
           FROM (SELECT DISTINCT p.group_id
                   FROM post_attachments pa JOIN posts p ON p.id = pa.post_id
                  WHERE pa.upload_id = r.id AND p.group_id IS NOT NULL
                    AND p.container_type = 'group'
                  ORDER BY 1) g;
      WHEN 'event_rsvps' THEN
        PERFORM app_bump_group_feed_version_for_event(r.event_id);
      WHEN 'events' THEN
        PERFORM app_bump_group_feed_version_for_event(r.id);
    END CASE;
  END LOOP;
  RETURN NULL;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS group_feed_version ON posts;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON posts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON groups;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER UPDATE ON groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON reactions;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON reactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
-- NOT bookmarks: they are private, and a group-wide counter would tell every
-- member that somebody bookmarked something. The viewer's OWN bookmarks are
-- in the token as their own mark (`bookmarkMark`), as the fingerprint had them.
DROP TRIGGER IF EXISTS group_feed_version ON post_attachments;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON post_attachments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON polls;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON polls
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON poll_votes;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON poll_votes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
-- Uploads: every UPDATE, which is more than the card needs (status, variants)
-- but only ever costs a full read; an upload is attached to at most a handful
-- of posts, and an unattached one bumps nothing.
DROP TRIGGER IF EXISTS group_feed_version ON uploads;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER UPDATE ON uploads
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON event_rsvps;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER INSERT OR UPDATE OR DELETE ON event_rsvps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_feed_version ON events;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER group_feed_version AFTER UPDATE ON events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_group_feed_version_trigger();--> statement-breakpoint

-- The deadlines that exist already. Versions need no backfill: a missing row
-- reads as version 0, and the first write makes it 1.
INSERT INTO group_feed_versions (group_id, poll_closes)
SELECT pp.group_id, array_agg(pl.close_at ORDER BY pl.close_at)
  FROM polls pl JOIN posts pp ON pp.id = pl.post_id
 WHERE pp.group_id IS NOT NULL
   AND pp.deleted_at IS NULL
   AND pp.container_type = 'group'
   AND pl.close_at IS NOT NULL
 GROUP BY pp.group_id
ON CONFLICT (group_id) DO NOTHING;
