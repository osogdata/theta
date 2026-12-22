-- ===========================================================================
-- PEOPLE SEARCH WORD BY WORD, WITH DANISH FOLDING — OSO-2363 (Kontakter R15)
-- ===========================================================================
--
-- Every people search (the pickers' `GET /users`, @-tagging in a group, a
-- group's member list, the people in `GET /search`) now matches each typed
-- word against the START of any word of the name, in any order, with ø/o/oe,
-- æ/ae and å/aa as one letter: "chem niels" finds Niels Ørbæk Chemnitz.
--
-- `people_fold()` is that plain form, built on `search_fold()` (0226: lower
-- case, accents gone, å kept), with a space before every word:
-- "Niels Ørbæk-Chemnitz" is ' niels orbaek chemnitz'. A typed word folded
-- the same way matches when the folded name contains it, so the leading space
-- pins it to a word's start: `name_fold LIKE '%' || people_fold(w) || '%'`.
-- LIKE's `%`, `_` and `\` all fold to a space, so a folded word is always
-- safe in a pattern.
--
-- THE WEB AND THE APP FOLD THE SAME WAY, in next-app/lib/peopleMatch.ts
-- (`foldName`), to match your contacts on the device before the server has
-- answered. The two must agree on every name: test/people-fold-cases.json is
-- run through both. Change one, change both.
--
-- `public.search_fold`, qualified: the trigger below may run under any
-- search_path.
--
-- STORED, NOT AN EXPRESSION INDEX, ON MEASUREMENT. The fold costs about 4 µs
-- a name (two Unicode normalisations and three regular expressions), and a
-- search pays it for every candidate several times over: the index's recheck,
-- then the rank's tiers. "lisa" among 100,000 people has 14,000 candidates, so
-- an index on `people_fold(name)` made a group's @-tagging 40% slower than the
-- `ILIKE` it replaced. Folded once per name change, the column is read like
-- any other.
--
-- A TRIGGER, NOT A GENERATED COLUMN: a generated column cannot be computed
-- from `name` (itself generated), and adding a STORED one rewrites `users`
-- under an exclusive lock. So the column is added empty (no rewrite), the
-- trigger keeps it from now on, and 0237 fills the rest in slices and builds
-- the index concurrently. Until then a person not yet filled in is simply not
-- found, for the length of a deploy. The trigger reads `first_name` and
-- `last_name` because a BEFORE trigger runs before `name` is generated; folded,
-- the two joined by a space are exactly `name` folded (the fold trims and
-- joins white space), and an empty name is ''.
--
-- Expand-only: a column nobody reads yet, a function, a trigger. The ADD
-- COLUMN and the trigger take `users`' exclusive lock for a moment: wait at
-- most 5 s for it, rather than queue every sign-in behind a long transaction.

SET LOCAL lock_timeout = '5s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION people_fold(s text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT rtrim(' ' || btrim(regexp_replace(regexp_replace(replace(replace(
           replace(replace(replace(replace(public.search_fold(s), 'ø', 'o'), 'oe', 'o'), 'æ', 'ae'), 'å', 'aa'),
           'ς', 'σ'),  -- JavaScript lowers a word-final Σ to ς, Postgres to σ: one letter.
           '\', ' '),
         '[''’`]', '', 'g'),
       -- The white space LISTED, as `foldName` lists it: `[:space:]` leaves out
       -- the no-break spaces (U+00A0, U+202F) JavaScript's `\s` takes.
       U&'[-\2010\2013\2014.,()/_&+%" \0009\000A\000B\000C\000D\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',
       ' ', 'g')))
$$;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "name_fold" text;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_users_name_fold() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.name_fold := people_fold(concat_ws(' ', NEW.first_name, NEW.last_name));
  RETURN NEW;
END $$;--> statement-breakpoint
-- `name_fold` too: nothing but this trigger may set it.
CREATE OR REPLACE TRIGGER users_name_fold BEFORE INSERT OR UPDATE OF first_name, last_name, name_fold ON users
  FOR EACH ROW EXECUTE FUNCTION app_users_name_fold();
