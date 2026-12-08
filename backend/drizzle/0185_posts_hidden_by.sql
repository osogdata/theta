-- WHO HID A POST, AND A LIST OF WHAT IS HIDDEN.
--
-- A moderator can hide a post two ways: as the verdict on a report in the
-- queue, or straight from the post's menu. Only the first left a row a
-- moderator could find again (`moderation_flags.status = 'post_hidden'`); a
-- direct hide wrote `hidden_at` and `hidden_reason` and nothing else, so the
-- group's "Skjult" tab never showed it and nobody but the request log knew
-- who had done it.
--
-- `hidden_by_id` records the moderator on every hide from here on. A hold by
-- approval mode is nobody's decision and stays NULL, as does a hide by Theta's
-- staff (`staff_hidden_at`, 0182), which the group's moderators cannot read.
--
-- A queue verdict recorded the bare word 'moderation' as the reason, which
-- nobody was meant to read; the tab shows the reason, so a verdict now writes
-- what the menu's hide writes: the cited rule, or a plain sentence.
--
-- A post approval mode held and a verdict then hid kept the hold's reason
-- ('Afventer godkendelse'), so it read as still waiting; a verdict on a held
-- post now records the moderator's hide over the hold.
--
-- The backfill credits a verdict only where it is what the post's current hide
-- is, since a flag keeps its status through a later unhide:
--   * reason 'moderation': only a verdict wrote that word, and an unhide
--     clears it, so the current hide is a verdict's. Its moderator is the
--     latest hiding verdict given no earlier than the hide.
--   * reason 'Afventer godkendelse': a held post a verdict then rejected
--     (the old code left the hold's reason). Only when that verdict came after
--     the current hold and no report on the post is still pending; otherwise
--     the post is still waiting for approval and is left as it is.
-- Every other hide (the menu's, before this migration) has no record of its
-- moderator and stays NULL.

-- The index serves `GET /groups/{ref}/hidden-posts`: a group's hidden rows,
-- newest hide first. Partial, so it holds only the few hidden ones.

ALTER TABLE "posts" ADD COLUMN "hidden_by_id" bigint;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_hidden_by_id_users_id_fk" FOREIGN KEY ("hidden_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

-- The index goes BEFORE the backfill: the UPDATE below queues
-- `group_feed_version`'s deferred trigger events on `posts`, and Postgres
-- refuses CREATE INDEX on a table with pending trigger events in the same
-- transaction (55006). It failed the prod deploy that way (main-179), where
-- the backfill matches rows; an empty database never queues an event.
CREATE INDEX "posts_group_hidden_idx" ON "posts" USING btree ("group_id","hidden_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" IS NOT NULL AND "posts"."deleted_at" IS NULL;--> statement-breakpoint

UPDATE posts p
   SET hidden_by_id = f.reviewed_by_id,
       hidden_reason = coalesce('Regel ' || r.position || ': ' || r.title, 'Skjult efter en anmeldelse')
  FROM (
    SELECT DISTINCT ON (post_id) post_id, reviewed_by_id, rule_id, reviewed_at
      FROM moderation_flags
     WHERE status = 'post_hidden' AND reviewed_at IS NOT NULL
     ORDER BY post_id, reviewed_at DESC, id DESC
  ) f
  LEFT JOIN group_rules r ON r.id = f.rule_id
 WHERE p.id = f.post_id
   AND p.hidden_at IS NOT NULL
   AND p.staff_hidden_at IS NULL
   AND f.reviewed_at >= p.hidden_at - interval '1 minute'
   AND (
         p.hidden_reason = 'moderation'
      OR (p.hidden_reason = 'Afventer godkendelse'
          AND NOT EXISTS (SELECT 1 FROM moderation_flags pf
                           WHERE pf.post_id = p.id AND pf.status = 'pending'))
   );--> statement-breakpoint
