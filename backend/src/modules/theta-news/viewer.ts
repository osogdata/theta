import type { DataContext } from "../../data/context.ts";
import { thetaNewsRepo } from "../../data/index.ts";
import type { PostViewer } from "../content/capabilities.ts";

/**
 * WHO THE READER IS TO A "NYHEDER FRA THETA" POST (OSO-2326), taken from the
 * account and not from the group, whose members are nobody:
 *
 *   isActiveMember   signed in (D6). Verification is the write gate's
 *                    (`defineRoute`, OSO-1577), exactly as for a member of
 *                    any group; a suspended account has no session at all.
 *   canModerate      site staff (D5), who settle reports on it.
 *   groupless        set, so its reports go to Theta (`reportIllegal`) and
 *                    never to a group queue nobody reads (`flag`).
 *   thetaNews        whether they may manage it (a site admin, D4), and
 *                    whether the thread's comments are closed.
 */
export async function thetaNewsPostViewer(
  ctx: DataContext,
  subject: { commentsClosed: boolean },
): Promise<PostViewer> {
  const viewerId = ctx.viewer.id;
  const siteAdmin = viewerId != null && (await thetaNewsRepo.viewerIsSiteAdmin(ctx));
  return {
    id: viewerId,
    isActiveMember: viewerId != null,
    suspendedUntil: null,
    canModerate: viewerId != null && ctx.viewer.isStaff,
    canAdminister: false,
    isGroupModerator: false,
    canUploadDocument: false,
    groupless: true,
    thetaNews: { siteAdmin, commentsClosed: subject.commentsClosed },
  };
}
