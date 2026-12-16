-- ===========================================================================
-- BOB, THE GROUP'S FETA: the group admins' switch (`bob` group experiment)
-- ===========================================================================
--
-- Staff grant `bob` to a group in `group_features`; that only reveals a switch
-- on the group's Indstillinger page. This table is that switch: one row per
-- group whose admins have ever flipped it. Absent means off, so a granted group
-- shows nothing until an admin decides to.
--
-- A table of its own rather than a second `group_features` row, because
-- `group_features` is staff-written by design (drizzle/0046), and this one is
-- the group admins'. Removing the experiment drops the table.
--
-- READ like the group's content: everyone who may see the group page sees Bob.
-- WRITE by the group's admins only.
--
-- Expand-only: no previous build reads it.

CREATE TABLE IF NOT EXISTS group_bob (
  group_id   bigint NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  enabled    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id)
);--> statement-breakpoint

ALTER TABLE group_bob ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE group_bob FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS group_bob_read ON group_bob;--> statement-breakpoint
CREATE POLICY group_bob_read ON group_bob FOR SELECT
  USING (app_can_see_group_content(group_id) OR app_is_staff());--> statement-breakpoint
DROP POLICY IF EXISTS group_bob_write ON group_bob;--> statement-breakpoint
CREATE POLICY group_bob_write ON group_bob FOR ALL
  USING (app_is_group_admin(group_id))
  WITH CHECK (app_is_group_admin(group_id));--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON group_bob TO theta_app';
  END IF;
END $$;
