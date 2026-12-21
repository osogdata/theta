import type { FastifyBaseLogger } from "fastify";
import { identityVerificationRepo, mitidCompletionsRepo, notificationsRepo } from "../../data/index.ts";
import { completeHeld } from "../../routes/v1/verification-completion.ts";

/**
 * FINISH WHAT A VERIFICATION LEFT HALF DONE (OSO-1577).
 *
 * Being verified runs the person's kept joins and launch-page groups at once,
 * but AFTER the verification has committed and in transactions of its own
 * (`completeHeld` says why). So a process that dies in between leaves somebody
 * verified with rows still kept, and nothing the person does would run them.
 * This sweep is what does: every ten minutes it finds the people who are no
 * longer held back and still have something kept, and runs it, through the
 * same function. Normally it finds nobody. With the date cleared or moved
 * forward (the rollback) that is everybody with something kept.
 *
 * In this directory because the FIND reads on the system connection; each
 * person's joins then run as that person, as they always do.
 *
 * It imports from `src/routes`, which no other job does: the join paths it
 * replays are the route handlers' own functions, and a second copy of them
 * here is what "run through the ordinary path" exists to rule out.
 */
const log = {
  error: (obj: unknown, msg?: string) => console.error("[theta-jobs] held sweep:", msg ?? "", obj),
  warn: (obj: unknown, msg?: string) => console.warn("[theta-jobs] held sweep:", msg ?? "", obj),
} as unknown as FastifyBaseLogger;

export async function runCompleteHeldJob(): Promise<{ people: number; joins: number; groups: number }> {
  const userIds = await notificationsRepo.withSystemData((ctx) =>
    identityVerificationRepo.listReleasedWithHeldRowsForJob(ctx),
  );
  let joins = 0;
  let groups = 0;
  for (const userId of userIds) {
    const done = await completeHeld(userId, log, { exhausted: false });
    joins += done.joins.length + done.conversationJoins.length;
    groups += done.createdGroups.length;
  }
  await notificationsRepo.withSystemData(mitidCompletionsRepo.purgeExpiredForJob);
  return { people: userIds.length, joins, groups };
}
