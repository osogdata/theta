import type { DataContext } from "../../data/context.ts";
import { dmsRepo, usersRepo } from "../../data/index.ts";
import { severContactRequestNotificationsOnBlock } from "../notifications/producers.ts";

/**
 * A BLOCK, WHEREVER IT IS ASKED FOR: `PUT /me/blocks/{userId}` and a report
 * with `block: true` (`POST /conversations/{id}/reports`). Two paths to one
 * outcome must not leave different state, so both call this and nothing else
 * calls `usersRepo.putBlock` (test/chokepoint.test.ts): the block row with
 * the contact and the requests it ends (D7), their bell rows read as after a
 * withdraw and a decline, and every live 1:1 with the person declined, not
 * just the newest. `ctx` is the blocker's; the caller syncs their badge after
 * the commit.
 */
export async function blockUser(
  ctx: DataContext,
  blockerId: number,
  blockedId: number,
): Promise<{ created: boolean; blockId: number; createdAt: Date }> {
  const block = await usersRepo.putBlock(ctx, blockerId, blockedId);
  await severContactRequestNotificationsOnBlock(ctx, { blockerId, blockedId });
  for (const conversationId of await usersRepo.listDirectConversationIdsWith(ctx, blockedId)) {
    await dmsRepo.setParticipantState(ctx, conversationId, blockerId, "declined");
  }
  return block;
}
