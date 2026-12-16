import type { DataContext } from "../../data/context.ts";
import { groupsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { eventPostViewer } from "../events/viewer.ts";
import { thetaNewsPostViewer } from "../theta-news/viewer.ts";
import { viewerForGroup } from "./assemble.ts";
import type { PostViewer } from "./capabilities.ts";

/**
 * The reader's standing on one post, by its container: a group post asks its
 * group (a 404 when the group is hidden from them), an event post asks its
 * event (`eventPostViewer`) — the group it is filed under decides nothing.
 * A "Nyheder fra Theta" post (OSO-2326) asks nobody's group either: its
 * system group has no members (`thetaNewsPostViewer`). A subject that does
 * not say it is one is asked about its group, which 404s: fails closed.
 */
export async function viewerForPost(
  ctx: DataContext,
  subject: {
    containerType: "group" | "event";
    containerId: number;
    groupId: number;
    inThetaNews?: boolean;
    thetaNewsCommentsClosed?: boolean;
  },
  viewerId: number | null,
): Promise<PostViewer> {
  if (subject.containerType === "event") return eventPostViewer(ctx, subject.containerId);
  if (subject.inThetaNews) {
    return thetaNewsPostViewer(ctx, { commentsClosed: subject.thetaNewsCommentsClosed ?? false });
  }
  const access = await groupsRepo.loadGroupAccess(ctx, subject.groupId);
  if (!access) throw new Problem("notFound");
  return viewerForGroup(access, viewerId);
}
