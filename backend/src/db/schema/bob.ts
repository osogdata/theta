import { bigint, boolean, foreignKey, pgTable, primaryKey } from "drizzle-orm/pg-core";
import { timestamps } from "./_shared.ts";
import { groups } from "./groups.ts";

/**
 * BOB, THE GROUP'S FETA: the `bob` group experiment (next-app/experiments/bob).
 *
 * The group admins' own switch. `group_features` says staff have granted the
 * experiment to the group; this row says the group's admins have switched Bob
 * on. He shows only with both. An absent row means off, which is what every
 * granted group starts as. Read like the group's content, written by its
 * admins (drizzle/0165).
 */
export const groupBob = pgTable(
  "group_bob",
  {
    groupId: bigint({ mode: "number" }).notNull(),
    enabled: boolean().notNull().default(false),
    ...timestamps,
  },
  (t) => [
    // Named as Postgres names them in 0165, which schema-drift compares.
    primaryKey({ name: "group_bob_pkey", columns: [t.groupId] }),
    foreignKey({
      name: "group_bob_group_id_fkey",
      columns: [t.groupId],
      foreignColumns: [groups.id],
    }).onDelete("cascade"),
  ],
);
