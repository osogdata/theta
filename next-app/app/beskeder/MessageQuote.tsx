"use client";

import { cookedToPlainText } from "@/lib/processCooked";
import type { Message, MessageQuote } from "@/lib/api/messages";
import { useT } from "@/lib/i18n/client";
import { useAuthorName } from "@/experiments/messenger-import/authorName";
import m from "@/lib/i18n/messages/dms";
import { firstName } from "./participants";
import { AttachmentKindText } from "./AttachmentKind";

/**
 * Shown above the composer while the user is composing a reply to a specific
 * earlier message, with a way to cancel it. `message` is the ORIGINAL Message
 * being replied to (not a server-shaped preview) — it is always in hand
 * client-side, since you can only start a reply from a bubble already on screen.
 *
 * No box and no coloured edge: "Svarer <name>" in bold, the text under it,
 * and a round ✕ — the app's reply bar draws the same.
 */
export function ReplyComposerBar({
  message,
  onCancel,
}: {
  message: Message;
  onCancel: () => void;
}) {
  const t = useT(m);
  const authorName = useAuthorName();
  // A message with no words reads as what it carries: the inbox's icon and the kind's name.
  const kind = message.attachments[0]?.kind;
  const excerpt = cookedToPlainText(message.bodyHtml ?? "") || <AttachmentKindText kind={kind} name={kind ? t.attachmentKind(kind) : t.quoteNoWords} />;

  return (
    <div className="flex items-center gap-2 px-1 mb-2">
      <div className="flex-1 min-w-0 text-[13px]">
        <p className="font-bold text-foreground truncate">
          {message.isMine ? t.replyingToSelf : t.replyingTo(authorName(message))}
        </p>
        <p className="text-muted-foreground truncate">{excerpt}</p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        aria-label={t.cancelReply}
        title={t.cancelReply}
        className="shrink-0 w-7 h-7 flex items-center justify-center rounded-full bg-muted text-muted-foreground hover:text-foreground transition-colors forced-colors:border forced-colors:border-[color:ButtonText]"
      >
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}

type Who = Pick<MessageQuote, "author" | "importedAuthorName">;

/** The same person wrote both: the same account, or the same unclaimed Messenger name. */
function sameAuthor(a: Who, b: Who): boolean {
  if (a.author || b.author) return a.author?.id != null && a.author.id === b.author?.id;
  return !!a.importedAuthorName && a.importedAuthorName === b.importedAuthorName;
}

/**
 * What a reply quotes, Messenger-style, ABOVE its bubble and not inside it:
 * a muted line saying who answered whom ("Thea svarede dig"), then the quoted
 * text in a grey bubble on the reply's side, at most two lines. The reply's
 * bubble overlaps its foot by 8px (`-mb-2`; the bubble is positioned, so it
 * paints over it); a channel row has no bubble, so there it just sits above.
 *
 * Render it only for a reply (`message.replyToMessageId != null`). A null
 * `replyTo` then means the original was deleted or hidden, and the quote says
 * so. Screen readers hear one line, "Svar til <name>: <text>"; the visible
 * pieces are hidden from them.
 */
export function QuotedMessage({
  message,
  selfId,
  side,
  row,
}: {
  message: Message;
  /** The viewer, to say "dig" when they wrote the quoted message. */
  selfId?: number;
  /** Your own reply: the quote goes on the right, with it. */
  side: boolean;
  /** Channel mode: no bubble to tuck under. */
  row: boolean;
}) {
  const t = useT(m);
  const authorName = useAuthorName();
  // A first name for an account, as the bubble's header; an unclaimed Messenger name stays whole, with its "· importeret".
  const first = (who: Who) => (who.author == null && who.importedAuthorName ? authorName(who) : firstName(authorName(who)));
  const quote = message.replyTo;
  const fromYou = message.isMine;
  const from = first(message);

  let line: string;
  // A gone quote's own words ("Beskeden er slettet") are what it reads out.
  let label: string | null = null;
  if (!quote) {
    line = fromYou ? t.repliedGoneYou : t.repliedGone(from);
  } else {
    const self = sameAuthor(message, quote);
    const toYou = (fromYou && self) || (selfId != null && quote.author?.id === selfId);
    const to = first(quote);
    line = fromYou
      ? self ? t.repliedYouSelf : t.repliedYouTo(to)
      : self ? t.repliedSelf(from) : toYou ? t.repliedToYou(from) : t.repliedTo(from, to);
    // A message with no words reads as what it carries ("Billede"), or a neutral word.
    const text = quote.excerpt || (quote.attachmentKind ? t.attachmentKind(quote.attachmentKind) : t.quoteNoWords);
    label = toYou ? t.quoteLabelYou(text) : t.quoteLabel(to, text);
  }

  return (
    <div className={`flex max-w-full flex-col ${side ? "items-end" : "items-start"}`}>
      {label && <span className="sr-only">{label}</span>}
      <p aria-hidden="true" className="mb-0.5 flex items-center gap-1 px-1 text-xs text-muted-foreground">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
          <polyline points="9 17 4 12 9 7" />
          <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
        </svg>
        {line}
      </p>
      <div
        aria-hidden={label ? true : undefined}
        className={`max-w-full rounded-2xl bg-quote px-3 pt-1.5 text-[13px] leading-snug text-muted-foreground high-contrast:border high-contrast:border-border forced-colors:border forced-colors:border-[color:GrayText] ${
          row ? "pb-1.5 mb-1" : "pb-3.5 -mb-2"
        }`}
      >
        <p className={`line-clamp-2 break-words ${quote ? "" : "italic"}`}>
          {quote
            ? quote.excerpt || <AttachmentKindText kind={quote.attachmentKind} name={quote.attachmentKind ? t.attachmentKind(quote.attachmentKind) : t.quoteNoWords} />
            : t.quoteGone}
        </p>
      </div>
    </div>
  );
}
