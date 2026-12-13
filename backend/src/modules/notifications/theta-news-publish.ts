import { thetaNewsRepo } from "../../data/index.ts";
import { withSystemData } from "../../data/notifications.ts";
import { thetaNewsPath } from "../theta-news/names.ts";
import { THETA_NEWS_PUSHES_PER_MINUTE } from "./policy.ts";
import { NOTIFICATION_TYPES } from "./types.ts";

/**
 * THE "NYHEDER FRA THETA" PUBLISHER (OSO-2326, D10/D11/D13): every minute,
 * each post whose time has come and that nobody has pushed yet is pushed, once,
 * to everybody who has not turned "Notifikationer om nyheder" off (v2).
 *
 * ONCE, WHOEVER RUNS IT. `claimDuePostForJob` takes one row `FOR UPDATE SKIP
 * LOCKED` and stamps `pushed_at` in the transaction the notifications are
 * written in: a second replica on the same tick takes the next post or none,
 * and a failure rolls the stamp back with the rows, so the next tick tries
 * again. The pushes themselves go after the commit (`notifyBatch`).
 *
 * A post deleted or held before its time is stamped and tells nobody. A post
 * still waiting on its video waits for a later tick.
 *
 * PACED: the pushes go out `THETA_NEWS_PUSHES_PER_MINUTE` a minute (pg-boss
 * `startAfter`), so other pushes are never stuck behind them and the app opens
 * they cause arrive spread out. The bell rows are written at once.
 *
 * Its own preference (`thetaNews`), not `activity` (D10); never mailed
 * (`pushOnly`, D11); from Theta, no actor and no group.
 */
export async function runThetaNewsPublishJob(): Promise<{ posts: number; notified: number }> {
  // Loaded when it runs, as `runEventReminderJob` loads it: `jobs.ts` is
  // imported by the worker before the notification service is.
  const { notifyBatch } = await import("./service.ts");
  let posts = 0;
  let notified = 0;
  // A bound, so one tick cannot run forever; a backlog drains a tick later.
  for (let i = 0; i < 20; i += 1) {
    const sent = await withSystemData(async (ctx) => {
      const due = await thetaNewsRepo.claimDuePostForJob(ctx);
      if (!due) return null;
      if (due.silent) return 0;
      const recipients = await thetaNewsRepo.pushRecipientsForJob(ctx);
      return notifyBatch(
        ctx,
        recipients.map((userId) => ({
          userId,
          actorId: null,
          notificationType: NOTIFICATION_TYPES.thetaNews,
          // The post the row is about, where every post notification keeps it:
          // opening the post reads it (`POST /notifications/read {postId}`,
          // `markThreadNotificationsRead`), and the wire's `postId` names it.
          rootPostId: due.postId,
          postId: due.postId,
          data: {
            text: due.headline,
            href: thetaNewsPath(due.postId),
            theta_news_post_id: due.postId,
          },
          pushOnly: true,
        })),
        new Date(),
        // A slice a minute, so the app opens it causes do not all arrive at once.
        { pushesPerMinute: THETA_NEWS_PUSHES_PER_MINUTE },
      );
    });
    if (sent == null) break;
    posts += 1;
    notified += sent;
  }
  return { posts, notified };
}
