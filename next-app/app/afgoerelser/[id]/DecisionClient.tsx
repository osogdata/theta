"use client";

import Link from "next/link";
import { useNotification } from "@/lib/hooks/useNotifications";
import { useTitle } from "@/lib/hooks/useTitle";
import { TimeAgo } from "@/components/TimeAgo";
import { BackLink, BackLinkPlaceholder } from "@/components/BackLink";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/decisions";
import illegalMessages from "@/lib/i18n/messages/illegalReport";
import { ILLEGAL_CONTENT_CATEGORIES, type IllegalContentCategory } from "@/lib/api/contentReports";
import { Card } from "@/components/ui/Card";
import { Loader, useLoadGate } from "@/components/ui/Loading";

/**
 * WHY YOUR CONTENT WAS REMOVED — OSO-666.
 *
 * Where `postRejected` leads. It used to lead to `/grupper/{slug}`, a page
 * that says nothing about the decision: the author was told "blev afvist" in
 * one line of the bell and had nowhere to go for the rest of it.
 *
 * EVERYTHING HERE COMES OFF THE NOTIFICATION, and that is the point. A removal
 * from the ⋮ menu raises no flag row (OSO-663), so the notification IS the
 * record — and its `template.params` are a SNAPSHOT of what the author was
 * told, so renaming or deleting the rule afterwards cannot rewrite the reason
 * they were given. The excerpt is likewise the body as it was when it was
 * acted on.
 *
 * The one thing read live is the LINK into the thread, and only for content
 * that still exists: a hidden post or comment stays readable by its author
 * (`heldPostVisible`), so "se den i tråden" is a real offer. A deleted one is
 * gone for everybody, and the excerpt below is all there is left of it.
 */

/** The params the server sets on a `postRejected` row — see `render.ts`. */
type Params = Record<string, string | number | boolean>;

const str = (params: Params, key: string): string | null => {
  const value = params[key];
  return typeof value === "string" && value !== "" ? value : null;
};
const num = (params: Params, key: string): number | null => {
  const value = params[key];
  return typeof value === "number" ? value : null;
};

export default function DecisionClient({ id }: { id: string }) {
  const notificationId = /^\d+$/.test(id) ? Number(id) : null;
  const { data: notification, isLoading, isError } = useNotification(notificationId);
  const gate = useLoadGate(!isLoading, { once: true });
  const t = useT(m);
  const ti = useT(illegalMessages);

  const templateParams: Params = notification?.template.params ?? {};
  const isComment = templateParams["isComment"] === true;
  const removal = str(templateParams, "removal");
  const rulePosition = num(templateParams, "rulePosition");
  const ruleTitle = str(templateParams, "ruleTitle");
  const reviewNote = str(templateParams, "reviewNote");
  /** OSO-1595: removed by Theta's team after a report of illegal content, not by the group. */
  const byTheta = templateParams["byTheta"] === true;
  const rawCategory = str(templateParams, "category") as IllegalContentCategory | null;
  const category = ti.category(rawCategory && ILLEGAL_CONTENT_CATEGORIES.includes(rawCategory) ? rawCategory : "other");

  /**
   * The same three-way split as the bell's sentence, and deliberately the
   * same words: a row that says "er skjult" must not open a page headed
   * "blev afvist". `null` is a row written before OSO-666 recorded which
   * removal it was — it keeps the sentence it was written with.
   */
  const heading = byTheta
    ? t.thetaHeading(isComment, removal === "deleted")
    : t.heading(isComment, removal === "hidden" || removal === "deleted" ? removal : null);

  const group = notification?.group ?? null;
  /**
   * A hidden row is still the author's to read, so this is where the content
   * is "in context": the post's own page, or the thread anchored at the
   * comment — the same `#kommentar-{id}` anchor `CommentItem` renders.
   */
  const contextHref =
    removal === "hidden" && group && notification?.postId
      ? `/grupper/${group.slug}/opslag/${notification.postId}${
          notification.commentId && notification.commentId !== notification.postId
            ? `#kommentar-${notification.commentId}`
            : ""
        }`
      : null;

  useTitle(notification ? heading : t.title);

  if (!gate.show) return <DecisionLoading />;

  if (isError || !notification) {
    return (
      <div className="max-w-2xl mx-auto p-4 space-y-4">
        <BackLink href="/notifikationer">{t.backToNotifications}</BackLink>
        <Card className="p-5 space-y-2">
          <h1 className="text-lg font-semibold text-foreground">
            {t.notFound}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t.notFoundHint}
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4 space-y-4">
      {/* At the top, like "Tilbage til diskussionen" on a post. */}
      <BackLink href="/notifikationer">{t.backToNotifications}</BackLink>
      <Card className={`overflow-hidden${gate.fade ? " animate-arrive" : ""}`}>
        <div className="px-5 py-4 border-b border-border">
          <h1 className="text-lg font-semibold text-foreground">{heading}</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {group ? (
              <>
                {t.inGroup(
                  <Link href={`/grupper/${group.slug}`} className="text-primary hover:underline">
                    {group.name}
                  </Link>,
                )}{" "}
                ·{" "}
              </>
            ) : null}
            <TimeAgo date={notification.createdAt} />
          </p>
        </div>

        <div className="px-5 py-4 space-y-4">
          {notification.excerpt && (
            <div>
              <p className="text-xs font-medium text-subtle-foreground mb-1">
                {t.removedContent}
              </p>
              <blockquote className="border-l-2 border-border-strong pl-3 text-sm text-foreground whitespace-pre-wrap break-words">
                {notification.excerpt}
              </blockquote>
            </div>
          )}

          {byTheta ? (
            <div>
              <p className="text-xs font-medium text-subtle-foreground mb-1">{t.reason}</p>
              <p className="text-sm font-medium text-foreground">{t.thetaReason(category)}</p>
              {reviewNote && <p className="text-sm text-muted-foreground mt-1">{t.thetaNote(reviewNote)}</p>}
            </div>
          ) : (
            <div>
              <p className="text-xs font-medium text-subtle-foreground mb-1">{t.reason}</p>
              {rulePosition != null && ruleTitle ? (
                <p className="text-sm text-foreground">
                  <span className="font-medium">
                    {t.rule(rulePosition, ruleTitle)}
                  </span>
                </p>
              ) : (
                <p className="text-sm text-foreground">
                  {t.noRule}
                </p>
              )}
              {reviewNote && (
                <p className="text-sm text-muted-foreground mt-1">
                  {t.moderatorNote(reviewNote)}
                </p>
              )}
              {group && (
                <Link
                  href={`/grupper/${group.slug}`}
                  className="text-sm text-primary hover:underline mt-1 inline-block"
                >
                  {t.seeRules}
                </Link>
              )}
            </div>
          )}

          {/* THE WAY FORWARD, which is the whole reason this page is worth a
              visit: the author is not being shown a dead end. */}
          <div className="rounded-lg bg-muted px-4 py-3">
            <p className="text-sm text-foreground">
              {byTheta ? t.thetaWayForward : t.rephrase(isComment)}
            </p>
          </div>

          {contextHref ? (
            <Link href={contextHref} className="text-sm text-primary hover:underline">
              {t.seeInThread(isComment)}
            </Link>
          ) : (
            <p className="text-sm text-subtle-foreground">
              {t.gone(isComment, removal === "deleted")}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}

/**
 * A DECISION BEFORE IT ARRIVES — the page's own waiting view, and what a tap
 * on a link to it draws at once (`NavigationPending`, 2026-10-23): the back
 * link, dimmed until it works, and the loader where the decision will be.
 */
export function DecisionLoading() {
  const t = useT(m);
  return (
    <div className="max-w-2xl mx-auto p-4 space-y-4">
      <BackLinkPlaceholder href="/notifikationer">{t.backToNotifications}</BackLinkPlaceholder>
      <Loader label={t.loadingDecision} />
    </div>
  );
}
