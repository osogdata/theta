-- A member can take a group out of their home feed (the group header's bell).
-- A constant default: no table rewrite.
-- 0205-0209 ship in one deploy, so the migrator runs them as ONE transaction.
-- Their FKs and policies take weaker locks on these busy tables early on, and
-- 0208's ALTER "users" then needs ACCESS EXCLUSIVE: a lock upgrade that
-- deadlocked against live requests twice on 2026-12-12 (main-197). Taking
-- every lock the batch needs here, first, leaves nothing to upgrade. 5 s at
-- most; past that the batch fails cleanly and the Job can simply run again.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
LOCK TABLE "sessions", "users", "memberships", "groups", "posts", "notification_preferences" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint

ALTER TABLE "memberships" ADD COLUMN "hidden_from_feed" boolean DEFAULT false NOT NULL;
