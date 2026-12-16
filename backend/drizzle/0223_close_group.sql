-- ===========================================================================
-- OSO-1722: THETA'S STAFF CAN CLOSE A GROUP, AND REOPEN IT
-- (written as 0180, then 0198; renumbered to 0223 on 2026-12-16)
-- ===========================================================================
--
-- A closed group is, for everybody but the site admins' queue, a group that
-- does not exist: its page, its posts, the listings, the feeds, its chat, its
-- events and its invite links all answer as if it were gone. It is KEPT, with
-- its sub-groups and everything in them, so it can be reopened or handed over.
--
-- CLOSED IS `groups.deleted_at`. The column has been there since the port and
-- nothing set it (deletes are hard, `data/groups.ts#deleteGroup`), but every
-- reader was written for it: the `groups_select` policy (0136, 0178), the
-- public and not-secret arms of every helper, the invite-link lookups, and
-- every listing in TypeScript (`isNull(groups.deletedAt)`). The one rule that
-- did not test it is the MEMBERSHIP arm (quirk G3 in `deleteGroup`): it reads
-- `effective_memberships`, which knew nothing of `deleted_at`, so a member
-- would still have read the posts. Section 1 closes that gap at its source,
-- so the TypeScript predicates (src/db/visibility.ts) and the RLS helpers both
-- follow from the one table they already share.
--
--   1. `effective_memberships_source` has no row for a deleted group, and the
--      groups trigger re-syncs a subtree when `deleted_at` moves.
--   2. The members-only sweep (0135, 0147) leaves a deleted group alone. Without
--      this, closing a group would DELETE the rows of its members-only
--      sub-groups: their members lose the parent membership they stand on.
--   3. A deleted group's chat has no participants (`app_is_participant`),
--      and closing no longer ends the group's follows (0153's trigger).
--   4. `app_close_group` / `app_reopen_group`, site admins only;
--      `app_staff_group_states`, Theta's staff (`app_is_staff()`), since a
--      site moderator works the group-report queue too (0218).
--
-- Same signatures and RETURNS shapes for every function replaced here.
-- EXPAND-ONLY: one nullable column; the previous build never sets
-- `deleted_at`, so every answer it gets is unchanged.

ALTER TABLE "groups" ADD COLUMN "deleted_by_id" bigint;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
COMMENT ON COLUMN groups.deleted_at IS
  'OSO-1722: set = CLOSED by Theta''s staff (with its sub-groups, same timestamp), reversible by app_reopen_group. Every reader treats it as "no such group". Not a purge marker: the row is kept on purpose.';--> statement-breakpoint

-- --- 1. No effective membership in a deleted group ---------------------------
--
-- 0135's view, with `groups` joined on both arms. Same columns, types and
-- order (CREATE OR REPLACE VIEW refuses anything else).
CREATE OR REPLACE VIEW effective_memberships_source AS
SELECT m.user_id,
       m.group_id,
       m.status,
       m.role AS direct_role,
       true AS is_direct,
       i.inherited AS is_inherited,
       CASE WHEN i.inherited THEN 'admin'::membership_role ELSE m.role END AS role,
       CASE WHEN i.inherited THEN 'admin'::membership_role
            WHEN m.status = 'active' THEN m.role
            ELSE NULL END AS effective_role,
       (i.inherited OR m.status = 'active') AS is_content_visible
  FROM memberships m
  JOIN groups mg ON mg.id = m.group_id AND mg.deleted_at IS NULL
  CROSS JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1
        FROM app_group_ancestors(m.group_id) a
        JOIN memberships pm ON pm.group_id = a.group_id
       WHERE pm.user_id = m.user_id
         AND pm.status = 'active'
         AND pm.role = 'admin'
    ) AS inherited
    OFFSET 0
  ) i
UNION ALL
SELECT DISTINCT
       x.user_id,
       g.id,
       'active'::membership_status,
       NULL::membership_role,
       false,
       true,
       'admin'::membership_role,
       'admin'::membership_role,
       true
  FROM groups g
  CROSS JOIN LATERAL (
    SELECT pm.user_id
      FROM app_group_ancestors(g.id) a
      JOIN memberships pm ON pm.group_id = a.group_id
     WHERE pm.status = 'active'
       AND pm.role = 'admin'
    OFFSET 0
  ) x
 WHERE g.deleted_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM memberships m
      WHERE m.user_id = x.user_id AND m.group_id = g.id
   );--> statement-breakpoint

-- 0135's trigger function, re-syncing the subtree when `deleted_at` moves
-- too. Each row of a subtree closed in one UPDATE fires it; AFTER ROW
-- triggers run once the whole statement has written, so every one of them
-- sees the subtree already closed.
CREATE OR REPLACE FUNCTION groups_sync_effective() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  subtree bigint[];
BEGIN
  SELECT ARRAY[NEW.id] || coalesce(array_agg(d.group_id), ARRAY[]::bigint[])
    INTO subtree
    FROM app_group_descendants(NEW.id) d;

  IF TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    PERFORM app_sync_effective_memberships(subtree);
  END IF;
  PERFORM app_enforce_members_only(NULL, subtree);
  RETURN NULL;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS groups_sync_effective_trg ON groups;--> statement-breakpoint
CREATE TRIGGER groups_sync_effective_trg
  AFTER INSERT OR UPDATE OF parent_id, audience, deleted_at ON groups
  FOR EACH ROW EXECUTE FUNCTION groups_sync_effective();--> statement-breakpoint

-- --- 2. The members-only sweep skips a deleted group ------------------------
--
-- 0147's function with `g.deleted_at IS NULL` on both statements. A closed
-- members-only sub-group's members have no effective membership of its
-- (closed) parent; that is not them leaving it. Reopening re-syncs and runs
-- the sweep again over the live subtree (the trigger above).
CREATE OR REPLACE FUNCTION app_enforce_members_only(p_user_ids bigint[], p_group_ids bigint[])
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_group_ids IS NULL OR cardinality(p_group_ids) = 0 THEN RETURN; END IF;

  UPDATE memberships m
     SET status = 'banned',
         role = 'member',
         banned_until = m.suspended_until,
         ban_reason = m.suspension_reason
    FROM groups g
   WHERE g.id = m.group_id
     AND g.id = ANY (p_group_ids)
     AND g.deleted_at IS NULL
     AND g.parent_id IS NOT NULL
     AND g.audience = 'members_only'
     AND (p_user_ids IS NULL OR m.user_id = ANY (p_user_ids))
     AND m.status = 'active'
     AND m.suspended_until > now()
     AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.is_bot)
     AND NOT EXISTS (
       SELECT 1 FROM effective_memberships pem
        WHERE pem.group_id = g.parent_id
          AND pem.user_id = m.user_id
          AND pem.is_content_visible);

  DELETE FROM memberships m
   USING groups g
   WHERE g.id = m.group_id
     AND g.id = ANY (p_group_ids)
     AND g.deleted_at IS NULL
     AND g.parent_id IS NOT NULL
     AND g.audience = 'members_only'
     AND (p_user_ids IS NULL OR m.user_id = ANY (p_user_ids))
     AND m.status IN ('active', 'pending')
     AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.is_bot)
     AND NOT EXISTS (
       SELECT 1 FROM effective_memberships pem
        WHERE pem.group_id = g.parent_id
          AND pem.user_id = m.user_id
          AND pem.is_content_visible);
END
$$;--> statement-breakpoint

-- --- 3. A deleted group's chat has nobody in it -----------------------------
--
-- 0001's function, with the seat joined to its conversation and that to its
-- group. Every policy on `conversations`, `messages` and the seats asks it, so
-- the chat leaves the inbox and every read and write of it with one test. The
-- seats themselves are untouched (they follow `memberships`, 0097), so
-- reopening brings the chat back as it was.
--
-- THE PRICE: two more primary-key probes per call, and `messages_all` calls
-- it per message row. Measured on the unread summary for a viewer with 3,400
-- unread messages: 31 ms -> 61 ms, about 4.5 us per message row visited.
CREATE OR REPLACE FUNCTION app_is_participant(p_conversation_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT p_conversation_id IS NOT NULL
     AND app_current_user_id() IS NOT NULL
     AND EXISTS (
           SELECT 1 FROM conversation_participants cp
             JOIN conversations c ON c.id = cp.conversation_id
             LEFT JOIN groups g ON g.id = c.group_id
           WHERE cp.conversation_id = p_conversation_id
             AND cp.user_id = app_current_user_id()
             AND g.deleted_at IS NULL
         )
$$;--> statement-breakpoint

-- --- 3b. Closing keeps the follows ----------------------------------------
--
-- 0153's trigger ended every follow when `deleted_at` was set, which made a
-- reopened group lose its followers. Every reader of a follow already asks
-- `deleted_at IS NULL` (src/db/follow-rule.ts), and a hard delete cascades,
-- so `deleted_at` leaves the trigger. Otherwise unchanged.
DROP TRIGGER IF EXISTS groups_end_follows_trg ON groups;--> statement-breakpoint
CREATE TRIGGER groups_end_follows_trg
  AFTER UPDATE OF privacy_level, audience, parent_id ON groups
  FOR EACH ROW WHEN (
    NEW.privacy_level <> 'public_group'
    OR (NEW.parent_id IS NOT NULL AND NEW.audience = 'members_only')
  )
  EXECUTE FUNCTION group_follows_end_on_closing();--> statement-breakpoint

-- --- 4. Closing and reopening -----------------------------------------------
--
-- SECURITY DEFINER because the staff hold no seat in the group (`groups_update`
-- knows only its admins) and a closed group is invisible to every reader,
-- them included. Site admins only, checked here as the route checks it.
--
-- CLOSE: the group and every live descendant get ONE `deleted_at` (now(), the
-- transaction's time), so reopening knows exactly which went with it: a
-- sub-group the staff had closed on its own before keeps its own time and
-- stays closed. Events hosted only inside the subtree are soft-deleted with
-- the same time (an invitee or an attendee would otherwise still open them);
-- an event a live group also hosts stays. The bell rows that point into the
-- subtree go, as the hard delete's cascade takes them. Members are told
-- nothing (no notification is written here).
--
-- Answers the ids it closed, the group's own first; none when the group is
-- gone or already closed.
CREATE OR REPLACE FUNCTION app_close_group(p_group_id bigint) RETURNS SETOF bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  subtree bigint[];
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_close_group: not a site admin' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM groups g
   WHERE g.id = p_group_id AND g.deleted_at IS NULL AND g.system_role IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT ARRAY[p_group_id] || coalesce(array_agg(d.group_id ORDER BY d.distance), ARRAY[]::bigint[])
    INTO subtree
    FROM app_group_descendants(p_group_id) d
    JOIN groups g ON g.id = d.group_id
   WHERE g.deleted_at IS NULL;

  UPDATE events e SET deleted_at = now()
   WHERE e.deleted_at IS NULL
     AND NOT e.groupless
     AND EXISTS (SELECT 1 FROM event_groups eg
                  WHERE eg.event_id = e.id AND eg.group_id = ANY (subtree))
     AND NOT EXISTS (SELECT 1 FROM event_groups eg
                       JOIN groups g ON g.id = eg.group_id
                      WHERE eg.event_id = e.id
                        AND g.deleted_at IS NULL
                        AND NOT (g.id = ANY (subtree)));

  DELETE FROM notifications n WHERE n.group_id = ANY (subtree);
  -- A chat message's row names its conversation, not the group (producers.ts,
  -- `directMessage`): without this the mail bundle would still send an unread
  -- one, excerpt and chat title. So does a failed chat upload's (1021,
  -- `mediaFailed`). Found through the seats, the per-user index.
  DELETE FROM notifications n
   USING conversations c
   WHERE c.group_id = ANY (subtree)
     AND n.user_id IN (SELECT cp.user_id FROM conversation_participants cp WHERE cp.conversation_id = c.id)
     AND n.notification_type IN (1016, 1021)
     AND n.data->>'conversation_id' = c.id::text;

  -- One statement, so the sweep in the trigger sees the whole subtree closed.
  UPDATE groups SET deleted_at = now(), deleted_by_id = app_current_user_id()
   WHERE id = ANY (subtree) AND deleted_at IS NULL;

  RETURN QUERY SELECT unnest(subtree);
END
$$;--> statement-breakpoint

-- REOPEN: what the close took, by its timestamp. 'reopened', 'none' (no such
-- group), 'open' (not closed) or 'parent_closed' (a sub-group whose parent is
-- still closed: reopen the parent, which brings it back).
CREATE OR REPLACE FUNCTION app_reopen_group(p_group_id bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  closed_at timestamptz;
  parent bigint;
  subtree bigint[];
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_reopen_group: not a site admin' USING ERRCODE = '42501';
  END IF;
  SELECT g.deleted_at, g.parent_id INTO closed_at, parent
    FROM groups g WHERE g.id = p_group_id AND g.system_role IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF closed_at IS NULL THEN RETURN 'open'; END IF;
  IF EXISTS (SELECT 1 FROM groups p WHERE p.id = parent AND p.deleted_at IS NOT NULL) THEN
    RETURN 'parent_closed';
  END IF;

  SELECT ARRAY[p_group_id] || coalesce(array_agg(d.group_id), ARRAY[]::bigint[])
    INTO subtree
    FROM app_group_descendants(p_group_id) d
    JOIN groups g ON g.id = d.group_id
   WHERE g.deleted_at = closed_at;

  UPDATE events e SET deleted_at = NULL
   WHERE e.deleted_at = closed_at
     AND EXISTS (SELECT 1 FROM event_groups eg
                  WHERE eg.event_id = e.id AND eg.group_id = ANY (subtree));

  UPDATE groups SET deleted_at = NULL, deleted_by_id = NULL
   WHERE id = ANY (subtree);
  RETURN 'reopened';
END
$$;--> statement-breakpoint

-- What the staff queue shows about each reported group, closed or not: a
-- closed group is outside `groups_select` for the staff too. For Theta's
-- staff, site moderators included (0218); empty for anybody else.
CREATE OR REPLACE FUNCTION app_staff_group_states(p_group_ids bigint[])
  RETURNS TABLE (group_id bigint, name text, closed_at timestamptz, parent_closed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT g.id, g.name, g.deleted_at,
         EXISTS (SELECT 1 FROM groups p WHERE p.id = g.parent_id AND p.deleted_at IS NOT NULL)
    FROM groups g
   WHERE g.id = ANY (p_group_ids)
     AND g.system_role IS NULL
     AND app_is_staff()
$$;--> statement-breakpoint

-- Whether every sub-group of a group is closed, for the hard delete's refusal:
-- its admins cannot see a closed sub-group, so "delete the sub-groups first"
-- would ask the impossible. Answers a boolean about the children of a group
-- whose id the caller already holds; false when it has none.
CREATE OR REPLACE FUNCTION app_group_children_all_closed(p_group_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(bool_and(g.deleted_at IS NOT NULL), false)
    FROM groups g WHERE g.parent_id = p_group_id
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION app_close_group(bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_reopen_group(bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_group_states(bigint[]) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_group_children_all_closed(bigint) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_close_group(bigint) TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_reopen_group(bigint) TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_staff_group_states(bigint[]) TO theta_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_group_children_all_closed(bigint) TO theta_app';
  END IF;
END
$$;--> statement-breakpoint

-- Any group already carrying `deleted_at` loses its effective memberships now,
-- as the view says it should.
SELECT app_sync_effective_memberships(ARRAY(SELECT id FROM groups WHERE deleted_at IS NOT NULL));
