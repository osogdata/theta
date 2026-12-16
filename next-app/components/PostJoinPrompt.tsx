"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { loginHref } from "@/lib/loginHref";
import { useGroupJoin } from "./useGroupJoin";
import { Badge } from "./ui/Badge";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPost";
import common from "@/lib/i18n/messages/common";
import suspension from "@/lib/i18n/messages/suspension";
import { formatShortDateTime, THETA_TIME_ZONE } from "@/lib/dates";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { HeldJoinStatus } from "./VerificationSheet";

const CTA =
  `px-3 py-1.5 rounded-lg text-xs font-medium bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`;

/**
 * Shown under a post when a react or a comment is refused.
 *
 * THE BUTTON SENDS THE REQUEST (OSO-763). It used to be a `Link` to
 * `/grupper/<slug>`, which on the group's own feed — where a non-member meets
 * this card — is the page the reader is already on: pressing "Anmod om
 * medlemskab" did nothing at all, which is how it was reported. It now calls
 * `useJoinGroup`, the same mutation `GroupHeader` calls, and takes every
 * branch from the server's own verdicts (`can.join`,
 * `viewerMembership.status`, D11) rather than deciding for itself who may join.
 *
 * "REFUSED" IS NOT THE SAME QUESTION AS "NOT A MEMBER". `PostActionRow` routes
 * here whenever `can.react` OR `can.comment` is false, and either can be false
 * for an active member: `can.react` on a hidden or held post, for one. So the
 * group document decides whether membership is the subject at all, and
 * `canReact`/`canComment` decide which sentence is true when it is not.
 */
export function PostJoinPrompt({
  groupSlug,
  canReact,
  canComment,
  heading: headingOverride,
  onClose,
}: {
  groupSlug: string;
  /** The refused post's own verdicts — both false is a hidden post. */
  canReact: boolean;
  canComment: boolean;
  /**
   * What the card is about before a join, when the surface knows better than
   * the verdicts can — a public post's locked thread (OSO-931) says "join to
   * read the comments" rather than "only members can post".
   */
  heading?: string;
  /** Omitted where the card stands in for content and is not dismissable. */
  onClose?: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const ts = useT(suspension);
  const locale = useLocale();
  const pathname = usePathname();
  // Who may join, the button's words and the application form: shared with
  // the page a non-member sees on a private event's link (`useGroupJoin`).
  const { group, state: joinState, joinLabel, pending, start, failure, held, heldFresh, form } = useGroupJoin(groupSlug);
  // OSO-1105: a member, suspended — the one case where membership IS the subject.
  const suspendedUntil = group?.viewerMembership?.suspendedUntil;
  /** This card's own name for "already a member": the post refused something else. */
  const state = joinState === "member" ? ("post" as const) : joinState;

  /**
   * EVERY SENTENCE THAT NAMES AN AFFORDANCE IS DERIVED FROM THE POST'S OWN
   * VERDICTS, because the two routes that reach this card refuse a different
   * one — an event post keeps reactions, a hidden post keeps comments — and a
   * card that names the wrong one is disproved by the next click.
   *
   * The states BEFORE a join name none at all. `canComment` is false for a
   * non-member on a group post and on an event post alike, so nothing here can
   * tell whether joining will unlock commenting; promising it is what sent a
   * new member straight back to "Du kan ikke skrive en kommentar".
   */
  const postHeading = !canComment
    ? canReact
      ? t.cantComment
      : t.cantReply
    : t.cantReact;

  const gained = canComment
    ? canReact ? t.nowCanCommentAndReact : t.nowCanComment
    : canReact ? t.nowCanReact : null;

  const NOT_A_MEMBER = t.notAMemberYet;

  const beforeJoin = headingOverride ?? t.membersOnly;
  const heading = {
    joined: t.nowAMember,
    post: postHeading,
    requested: beforeJoin,
    join: beforeJoin,
    login: beforeJoin,
    refused: t.cantPostInGroup,
    loading: beforeJoin,
  }[state];

  const body = {
    // `gained` is null until the invalidated post has come back with the
    // verdicts the new membership earned.
    joined: gained ?? t.nowAMemberOfGroup,
    post: suspendedUntil
      ? ts.suspendedUntil(formatShortDateTime(suspendedUntil, locale, THETA_TIME_ZONE))
      : t.notAboutMembership,
    requested: t.requestWillBeAnswered,
    join: NOT_A_MEMBER,
    login: NOT_A_MEMBER,
    // `can.join` is false for a banned or expelled viewer, and there is no
    // control below: telling them to become a member would be advice with
    // nothing to press.
    refused: t.cantJoinGroup,
    loading: NOT_A_MEMBER,
  }[state];

  const action = (() => {
    switch (state) {
      case "requested":
        return (
          // `Badge` rather than a hand-tinted span: the amber it used to carry
          // had no dark pairing inside a card that has one, so it lit up as a
          // near-white block on a dark ground. The tone is a token pair.
          <Badge tone="warning">{t.requestSent}</Badge>
        );
      case "join":
        return (
          <button
            type="button"
            // The questions are answered here, in the modal the header uses.
            // Linking to the group page instead left the dead click OSO-763 is
            // about on every group that asks any.
            onClick={start}
            disabled={pending}
            className={CTA}
          >
            {joinLabel}
          </button>
        );
      case "login":
        return (
          <Link href={loginHref(pathname)} className={CTA}>
            {tc.signIn}
          </Link>
        );
      case "loading":
        // The group document has not arrived, or the read failed, and every
        // other control depends on it. The group page draws whatever the
        // viewer's real standing turns out to be.
        return (
          <Link href={`/grupper/${groupSlug}`} className={CTA}>
            {t.goToGroup}
          </Link>
        );
      default:
        return null;
    }
  })();

  return (
    <div className="mx-4 mb-3">
      {/* `min-w-0 flex-1` on the text, a column until `sm`, and the dismiss out
          of the flow below it (OSO-763): the action column is `shrink-0`, so on
          a phone the two sentences were squeezed into a third of the card — and
          once it became a column, the X travelled under the text with the
          action row, ending up bottom-LEFT in the states that offer no
          control. `pr-6` keeps the sentences clear of it. */}
      <div className="relative bg-primary-muted/40 border border-violet-200 dark:border-violet-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-start gap-3">
        <div className="min-w-0 flex-1 pr-6 sm:pr-0">
          <p className="text-sm font-medium text-violet-900 dark:text-violet-100">{heading}</p>
          <p className="text-xs text-primary-muted-foreground mt-0.5">{body}</p>
          {/* With the form open the refusal belongs inside it, or it renders
              behind the modal's own backdrop. */}
          {/* OSO-1577: kept until verified. Not a refusal, so not in its colour. */}
          {held && <HeldJoinStatus fresh={heldFresh} className="text-xs font-medium text-primary-muted-foreground mt-1" />}
          {failure && (
            <p role="alert" className="text-xs text-destructive mt-1">
              {failure}
            </p>
          )}
        </div>
        {action && !(held && state === "join") && <div className="shrink-0">{action}</div>}
        {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 sm:static shrink-0 text-primary hover:text-primary-hover transition-colors"
          aria-label={tc.close}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        )}
      </div>

      {form}
    </div>
  );
}
