"use client";

import Link from "next/link";
import { cookedToPlainText } from "@/lib/processCooked";
import type { Conversation, Message } from "@/lib/api/messages";
import { formatMonthYear } from "@/lib/dates";
import { firstName, personNameIn, requestSender } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";
import { AttachmentKindText } from "./AttachmentKind";
import mp from "@/lib/i18n/messages/cProfile";
import sm from "@/lib/i18n/messages/strangerDms";
import { RequestActions } from "./RequestActions";
import { SharedGroupChips } from "./SharedGroupChip";
import { Card } from "@/components/ui/Card";
import gate from "@/lib/i18n/messages/verificationGate";

/**
 * The accept gate, shown in place of the messages and the composer on a
 * conversation from someone the viewer has not written to before.
 *
 * OSO-351: the server already sends the message text for a pending request —
 * "withholding them is a presentation rule in the thread view, not an access
 * rule", which v1 states outright — the gate just used to never show it. It
 * now previews the opening message, so the viewer can judge the request before
 * accepting, without the sender being told either way.
 */
export function RequestBanner({
  conversation,
  messages,
}: {
  conversation: Conversation;
  messages: Message[];
}) {
  const t = useT(m);
  // From whoever brought the viewer in (OSO-1630), never the creator in their place.
  const senderName = personNameIn(useLocale())(requestSender(conversation));

  // The system lines ("… blev tilføjet") are never what prompted the
  // request; the first REGULAR post is. There may be more than one message
  // waiting (the sender can write again before you decide) — the rest are
  // still hidden, previewing all of them would defeat the point of a gate
  // that is supposed to stay lightweight.
  const opening = messages.find((m) => m.kind === "regular");
  const preview = opening ? cookedToPlainText(opening.bodyHtml ?? "") : "";
  const extraCount = opening
    ? messages.filter((m) => m.kind === "regular").length - 1
    : 0;

  return (
    /**
     * min-w-0: THIS BANNER IS A FLEX ITEM ON THE HORIZONTAL AXIS. Its wrapper
     * in `ConversationThread` is `flex items-center` — a flex ROW — so this
     * div's `min-width` defaults to `auto`, which resolves to its MIN-CONTENT
     * width and floors how far it can shrink.
     *
     * The trap is that `break-words` on the preview below does NOT lower that
     * floor. `overflow-wrap: break-word` breaks a long chunk to avoid
     * overflowing a box it has already been given, but it leaves the box's
     * INTRINSIC min-content size at the full width of the unbroken chunk.
     * So the classes on the preview looked like they covered this and could
     * not: they only get to act once something else has decided the width.
     *
     * Measured on stage against the real class stack, one 300-character word
     * with no break opportunity, in a 544px column: the banner laid out at
     * 2188px — 1644px of it outside the column, taking the explanatory text
     * and the buttons with it. With `min-w-0` it lays out at exactly 544px and
     * the preview wraps inside it.
     *
     * NOT `w-full`: measured too, and it changes nothing. The explanatory
     * paragraph below is always long enough that the banner's max-content
     * exceeds this column, so it already fills the width on its own.
     *
     * SEE ALSO OSO-487, the same bug one surface over, in `MessageBubble`.
     * That one needed `max-w-full` rather than this, because the bubble is
     * shrink-to-fit and the fix had to cap a used width; here the item is
     * stretched by a min-width floor and the fix has to remove the floor.
     * Same symptom, opposite lever — which is why neither fix generalises to
     * the other and why they had to be found twice.
     */
    <div className="min-w-0 border-t border-border bg-violet-50/50 dark:bg-violet-950/50 p-4 space-y-3">
      <p className="text-sm text-foreground">
        {t.requestFrom(
          <strong className="font-semibold">{senderName}</strong>,
          conversation.isGroup,
        )}
      </p>

      {opening && (
        <Card className="px-3 py-2.5">
          <p className="text-sm text-foreground whitespace-pre-wrap break-words">
            {preview || (opening.attachments[0] && <AttachmentKindText kind={opening.attachments[0].kind} name={t.attachmentKind(opening.attachments[0].kind)} />)}
          </p>
          {extraCount > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t.moreWaiting(extraCount)}
            </p>
          )}
        </Card>
      )}

      {conversation.senderContext ? (
        <SenderFacts context={conversation.senderContext} />
      ) : (
        <SharedGroupChips groups={conversation.sharedGroups} />
      )}

      <p className="text-xs text-muted-foreground">
        {t.requestNotTold(firstName(senderName))}
      </p>

      <RequestActions conversation={conversation} />
    </div>
  );
}

/**
 * WHO THE STRANGER IS (OSO-1341), in place of the shared-group chips when
 * there are none: MitID or not, "I deler ingen grupper", how long they have had
 * an account, and the event the two have in common when there is one. The
 * server sends `senderContext` only for that case, so its presence is the
 * whole test.
 */
function SenderFacts({ context }: { context: NonNullable<Conversation["senderContext"]> }) {
  const t = useT(sm);
  const tp = useT(mp);
  const tg = useT(gate);
  const locale = useLocale();
  const { event } = context;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      <li>
        {context.mitIdVerified ? (
          <span className="inline-flex items-center rounded-full bg-primary-muted/50 px-1.5 py-0.5 font-medium text-primary-muted-foreground">
            {t.mitIdVerified}
          </span>
        ) : context.thetaVerified ? (
          // OSO-1577: verified by Theta in a meeting. MitID wins when a sender has both.
          <span className="inline-flex items-center rounded-full bg-primary-muted/50 px-1.5 py-0.5 font-medium text-primary-muted-foreground">
            {tg.verifiedByTheta}
          </span>
        ) : (
          t.notMitIdVerified
        )}
      </li>
      <li>{t.noGroupsInCommon}</li>
      {context.memberSince && !isNaN(Date.parse(context.memberSince)) && (
        <li>{tp.memberSince(formatMonthYear(context.memberSince, locale))}</li>
      )}
      {event && (
        <li>
          <Link href={`/begivenheder/${event.id}`} className="text-primary hover:underline">
            {event.relation === "organizer" ? t.organizerOf(event.title) : t.askedToJoin(event.title)}
          </Link>
        </li>
      )}
    </ul>
  );
}
