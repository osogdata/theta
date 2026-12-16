-- The member list's keyset, admins first (PR #161). `GET /groups/{ref}/members`
-- now pages on (role rank ASC, coalesce(joined_at, '-infinity') DESC, id DESC),
-- the rank being admins 0, moderators 1, members 2. 0017's
-- memberships_group_joined_idx has no rank, so the list became a sort of the
-- group's whole roster on every page; this index matches the new expression
-- (keep the CASE identical to `listMembersPage`, or the planner will not use
-- it). 0017's index is left for a later migration to drop, after this deploy
-- (expand, then contract). `IF NOT EXISTS` keeps the migration idempotent.
CREATE INDEX IF NOT EXISTS memberships_group_role_joined_idx
  ON memberships (
    group_id,
    (CASE role WHEN 'admin' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END),
    (coalesce(joined_at, '-infinity'::timestamptz)) DESC,
    id DESC
  );
