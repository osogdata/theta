-- ===========================================================================
-- THE INBOX SAYS WHAT HAPPENED: `conversations.last_reaction_id`
-- ===========================================================================
--
-- A reaction moves the thread up (OSO-908) but the inbox line kept showing
-- the last message, so a row jumped to the top saying "Du: Eye of Sauron"
-- and nothing about why. The row now reads "Mette: ❤️ → Eye of Sauron" while
-- the reaction is the newest thing in the conversation.
--
-- A COLUMN, NOT A QUERY: `message_reactions` has no conversation, so "the
-- newest reaction here" would join every message of a 17k-message group chat
-- on each inbox load. The reaction route writes it; withdrawing the reaction
-- clears it there too (so `updated_at` moves and the inbox fingerprint sees
-- it), and `ON DELETE SET NULL` covers the cascades (a message or an account
-- removed). No backfill: rows fill in as people react. Safe during the
-- rolling deploy: the previous build neither reads nor writes the column.

ALTER TABLE "conversations" ADD COLUMN "last_reaction_id" bigint;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_last_reaction_id_message_reactions_id_fk" FOREIGN KEY ("last_reaction_id") REFERENCES "public"."message_reactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversations_last_reaction_id_idx" ON "conversations" USING btree ("last_reaction_id") WHERE "last_reaction_id" IS NOT NULL;
