"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import { personNameIn } from "@/app/beskeder/participants";
import { Notice, useNotice } from "@/components/Notice";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Avatar } from "@/components/ui/Avatar";
import { ProfileHoverCard } from "@/components/ProfileHoverCard";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { cn } from "@/components/ui/cn";
import { ChevronGlyph, EllipsisGlyph } from "@/components/ui/Glyph";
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
import { getHashVisit, getServerHashVisit, hashOfVisit, subscribeToUrlHash } from "@/lib/urlHash";
import { errorText } from "@/lib/errors";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import share from "@/lib/i18n/messages/groupShare";

/** A refusal the person needs no sentence for: gone already (the list is read again), or the verification sheet says it. */
const quiet = (error: unknown) => isThetaError(error, "notFound") || isThetaError(error, "identityVerificationRequired");

/** The section's own heading: `/kontakter` and a notification of several requests or acceptances land on it (R7). */
export const KONTAKTER_ID = "kontakter";
const SECTION_TITLE = "text-sm font-semibold text-muted-foreground pb-3 border-b border-border";
const REQUESTS = "kontakter-anmodninger";
const MINE = "kontakter-mine";
const SENT = "kontakter-sendt";
const CONTENT = "kontakter-indhold";
/** `history.state.kontakter` while the row is open by its own button. */
const TAPPED = "tapped";
/** Busy, a button keeps its focus (`aria-disabled`, not `disabled`) and only looks it. */
const BUSY = "aria-disabled:opacity-50";
/** A finger's 44px on every button here (as on /inviter). */
const TAP = "min-h-11";
/** Contacts drawn before "Vis alle": a profile is not a list page. A search looks through all of them. */
const FIRST = 20;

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
 *
 * ONE ROW ON A PHONE (R10). Below `lg` the account menu (Gemte opslag,
 * Indstillinger …) comes after this section, so the h2 is a disclosure row,
 * "Kontakter" over "N kontakter, M anmodninger", that opens the same content
 * in place. At `lg` the menu is in the avatar menu and the content is always
 * shown. CSS picks (`lg:hidden`, `max-lg:hidden`), not a width read in JS, so
 * the server's page and the first draw match at every width.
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
  /** The last press's refusal, in the server's words (the 200-request cap's, say). */
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const [term, setTerm] = useState("");
  const [showAll, setShowAll] = useState(false);
  const searchId = useId();
  const page = useLoadGate(!contacts.isPending, { once: true });
  /**
   * Open below `lg`: the address says so. `#kontakter` is the row's state,
   * written by its button (replaced, not pushed: no Back step per press) and
   * by every arrival (`/kontakter`, a notification), so a reload and Back keep
   * it, and an arrival after a close opens it again. The hash is read as a
   * store, so the server's page (closed) and the hydrated one agree.
   */
  const visit = useSyncExternalStore(subscribeToUrlHash, getHashVisit, getServerHashVisit);
  const hash = hashOfVisit(visit);
  /**
   * Its last `#…`: Next 16.4.6 keeps the hash of the address the page was
   * loaded at and adds the new one after it, so `/kontakter` again after a
   * load at `#kontakter` gives `#kontakter#kontakter` (tidied below).
   */
  const open = hash.slice(hash.lastIndexOf("#")) === `#${KONTAKTER_ID}`;
  /**
   * Opened by its own button, the entry says so (`TAPPED`): a reload or Back
   * to it is no arrival to jump to. A new object, not `history.state`: Next's
   * patch of `replaceState` lets a state with its `__NA` by untouched, and its
   * router kept the old address; given one without, it updates its address
   * and writes its own keys in beside ours.
   */
  const toggle = () => {
    const { pathname, search } = window.location;
    window.history.replaceState(open ? {} : { kontakter: TAPPED }, "", pathname + search + (open ? "" : `#${KONTAKTER_ID}`));
  };

  // Arrived by `#kontakter` (`/kontakter`, a notification): the browser's own
  // jump missed a section drawn after the profile landed. So jump once its
  // contacts are drawn (or their failure), when the page is long enough for
  // the heading to reach the top, and take focus there for a keyboard or a
  // screen reader. Once per arrival: a later read of the list is none, a
  // `#kontakter` the row's own button wrote is none (then or after a reload or
  // Back, which keep the browser's own scroll), and one after a close is.
  const heading = useRef<HTMLHeadingElement>(null);
  /** The visit last jumped to (or let pass): `null` while closed. */
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    // A doubled hash: one `#kontakter` again, by a new state (as `toggle`, so
    // Next takes the address) with no mark, so it is an arrival. Its jump
    // comes with the store's next read.
    if (open && hash !== `#${KONTAKTER_ID}`) {
      const { pathname, search } = window.location;
      window.history.replaceState({}, "", `${pathname}${search}#${KONTAKTER_ID}`);
      jumped.current = null;
      return;
    }
    if (!page.show) return;
    if (!open) {
      jumped.current = null;
      return;
    }
    if (jumped.current === visit) return;
    const first = jumped.current === null;
    jumped.current = visit;
    // Only as it opens: a link to `#kontakter` clicked again later is an arrival.
    if (first && window.history.state?.kontakter === TAPPED) return;
    heading.current?.scrollIntoView();
    heading.current?.focus({ preventScroll: true });
  }, [page.show, open, visit, hash]);

  /** "Vis alle" goes as it is pressed: focus to the first row it showed, the 21st. */
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    const id = revealed.current;
    revealed.current = null;
    if (id !== null) document.querySelector(`[data-row="c${id}"]`)?.closest("li")?.querySelector("a")?.focus();
  }, [showAll]);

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
    const row = target.row && document.querySelector<HTMLElement>(`[data-row="${target.row}"] button`);
    (row || document.getElementById(target.section) || document.getElementById(MINE))?.focus();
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
  const shown = needle || showAll ? matching : matching.slice(0, FIRST);
  const nothingYet = !!data && data.contacts.length === 0;
  const incomingKeys = data?.incoming.map((r) => `r${r.id}`) ?? [];
  const outgoingKeys = data?.outgoing.map((r) => `s${r.id}`) ?? [];
  // All that match, not only the 20 drawn: the 20th removed, the focus goes to the 21st, which slides in.
  const contactKeys = matching.map((c) => `c${c.user.id}`);
  const waiting = data?.incoming.length ?? 0;

  return (
    // Named by its title alone: below `lg` the h2 also says the counts.
    <section aria-label={t.title} hidden={hidden} className="bg-surface rounded-2xl border border-border shadow-sm lg:p-5">
      <h2 ref={heading} id={KONTAKTER_ID} tabIndex={-1} className="scroll-mt-20 font-semibold text-foreground outline-none">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={CONTENT}
          onClick={toggle}
          className="flex min-h-11 w-full items-center gap-3 rounded-2xl px-5 py-4 text-left lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1">
            <span className="block">
              {t.title}
              {/* Heard, not seen; in line, as `sr-only`'s absolute box is read as a block, with a space before the comma. */}
              {data && <span className="[clip-path:inset(50%)] whitespace-nowrap">,</span>}
            </span>{" "}
            {/* Its line kept while the counts load: nothing below moves when they come. */}
            <span className="block min-h-5 text-sm font-normal text-muted-foreground">
              {data && t.summary(data.contacts.length, waiting)}
            </span>
          </span>
          {/* For the eye: the line above says it in words. */}
          {waiting > 0 && (
            <span
              aria-hidden
              className="flex min-h-6 min-w-6 items-center justify-center rounded-full border border-transparent bg-primary px-1.5 text-xs font-semibold text-primary-foreground"
            >
              {waiting}
            </span>
          )}
          <span className={cn("text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")}>
            <ChevronGlyph />
          </span>
        </button>
        <span className="max-lg:hidden">{t.title}</span>
      </h2>
      <div id={CONTENT} className={cn("flex flex-col gap-8 max-lg:px-5 max-lg:pb-5 lg:mt-5", !open && "max-lg:hidden")}>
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
                  {data.incoming.map((r) => {
                    return (
                      <PersonRow key={r.id} rowKey={`r${r.id}`} user={r.user} line={t.wantsToBeContact(name(r.user))} stacked>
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
                      {shown.map((c) => (
                        <PersonRow key={c.user.id} rowKey={`c${c.user.id}`} user={c.user}>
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
                  {shown.length < matching.length && (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(TAP, "mt-3 w-full")}
                      onClick={() => {
                        revealed.current = matching[shown.length].user.id;
                        setShowAll(true);
                      }}
                    >
                      {t.showAll(matching.length)}
                    </Button>
                  )}
                </>
              )}
            </section>

            {data.outgoing.length > 0 && (
              <section aria-labelledby={SENT}>
                <h3 id={SENT} tabIndex={-1} className={SECTION_TITLE}>
                  {t.sent}
                </h3>
                <ul>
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
  children,
}: {
  user: UserSummary;
  /** Its buttons' address, for focus when a row beside it goes. */
  rowKey: string;
  line?: string;
  /** Two buttons beside a sentence: under it on a narrow phone, in line from `sm`. */
  stacked?: boolean;
  children: ReactNode;
}) {
  const locale = useLocale();
  const name = personNameIn(locale)(user);
  return (
    <li
      className={cn(
        "flex gap-3 py-3 border-b border-border",
        stacked ? "flex-col sm:flex-row sm:items-center" : "items-center",
      )}
    >
      {/* The profile card opens on the face and name, as in every other list of
          people: not on the empty width between them and the buttons. */}
      <div className="flex min-w-0 flex-1">
        <ProfileHoverCard userId={user.id} className="min-w-0">
          <Link href={`/profil/${user.id}`} className="flex min-h-11 min-w-0 items-center gap-3 rounded-lg hover:underline">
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
        </ProfileHoverCard>
      </div>
      {/* Stacked, the buttons start under the name: the face's 40px and the gap. */}
      <div data-row={rowKey} className={cn("flex shrink-0 items-center gap-2", stacked && "pl-[52px] sm:pl-0")}>
        {children}
      </div>
    </li>
  );
}
