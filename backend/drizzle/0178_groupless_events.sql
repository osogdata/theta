-- ===========================================================================
-- GROUPLESS EVENTS (OSO-1643)
-- ===========================================================================
--
-- A verified user may create an event in no group at all. Anyone with the
-- link opens it (signed out too), it is LISTED only when its organizer asks
-- ("Vis på Theta", `listed`), and its discussion is read and written by its
-- organizers (author + `event_editors`) and the people going or interested,
-- minus anybody the organizers removed (`event_removals`).
--
-- THE DISCUSSION IS FILED UNDER ONE FIXED HOST GROUP. `posts.group_id` stays
-- NOT NULL, so every post in a groupless event's discussion names the one
-- `groups` row with `system_role = 'event_host'`, created below. It has no
-- members, is Skjult, allows neither anonymous nor public posts, and the
-- `groups_select` policy hides it from EVERY reader (staff included): a join
-- that names a post's group finds nothing, a listing cannot list it and a page
-- cannot open it. Code that forgets about groupless events fails closed.
--
-- `groupless` is an explicit flag and not "no `event_groups` rows": an event
-- whose groups were all deleted has none either, and must stay invisible
-- rather than turn link-public.
--
-- EXPAND-ONLY: new columns with defaults, a new table, a new group row, and
-- functions whose signatures and RETURNS are unchanged. No groupless event
-- exists until the new build writes one, so the previous build never meets
-- one during the rolling deploy.

-- Altering `events`, `groups` and the policy on `groups` takes table locks.
-- Give up after 5s rather than queue every read and write behind a long
-- transaction; the Job fails and can be re-run (as 0168/0169).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint

-- ── the event columns ───────────────────────────────────────────────────────
ALTER TABLE events ADD COLUMN IF NOT EXISTS groupless boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE events ADD COLUMN IF NOT EXISTS listed boolean NOT NULL DEFAULT false;--> statement-breakpoint
-- "Vis på Theta" is a groupless event's choice; a group event is listed by its groups.
ALTER TABLE events ADD CONSTRAINT events_listed_groupless CHECK (NOT listed OR groupless);--> statement-breakpoint
-- A groupless event is open by link and takes sign-ups from anybody (D2), so
-- it is stored public with open sign-up; members-only, a series, an organizing
-- group and a sign-up group all need a group and are refused.
ALTER TABLE events ADD CONSTRAINT events_groupless_shape CHECK (
  NOT groupless OR (
    is_public AND open_signup AND NOT is_private
    AND series_id IS NULL AND host_group_id IS NULL AND signup_group_id IS NULL
  )
);--> statement-breakpoint

-- ── the host group ──────────────────────────────────────────────────────────
ALTER TABLE groups ADD COLUMN IF NOT EXISTS system_role text;--> statement-breakpoint
ALTER TABLE groups ADD CONSTRAINT groups_system_role CHECK (system_role IS NULL OR system_role = 'event_host');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS groups_system_role_key ON groups (system_role) WHERE system_role IS NOT NULL;--> statement-breakpoint

INSERT INTO groups (name, privacy_level, allow_anonymous_posts, allow_public_posts, custom_emojis_enabled, system_role)
SELECT 'Begivenheder uden gruppe', 'secret_group', false, false, false, 'event_host'
 WHERE NOT EXISTS (SELECT 1 FROM groups WHERE system_role = 'event_host');--> statement-breakpoint

-- The host group's id, for the writes that file a post under it. Resolved by
-- the marker, never a constant: the id is random (gen_public_id) per database.
CREATE OR REPLACE FUNCTION app_event_host_group_id() RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT g.id FROM groups g WHERE g.system_role = 'event_host'
$$;--> statement-breakpoint
-- Left executable by PUBLIC: the post and membership triggers call it on
-- every write, whoever writes, and an id is no secret from a writer.

-- No reader sees the host group: not a member (it has none), not staff, not
-- through a join that names a post's group. 0136's rule otherwise.
ALTER POLICY groups_select ON groups USING (
  deleted_at IS NULL
  AND system_role IS NULL
  AND (parent_id IS NULL
       OR audience = 'open'
       OR app_members_only_shell_visible(id, parent_id))
);--> statement-breakpoint

-- ── removals (D8) ───────────────────────────────────────────────────────────
-- An organizer took this person off the event: their RSVP went, and while the
-- row stands they may not answer again or read the discussion. Deleting the
-- row is the undo. Read by the person themselves (the visibility predicates
-- ask "am I removed" under the viewer's RLS) and by the event's organizers.
CREATE TABLE IF NOT EXISTS event_removals (
  event_id bigint NOT NULL
    CONSTRAINT event_removals_event_id_events_id_fk REFERENCES events(id) ON DELETE CASCADE,
  user_id bigint NOT NULL
    CONSTRAINT event_removals_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE,
  removed_by_id bigint
    CONSTRAINT event_removals_removed_by_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS event_removals_event_id_user_id_key ON event_removals (event_id, user_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS event_removals_user_id_idx ON event_removals (user_id);--> statement-breakpoint

ALTER TABLE event_removals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE event_removals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS event_removals_select ON event_removals;--> statement-breakpoint
CREATE POLICY event_removals_select ON event_removals FOR SELECT
  USING (user_id = app_current_user_id() OR app_can_manage_event(event_id));--> statement-breakpoint
DROP POLICY IF EXISTS event_removals_insert ON event_removals;--> statement-breakpoint
CREATE POLICY event_removals_insert ON event_removals FOR INSERT
  WITH CHECK (app_can_manage_event(event_id));--> statement-breakpoint
DROP POLICY IF EXISTS event_removals_delete ON event_removals;--> statement-breakpoint
CREATE POLICY event_removals_delete ON event_removals FOR DELETE
  USING (app_can_manage_event(event_id));--> statement-breakpoint

-- Is this person removed from this event? For the writes that answer on
-- somebody's behalf (a guest sign-up confirmed, an RSVP), whose reader is not
-- always that person and so cannot see their row under the policy above.
CREATE OR REPLACE FUNCTION app_event_removed(p_event_id bigint, p_user_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM event_removals er WHERE er.event_id = p_event_id AND er.user_id = p_user_id)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_removed(bigint, bigint) FROM PUBLIC;--> statement-breakpoint

-- ── who may open an event: the public arm ───────────────────────────────────
-- A groupless event opens to anybody with the link (D2). The TS twin is
-- `eventPublic` in src/db/visibility.ts. `app_event_visible` reads this arm,
-- so `events_all` needs no change of its own.
CREATE OR REPLACE FUNCTION app_event_is_public(p_event_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM events e
     WHERE e.id = p_event_id
       AND (
         e.groupless
         OR (
           e.is_public
           AND NOT e.is_private
           AND EXISTS (
             SELECT 1 FROM event_groups eg
               JOIN groups g ON g.id = eg.group_id
              WHERE eg.event_id = e.id
                AND g.deleted_at IS NULL
                AND g.allow_public_posts
                AND (g.parent_id IS NULL OR g.audience = 'open')
           )
         )
       )
  )
$$;--> statement-breakpoint

-- ── who may see an event's inside: its discussion ──────────────────────────
-- 0136's rule for a group event, unchanged. A groupless event takes none of
-- its arms (it has no groups, and an invitation opens nothing until the
-- person answers): its author, its co-organizers, and the people going or
-- interested whom nobody removed (D6). The TS twin is `eventListed`.
CREATE OR REPLACE FUNCTION app_can_see_event(p_event_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM events e
    WHERE e.id = p_event_id
      AND (
        e.author_id = nullif(current_setting('app.user_id', true), '')::bigint
        OR CASE
          WHEN e.groupless THEN
            (
              EXISTS (
                SELECT 1 FROM event_editors ee
                 WHERE ee.event_id = e.id
                   AND ee.user_id = nullif(current_setting('app.user_id', true), '')::bigint
              )
              OR EXISTS (
                SELECT 1 FROM event_rsvps r
                 WHERE r.event_id = e.id
                   AND r.user_id = nullif(current_setting('app.user_id', true), '')::bigint
                   AND r.status IN ('going', 'interested')
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM event_removals er
               WHERE er.event_id = e.id
                 AND er.user_id = nullif(current_setting('app.user_id', true), '')::bigint
            )
          ELSE
            app_viewer_is_invited(e.id)
            OR CASE
                 WHEN e.is_private THEN
                   nullif(current_setting('app.user_id', true), '') IS NOT NULL
                   AND EXISTS (
                     SELECT 1 FROM event_groups eg
                     JOIN effective_memberships em
                       ON em.group_id = eg.group_id
                      AND em.user_id  = nullif(current_setting('app.user_id', true), '')::bigint
                      AND em.is_content_visible
                     WHERE eg.event_id = e.id
                   )
                 ELSE EXISTS (
                   SELECT 1 FROM event_groups eg
                   WHERE eg.event_id = e.id
                     AND (
                       EXISTS (SELECT 1 FROM groups g
                               WHERE g.id = eg.group_id
                                 AND g.deleted_at IS NULL
                                 AND g.privacy_level = 'public_group'
                                 AND (g.parent_id IS NULL OR g.audience = 'open'
                                      OR app_user_in_group(g.parent_id, nullif(current_setting('app.user_id', true), '')::bigint)))
                       OR EXISTS (SELECT 1 FROM effective_memberships em
                                  WHERE em.group_id = eg.group_id
                                    AND em.user_id = nullif(current_setting('app.user_id', true), '')::bigint
                                    AND em.is_content_visible)
                     )
                 )
                 OR (
                   app_event_is_public(e.id)
                   AND EXISTS (
                     SELECT 1 FROM event_rsvps r
                      WHERE r.event_id = e.id
                        AND r.user_id = nullif(current_setting('app.user_id', true), '')::bigint
                        AND r.status IN ('going', 'interested')
                   )
                 )
               END
        END
      )
  )
$$;--> statement-breakpoint

-- ── co-organizers in force ──────────────────────────────────────────────────
-- 0121's rule for a group event (an active member of one of its live groups).
-- A groupless event has no groups: its co-organizer's grant holds while the
-- organizers have not removed them from the event.
CREATE OR REPLACE FUNCTION app_event_editor_ids(p_event_id bigint)
RETURNS TABLE (user_id bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT ee.user_id
    FROM event_editors ee
   WHERE ee.event_id = p_event_id
     AND (app_can_see_event(p_event_id) OR app_event_is_public(p_event_id))
     AND (
       EXISTS (
         SELECT 1 FROM event_groups eg
         JOIN groups g ON g.id = eg.group_id AND g.deleted_at IS NULL
         JOIN memberships m ON m.group_id = eg.group_id AND m.status = 'active'
        WHERE eg.event_id = p_event_id
          AND m.user_id = ee.user_id
       )
       OR EXISTS (
         SELECT 1 FROM events ge
          WHERE ge.id = p_event_id
            AND ge.groupless
            AND NOT EXISTS (SELECT 1 FROM event_removals er
                             WHERE er.event_id = ge.id AND er.user_id = ee.user_id)
       )
     )
   ORDER BY ee.created_at, ee.user_id
$$;--> statement-breakpoint

-- ── who moderates an event's discussion ─────────────────────────────────────
-- 0090's rule (a moderator of one of its groups), plus a GROUPLESS event's
-- organizers (D7). The TS twin is `moderatesEvent`.
CREATE OR REPLACE FUNCTION app_is_event_moderator(p_event_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM event_groups eg
     WHERE eg.event_id = p_event_id
       AND app_is_group_moderator(eg.group_id)
  )
  OR EXISTS (
    SELECT 1 FROM events e
     WHERE e.id = p_event_id
       AND e.groupless
       AND (e.author_id = app_current_user_id()
            OR EXISTS (SELECT 1 FROM app_event_editor_ids(e.id) ed WHERE ed.user_id = app_current_user_id()))
  )
$$;--> statement-breakpoint

-- ── the rules a write into the discussion is held to ───────────────────────
-- 0090's rule for a group event. A groupless event's discussion is filed
-- under the host group, so its rules are the host group's: no approval, no
-- anonymity, no word list, nobody with a role in it.
CREATE OR REPLACE FUNCTION app_event_group_rules(p_event_id bigint)
RETURNS TABLE (group_id bigint, moderation_mode text, allow_anonymous_posts boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT g.id, g.moderation_mode::text, g.allow_anonymous_posts
    FROM event_groups eg
    JOIN groups g ON g.id = eg.group_id
   WHERE eg.event_id = p_event_id
     AND g.deleted_at IS NULL
     AND app_can_see_event(p_event_id)
  UNION ALL
  SELECT g.id, g.moderation_mode::text, g.allow_anonymous_posts
    FROM events e
    JOIN groups g ON g.system_role = 'event_host'
   WHERE e.id = p_event_id
     AND e.groupless
     AND app_can_see_event(p_event_id)
$$;--> statement-breakpoint

-- ── a post's group is its container's ───────────────────────────────────────
-- 0011's invariant, plus: a groupless event's posts are filed under the host
-- group, and nothing else ever is.
CREATE OR REPLACE FUNCTION posts_enforce_container() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.container_type = 'group' THEN
    IF NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = NEW.container_id) THEN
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

-- ── the platform's own counts leave the host group out ─────────────────────
-- 0074's admin statistics and 0173's daily snapshot read `groups` past RLS
-- (SECURITY DEFINER, or the system role), so `groups_select` does not hide
-- the host group from them: it would rank in "top groups" by name once
-- discussions are busy, and count as a group. Unchanged otherwise (with
-- 0076's slug-to-id rewrite written out).
CREATE OR REPLACE FUNCTION app_admin_stat_totals()
  RETURNS TABLE (
    user_count bigint,
    group_count bigint,
    post_count bigint,
    comment_count bigint,
    event_count bigint,
    membership_count bigint
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM app_assert_platform_admin();

  RETURN QUERY
  SELECT
    (SELECT count(*)::bigint FROM users WHERE deleted_at IS NULL AND NOT is_bot),
    (SELECT count(*)::bigint FROM groups WHERE deleted_at IS NULL AND system_role IS NULL),
    (SELECT count(*)::bigint FROM posts p
      WHERE p.deleted_at IS NULL AND p.parent_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = p.author_id AND b.is_bot)),
    (SELECT count(*)::bigint FROM posts p
      WHERE p.deleted_at IS NULL AND p.parent_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = p.author_id AND b.is_bot)),
    (SELECT count(*)::bigint FROM events),
    (SELECT count(*)::bigint FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.status = 'active' AND NOT u.is_bot);
END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_admin_stat_top_groups(p_days integer, p_limit integer)
  RETURNS TABLE (
    id bigint,
    name text,
    slug text,
    member_count bigint,
    post_count bigint
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM app_assert_platform_admin();

  RETURN QUERY
  SELECT g.id, g.name, g.id::text,
         (SELECT count(*)::bigint FROM memberships m JOIN users u ON u.id = m.user_id
           WHERE m.group_id = g.id AND m.status = 'active' AND NOT u.is_bot),
         count(p.id)::bigint AS n
    FROM posts p
    JOIN groups g ON g.id = p.group_id AND g.deleted_at IS NULL AND g.system_role IS NULL
   WHERE p.deleted_at IS NULL
     AND p.parent_id IS NULL
     AND p.created_at >= now() - make_interval(days => p_days)
     AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = p.author_id AND b.is_bot)
   GROUP BY g.id, g.name
   ORDER BY n DESC, g.id
   LIMIT p_limit;
END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_admin_stat_top_posts(p_days integer, p_limit integer)
  RETURNS TABLE (
    id bigint,
    excerpt text,
    group_id bigint,
    group_slug text,
    group_name text,
    comment_count bigint,
    reaction_count bigint
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM app_assert_platform_admin();

  RETURN QUERY
  SELECT p.id,
         left(regexp_replace(p.body_raw, '\s+', ' ', 'g'), 80),
         g.id,
         g.id::text,
         g.name,
         c.comments,
         r.reactions
    FROM posts p
    JOIN groups g ON g.id = p.group_id AND g.deleted_at IS NULL AND g.system_role IS NULL
    CROSS JOIN LATERAL (
      SELECT count(*)::bigint AS comments FROM posts child
       WHERE child.parent_id = p.id AND child.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = child.author_id AND b.is_bot)
    ) c
    CROSS JOIN LATERAL (
      SELECT count(*)::bigint AS reactions FROM reactions rr WHERE rr.post_id = p.id
    ) r
   WHERE p.deleted_at IS NULL
     AND p.parent_id IS NULL
     AND p.created_at >= now() - make_interval(days => p_days)
     AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = p.author_id AND b.is_bot)
   ORDER BY (c.comments + r.reactions) DESC, p.id DESC
   LIMIT p_limit;
END
$fn$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_snapshot_daily_stats(p_day date, p_with_actives boolean)
  RETURNS void
  LANGUAGE sql
  SET search_path = public, pg_temp
  -- Days are Copenhagen days whatever the session's zone: prod's cluster is
  -- set to it, but a test database or another install may well be UTC.
  SET timezone = 'Europe/Copenhagen'
AS $$
  WITH humans AS (
    SELECT id, created_at, last_seen_at FROM users
     WHERE deleted_at IS NULL AND NOT is_bot AND NOT review_account
       -- Load-test accounts (theta-internal loadtest: delivered+lt…@resend.dev,
       -- Resend's test sink, which no member can receive mail at). 0173.
       AND lower(email) NOT LIKE '%@resend.dev'
  ),
  -- The end of p_day, as an instant. "Active in 7 days" is measured back
  -- from here, not from when the job happens to run. `last_seen_at` is read
  -- NOW, so somebody seen yesterday and again today still counts; somebody who
  -- only signed up after p_day ended does not (`created_at < day_end`), or a
  -- late run would report more active users than users.
  bounds AS (SELECT (p_day + 1)::timestamptz AS day_end),
  content AS (
    SELECT p.parent_id IS NULL AS is_post
      FROM posts p
     WHERE p.deleted_at IS NULL
       AND p.created_at::date = p_day
       AND EXISTS (SELECT 1 FROM humans h WHERE h.id = p.author_id)
  )
  INSERT INTO stats.daily_stats (day, users_total, active_7d, active_30d, active_90d,
                           signups, posts, comments, events, groups_total, groups_new,
                           captured_at)
  SELECT
    p_day,
    (SELECT count(*) FROM humans WHERE created_at::date <= p_day),
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '7 days') END,
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '30 days') END,
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '90 days') END,
    (SELECT count(*) FROM humans WHERE created_at::date = p_day),
    (SELECT count(*) FROM content WHERE is_post),
    (SELECT count(*) FROM content WHERE NOT is_post),
    (SELECT count(*) FROM events e
      WHERE e.deleted_at IS NULL AND e.created_at::date = p_day
        AND NOT EXISTS (SELECT 1 FROM users b
                         WHERE b.id = e.author_id
                           AND (b.is_bot OR b.review_account OR lower(b.email) LIKE '%@resend.dev'))),
    -- The load test's groups are named "[loadtest] Gruppe N" (seed.ts). 0173.
    (SELECT count(*) FROM groups WHERE deleted_at IS NULL AND created_at::date <= p_day
       AND name NOT LIKE '[loadtest]%' AND system_role IS NULL),
    (SELECT count(*) FROM groups WHERE deleted_at IS NULL AND created_at::date = p_day
       AND name NOT LIKE '[loadtest]%' AND system_role IS NULL),
    now()
  ON CONFLICT (day) DO UPDATE SET
    users_total = EXCLUDED.users_total,
    -- A re-run without actives (a backfill) never erases a real count.
    active_7d = COALESCE(EXCLUDED.active_7d, stats.daily_stats.active_7d),
    active_30d = COALESCE(EXCLUDED.active_30d, stats.daily_stats.active_30d),
    active_90d = COALESCE(EXCLUDED.active_90d, stats.daily_stats.active_90d),
    signups = EXCLUDED.signups,
    posts = EXCLUDED.posts,
    comments = EXCLUDED.comments,
    events = EXCLUDED.events,
    groups_total = EXCLUDED.groups_total,
    groups_new = EXCLUDED.groups_new,
    captured_at = EXCLUDED.captured_at;
$$;--> statement-breakpoint

-- ── nobody joins or follows the host group ─────────────────────────────────
-- `groups_select` already 404s every address that names it; this is the
-- second lock, at the rows that would make somebody a member (D5).
CREATE OR REPLACE FUNCTION app_refuse_host_group_rows() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.group_id = app_event_host_group_id() THEN
    RAISE EXCEPTION 'the event host group takes no members or followers'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS memberships_refuse_host_group ON memberships;--> statement-breakpoint
CREATE TRIGGER memberships_refuse_host_group BEFORE INSERT OR UPDATE OF group_id ON memberships
  FOR EACH ROW EXECUTE FUNCTION app_refuse_host_group_rows();--> statement-breakpoint
DROP TRIGGER IF EXISTS group_follows_refuse_host_group ON group_follows;--> statement-breakpoint
CREATE TRIGGER group_follows_refuse_host_group BEFORE INSERT OR UPDATE OF group_id ON group_follows
  FOR EACH ROW EXECUTE FUNCTION app_refuse_host_group_rows();--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON event_removals TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_event_host_group_id() TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_event_removed(bigint, bigint) TO theta_app';
  END IF;
END $$;
