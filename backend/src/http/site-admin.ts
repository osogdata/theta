import { t } from "../lib/i18n.ts";
import adminMessages from "../messages/admin.ts";
import { canAdministerSite } from "../modules/discovery/capabilities.ts";
import { Problem } from "./problems.ts";

/**
 * The first act of every `/admin/*` handler but the report queues', which are
 * the `staff` guard's as it stands (drizzle/0218): a site moderator's one job. Ruling O-20: the `staff` guard is
 * `admin || moderator`, the rule is `users.admin` (`canAdministerSite`), so a
 * site moderator gets a 403 here rather than a 500 out of a stat function.
 */
export function requireSiteAdmin(request: {
  optionalUser(): { admin: boolean; moderator: boolean } | null;
}): void {
  const user = request.optionalUser();
  // Unreachable behind the `staff` guard, which 401s an anonymous caller
  // first. Kept because a handler that assumes a guard ran is a handler that
  // breaks silently when the declaration changes.
  if (!user) throw new Problem("unauthenticated");
  if (!canAdministerSite(user)) {
    throw new Problem("forbidden", { message: t(adminMessages).siteAdminsOnly });
  }
}
