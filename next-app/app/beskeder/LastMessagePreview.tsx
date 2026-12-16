"use client";

import type { Conversation } from "@/lib/api/messages";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";
import bubble from "@/lib/i18n/messages/dmsBubble";
import { MissedCallPreview } from "@/experiments/calls/MissedCallPreview";
import { firstName, personName } from "./participants";
import { AttachmentKindIcon } from "./AttachmentKind";

type LastMessage = NonNullable<Conversation["lastMessage"]>;
type LastReaction = NonNullable<Conversation["lastReaction"]>;

/**
 * An inbox line's text: "Du: " when it is yours, in a group the sender's
 * first name (OSO-1059, as the app and the group push say it), then what was
 * said — or, for an attachment, its icon and the caption or the kind's name
 * (OSO-708), or the line for someone leaving or coming back. The header
 * dropdown and /beskeder both draw it.
 */
export function LastMessagePreview({
  last,
  isGroup,
  reaction,
}: {
  last: LastMessage;
  isGroup: boolean;
  /** Newer than `last` when set (drizzle/0214): the line is the reaction instead. */
  reaction?: LastReaction | null;
}) {
  const t = useT(m);
  const tb = useT(bubble);
  const locale = useLocale();
  // "Mette: ❤️ → Eye of Sauron": the reactor named in a 1:1 too, since the
  // line would otherwise read as the other person's message.
  if (reaction) {
    const quoted = reaction.attachmentKind ? (
      <>
        <AttachmentKindIcon kind={reaction.attachmentKind} />
        {reaction.excerpt || t.attachmentKind(reaction.attachmentKind)}
      </>
    ) : (
      reaction.excerpt
    );
    const line = quoted ? <>{reaction.emoji} → {quoted}</> : reaction.emoji;
    if (reaction.isMine) return t.mineExcerpt(line);
    return <>{firstName(personName(reaction.author, locale))}: {line}</>;
  }
  // Someone left or came back: the thread's own sentence, with nobody's "Du: "
  // or name in front of it — the name is in the sentence.
  if (last.actionCode) {
    const name = last.author ? personName(last.author, locale) : t.deletedPerson;
    if (last.actionCode === "user_left") return tb.systemLeft(name);
    if (last.actionCode === "user_rejoined") return tb.systemRejoined(name);
    // OSO-1713: the author is who came in. Compared as a string: the row's own type does not list the code yet.
    if ((last.actionCode as string) === "joined_via_link") return tb.systemJoinedViaLink(name);
    // A missed call (OSO-1656): its own line with the experiment on, else the generic line below.
    if (last.actionCode === "call_missed") return <MissedCallPreview mine={last.isMine} fallback={tb.systemUpdated(name)} />;
    // A code this tab does not draw: the thread's generic line.
    return tb.systemUpdated(name);
  }
  const kind = last.attachmentKind;
  const text = kind ? (
    <>
      <AttachmentKindIcon kind={kind} />
      {last.excerpt || t.attachmentKind(kind)}
    </>
  ) : (
    last.excerpt
  );
  if (last.isMine) return t.mineExcerpt(text);
  // No author: a deleted account or a Messenger name nobody has claimed.
  if (isGroup && last.author) return <>{firstName(personName(last.author, locale))}: {text}</>;
  return text;
}
