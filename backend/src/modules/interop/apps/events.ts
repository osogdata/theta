import { ANONYMOUS, connectedAppsRepo, interopRepo, withData } from "../../../data/index.ts";
import type { DataContext } from "../../../data/context.ts";
import type { ConnectedAppRow } from "../../../data/interop.ts";
import { afterCommit } from "../../../db/after-commit.ts";
import { reportError } from "../../../sentry.ts";
import { excerptFromHtml, wholeEnd } from "../../content/excerpt.ts";
import { postUrl } from "./posts.ts";
import { groupPath } from "../../groups/path.ts";
import { appUrl } from "../../mail/templates.ts";
import { enqueue, QUEUES } from "../../notifications/queue.ts";
import { isInteropEnabled } from "../flag.ts";
import { outboundInit, readJsonAnswer } from "../outbound.ts";
import { subForUser } from "../oidc/account.ts";
import { decryptSecret } from "../secrets.ts";
import { makeCloudEvent, signPayload, type CloudEvent } from "../signature.ts";
import type { MembershipChange } from "../verification/membership-changed.ts";

/**
 * THETA → APP EVENTS (contracts §5) AND THE ONE SIGNED POST THEY SHARE WITH
 * THE CARD BUTTONS (§4.2).
 *
 * Every webhook Theta sends an app is a CloudEvent signed with the app's
 * `webhook_secret` (§1), POSTed to its `webhook_url` with a 5 s timeout.
 *
 *  - SYNCHRONOUS: a card button (`dk.theta.card.action`, modules/interop/apps/
 *    cards.ts) — the person is waiting, so it is sent once, inline.
 *  - ASYNCHRONOUS: `dk.theta.post.commented`, `dk.theta.group.member_joined`
 *    and `…member_left` — built inside the transaction that caused them and
 *    enqueued on `theta.app-webhook` only once it has committed
 *    (`afterCommit`), so a rolled-back comment announces nothing.
 *
 * RETRIES ARE OURS, NOT PG-BOSS'S. §1 fixes the schedule — 10 s, 1 min,
 * 5 min, 30 min, at most 5 attempts — and pg-boss's backoff only doubles. So
 * every job is sent with `retryLimit: 0`, and a failed delivery enqueues the
 * NEXT attempt itself with the delay the contract names. The event (and so
 * its `id`) is built once, when it happens, and travels with every attempt:
 * the receiver dedupes on that id, so a delivery that reached it but whose
 * answer was lost costs nothing when it is repeated. The SIGNATURE is made
 * fresh per attempt, because its timestamp must be within 300 s of the
 * receiver's clock — a 30-minute-old one would be refused.
 */

export const APP_WEBHOOK_TIMEOUT_MS = 5000;
/** The wait before attempt 2, 3, 4 and 5 (contracts §1). */
export const APP_WEBHOOK_RETRY_SECONDS = [10, 60, 300, 1800] as const;
export const APP_WEBHOOK_MAX_ATTEMPTS = APP_WEBHOOK_RETRY_SECONDS.length + 1;

export const APP_EVENT_TYPES = {
  cardAction: "dk.theta.card.action",
  postCommented: "dk.theta.post.commented",
  memberJoined: "dk.theta.group.member_joined",
  memberLeft: "dk.theta.group.member_left",
  groupPosted: "dk.theta.group.posted",
} as const;

/** An excerpt in `post.commented` is at most this many characters. */
export const COMMENT_EXCERPT_MAX = 140;

export interface WebhookTarget {
  appId: number;
  name: string;
  url: string;
  secret: string;
}

function targetOf(app: ConnectedAppRow): WebhookTarget | null {
  if (!app.webhookUrl || !app.webhookSecretEnc) return null;
  return { appId: app.id, name: app.name, url: app.webhookUrl, secret: decryptSecret(app.webhookSecretEnc) };
}

/** Where (and with what secret) an app hears from Theta; null when it has no webhook. */
export async function webhookTargetFor(appId: number): Promise<WebhookTarget | null> {
  // The registry is world-readable (drizzle/0113): no viewer is needed to read it.
  const app = await withData(ANONYMOUS, (ctx) => interopRepo.findConnectedAppById(ctx, appId));
  return app ? targetOf(app) : null;
}

export type DeliveryResult =
  | { kind: "answered"; status: number; body: unknown }
  | { kind: "failed"; reason: "timeout" | "network"; error: string };

/**
 * POST one signed CloudEvent (contracts §1). Never throws: a timeout or a
 * refused connection is a `failed` result, an answer of any status an
 * `answered` one with its parsed JSON body (or `null` when it is not JSON).
 */
export async function postSignedEvent(
  target: Pick<WebhookTarget, "url" | "secret">,
  event: CloudEvent,
  timeoutMs: number = APP_WEBHOOK_TIMEOUT_MS,
): Promise<DeliveryResult> {
  const raw = JSON.stringify(event);
  let res: Response;
  try {
    res = await fetch(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json; charset=utf-8",
        accept: "application/json",
        "x-signature": signPayload(target.secret, raw),
      },
      body: raw,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      ...outboundInit(),
    });
  } catch (err) {
    const name = (err as { name?: string }).name;
    return {
      kind: "failed",
      reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
      error: String((err as Error).message ?? err),
    };
  }
  let body: unknown = null;
  try {
    body = await readJsonAnswer(res);
  } catch {
    body = null;
  }
  return { kind: "answered", status: res.status, body };
}

export interface AppWebhookJob {
  appId: number;
  event: CloudEvent;
  attempt: number;
}

/**
 * Deliver `event` to the app once the caller's transaction has committed.
 * Outside a registered transaction (a test's own handle) it goes out two
 * seconds late instead — latency, never a premature delivery.
 */
export async function enqueueAppEvent(
  ctx: DataContext,
  appId: number,
  event: CloudEvent,
): Promise<void> {
  const job: AppWebhookJob = { appId, event, attempt: 1 };
  const send = async () => {
    await enqueue(QUEUES.appWebhook, { ...job }, { retryLimit: 0 });
  };
  if (!afterCommit(ctx.tx, send)) {
    await enqueue(QUEUES.appWebhook, { ...job }, { retryLimit: 0, startAfterSeconds: 2 });
  }
}

export type AppWebhookOutcome =
  | { outcome: "delivered"; status: number; attempt: number }
  | { outcome: "retrying"; status: number | null; attempt: number; nextInSeconds: number }
  | { outcome: "gaveUp"; status: number | null; attempt: number }
  | { outcome: "noWebhook"; attempt: number }
  | { outcome: "skipped"; reason: "appDisabled" | "appRemoved"; attempt: number };

function log(level: "info" | "warn", line: Record<string, unknown>): void {
  // eslint-disable-next-line no-console
  console[level](JSON.stringify({ msg: "app webhook delivery", ...line }));
}

/**
 * `theta.app-webhook`: one attempt, and the next one scheduled if it failed.
 *
 * The app is read again per attempt, so a job queued before `interop-admin
 * disable app` or `remove app` ends WITHOUT sending and without a next
 * attempt (`skipped`, and the log line says which): a switched-off app is not
 * talked to, and enabling it again does not replay what happened meanwhile.
 */
export async function runAppWebhookJob(data: Record<string, unknown>): Promise<AppWebhookOutcome> {
  const job = data as unknown as AppWebhookJob;
  const attempt = Number(job.attempt) || 1;
  const base = { appId: job.appId, type: job.event?.type, id: job.event?.id, attempt };
  const app = await withData(ANONYMOUS, (ctx) => interopRepo.findConnectedAppById(ctx, Number(job.appId)));
  if (!app || app.disabledAt != null) {
    const reason = app ? "appDisabled" : "appRemoved";
    log("info", { ...base, outcome: "skipped", reason });
    return { outcome: "skipped", reason, attempt };
  }
  const target = targetOf(app);
  if (!target) {
    log("warn", { ...base, outcome: "noWebhook" });
    return { outcome: "noWebhook", attempt };
  }

  const result = await postSignedEvent(target, job.event);
  const status = result.kind === "answered" ? result.status : null;
  if (status != null && status >= 200 && status < 300) {
    log("info", { ...base, outcome: "delivered", status });
    return { outcome: "delivered", status, attempt };
  }

  const reason = result.kind === "failed" ? result.reason : `http ${result.status}`;
  if (attempt >= APP_WEBHOOK_MAX_ATTEMPTS) {
    log("warn", { ...base, outcome: "gaveUp", status, reason });
    reportError(
      new Error(`app ${job.appId} webhook ${job.event?.type} gave up after ${attempt} attempts: ${reason}`),
      { where: "app-webhook" },
    );
    return { outcome: "gaveUp", status, attempt };
  }
  const nextInSeconds = APP_WEBHOOK_RETRY_SECONDS[attempt - 1] ?? APP_WEBHOOK_RETRY_SECONDS.at(-1)!;
  await enqueue(
    QUEUES.appWebhook,
    { appId: job.appId, event: job.event, attempt: attempt + 1 },
    { retryLimit: 0, startAfterSeconds: nextInSeconds },
  );
  log("warn", { ...base, outcome: "retrying", status, reason, nextInSeconds });
  return { outcome: "retrying", status, attempt, nextInSeconds };
}

/** Plain text, at most `max` characters, an ellipsis when cut. */
export function clipText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, wholeEnd(flat, max - 1)).trimEnd()}…`;
}

/**
 * A comment became visible (modules/content/publish.ts). When its thread's
 * root came in through an app, tell the app — `dk.theta.post.commented`.
 * Runs in the commenter's transaction, which can see everything it reads.
 */
export async function onCommentPublished(
  ctx: DataContext,
  input: { commentId: number; rootId: number },
): Promise<void> {
  if (!isInteropEnabled()) return;
  const row = await connectedAppsRepo.commentedAppPost(ctx, input);
  if (!row) return;
  const event = makeCloudEvent({
    type: APP_EVENT_TYPES.postCommented,
    subject: `posts/${row.rootId}`,
    data: {
      postId: String(row.rootId),
      ...(row.externalId ? { externalId: row.externalId } : {}),
      url: appUrl(groupPath(row.groupId, `/opslag/${row.rootId}`)),
      commentCount: row.replyCount,
      comment: {
        id: String(row.comment.id),
        // An anonymous comment is anonymous to the app too.
        authorName: row.comment.isAnonymous ? "Anonym" : (row.comment.authorName ?? ""),
        excerpt: clipText(excerptFromHtml(row.comment.bodyHtml) ?? "", COMMENT_EXCERPT_MAX),
        createdAt: row.comment.createdAt.toISOString(),
      },
    },
  });
  await enqueueAppEvent(ctx, row.appId, event);
}

/**
 * Somebody joined or left a group (manually, or by the verification rules).
 * Every app installed there with a webhook hears `member_joined` /
 * `member_left`. Called inside the transaction that made the change, after
 * the write (see `onMembershipChanged`).
 */
export async function emitMembershipChange(ctx: DataContext, change: MembershipChange): Promise<void> {
  if (!isInteropEnabled()) return;
  const apps = await connectedAppsRepo.webhookAppsInstalledIn(ctx, change.groupId);
  if (apps.length === 0) return;
  const group = (await connectedAppsRepo.groupRefFor(ctx, change.groupId)) ?? {
    id: change.groupId,
    slug: String(change.groupId),
  };
  const person = (await connectedAppsRepo.liveUsers(ctx, [change.userId])).get(change.userId);
  if (!person) return; // a bot or a deleted account: nothing for an app to know
  for (const app of apps) {
    const event = makeCloudEvent({
      type: change.change === "joined" ? APP_EVENT_TYPES.memberJoined : APP_EVENT_TYPES.memberLeft,
      subject: `groups/${group.id}`,
      data: {
        group: { id: String(group.id), slug: group.slug },
        user: { sub: subForUser(change.userId), name: person.name ?? "" },
        source: change.source,
      },
    });
    await enqueueAppEvent(ctx, app.id, event);
  }
}

/**
 * A post or comment became visible and not held in a group's own feed
 * (modules/content/publish.ts): every app installed there with a webhook hears
 * `dk.theta.group.posted`, ids only, and reads the content itself. Silent for
 * an event discussion, for the app's own write (no echo), and for a comment
 * on a post that is itself held, hidden or not yet published.
 */
export async function onPostPublished(
  ctx: DataContext,
  input: { postId: number; rootId: number },
): Promise<void> {
  if (!isInteropEnabled()) return;
  const origin = await connectedAppsRepo.postOrigin(ctx, input.postId, input.rootId);
  if (!origin || origin.containerType !== "group" || origin.groupId == null) return;
  // A comment of its own standing on a held, hidden or unpublished post: the thread is not out yet.
  if (!origin.rootVisible) return;
  const group = await connectedAppsRepo.groupRefFor(ctx, origin.groupId);
  if (!group) return;
  const apps = (await connectedAppsRepo.webhookAppsInstalledIn(ctx, group.id)).filter(
    (a) => a.id !== origin.viaAppId,
  );
  if (apps.length === 0) return;
  const isComment = input.postId !== input.rootId;
  const url = `${postUrl(group.id, input.rootId)}${isComment ? `#kommentar-${input.postId}` : ""}`;
  for (const app of apps) {
    const event = makeCloudEvent({
      type: APP_EVENT_TYPES.groupPosted,
      subject: `groups/${group.id}`,
      data: {
        group: { id: String(group.id), slug: group.slug },
        postId: String(input.postId),
        rootId: String(input.rootId),
        url,
      },
    });
    await enqueueAppEvent(ctx, app.id, event);
  }
}
