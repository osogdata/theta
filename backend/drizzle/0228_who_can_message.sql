-- ===========================================================================
-- "HVEM KAN SKRIVE TIL DIG" GETS THREE LEVELS (Kontakter R13, OSO-2339)
-- ===========================================================================
--
-- 0130's boolean `dm_shared_groups_only` was two levels. Now there are three,
-- most open first, in `who_can_message`:
--
--   everyone             Alle, as before (the default).
--   contacts_and_groups  Kontakter og folk, jeg deler en gruppe med: 0130's
--                        `true`, and a contact may now start a conversation
--                        without a shared group.
--   contacts             Kun kontakter: a shared group is no longer enough.
--
-- `messagingVerdict` (src/modules/users/capabilities.ts) decides with it; it
-- only ever decides who may START a conversation.
--
-- EXPAND ONLY. The previous build reads and writes the boolean for the length
-- of a rolling deploy (and installed apps PATCH `dmSharedGroupsOnly`, which
-- this build maps onto the level), so the boolean stays, and a trigger keeps
-- the two in step whichever is written: a new level sets the boolean to
-- "anything but Alle"; a boolean written alone (the previous build) moves the
-- level to `contacts_and_groups` or back to `everyone`. A boolean that does
-- not change leaves the level alone, so the previous build re-saving `true`
-- never turns Kun kontakter into the middle level. A later migration drops
-- the trigger, its function and the boolean.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS who_can_message text NOT NULL DEFAULT 'everyone';--> statement-breakpoint
ALTER TABLE user_profiles DROP CONSTRAINT IF EXISTS user_profiles_who_can_message_known;--> statement-breakpoint
ALTER TABLE user_profiles ADD CONSTRAINT user_profiles_who_can_message_known
  CHECK (who_can_message IN ('everyone', 'contacts_and_groups', 'contacts'));--> statement-breakpoint

-- Everyone on "Kun folk jeg deler en gruppe med" moves to the middle level.
UPDATE user_profiles SET who_can_message = 'contacts_and_groups'
 WHERE dm_shared_groups_only AND who_can_message = 'everyone';--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_sync_who_can_message()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.who_can_message <> 'everyone' THEN
      NEW.dm_shared_groups_only := true;
    ELSIF NEW.dm_shared_groups_only THEN
      NEW.who_can_message := 'contacts_and_groups';
    END IF;
  ELSIF NEW.who_can_message IS DISTINCT FROM OLD.who_can_message THEN
    NEW.dm_shared_groups_only := NEW.who_can_message <> 'everyone';
  ELSIF NEW.dm_shared_groups_only IS DISTINCT FROM OLD.dm_shared_groups_only THEN
    NEW.who_can_message := CASE WHEN NEW.dm_shared_groups_only THEN 'contacts_and_groups' ELSE 'everyone' END;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sync_who_can_message() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS user_profiles_sync_who_can_message ON user_profiles;--> statement-breakpoint
CREATE TRIGGER user_profiles_sync_who_can_message
  BEFORE INSERT OR UPDATE OF who_can_message, dm_shared_groups_only ON user_profiles
  FOR EACH ROW EXECUTE FUNCTION app_sync_who_can_message();
