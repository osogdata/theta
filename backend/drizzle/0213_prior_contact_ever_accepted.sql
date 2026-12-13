-- ===========================================================================
-- PRIOR CONTACT REMEMBERS A YES: `conversation_participants.ever_accepted`
-- ===========================================================================
--
-- Prior contact (`usersWithPriorContact`) is a 1:1 the other person said yes
-- to. It used to be read from the seat's state alone: accepted, or declined
-- with a message of theirs in it. An accepted 1:1 they never wrote in and
-- then declined (a block declines it) stopped counting, and the sender's next
-- silent group was refused where it had been let through: the block, told.
-- While any shared conversation counted, a group seat usually covered for it;
-- now only a 1:1 counts, so the yes itself is kept.
--
-- A TRIGGER, NOT APPLICATION CODE: seats turn accepted on several paths
-- (creation, accept, a reply, rejoin, an invite link, a group chat's join)
-- and by the previous build while a deploy rolls. It only ever SETS the flag;
-- `addParticipants` clears it when it seats somebody again, so what they said
-- in an earlier seating does not carry over.
--
-- The backfill marks every accepted seat, and every declined one whose person
-- wrote a regular message in it since they were last added: writing accepted
-- the seat, so those were once accepted. Safe during the rolling deploy: the
-- previous build neither reads nor writes the column.

ALTER TABLE "conversation_participants" ADD COLUMN "ever_accepted" boolean DEFAULT false NOT NULL;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_seat_ever_accepted() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.state = 'accepted' THEN
    NEW.ever_accepted := true;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS conversation_participants_ever_accepted_trg ON conversation_participants;--> statement-breakpoint
CREATE TRIGGER conversation_participants_ever_accepted_trg
  BEFORE INSERT OR UPDATE OF state, ever_accepted ON conversation_participants
  FOR EACH ROW EXECUTE FUNCTION app_seat_ever_accepted();--> statement-breakpoint

UPDATE conversation_participants cp
   SET ever_accepted = true
 WHERE cp.state = 'accepted'
    OR (cp.state = 'declined'
        AND EXISTS (SELECT 1 FROM messages m
                     WHERE m.conversation_id = cp.conversation_id
                       AND m.author_id = cp.user_id AND m.kind = 'regular'
                       AND m.seq > coalesce((
                             SELECT max(s.seq) FROM messages s
                              WHERE s.conversation_id = cp.conversation_id
                                AND s.author_id = cp.user_id
                                AND s.kind = 'system' AND s.action_code = 'invited_user'), 0)));
