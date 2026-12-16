import type { FastifyRequest } from "fastify";
import type { DataContext } from "../../data/context.ts";
import { organisationVouchesRepo } from "../../data/index.ts";
import type { ScopeSubject } from "../../data/organisation-vouches.ts";
import { Problem } from "../../http/problems.ts";

/**
 * THE HANDLERS' HALF OF THE SCOPE GATE (drizzle/0216, OSO-2344), for a write
 * whose group is not in its URL: a token's invitation, a body's groups. A
 * route that calls this declares `vouched: "handler"` (src/http/define-route.ts).
 * Nobody but an account whose ONLY verification is an organisation's vouch
 * pays a query.
 */
export async function refuseOutsideVouchScope(
  request: FastifyRequest,
  ctx: DataContext,
  kind: ScopeSubject,
  ids: readonly number[],
): Promise<void> {
  if (request.authVerification !== "organisation") return;
  for (const id of ids) {
    if (!(await organisationVouchesRepo.viewerMayWrite(ctx, kind, id))) throw new Problem("organisationScopeOnly");
  }
}

/** The same refusal for a write that needs a full verification wherever it is (an event in no group). */
export function refuseVouchedOnly(request: FastifyRequest): void {
  if (request.authVerification === "organisation") throw new Problem("organisationScopeOnly");
}
