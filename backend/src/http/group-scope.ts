import type { FastifyRequest } from "fastify";
import { groupsRepo } from "../data/index.ts";
import type { GroupAccessRow } from "../data/groups.ts";
import { contentReadAllows } from "../modules/groups/access.ts";
import { parseGroupRef } from "../modules/groups/ref.ts";
import { Problem } from "./problems.ts";

/**
 * The URL prefix is the scope — spec §1.9 mechanism 1.
 *
 * Everything scoped to a group lives under `/groups/{ref}/…`, so "did we check
 * the group?" is ONE precondition on ONE prefix rather than a question asked
 * separately by every handler. This is the runtime half of that: the guard
 * `defineRoute` installs for a `group` visibility declaration.
 *
 * THE TWO RULES, and the difference between them is the whole of the spec's
 * privacy model:
 *
 *   exists   the PAGE rule: any live group. Governs `GET /groups/{ref}`
 *            itself — a private or Skjult group's SHELL is 200 for a
 *            stranger, because that is how they apply to join it (OSO-932).
 *            A legacy SLUG resolves only under the LISTED rule — see
 *            `loadGroupAccessByRef` — and a legacy NUMBER is translated only
 *            under it (src/http/legacy-ids.ts).
 *   content  public, or an effective member. Governs everything beneath —
 *            posts, media, members, documents. The reads that list PEOPLE
 *            declare `people`, which is this rule plus a session; the
 *            session half is checked in `define-route.ts`, before this runs
 *            (OSO-695).
 *
 * So a private group answers **200 on its shell and 404 on its posts**. That
 * is §4.2's headline test and it is
 * the PR #107 regression test: there, group privacy was enforced in one
 * controller while the proxied core endpoints served the same content without
 * ever consulting it, and an anonymous request read private and secret group
 * posts on production.
 *
 * A DENIED READ IS A 404 AND IT IS BYTE-IDENTICAL TO A MISSING ONE (D7). Not a
 * 403, not a 404 with a different message, not a 404 that arrives faster.
 * `Problem("notFound")` carries the catalogue's own sentence — "Blev ikke
 * fundet." — which is deliberately incapable of hinting that something exists.
 *
 * A DENIED WRITE IS A 403 (§1.5), which is why the creating POST declares
 * `groupExists` and not `groupVisible`: a non-member of a PRIVATE group can
 * already see its shell, so answering their post attempt with a 404 would
 * invent a secret out of a group they are looking at. They get
 * `403 membershipRequired` from the handler.
 *
 * The guard resolves in its own transaction because a Fastify `preHandler`
 * cannot share the handler's `request.data()` transaction — the handler opens
 * it after the guard has returned — so this costs one extra round trip per
 * group-scoped request.
 *
 * That is paid deliberately, and it is not a hole. The resolution is not the
 * only thing standing between a viewer and a row: every read underneath still
 * carries `groupVisible`/`postVisible` in its own WHERE clause AND runs under
 * the RLS policies, so a group whose privacy changed in the microseconds
 * between the guard and the handler yields no rows the new privacy forbids.
 * The guard decides the STATUS CODE; the predicates decide the ROWS. Making
 * them one transaction would mean `defineRoute` owning the transaction for
 * every route, which is a much larger change to make a race that cannot leak
 * anything impossible instead of merely harmless.
 *
 * The lookup is also not wasted: the handler reads `request.groupScope`
 * instead of resolving the ref a second time.
 */

export interface GroupScope {
  /** The `{ref}` exactly as it appeared in the path, for a 301 or a log line. */
  readonly ref: string;
  /** The one row every permission decision in the group domain is made from. */
  readonly access: GroupAccessRow;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the `group` visibility guard. Present iff the route declares one. */
    groupScope?: GroupScope;
  }
}

/**
 * Resolve `:ref` and apply the rule, or throw the 404.
 *
 * Registered as the route's `preHandler` by `defineRoute`; not exported for
 * handlers to call. A handler that wants the group reads `requireGroupScope`.
 */
export async function enforceGroupScope(
  request: FastifyRequest,
  rule: "exists" | "content",
): Promise<void> {
  const raw = (request.params as { ref?: unknown } | undefined)?.ref;
  if (typeof raw !== "string") {
    // Unreachable through a route registered by `defineRoute`: the boot guard
    // refuses a `group` route whose URL has no `:ref`. Loud rather than
    // silently unguarded, because "the guard could not find its subject" must
    // never degrade into "the guard passed".
    throw new Error("group-scoped route has no :ref parameter");
  }

  const ref = parseGroupRef(raw);
  // A malformed ref is a 404, not a 400. `/groups/<300 characters>` is a
  // guess at an address; answering it differently from a good-looking ref
  // that does not exist would be a probe that tells the difference.
  if (!ref) throw new Problem("notFound");

  const access = await request.data((ctx) =>
    groupsRepo.loadGroupAccessByRef(ctx, ref),
  );

  // `loadGroupAccessByRef` already applies the page rule (and the LISTED rule
  // to a legacy slug), so `null` here covers "no such group", "deleted" and
  // "a Skjult group's legacy slug and you are not in it" with one answer —
  // which is exactly what D7 requires of them.
  if (!access) throw new Problem("notFound");

  /**
   * THE CONTENT RULE HAS NO AMBIENT STAFF ARM, and this is one of the places
   * that matters. The one staff arm is the explicit peek (drizzle/0222,
   * `contentReadAllows`), which the database admits through its own SELECT
   * policies, so the 200 and the rows still agree.
   *
   * Otherwise the DATABASE does not grant platform staff a private group's
   * content (ruling 3, no ambient superuser), so a guard that did would answer
   * 200 here and then hand a site admin an empty list — a status code that
   * disagrees with its own rows, and an oracle for "is there a private group
   * at this slug". See the note on `contentRuleAllows`.
   */
  if (rule === "content" && !contentReadAllows(access)) {
    throw new Problem("notFound");
  }

  request.groupScope = { ref: raw, access };
}

/** The group this request is scoped to. Throws if the route declared no rule. */
export function requireGroupScope(request: FastifyRequest): GroupScope {
  const scope = request.groupScope;
  if (!scope) {
    throw new Error(
      "requireGroupScope() on a route that does not declare a `group` visibility",
    );
  }
  return scope;
}
