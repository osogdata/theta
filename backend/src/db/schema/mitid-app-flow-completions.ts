import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { createdAtOnly, fk, ts } from "./_shared.ts";
import { users } from "./users.ts";

export const mitidAppFlowCompletions = pgTable(
  "mitid_app_flow_completions",
  {
    userId: fk().notNull(),
    stateHash: text().notNull(),
    requestHash: text().notNull(),
    verifiedAt: ts(),
    nameProtected: boolean().notNull(),
    offerToken: text(),
    sameLegalName: boolean().notNull(),
    ...createdAtOnly,
  },
  (t) => [
    primaryKey({ name: "mitid_app_flow_completions_pkey", columns: [t.userId, t.stateHash] }),
    foreignKey({ name: "mitid_app_flow_completions_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }).onDelete("cascade"),
    check("mitid_completion_result", sql`${t.verifiedAt} IS NOT NULL OR ${t.offerToken} IS NOT NULL`),
    index("mitid_app_flow_completions_created_at_idx").on(t.createdAt),
  ],
);
