"use client";

import { NameBadgeMark } from "./NameBadge";
import Link from "next/link";
import type { components } from "@theta/api-client";
import { formatShortDateTime, zonedDate } from "@/lib/dates";
import { memberCountLabel } from "@/lib/counts";
import { cn } from "./ui/cn";
import { Avatar } from "./ui/Avatar";
import { GroupInitial } from "./GroupInitial";
import { snippetRuns } from "@/lib/searchSnippet";
import { TimeAgo } from "./TimeAgo";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cSearch";
import me from "@/lib/i18n/messages/cEvents";

type SearchHit = components["schemas"]["SearchResult"];

/**
 * ONE SEARCH RESULT, DRAWN ONCE
 *
 * The header dropdown and `/soeg` each had their own copy of this row — the
 * same three icons, the same title line, and two meta lines that had already
 * drifted apart: the dropdown wrote "i {gruppe}" under a post and the page
 * wrote "{gruppe}". `useSiteSearch`'s header says the deleted
 * `lib/api/search.ts` existed because those two surfaces "had each written
 * that flattening out by hand and could drift apart"; the flattening moved to
 * the server, and the RENDERING quietly took its place. So it lives here.
 *
 * WHAT A ROW MAY SHOW IS DECIDED BY THE CONTRACT, NOT BY THIS FILE. Since
 * OSO-499 a hit is a small representation (schemas/search.ts): enough to
 * RECOGNISE the thing in one row, and still nothing to act on it with — the
 * reader follows `permalink` for the thing itself. So this renders what a hit
 * carries and invents nothing:
 *
 *   post   — the author's face and name ("Anonym" when the hit names nobody),
 *            the group with its cover, when it was written, the author's own
 *            title when they wrote one, and the passage that matched with the
 *            matched words in bold. Without a snippet, the label
 *            (`postLabel`, server-side) stands in for it.
 *   group  — its cover, the name, and whether it is private.
 *   event  — the name, WHEN IT STARTS, its group, and whether it is private.
 *            An event result that does not say when it is was the emptiest of
 *            the three (OSO-360).
 *   user   — their face and name, and the groups you share: "2 fælles grupper
 *            · Dagens Fugl, Hestebønner", or "Person" when none (OSO-1427).
 *   comment — a post's row for a comment whose text matched (OSO-1583): its
 *            author, "Kommentar i {gruppe}", then "Kommentar til …" with the
 *            start of the post it sits under, over the matched passage.
 *
 * THE SNIPPET IS TEXT. The server sends text plus ranges, never markup
 * (`lib/searchSnippet.ts`), and this draws it as text nodes. What a member
 * TYPED that Postgres reads as a tag (`<b>`) the server leaves out of the
 * snippet; a `<3` or an `->` is shown as typed. Nothing in it is ever markup.
 *
 * A SERVER OLDER THAN OSO-499 sends none of the new fields (the web can land
 * before the backend). `author` is then absent — not null, which means
 * anonymous — and the post row is drawn as it was: the label, the group, the
 * time.
 *
 * `createdAt` is on every arm; it is shown only for posts. On an event it
 * would sit beside `startsAt` saying something duller about the same row, and
 * on a group "oprettet for 2 år siden" is not why anybody searched.
 *
 * EVERY ROW SAYS WHAT IT IS, TWICE, AND NEITHER IS A COLOUR (2026-10-19). The
 * header's dropdown mixes the three kinds without section headings, so a row
 * has to be readable as its kind on its own:
 *
 *   in words — the meta line opens with the kind: "Opslag i {gruppe}",
 *              "Gruppe · 12 medlemmer", "Begivenhed · 12. september kl. 17.00".
 *              That line is inside the link, so the kind is in its accessible
 *              name too (WCAG 1.4.1, 1.3.1).
 *   in shape — a post leads with its author's ROUND face, a group with its
 *              SQUARE picture or initials, an event with a DATE TILE drawn by
 *              its border. A border survives forced colours; a fill does not.
 */

/** A hit whose subject is not public — drawn beside the kind, never alone. */
function LockIcon() {
  const t = useT(m);
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline-block shrink-0 -mt-px"
      aria-label={t.private}
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

/** A post from a server that sends no author — the kind's speech bubble. */
function PostIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-subtle-foreground shrink-0"
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/**
 * An event's month over its day — `EventCard`'s calendar leaf, row-sized.
 * Decorative: the meta line says the date in full, so screen readers skip it.
 */
function DateTile({ iso }: { iso: string }) {
  const t = useT(me);
  let month = "";
  let day: number | null = null;
  try {
    const date = zonedDate(iso);
    month = t.monthShort(date.month - 1);
    day = date.day;
  } catch {
    // An unparseable date leaves an empty leaf; the meta line says nothing either.
  }
  return (
    <span
      aria-hidden="true"
      className="w-10 h-10 rounded-lg border border-border bg-surface flex flex-col items-center justify-center shrink-0 leading-tight"
    >
      <span className="text-[0.625rem] font-bold text-destructive uppercase">{month}</span>
      <span className="text-sm font-bold text-foreground">{day}</span>
    </span>
  );
}

/**
 * The meta line's "·". Its spans sit side by side with no space between them,
 * so a screen reader heard "Gruppe1.234 medlemmer"; the hidden comma is the
 * pause the dot is to the eye. Some engines trim the space after it out of
 * the name; the comma still parts the words.
 */
export function Dot() {
  return (
    <>
      <span aria-hidden>·</span>
      <span className="sr-only">,{"\u00a0"}</span>
    </>
  );
}

/** A group's cover as a small rounded square, or nothing when it has none. */
function GroupCover({ url, className }: { url: string | null | undefined; className: string }) {
  if (!url) return null;
  // Decorative: the group's name is written beside it. A plain <img>, as
  // `Avatar` is: the media URL may be signed, which next/image cannot cache.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" className={cn("rounded object-cover shrink-0", className)} />;
}

/** What leads the row: the author's round face, the group's square, or the event's date. */
function Leading({ result }: { result: SearchHit }) {
  const t = useT(m);
  switch (result.resultType) {
    case "comment":
      return <Avatar url={result.author?.avatar.small ?? ""} name={result.author?.name ?? t.anonymous} alt="" />;
    case "post":
      if (result.author !== undefined) {
        // `alt=""`: the name is the row's next word.
        return <Avatar url={result.author?.avatar.small ?? ""} name={result.author?.name ?? t.anonymous} alt="" />;
      }
      return (
        <span className="w-10 h-10 rounded-full border border-border flex items-center justify-center shrink-0">
          <PostIcon />
        </span>
      );
    case "group":
      return result.coverImageUrl ? (
        <GroupCover url={result.coverImageUrl} className="w-10 h-10 rounded-lg" />
      ) : (
        <GroupInitial id={result.id} name={result.title} className="w-10 h-10 rounded-lg text-sm font-bold" />
      );
    case "event":
      return <DateTile iso={result.startsAt} />;
    case "user":
      return <Avatar url={result.user.avatar.small} name={result.user.name ?? result.title} alt="" />;
  }
}

export function SearchResultRow({
  result,
  onNavigate,
  option,
  className,
}: {
  result: SearchHit;
  /** Called on click — the dropdown uses it to close and clear itself. */
  onNavigate?: () => void;
  /** The header dropdown's combobox row: focus stays in the field, so the row
   *  is no tab stop and `selected` is the arrow keys' highlight, which the
   *  pointer moves too (`onHover`) so the two never mark different rows (OSO-739). */
  option?: { id: string; selected: boolean; onHover: () => void };
  className?: string;
}) {
  const locale = useLocale();
  const t = useT(m);
  // A post hit from a server that knows OSO-499 (see the header).
  const rich = result.resultType === "comment" || (result.resultType === "post" && result.author !== undefined);
  // The line over the passage: the author's own title, or which post a comment is on.
  const heading =
    result.resultType === "comment"
      ? result.post.excerpt && t.commentOn(result.post.excerpt)
      : result.resultType === "post"
        ? result.postTitle
        : null;
  return (
    <Link
      // The server's own permalink for the hit — neither surface builds a URL
      // out of parts any more.
      href={result.permalink}
      onClick={onNavigate}
      {...(option && {
        role: "option",
        id: option.id,
        "aria-selected": option.selected,
        tabIndex: -1,
        onMouseEnter: option.onHover,
      })}
      className={cn(
        "flex items-start gap-3 px-4 py-2.5 hover:bg-surface-2 transition-colors",
        option?.selected && "bg-surface-2",
        className,
      )}
    >
      <Leading result={result} />

      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1 text-sm font-medium text-foreground">
          <span className="truncate">{rich ? (result.author?.name ?? t.anonymous) : result.title}</span>
          <NameBadgeMark
            nameVerified={result.resultType === "user" ? result.user.nameVerified : rich ? result.author?.nameVerified : false}
          />
        </p>
        <p className="flex items-center gap-1.5 text-xs text-subtle-foreground mt-0.5">
          {(result.resultType === "post" || result.resultType === "comment") && (
            <>
              <GroupCover url={result.groupCoverImageUrl} className="w-4 h-4" />
              <span className="truncate">
                {result.resultType === "post" ? t.postInGroup(result.group.name) : t.commentInGroup(result.group.name)}
              </span>
              <Dot />
              <TimeAgo date={result.createdAt} />
            </>
          )}

          {result.resultType === "group" && (
            <>
              <span>{t.group}</span>
              {/* A server older than this field sends none (the web can land first). */}
              {typeof result.memberCount === "number" && (
                <>
                  <Dot />
                  <span className="shrink-0">{memberCountLabel(result.memberCount, locale)}</span>
                </>
              )}
              {result.privacyLevel !== "public_group" && <LockIcon />}
            </>
          )}

          {result.resultType === "event" && (
            <>
              <span>{t.event}</span>
              <Dot />
              <span className="shrink-0">
                {formatShortDateTime(result.startsAt, locale)}
              </span>
              {result.group && (
                <>
                  <Dot />
                  <span className="truncate">{t.inGroup(result.group.name)}</span>
                </>
              )}
              {result.isPrivate && <LockIcon />}
            </>
          )}

          {result.resultType === "user" &&
            (result.sharedGroups ? (
              <>
                <span className="shrink-0">{t.sharedGroups(result.sharedGroups.total)}</span>
                <Dot />
                <span className="truncate">{result.sharedGroups.groups.map((g) => g.name).join(", ")}</span>
              </>
            ) : (
              <span>{t.person}</span>
            ))}
        </p>
        {rich && heading && (
          <p className="text-sm font-medium text-foreground mt-1 truncate">{heading}</p>
        )}
        {rich && (result.snippet || !heading) && (
          <p className="text-sm text-muted-foreground mt-1 line-clamp-2 break-words">
            {result.snippet
              ? snippetRuns(result.snippet).map((run, i) =>
                  run.hit ? (
                    <mark key={i} className="bg-transparent text-foreground font-semibold">
                      {run.text}
                    </mark>
                  ) : (
                    run.text
                  ),
                )
              : result.title}
          </p>
        )}
      </div>
    </Link>
  );
}
