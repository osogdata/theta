import type { FastifyRequest } from "fastify";
import { withData } from "../../data/context.ts";
import { peopleReadsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";

/**
 * THETA IS NOT A DIRECTORY: TWO RULES
 *
 *  1. One search shows at most `PEOPLE_PAGE` people. Past that, the answer is
 *     more of the name.
 *  2. One account is shown at most `PEOPLE_PER_DAY` people a day: member lists,
 *     searches and other people's profiles together. Every row counts, a repeat too: telling people
 *     apart would mean storing who was shown to whom.
 *
 * Rule 1 alone stops nobody (three letters at a time reaches every name); the
 * count is what does. It is in the database, so it holds across pods. A group's
 * moderators in their group, and platform staff, are not counted. Nor is the
 * list a picker opens on (`GET /users` with no `q` and no group): the viewer's
 * contacts, and others only up to one page.
 *
 * Not yet counted: `/events/{id}/rsvps`, `/events/{id}/mention-candidates` and
 * `/posts/{id}/reactions`.
 */
export const PEOPLE_PAGE = 20;
export const PEOPLE_PER_DAY = 5000;

/** Counts `rows` people as shown. `false` past the day's allowance: do not serve them. */
export async function mayShowPeople(request: FastifyRequest, rows: number): Promise<boolean> {
  if (rows === 0 || request.viewer.isStaff) return true;
  // On the primary, in a transaction of its own: see `chargePeopleRows`.
  const today = await withData(request.viewer, (ctx) => peopleReadsRepo.chargePeopleRows(ctx, rows));
  if (today <= PEOPLE_PER_DAY) return true;
  request.log.warn({ userId: request.viewer.id, today }, "people allowance exceeded");
  return false;
}

/** The same, refusing with a `429` that says why. */
export async function chargePeople(request: FastifyRequest, rows: number): Promise<void> {
  if (!(await mayShowPeople(request, rows))) throw peopleSpent();
}

export function peopleSpent(): Problem {
  return new Problem("rateLimited", { message: t(groupMessages).peoplePerDay(PEOPLE_PER_DAY) });
}
