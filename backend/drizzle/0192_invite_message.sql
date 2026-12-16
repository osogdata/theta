-- ===========================================================================
-- A PERSONAL MESSAGE ON A PERSONAL INVITATION LINK (2026-12-04)
-- ===========================================================================
--
-- "Inviter en ven": the creator may write a few lines that the person opening
-- the link sees above the recommended groups. Unlike `label`, which is the
-- creator's own note and shown to nobody else, the message IS for the holder.
--
-- Nullable: a link from before this, and one whose creator removed the
-- message, has none, and its page looks as it always did.

ALTER TABLE "personal_invite_links" ADD COLUMN "message" text;--> statement-breakpoint

-- ===========================================================================
-- THE HOLDER'S READ OF IT
-- ===========================================================================
--
-- The holder never touches the table (0087): `personal_invite_links_own`
-- shows the row to its creator only. So the message, like the link itself,
-- goes through a token-keyed SECURITY DEFINER function, and it answers through
-- `app_personal_invite_link_by_token_hash` so that EVERY rule that makes a
-- link dead applies here too. A NEW FUNCTION, NOT A WIDER 0087 ONE, for
-- 0176's reason: a changed RETURNS shape breaks the rollout window. One
-- column out, never the label.

CREATE OR REPLACE FUNCTION app_personal_invite_link_message_by_token_hash(p_token_hash text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT l.message
  FROM app_personal_invite_link_by_token_hash(p_token_hash) t
  JOIN personal_invite_links l ON l.id = t.link_id
$$;--> statement-breakpoint

COMMENT ON FUNCTION app_personal_invite_link_message_by_token_hash(text) IS
  'The personal message of a LIVE personal invitation link, for whoever holds '
  'its token. Null for a dead link and for one without a message.';--> statement-breakpoint

REVOKE ALL ON FUNCTION app_personal_invite_link_message_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_personal_invite_link_message_by_token_hash(text) TO theta_app';
  END IF;
END $$;
