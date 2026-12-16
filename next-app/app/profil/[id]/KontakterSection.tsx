"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import { personNameIn } from "@/app/beskeder/participants";
import { Notice, useNotice } from "@/components/Notice";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { cn } from "@/components/ui/cn";
import { ChevronGlyph, EllipsisGlyph } from "@/components/ui/Glyph";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import type { UserSummary } from "@/lib/api/messages";
import { useQueryClient } from "@tanstack/react-query";
import {
  myContactsKey,
  useAcceptContactRequest,
  useDeclineContactRequest,
  useMyContacts,
  useRemoveContact,
  useWithdrawContactRequest,
} from "@/lib/hooks/useContacts";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { errorText } from "@/lib/errors";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import share from "@/lib/i18n/messages/groupShare";

/** A refusal the person needs no sentence for: gone already (the list is read again), or the verification sheet says it. */
const quiet = (error: unknown) => isThetaError(error, "notFound") || isThetaError(error, "identityVerificationRequired");

/** The section's own heading: `/kontakter` and every contact notification land on it (R7). */
export const KONTAKTER_ID = "kontakter";
const SECTION_TITLE = "text-sm font-semibold text-muted-foreground pb-3 border-b border-border";
const REQUESTS = "kontakter-anmodninger";
const MINE = "kontakter-mine";
const SENT = "kontakter-sendt";
const SENT_LIST = "kontakter-sendt-liste";
/** Busy, a button keeps its focus (`aria-disabled`, not `disabled`) and only looks it. */
const BUSY = "aria-disabled:opacity-50";
/** A finger's 44px on every button here (as on /inviter). */
const TAP = "min-h-11";
/**
 * SHORT ON A PHONE (R9). Below `lg` the account menu (Gemte opslag,
 * Indstillinger …) comes after this section, so it keeps to 3 requests, 5
 * contacts and Sendt folded; at `lg` the menu is in the avatar menu, and it
 * draws 20 contacts, every request and Sendt open. CSS decides which rows are
 * seen (`max-lg:hidden`), not a width read in JS: the server's page and the
 * first draw are the same at every width. A search looks through all
 * contacts and shows every match.
 */
const FIRST = 20;
const PHONE_CONTACTS = 5;
const PHONE_REQUESTS = 3;
/** A row past the phone's few, not yet shown with "Vis alle". */
const pastPhone = (i: number, cap: number, open: boolean) => !open && i >= cap && "max-lg:hidden";

/** The row after this one, or the one before when it was the last: where focus goes once it is gone. */
function neighbour(keys: string[], key: string): string | null {
  const at = keys.indexOf(key);
  return keys[at + 1] ?? keys[at - 1] ?? null;
}

/**
 * KONTAKTER (OSO-2340, spec D11, R7 and R8), on your own profile under its
 * card, and only there: `/kontakter` redirects here. Top to bottom: the
 * requests waiting on you, your contacts A-Å with a search, and "Sendt", the
 * requests of yours not yet answered. Only you see any of it. Del din profil
 * is the button beside Redigér (`ShareProfileButton`). The profile has the
 * page's h1; this is an h2, its parts h3.
 */
export function KontakterSection({ hidden = false }: {
  /**
   * While the profile is edited: hidden, not unmounted, as `#kontakter` is
   * still in the address and a section mounted again would jump to itself.
   */
  hidden?: boolean;
}) {
  const t = useT(m);
  const ts = useT(share);
  const router = useRouter();
  const locale = useLocale();
  const name = personNameIn(locale);
  const contacts = useMyContacts();
  const queryClient = useQueryClient();
  const accept = useAcceptContactRequest();
  const decline = useDeclineContactRequest();
  const withdraw = useWithdrawContactRequest();
  const remove = useRemoveContact();
  const [removing, setRemoving] = useState<UserSummary | null>(null);
  /** One press at a time, from the first click: `isPending` is drawn a tick late, and a double click sent two. */
  const lock = useSubmitLock();
  /** The last press's refusal, in the server's words (the 50-request cap's, say). */
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const [term, setTerm] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [allRequests, setAllRequests] = useState(false);
  /** Sendt, unfolded below `lg` (open at `lg` whatever this says). */
  const [sentOpen, setSentOpen] = useState(false);
  const searchId = useId();
  const page = useLoadGate(!contacts.isPending, { once: true });

  // Arrived by `#kontakter` (`/kontakter`, a notification): the browser's own
  // jump missed a section drawn after the profile landed. So jump once its
  // contacts are drawn (or their failure), when the page is long enough for
  // the heading to reach the top, and take focus there for a keyboard or a
  // screen reader. Once per arrival.
  const heading = useRef<HTMLHeadingElement>(null);
  const landed = useRef(false);
  useEffect(() => {
    if (!page.show || landed.current) return;
    landed.current = true;
    if (window.location.hash !== `#${KONTAKTER_ID}`) return;
    heading.current?.scrollIntoView();
    heading.current?.focus({ preventScroll: true });
  }, [page.show]);

  /**
   * "Vis alle" goes as it is pressed: focus to the first row it showed. Each
   * width has its own button, so the one pressed says which: the 6th contact
   * on a phone, the 21st at `lg`, the 4th request.
   */
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    const key = revealed.current;
    revealed.current = null;
    if (key !== null) document.querySelector(`[data-row="${key}"]`)?.closest("li")?.querySelector("a")?.focus();
  }, [showAll, allRequests]);
  const reveal = (key: string, show: () => void) => {
    revealed.current = key;
    show();
  };

  /**
   * WHERE FOCUS GOES WHEN ITS ROW LEAVES. A row answered (accepted, declined,
   * withdrawn, removed) is gone once the list is read again, and the button
   * that had focus with it: focus would fall to the page. So the next row's
   * first button takes it (the one before, on the last row), the section's
   * heading when the section is empty, or "Dine kontakter" when it went too.
   * Not while the remove dialog is open: it hands focus back as it closes,
   * to a ⋯ that is gone, and this follows.
   *
   * Only for the press that changed the list: one that changed nothing (a
   * refusal, a read that came back the same) drops its claim when it settles,
   * or a later, unrelated read would take focus to a heading.
   */
  const refocus = useRef<{ section: string; row: string | null } | null>(null);
  useEffect(() => {
    const target = refocus.current;
    if (!target || removing) return;
    refocus.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    // A row or heading a phone does not draw takes no focus: then the next in line.
    const row = target.row ? document.querySelector<HTMLElement>(`[data-row="${target.row}"] button`) : null;
    for (const to of [row, document.getElementById(target.section), document.getElementById(MINE)]) {
      to?.focus();
      if (to && document.activeElement === to) break;
    }
  }, [contacts.data, removing]);

  /** One handler for every row's answer: said out loud, as a row that just vanishes is nothing to a screen reader. */
  const handlers = (done: string, section: string, row: string | null) => {
    refocus.current = { section, row };
    const before = contacts.data;
    setFailed(null);
    return {
      onSuccess: () => setNotice(done),
      onError: (error: unknown) => setFailed(quiet(error) ? null : errorText(error, t.actionFailed)),
      // After the read again (`useContacts`): the same list is no change to follow.
      onSettled: () => {
        if (queryClient.getQueryData(myContactsKey) === before) refocus.current = null;
      },
    };
  };
  /** Drawn busy while a press is on its way (`lock` is what stops a second). */
  const busy = accept.isPending || decline.isPending || withdraw.isPending || remove.isPending;

  const data = contacts.data;
  const needle = term.trim().toLocaleLowerCase(locale);
  const matching = data?.contacts.filter((c) => !needle || name(c.user).toLocaleLowerCase(locale).includes(needle)) ?? [];
  const everyContact = !!needle || showAll;
  const shown = everyContact ? matching : matching.slice(0, FIRST);
  const nothingYet = !!data && data.contacts.length === 0;
  const incomingKeys = data?.incoming.map((r) => `r${r.id}`) ?? [];
  const outgoingKeys = data?.outgoing.map((r) => `s${r.id}`) ?? [];
  // All that match, not only the 20 drawn: the 20th removed, the focus goes to
  // the 21st, which slides in (on a phone, the 6th into the 5th's place).
  const contactKeys = matching.map((c) => `c${c.user.id}`);

  return (
    <section aria-labelledby={KONTAKTER_ID} hidden={hidden} className="bg-surface rounded-2xl border border-border p-5 shadow-sm">
      <h2 ref={heading} id={KONTAKTER_ID} tabIndex={-1} className="scroll-mt-20 mb-5 font-semibold text-foreground outline-none">
        {t.title}
      </h2>
      <div className="flex flex-col gap-8">
        {!page.show ? (
          <Loader />
        ) : !data ? (
          <div className="flex items-center justify-between gap-3">
            <p role="alert" className="text-sm text-destructive">
              {t.loadFailed}
            </p>
            <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void contacts.refetch()}>
              {ts.retry}
            </Button>
          </div>
        ) : (
          <div className={cn("flex flex-col gap-8", page.fade && "animate-arrive")}>
            {failed && (
              <p role="alert" className="text-sm text-destructive">
                {failed}
              </p>
            )}

            {data.incoming.length > 0 && (
              <section aria-labelledby={REQUESTS}>
                <h3 id={REQUESTS} tabIndex={-1} className={SECTION_TITLE}>
                  {t.requests}
                </h3>
                <ul>
                  {data.incoming.map((r, i) => {
                    return (
                      <PersonRow
                        key={r.id}
                        rowKey={`r${r.id}`}
                        user={r.user}
                        line={t.wantsToBeContact(name(r.user))}
                        stacked
                        className={pastPhone(i, PHONE_REQUESTS, allRequests)}
                      >
                        <Button
                          size="sm"
                          aria-disabled={busy || undefined}
                          className={cn(BUSY, TAP)}
                          aria-label={t.acceptFrom(name(r.user))}
                          onClick={() => {
                            if (busy) return;
                            const { onSuccess, ...rest } = handlers(t.accepted(name(r.user)), REQUESTS, neighbour(incomingKeys, `r${r.id}`));
                            // Said only when the answer is "contact": anything else is no news.
                            lock(() => accept.mutateAsync(r.id, { ...rest, onSuccess: (rel) => rel.state === "contact" && onSuccess() }));
                          }}
                        >
                          {t.accept}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-disabled={busy || undefined}
                          className={cn(BUSY, TAP)}
                          aria-label={t.declineFrom(name(r.user))}
                          onClick={() =>
                            !busy &&
                            lock(() => decline.mutateAsync(r.id, handlers(t.declined, REQUESTS, neighbour(incomingKeys, `r${r.id}`))))
                          }
                        >
                          {t.decline}
                        </Button>
                      </PersonRow>
                    );
                  })}
                </ul>
                {!allRequests && data.incoming.length > PHONE_REQUESTS && (
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(TAP, "mt-3 w-full lg:hidden")}
                    onClick={() => reveal(`r${data.incoming[PHONE_REQUESTS].id}`, () => setAllRequests(true))}
                  >
                    {t.showAllRequests(data.incoming.length)}
                  </Button>
                )}
              </section>
            )}

            <section aria-labelledby={MINE}>
              <h3 id={MINE} tabIndex={-1} className={SECTION_TITLE}>
                {t.yourContacts}
              </h3>
              {nothingYet ? (
                <div className="pt-4 flex flex-col gap-1">
                  <p className="text-sm font-semibold text-foreground">{t.emptyTitle}</p>
                  <p className="text-sm text-muted-foreground">{t.emptyBody}</p>
                </div>
              ) : (
                <>
                  <p className="pt-3 text-xs text-muted-foreground">{t.intro}</p>
                  <Input
                    id={searchId}
                    type="search"
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    aria-label={t.search}
                    placeholder={t.search}
                    className="mt-3 h-11 w-full"
                  />
                  {/* Mounted before it has words, so the words are read out when they come. */}
                  <p role="status" className="pt-4 text-sm text-muted-foreground empty:hidden">
                    {shown.length === 0 ? t.noMatch : ""}
                  </p>
                  {shown.length > 0 && (
                    <ul>
                      {shown.map((c, i) => (
                        <PersonRow
                          key={c.user.id}
                          rowKey={`c${c.user.id}`}
                          user={c.user}
                          className={pastPhone(i, PHONE_CONTACTS, everyContact)}
                        >
                          <ActionMenu
                            label={t.contactActions(name(c.user))}
                            triggerTitle={t.contactActions(name(c.user))}
                            triggerClassName="flex h-11 w-11 items-center justify-center rounded-control border border-border text-foreground hover:bg-muted transition-colors"
                            triggerContent={<EllipsisGlyph />}
                            panelClassName="top-full mt-1 w-56"
                          >
                            <ActionMenuItem onSelect={() => router.push(`/beskeder/ny?til-id=${c.user.id}`)}>
                              {t.sendMessage}
                            </ActionMenuItem>
                            <ActionMenuItem destructive onSelect={() => setRemoving(c.user)}>
                              {t.removeContact}
                            </ActionMenuItem>
                          </ActionMenu>
                        </PersonRow>
                      ))}
                    </ul>
                  )}
                  {/* One button per width, each where its rows end: the one pressed says where focus goes. */}
                  {!everyContact && matching.length > PHONE_CONTACTS && (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(TAP, "mt-3 w-full lg:hidden")}
                      onClick={() => reveal(`c${matching[PHONE_CONTACTS].user.id}`, () => setShowAll(true))}
                    >
                      {t.showAll(matching.length)}
                    </Button>
                  )}
                  {shown.length < matching.length && (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(TAP, "mt-3 w-full max-lg:hidden")}
                      onClick={() => reveal(`c${matching[FIRST].user.id}`, () => setShowAll(true))}
                    >
                      {t.showAll(matching.length)}
                    </Button>
                  )}
                </>
              )}
            </section>

            {data.outgoing.length > 0 && (
              <section aria-labelledby={SENT}>
                {/* At `lg`, the heading; below it, the heading is a fold's button, "Sendt (N)" (R9). */}
                <h3 id={SENT} tabIndex={-1} className={cn(SECTION_TITLE, "max-lg:hidden")}>
                  {t.sent}
                </h3>
                <h3 className="lg:hidden">
                  <button
                    type="button"
                    aria-expanded={sentOpen}
                    aria-controls={SENT_LIST}
                    onClick={() => setSentOpen((open) => !open)}
                    className={cn(
                      TAP,
                      "flex w-full items-center justify-between gap-3 rounded-lg px-1 text-left text-sm font-semibold text-muted-foreground border-b border-border high-contrast:border high-contrast:border-foreground",
                      BUTTON_EDGE,
                    )}
                  >
                    {`${t.sent} (${data.outgoing.length})`}
                    <span className={cn("transition-transform duration-200 motion-reduce:transition-none", sentOpen && "rotate-180")}>
                      <ChevronGlyph />
                    </span>
                  </button>
                </h3>
                <ul id={SENT_LIST} className={cn(!sentOpen && "max-lg:hidden")}>
                  {data.outgoing.map((r) => (
                    <PersonRow key={r.id} rowKey={`s${r.id}`} user={r.user} stacked>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-disabled={busy || undefined}
                        className={cn(BUSY, TAP)}
                        aria-label={t.withdrawTo(name(r.user))}
                        onClick={() =>
                          !busy && lock(() => withdraw.mutateAsync(r.id, handlers(t.withdrawn, SENT, neighbour(outgoingKeys, `s${r.id}`))))
                        }
                      >
                        {t.withdraw}
                      </Button>
                    </PersonRow>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? t.removeTitle(name(removing)) : ""}
        description={removing ? t.removeBody(name(removing)) : undefined}
        confirmLabel={t.remove}
        pending={remove.isPending}
        pendingLabel={t.removing}
        onConfirm={() => {
          if (!removing) return;
          const who = removing;
          const { onSettled, ...rest } = handlers(t.removed(name(who)), MINE, neighbour(contactKeys, `c${who.id}`));
          lock(() =>
            remove.mutateAsync(who.id, {
              ...rest,
              onSettled: () => {
                onSettled();
                setRemoving(null);
              },
            }),
          );
        }}
        onCancel={() => setRemoving(null)}
      />
      <Notice notice={notice} />
    </section>
  );
}

/** A person: their face and name to their profile, a line under it, and what may be done on the right. */
function PersonRow({
  user,
  rowKey,
  line,
  stacked = false,
  className,
  children,
}: {
  user: UserSummary;
  /** Its buttons' address, for focus when a row beside it goes. */
  rowKey: string;
  line?: string;
  /** Two buttons beside a sentence: under it on a narrow phone, in line from `sm`. */
  stacked?: boolean;
  /** `max-lg:hidden` on a row past a phone's few. */
  className?: string | false;
  children: ReactNode;
}) {
  const locale = useLocale();
  const name = personNameIn(locale)(user);
  return (
    <li
      className={cn(
        "flex gap-3 py-3 border-b border-border",
        stacked ? "flex-col sm:flex-row sm:items-center" : "items-center",
        className,
      )}
    >
      <Link href={`/profil/${user.id}`} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg hover:underline">
        <Avatar url={user.avatar.small} name={name} alt="" size="md" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-foreground">{name}</span>
          {/* Seen, not read: it says the name again, which the link is already called. */}
          {line && (
            <span aria-hidden className="block text-xs text-muted-foreground">
              {line}
            </span>
          )}
        </span>
      </Link>
      {/* Stacked, the buttons start under the name: the face's 40px and the gap. */}
      <div data-row={rowKey} className={cn("flex shrink-0 items-center gap-2", stacked && "pl-[52px] sm:pl-0")}>
        {children}
      </div>
    </li>
  );
}
