"use client";

import Link from "next/link";
import { ConversationAvatar } from "@/components/ConversationAvatar";
import { TimeAgo } from "@/components/TimeAgo";
import { Loader } from "@/components/ui/Loading";
import { Button } from "@/components/ui/Button";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import type { MessageSearchHit } from "@/lib/api/messages";
import type { MessageSearch } from "@/lib/hooks/useMessageSearch";
import { markExcerpt, rememberFoundWords } from "@/lib/messageSearch";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";
import common from "@/lib/i18n/messages/common";
import { conversationTitle, firstName, personName } from "./participants";

/** A heading over one of the search's two lists (OSO-815). */
export function SearchSectionLabel({ children }: { children: string }) {
  return (
    <h2 className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
      {children}
    </h2>
  );
}

/**
 * THE MESSAGES THAT HOLD THE SEARCHED WORDS (OSO-815), under the conversations
 * the name search found: each its conversation, who wrote it, when, and the
 * words marked in a cut of its text. A click opens the conversation at the
 * message. The server looks through a stretch of history per ask; "Søg
 * længere tilbage" asks for the next.
 */
export function MessageSearchResults({ search, selectedMessageId }: { search: MessageSearch; selectedMessageId?: number }) {
  const t = useT(m);
  const tc = useT(common);
  if (search.loading) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-sm text-subtle-foreground">
        <Loader fill={false} />
        {t.searchingMessages}
      </div>
    );
  }
  if (search.failed) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-sm text-subtle-foreground">
        <p>{t.searchFailed}</p>
        <Button variant="outline" size="sm" onClick={search.retry}>
          {tc.tryAgain}
        </Button>
      </div>
    );
  }
  if (search.hits.length === 0 && !search.hasMore) return null;
  return (
    <section>
      <SearchSectionLabel>{t.searchMessages}</SearchSectionLabel>
      <ul className="space-y-1">
        {search.hits.map((hit) => (
          <li key={hit.messageId}>
            <MessageHitRow hit={hit} words={search.words} selected={hit.messageId === selectedMessageId} />
          </li>
        ))}
      </ul>
      {search.hasMore && (
        <div className="px-3 pt-2">
          {search.furtherFailed && !search.searchingFurther && (
            <p role="status" className="pb-2 text-center text-xs text-subtle-foreground">
              {t.searchFailed}
            </p>
          )}
          <Button variant="outline" size="sm" className="w-full" onClick={search.searchFurther} disabled={search.searchingFurther}>
            {search.searchingFurther ? t.searchingMessages : t.searchFurther}
          </Button>
        </div>
      )}
    </section>
  );
}

function MessageHitRow({ hit, words, selected }: { hit: MessageSearchHit; words: string; selected: boolean }) {
  const t = useT(m);
  const locale = useLocale();
  const c = hit.conversation;
  const title = conversationTitle(c, { locale });
  const text = (
    <>
      {markExcerpt(hit).map((p, i) =>
        p.marked ? (
          <mark key={i} className="search-mark">
            {p.text}
          </mark>
        ) : (
          p.text
        ),
      )}
    </>
  );
  const line = hit.isMine
    ? t.mineExcerpt(text)
    : c.isGroup && hit.author
      ? <>{firstName(personName(hit.author, locale))}: {text}</>
      : c.isGroup && hit.importedAuthorName
        ? <>{hit.importedAuthorName}: {text}</>
        : text;
  return (
    <Link
      href={`/beskeder/${c.id}?besked=${hit.messageId}`}
      // The words go in memory, not the address (`rememberFoundWords`).
      onClick={() => rememberFoundWords(hit.messageId, words)}
      aria-current={selected ? "true" : undefined}
      className={`flex items-center gap-3 rounded-xl py-3 px-3 transition-colors ${selected ? `bg-primary-muted ${CHOSEN_FILL}` : "hover:bg-surface-2"}`}
    >
      <ConversationAvatar conversation={c} name={title} />
      <div className="flex-1 min-w-0">
        <p className="text-sm truncate text-foreground font-medium">{title}</p>
        <p className="text-xs line-clamp-2 mt-0.5 text-subtle-foreground">{line}</p>
      </div>
      <TimeAgo date={hit.createdAt} />
    </Link>
  );
}
