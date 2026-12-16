import type { DataContext } from "../../data/context.ts";
import { userFeaturesRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";

/**
 * The person has the `calls` experiment: granted by staff AND switched on by
 * themselves (spec §3.1 rule 1, §11). Every call route asks this first; the
 * rest of §3.1 is the conversation's `canCall`.
 */
export async function requireCallsEnabled(ctx: DataContext, userId: number): Promise<void> {
  if (!(await userFeaturesRepo.isFeatureOn(ctx, userId, "calls"))) throw new Problem("forbidden");
}
