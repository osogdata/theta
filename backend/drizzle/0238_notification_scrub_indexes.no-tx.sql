-- Each deleted post scrubs excerpts by post and titles by root (0109).
-- The bell indexes start with user_id, which neither lookup supplies.
-- Drop before each build so a retry replaces even an INVALID index left
-- by an interrupted concurrent build.
DROP INDEX CONCURRENTLY IF EXISTS notifications_excerpt_post_idx;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY notifications_excerpt_post_idx
  ON notifications (post_id) WHERE data ? 'excerpt';
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS notifications_title_root_idx;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY notifications_title_root_idx
  ON notifications (root_post_id) WHERE data ? 'topic_title';
