import type { FastifyRequest } from "fastify";
import { withData } from "../../data/context.ts";
import { peopleReadsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import userMessages from "../../messages/users.ts";

/**
 * HOW MANY PEOPLE ONE ACCOUNT MAY BE SHOWN IN A DAY
 *
 * Every route that lists people charges one of two allowances, counted in the
 * database so they hold across pods (`src/data/people-reads.ts`):
 *
 *  - MEMBER LISTS, `PEOPLE_ROWS_PER_DAY`: `GET /groups/{ref}/members` and
 *    `GET /users?inGroup=`, which answer the same question. Who is in which
 *    group can say a person's politics, health or faith.
 *  - SEARCHES, `PEOPLE_SEARCH_ROWS_PER_DAY`: `GET /search?types=users` and
 *    `GET /users?messageableBy=me`. Rows, not different people: telling
 *    those apart would mean storing who was shown to whom.
 *
 * A page cap alone stops nobody: three letters at a time still reaches every
 * name. The day's allowance is what does.
 */

/** Outside the group: this many rows and no next page. */
export const NON_MEMBER_PAGE = 20;
export const PEOPLE_ROWS_PER_DAY = 2000;
export const PEOPLE_SEARCH_ROWS_PER_DAY = 1000;

/** Charges a page of a group's members; `429` past the day's allowance. */
export async function chargeMemberRows(request: FastifyRequest, groupId: number, rows: number): Promise<void> {
  if (rows === 0) return;
  // On the primary, in a transaction of its own: see `chargePeopleRows`.
  const today = await withData(request.viewer, (ctx) => peopleReadsRepo.chargePeopleRows(ctx, rows));
  if (today <= PEOPLE_ROWS_PER_DAY) return;
  request.log.warn({ userId: request.viewer.id, groupId, today }, "member list allowance exceeded");
  throw new Problem("rateLimited", {
    message: t(groupMessages).memberListsPerDay(PEOPLE_ROWS_PER_DAY),
  });
}

/**
 * Charges the people on a search page. `false` once the day's allowance is
 * spent: the caller must then not serve them. Platform staff are not counted.
 */
export async function chargeSearchRows(request: FastifyRequest, rows: number): Promise<boolean> {
  if (rows === 0 || request.viewer.isStaff) return true;
  const today = await withData(request.viewer, (ctx) => peopleReadsRepo.chargePeopleSearchRows(ctx, rows));
  if (today <= PEOPLE_SEARCH_ROWS_PER_DAY) return true;
  request.log.warn({ userId: request.viewer.id, today }, "people search allowance exceeded");
  return false;
}

export function peopleSearchSpent(): Problem {
  return new Problem("rateLimited", {
    message: t(userMessages).peopleSearchesPerDay(PEOPLE_SEARCH_ROWS_PER_DAY),
  });
}
