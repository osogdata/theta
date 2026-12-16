import { sql, type SQL } from "drizzle-orm";

/**
 * IS IT ON for this person: granted (`enabled`) AND switched on by them
 * (`opted_in`), the pair `Me.enabledExperiments` lists. A SQL fragment so a
 * bigger query can ask it as a column (`conversationViewsV1` does, for
 * `calls`) without restating the rule. Under the caller's RLS it answers only
 * for the viewer themselves (or anyone, for staff).
 */
export function featureOnSql(userId: SQL | number, feature: string): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM user_features ufo
     WHERE ufo.user_id = ${userId} AND ufo.feature = ${feature} AND ufo.enabled AND ufo.opted_in
  )`;
}
