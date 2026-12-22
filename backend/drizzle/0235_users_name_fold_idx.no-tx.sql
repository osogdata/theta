-- ===========================================================================
-- THE FOLDED NAMES, FILLED IN AND INDEXED — OSO-2363, after 0234
-- ===========================================================================
--
-- 0234 added `users.name_fold`, kept by a trigger from then on. This fills in
-- everybody else, an eighth of the table at a time, each slice its own
-- statement: one UPDATE of every row would hold every user's row lock for
-- the whole run, and every sign-in (`touchLastSeen`) would wait on it. Each
-- slice reads the table once and writes its eighth. Setting `name_fold` fires
-- the trigger, which writes the same fold; the search corpus's trigger
-- (`search_users`) is not fired, as no column it watches changes. Safe to run
-- twice: a row already right is skipped.
--
-- Then a trigram GIN on the column, as 0143's on `users.name`: each typed
-- word is a `LIKE '% chem%'`, served from it, and the space before the word
-- adds the word-start trigrams ("  c", " ch"), so a word's start is more
-- selective than the substring the searches used to ask for. 0143's index
-- stays: `searchVerifiedOrganisationIds` and the feedback search still read
-- `users.name ILIKE`.
--
-- CONCURRENTLY, in a `.no-tx` migration (src/db/migrator.ts runs it one
-- chunk at a time outside a transaction), so sign-ups and name changes carry
-- on while it builds; the DROP first, because a failed concurrent build leaves
-- an INVALID index behind, which IF NOT EXISTS would keep.

UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 0 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 1 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 2 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 3 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 4 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 5 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 6 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
UPDATE users SET name_fold = people_fold(name) WHERE id % 8 = 7 AND name_fold IS DISTINCT FROM coalesce(people_fold(name), '');
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "users_name_fold_trgm_idx";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY "users_name_fold_trgm_idx" ON "users" USING gin ("name_fold" gin_trgm_ops);
