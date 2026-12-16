-- ===========================================================================
-- NYHEDER FRA THETA (OSO-2326)
-- ===========================================================================
--
-- The team's miniblog: short posts from Theta's site admins to every member,
-- read at /om/nyheder (spec: theta-internal/plans/superpowers/specs/
-- 2026-12-12-theta-news-design.md).
--
-- A NYT POST IS A REAL `posts` ROW, filed under ONE hidden system group
-- (`groups.system_role = 'theta_news'`), the pattern 0178 set for groupless
-- events (D2). Its comments, reactions, pictures, reports, edits and deletes
-- are the post machinery's own. What a post does not have lives beside it in
-- `theta_news_posts`: the headline, when it is published, whether it has been
-- pushed, whether its comments are closed.
--
-- WHO READS IT (D7, binding): anybody, signed in or not, once `publish_at`
-- has passed; a site admin before then. ONE predicate says so,
-- `app_theta_news_post_open`, and it is read by a policy on `posts` of its
-- own, by `app_can_see_post` (reactions, polls, app cards) and by the
-- attachment policies, so every path that reads a Nyt post or anything
-- hanging off it agrees. Its TypeScript twin is `thetaNewsReadable` in
-- src/db/visibility.ts. The group itself stays hidden from every reader
-- (`groups_select`, 0178): no group page, no listing, no search, no picker.
--
-- NOBODY IS A MEMBER OF THE GROUP (D6): taking part is a signed-in, verified
-- member's right on a published Nyt post without one, and the refusal of
-- member and follower rows below makes sure no row ever says otherwise.
--
-- PER-MEMBER STATE (D9, D10): the push answer is a column of
-- `notification_preferences` (NULL = not asked = off), so the notification
-- policy's own preference read covers it. "Vis i mit feed" and when the card
-- was last seen are `theta_news_readers`, one row per member who has touched
-- either, read by primary key.
--
-- EXPAND-ONLY: a wider CHECK, a new group row, new tables, a nullable column,
-- a new policy, and function bodies whose signatures and RETURNS are
-- unchanged. No Nyt post exists until the new build writes one.

SET LOCAL lock_timeout = '5s';--> statement-breakpoint

-- ── the system group ────────────────────────────────────────────────────────
ALTER TABLE groups DROP CONSTRAINT IF EXISTS groups_system_role;--> statement-breakpoint
ALTER TABLE groups ADD CONSTRAINT groups_system_role
  CHECK (system_role IS NULL OR system_role IN ('event_host', 'theta_news'));--> statement-breakpoint

INSERT INTO groups (name, privacy_level, allow_anonymous_posts, allow_public_posts, custom_emojis_enabled, system_role)
SELECT 'Nyheder fra Theta', 'secret_group', false, false, false, 'theta_news'
 WHERE NOT EXISTS (SELECT 1 FROM groups WHERE system_role = 'theta_news');--> statement-breakpoint

-- Named by its marker, never a constant: the id is random per database.
CREATE OR REPLACE FUNCTION app_theta_news_group_id() RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT g.id FROM groups g WHERE g.system_role = 'theta_news'
$$;--> statement-breakpoint

-- 0178's container invariant, unchanged but for one thing: its existence
-- check reads `groups` as the writer, and `groups_select` hides the Nyt group
-- from every writer, so a Nyt post or comment named a group that "does not
-- exist". The Nyt group is named by its marker instead.
CREATE OR REPLACE FUNCTION posts_enforce_container() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.container_type = 'group' THEN
    IF NEW.container_id IS DISTINCT FROM app_theta_news_group_id()
       AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = NEW.container_id) THEN
      RAISE EXCEPTION 'post container group % does not exist', NEW.container_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF NEW.group_id = app_event_host_group_id() THEN
      RAISE EXCEPTION 'the event host group takes no group posts'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.container_type = 'event' THEN
    IF NOT EXISTS (SELECT 1 FROM events e WHERE e.id = NEW.container_id) THEN
      RAISE EXCEPTION 'post container event % does not exist', NEW.container_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM events e WHERE e.id = NEW.container_id AND e.groupless) THEN
      IF NEW.group_id IS DISTINCT FROM app_event_host_group_id() THEN
        RAISE EXCEPTION 'post group % is not the host group of groupless event %', NEW.group_id, NEW.container_id
          USING ERRCODE = 'check_violation';
      END IF;
    -- The denormalised group must be one the event actually appears in.
    ELSIF NOT EXISTS (
      SELECT 1 FROM event_groups eg
      WHERE eg.event_id = NEW.container_id AND eg.group_id = NEW.group_id
    ) THEN
      RAISE EXCEPTION 'post group % is not one of event %''s groups', NEW.group_id, NEW.container_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

-- 0178's second lock, for both system groups: no member, no follower.
CREATE OR REPLACE FUNCTION app_refuse_host_group_rows() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.group_id = app_event_host_group_id() THEN
    RAISE EXCEPTION 'the event host group takes no members or followers'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.group_id = app_theta_news_group_id() THEN
    RAISE EXCEPTION 'the Nyheder fra Theta group takes no members or followers'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

-- ── the side table ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "theta_news_posts" (
	"post_id" bigint PRIMARY KEY NOT NULL,
	"headline" text NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	-- Set by the publisher in the same transaction that writes the
	-- notifications: NULL is "not pushed yet", and the publisher's claim.
	"pushed_at" timestamp with time zone,
	"comments_closed" boolean DEFAULT false NOT NULL,
	"created_by_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "theta_news_posts_headline_length" CHECK (char_length(btrim(headline)) BETWEEN 1 AND 80)
);--> statement-breakpoint
ALTER TABLE "theta_news_posts" DROP CONSTRAINT IF EXISTS "theta_news_posts_post_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "theta_news_posts" ADD CONSTRAINT "theta_news_posts_post_id_posts_id_fk"
  FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theta_news_posts" DROP CONSTRAINT IF EXISTS "theta_news_posts_created_by_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "theta_news_posts" ADD CONSTRAINT "theta_news_posts_created_by_id_users_id_fk"
  FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "theta_news_posts_publish_at_idx" ON "theta_news_posts" USING btree ("publish_at" DESC, "post_id" DESC);--> statement-breakpoint
-- The publisher's every-minute question: what is due and not pushed.
CREATE INDEX IF NOT EXISTS "theta_news_posts_unpushed_idx" ON "theta_news_posts" USING btree ("publish_at")
  WHERE "pushed_at" IS NULL;--> statement-breakpoint

-- ── the read rule ───────────────────────────────────────────────────────────
-- TRUE when the post (or comment) is in the Nyt group and its thread's root
-- is published, or the viewer is a site admin. The root by the walk
-- `rootPostIdSql` (src/data/thread.ts) spells. `deleted_at` stays the
-- caller's, as it is for `posts_all`.
--
-- SIGNED OUT, THE ROOT ONLY (review round 2, as OSO-695/OSO-931 have it for
-- public group posts): a comment is open to signed-in readers, never to
-- nobody, so a signed-out walk that does not start at a root finds nothing.
CREATE OR REPLACE FUNCTION app_theta_news_post_open(p_post_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  WITH RECURSIVE up AS (
    SELECT r.id, r.parent_id FROM posts r
     WHERE r.id = p_post_id AND r.group_id = app_theta_news_group_id()
       AND (r.parent_id IS NULL OR app_current_user_id() IS NOT NULL)
    UNION ALL
    SELECT r.id, r.parent_id FROM posts r JOIN up ON r.id = up.parent_id
  )
  SELECT EXISTS (
    SELECT 1 FROM up
      JOIN theta_news_posts tn ON tn.post_id = up.id
     WHERE up.parent_id IS NULL
       AND (tn.publish_at <= now() OR app_is_platform_admin())
  )
$$;--> statement-breakpoint

ALTER TABLE theta_news_posts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE theta_news_posts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS theta_news_posts_select ON theta_news_posts;--> statement-breakpoint
CREATE POLICY theta_news_posts_select ON theta_news_posts FOR SELECT
  USING (publish_at <= now() OR (SELECT app_is_platform_admin()));--> statement-breakpoint
DROP POLICY IF EXISTS theta_news_posts_write ON theta_news_posts;--> statement-breakpoint
CREATE POLICY theta_news_posts_write ON theta_news_posts FOR ALL
  USING ((SELECT app_is_platform_admin())) WITH CHECK ((SELECT app_is_platform_admin()));--> statement-breakpoint

-- A Nyt post and its comments, to whoever the rule admits.
--
-- PER ROW, CHEAP. `reactions_all` (0169) asks `posts`' policies once per
-- REACTION ROW, so a read of a Nyt post's 10k reactions by a reader who is in
-- no group asks this 10k times. The admin answer is an InitPlan, once per
-- statement; a ROOT is one primary-key probe on its side row; only a comment
-- walks its thread, and it starts at its PARENT: an INSERT's own row is not
-- there yet for a walk to find, and the USING half is asked of it too, for
-- the RETURNING. So a new root is a site admin's alone, and a comment needs
-- a readable parent. Site admins read every row of the group, scheduled or
-- not (D7).
--
-- SPLIT BY COMMAND, so INSERT and DELETE say no more than they need to:
--   SELECT  the read rule. Signed out, roots only: the comment arm asks
--           its PARENT, which may be the root, so it names the viewer
--           itself (`app_theta_news_post_open` does for its own row).
--   INSERT  a root: a site admin's. A comment: under a readable parent.
--   UPDATE  the read rule, both halves, and it cannot be narrower: a reader
--           who comments rewrites the ROOT's counters and bump time
--           (`refreshThreadCounters`, as the commenter), the author edits,
--           publishes and soft-deletes their own comment, and staff who are
--           not site admins hide and remove comments (D5). The routes decide
--           which of those a request may do, as `posts_all` leaves them to.
--   DELETE  site admins. Nothing in the request path hard-deletes a post.
DROP POLICY IF EXISTS posts_theta_news ON posts;--> statement-breakpoint
DROP POLICY IF EXISTS posts_theta_news_select ON posts;--> statement-breakpoint
CREATE POLICY posts_theta_news_select ON posts FOR SELECT
  USING (
    group_id = (SELECT app_theta_news_group_id())
    AND ((SELECT app_is_platform_admin())
         OR CASE WHEN parent_id IS NULL
                 THEN EXISTS (SELECT 1 FROM theta_news_posts tn
                               WHERE tn.post_id = posts.id AND tn.publish_at <= now())
                 ELSE (SELECT app_current_user_id()) IS NOT NULL
                      AND app_theta_news_post_open(parent_id)
            END)
  );--> statement-breakpoint
DROP POLICY IF EXISTS posts_theta_news_insert ON posts;--> statement-breakpoint
CREATE POLICY posts_theta_news_insert ON posts FOR INSERT
  WITH CHECK (
    group_id = (SELECT app_theta_news_group_id())
    AND ((SELECT app_is_platform_admin())
         OR (parent_id IS NOT NULL AND app_theta_news_post_open(parent_id)))
  );--> statement-breakpoint
DROP POLICY IF EXISTS posts_theta_news_update ON posts;--> statement-breakpoint
CREATE POLICY posts_theta_news_update ON posts FOR UPDATE
  USING (
    group_id = (SELECT app_theta_news_group_id())
    AND ((SELECT app_is_platform_admin())
         OR CASE WHEN parent_id IS NULL
                 THEN EXISTS (SELECT 1 FROM theta_news_posts tn
                               WHERE tn.post_id = posts.id AND tn.publish_at <= now())
                 ELSE app_theta_news_post_open(parent_id)
            END)
  )
  WITH CHECK (
    group_id = (SELECT app_theta_news_group_id())
    AND ((SELECT app_is_platform_admin())
         OR CASE WHEN parent_id IS NULL
                 THEN EXISTS (SELECT 1 FROM theta_news_posts tn
                               WHERE tn.post_id = posts.id AND tn.publish_at <= now())
                 ELSE app_theta_news_post_open(parent_id)
            END)
  );--> statement-breakpoint
DROP POLICY IF EXISTS posts_theta_news_delete ON posts;--> statement-breakpoint
CREATE POLICY posts_theta_news_delete ON posts FOR DELETE
  USING (group_id = (SELECT app_theta_news_group_id()) AND (SELECT app_is_platform_admin()));--> statement-breakpoint

-- Reactions, polls and app cards ask this; 0090's body plus the Nyt arm.
CREATE OR REPLACE FUNCTION app_can_see_post(p_post_id bigint) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM posts p
     WHERE p.id = p_post_id
       AND p.deleted_at IS NULL
       AND (CASE WHEN p.container_type = 'event'
             THEN app_can_see_event(p.container_id)
             ELSE app_can_see_group_content(p.group_id)
           END
           OR (p.group_id = app_theta_news_group_id() AND app_theta_news_post_open(p.id)))
  )
$$;--> statement-breakpoint

-- The attachment write policies name the group's content rule directly
-- (0081/0090); a Nyt post's pictures, and a reader's on their comment, take
-- the Nyt arm beside it.
ALTER POLICY post_attachments_insert_members ON post_attachments
  WITH CHECK (EXISTS (SELECT 1 FROM posts p
    WHERE p.id = post_attachments.post_id
      AND (CASE WHEN p.container_type = 'event' THEN app_can_see_event(p.container_id)
                ELSE app_can_see_group_content(p.group_id) END
           OR (p.group_id = app_theta_news_group_id()
               AND (app_is_platform_admin() OR app_theta_news_post_open(p.id))))));--> statement-breakpoint
ALTER POLICY post_attachments_update_members ON post_attachments
  USING (EXISTS (SELECT 1 FROM posts p
    WHERE p.id = post_attachments.post_id
      AND (CASE WHEN p.container_type = 'event' THEN app_can_see_event(p.container_id)
                ELSE app_can_see_group_content(p.group_id) END
           OR (p.group_id = app_theta_news_group_id()
               AND (app_is_platform_admin() OR app_theta_news_post_open(p.id))))))
  WITH CHECK (EXISTS (SELECT 1 FROM posts p
    WHERE p.id = post_attachments.post_id
      AND (CASE WHEN p.container_type = 'event' THEN app_can_see_event(p.container_id)
                ELSE app_can_see_group_content(p.group_id) END
           OR (p.group_id = app_theta_news_group_id()
               AND (app_is_platform_admin() OR app_theta_news_post_open(p.id))))));--> statement-breakpoint
ALTER POLICY post_attachments_delete_members ON post_attachments
  USING (EXISTS (SELECT 1 FROM posts p
    WHERE p.id = post_attachments.post_id
      AND (CASE WHEN p.container_type = 'event' THEN app_can_see_event(p.container_id)
                ELSE app_can_see_group_content(p.group_id) END
           OR (p.group_id = app_theta_news_group_id()
               AND (app_is_platform_admin() OR app_theta_news_post_open(p.id))))));--> statement-breakpoint

-- ── per member ──────────────────────────────────────────────────────────────
-- "Få en notifikation, når vi skriver nyt?" (D10): NULL not asked, which
-- counts as no. No default, so every existing member is "not asked".
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS push_theta_news boolean;--> statement-breakpoint
-- The publisher's audience, at national scale: only the yeses.
CREATE INDEX IF NOT EXISTS "notification_preferences_push_theta_news_idx"
  ON "notification_preferences" USING btree ("user_id") WHERE "push_theta_news";--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "theta_news_readers" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	-- "Vis i mit feed" (D9), on unless the member turned it off.
	"in_feed" boolean DEFAULT true NOT NULL,
	-- The newest card they have seen: the publish time of the post it showed.
	"seen_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "theta_news_readers" DROP CONSTRAINT IF EXISTS "theta_news_readers_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "theta_news_readers" ADD CONSTRAINT "theta_news_readers_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE theta_news_readers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE theta_news_readers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS theta_news_readers_own ON theta_news_readers;--> statement-breakpoint
CREATE POLICY theta_news_readers_own ON theta_news_readers FOR ALL
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON theta_news_posts TO theta_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON theta_news_readers TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_theta_news_group_id() TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_theta_news_post_open(bigint) TO theta_app';
  END IF;
END $$;
