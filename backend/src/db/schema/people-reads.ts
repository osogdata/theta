import { sql } from "drizzle-orm";
import { check, date, integer, primaryKey, pgTable } from "drizzle-orm/pg-core";
import { fk } from "./_shared.ts";
import { users } from "./users.ts";

/**
 * HOW MANY PEOPLE AN ACCOUNT HAS READ OFF MEMBER LISTS TODAY (drizzle/0204).
 *
 * One row per account per Copenhagen day: the member-list rows served to it
 * from groups it does not moderate. A member list is a list of people with
 * real, often MitID-confirmed names, and which groups a person is in can say
 * their politics, health or faith; on 2026-12-11 one account read 90,504
 * memberships of 15 groups through the public API. The count is what
 * `GET /groups/{ref}/members` holds to `PEOPLE_ROWS_PER_DAY`, and
 * `GET /users?inGroup=` with it (`src/modules/users/people-allowance.ts`).
 *
 * In the database, not in the process: prod runs 12-24 backend pods behind
 * round robin, and a per-process counter would grant the allowance once per
 * pod. Only today's row is kept: `chargePeopleRows` deletes the account's
 * older ones as it writes.
 */
export const peopleListReads = pgTable(
  "people_list_reads",
  {
    userId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date().notNull(),
    rows: integer().notNull().default(0),
    /** People found by searching (drizzle/0226), an allowance of its own. */
    searchRows: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ name: "people_list_reads_pkey", columns: [t.userId, t.day] }),
    check("people_list_reads_rows_check", sql`${t.rows} >= 0`),
    check("people_list_reads_search_rows_check", sql`${t.searchRows} >= 0`),
  ],
);
