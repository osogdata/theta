-- ===========================================================================
-- ONE MORE NAME CHANGE FOR EVERY ACCOUNT; NO CONFIRMED NAME FROM MITID'S
-- NAME PROTECTION STAND-IN (2026-12-21)
-- ===========================================================================
--
-- 1. Many spent 0201's one free change on a typo, or after turning on a
--    confirmed name that MitID could not give them (2), and could only write
--    to support. Every account that exists now gets one more change. New
--    accounts still start with one (the column's default is unchanged).
--
-- 2. For a person with name and address protection, MitID sends a stand-in
--    ("NAVNE- OG ADRESSEBESKYTTELSE" or similar) in place of the name, and
--    turning on Bekræftet navn made picked words of it their shown name. The
--    routes refuse it now (`isNameProtectionPlaceholder`). A confirmed name
--    that already stands on one is turned off here: the shown name stays,
--    as free text, which the change from (1) lets them replace. The 0199
--    trigger clears `users.name_verified` with each deleted row.
--
-- Data only: the schema is unchanged.

UPDATE "users" SET "name_changes_left" = "name_changes_left" + 1;--> statement-breakpoint
DELETE FROM "verified_names" WHERE "legal_name" ILIKE '%ADRESSEBESKYTTELSE%';
