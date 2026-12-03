-- ===========================================================================
-- NOTIFICATIONS: NOTIFY THE RECIPIENT'S ID ON EVERY BELL-RELEVANT WRITE
-- ===========================================================================
--
-- The long-poll on `GET /notifications` (src/http/notification-wakeups.ts,
-- behind THETA_NOTIFICATIONS_LONG_POLL) holds an unchanged bell read until
-- something about that member's bell changes. Notifications are written by
-- the web pods AND by the worker process, so the signal has to come from the
-- database rather than from the code that writes: `pg_notify` on channel
-- `theta_notifications` with the recipient's user id as the payload. Each web
-- pod LISTENs once and wakes only that member's waiting requests.
--
-- WHAT FIRES:
--   * INSERT and DELETE, once per STATEMENT, one notify per distinct
--     recipient (transition tables). A fan-out insert or a cascade delete of a
--     post's notifications does one DISTINCT, not a trigger call per row.
--   * UPDATE, per row, only when a column the bell renders changed: `read`
--     ("marker alle som læst" is one statement over many rows; Postgres
--     delivers identical payloads in one transaction once), `in_bell`, `data`
--     (the rendered excerpt, rewritten by the DM jobs) and the row's
--     references. `pushed_at` / `push_held_at` are bookkeeping the bell never
--     shows, and push delivery updates them on every row, so they are
--     deliberately not in the list.
--
-- IT MUST NEVER MAKE A WRITE FAIL. Each body catches every error from
-- `pg_notify` and carries on; a missed wake costs one long-poll's timeout, a
-- failed write would cost a notification. (A NOTIFY queue full at COMMIT
-- cannot be caught here; it needs a listener stuck for gigabytes of queue,
-- and `pg_notification_queue_usage()` is the number to watch.)
--
-- With the flag off nobody LISTENs and Postgres discards the notifies.
--
-- Expand-only: three new functions and three new triggers.

CREATE OR REPLACE FUNCTION notifications_notify_rows_stmt() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  BEGIN
    IF TG_OP = 'DELETE' THEN
      PERFORM pg_notify('theta_notifications', u.user_id::text)
         FROM (SELECT DISTINCT user_id FROM old_rows) u;
    ELSE
      PERFORM pg_notify('theta_notifications', u.user_id::text)
         FROM (SELECT DISTINCT user_id FROM new_rows) u;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION notifications_notify_row() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  BEGIN
    PERFORM pg_notify('theta_notifications', NEW.user_id::text);
    IF OLD.user_id IS DISTINCT FROM NEW.user_id THEN
      PERFORM pg_notify('theta_notifications', OLD.user_id::text);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS notifications_notify_insert_trg ON notifications;--> statement-breakpoint
CREATE TRIGGER notifications_notify_insert_trg
  AFTER INSERT ON notifications
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION notifications_notify_rows_stmt();--> statement-breakpoint

DROP TRIGGER IF EXISTS notifications_notify_delete_trg ON notifications;--> statement-breakpoint
CREATE TRIGGER notifications_notify_delete_trg
  AFTER DELETE ON notifications
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION notifications_notify_rows_stmt();--> statement-breakpoint

DROP TRIGGER IF EXISTS notifications_notify_update_trg ON notifications;--> statement-breakpoint
CREATE TRIGGER notifications_notify_update_trg
  AFTER UPDATE OF read, in_bell, data, user_id, notification_type, actor_id, group_id, root_post_id, post_id
  ON notifications
  FOR EACH ROW
  WHEN (
    OLD.read IS DISTINCT FROM NEW.read
    OR OLD.in_bell IS DISTINCT FROM NEW.in_bell
    OR OLD.data IS DISTINCT FROM NEW.data
    OR OLD.user_id IS DISTINCT FROM NEW.user_id
    OR OLD.notification_type IS DISTINCT FROM NEW.notification_type
    OR OLD.actor_id IS DISTINCT FROM NEW.actor_id
    OR OLD.group_id IS DISTINCT FROM NEW.group_id
    OR OLD.root_post_id IS DISTINCT FROM NEW.root_post_id
    OR OLD.post_id IS DISTINCT FROM NEW.post_id
  )
  EXECUTE FUNCTION notifications_notify_row();
