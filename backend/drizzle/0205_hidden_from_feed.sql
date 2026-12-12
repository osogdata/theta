-- A member can take a group out of their home feed (the group header's bell).
-- A constant default: no table rewrite.
ALTER TABLE "memberships" ADD COLUMN "hidden_from_feed" boolean DEFAULT false NOT NULL;
