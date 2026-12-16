"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import { personNameIn } from "@/app/beskeder/participants";
import { ShareButton } from "@/components/ShareButton";
import { Notice, useNotice } from "@/components/Notice";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { PageHeader } from "@/components/ui/PageHeader";
import { cn } from "@/components/ui/cn";
import { EllipsisGlyph } from "@/components/ui/Glyph";
import type { UserSummary } from "@/lib/api/messages";
import { useQueryClient } from "@tanstack/react-query";
import {
  myContactsKey,
  useAcceptContactRequest,
  useContactLink,
  useDeclineContactRequest,
  useMyContacts,
  useRemoveContact,
  useReplaceContactLink,
  useWithdrawContactRequest,
} from "@/lib/hooks/useContacts";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { SignInToSee } from "@/components/SignInToSee";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { errorText } from "@/lib/errors";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import share from "@/lib/i18n/messages/groupShare";
import qr from "@/lib/i18n/messages/cQr";
import inviter from "@/lib/i18n/messages/inviter";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/** A refusal the person needs no sentence for: gone already (the list is read again), or the verification sheet says it. */
const quiet = (error: unknown) => isThetaError(error, "notFound") || isThetaError(error, "identityVerificationRequired");

const SECTION_TITLE = "text-sm font-semibold text-muted-foreground pb-3 border-b border-border";
const REQUESTS = "kontakter-anmodninger";
const MINE = "kontakter-mine";
const SENT = "kontakter-sendt";
/** Busy, a button keeps its focus (`aria-disabled`, not `disabled`) and only looks it. */
const BUSY = "aria-disabled:opacity-50";
/** A finger's 44px on every button here (as on /inviter). */
const TAP = "min-h-11";

/** The row after this one, or the one before when it was the last: where focus goes once it is gone. */
function neighbour(keys: string[], key: string): string | null {
  const at = keys.indexOf(key);
  return keys[at + 1] ?? keys[at - 1] ?? null;
}

/**
 * KONTAKTER (OSO-2340, spec D11), under the profile menu. Top to bottom: your
 * personal link, the requests waiting on you, your contacts A-Å with a search,
 * and "Sendt", the requests of yours not yet answered. Only you see any of it.
 *
 * The app shows this page in a WebView until its own screen (OSO-2341).
 */
export function KontakterView() {
  const t = useT(m);
  const ts = useT(share);
  useTitle(t.title);
  const router = useRouter();
  const locale = useLocale();
  const name = personNameIn(locale);
  const { data: me } = useMe();
  const signedIn = useSignedIn();
  // Not asked signed out: the 401 is no news. Asked while that is not known
  // (`/me` failed, or still on its way), so a failure still says "Prøv igen".
  const contacts = useMyContacts({ enabled: signedIn !== false });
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
  const searchId = useId();
  const page = useLoadGate(!contacts.isPending, { once: true });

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
  // Read-only (mandatory verification, not verified): the link is a write the server refuses, so it is not asked for.
  // Not known yet (`/me` not here): not asked either, or a refusal would open the verification sheet unasked.
  const { readOnly, verification } = useVerificationGate();

  const data = contacts.data;
  const needle = term.trim().toLocaleLowerCase(locale);
  const shown = data?.contacts.filter((c) => !needle || name(c.user).toLocaleLowerCase(locale).includes(needle)) ?? [];
  const nothingYet = !!data && data.contacts.length === 0;
  const incomingKeys = data?.incoming.map((r) => `r${r.id}`) ?? [];
  const outgoingKeys = data?.outgoing.map((r) => `s${r.id}`) ?? [];
  const contactKeys = shown.map((c) => `c${c.user.id}`);

  return (
    <div className="max-w-[548px] mx-auto px-6 py-10 sm:py-16">
      <PageHeader title={t.title} />
      <div className="flex flex-col gap-10">
        {me?.can.invite && verification && !readOnly && <YourLink />}

        {signedIn === false ? (
          // Signed out: a way in, not "Prøv igen".
          <SignInToSee what={t.signInToSeeWhat} className="py-0 text-left" />
        ) : !page.show ? (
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
          <div className={cn("flex flex-col gap-10", page.fade && "animate-arrive")}>
            {failed && (
              <p role="alert" className="text-sm text-destructive">
                {failed}
              </p>
            )}

            {data.incoming.length > 0 && (
              <section aria-labelledby={REQUESTS}>
                <h2 id={REQUESTS} tabIndex={-1} className={SECTION_TITLE}>
                  {t.requests}
                </h2>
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
              <h2 id={MINE} tabIndex={-1} className={SECTION_TITLE}>
                {t.yourContacts}
              </h2>
              {nothingYet ? (
                <div className="pt-4 flex flex-col gap-1">
                  <p className="text-sm font-semibold text-foreground">{t.emptyTitle}</p>
                  <p className="text-sm text-muted-foreground">{t.intro}</p>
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
                </>
              )}
            </section>

            {data.outgoing.length > 0 && (
              <section aria-labelledby={SENT}>
                <h2 id={SENT} tabIndex={-1} className={SECTION_TITLE}>
                  {t.sent}
                </h2>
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
    </div>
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

/**
 * YOUR LINK (D3): the newest live personal link, made on the spot for
 * somebody without one. Kopiér, Del and the QR code; "Udskift linket" quiet
 * under them, behind a question. Several links with names, messages and
 * groups are "Inviter en ven"'s.
 */
function YourLink() {
  const t = useT(m);
  const ts = useT(share);
  const tq = useT(qr);
  const ti = useT(inviter);
  const shown = useContactLink(true);
  const replace = useReplaceContactLink();
  const { statusOf, copy } = useCopyToClipboard();
  const [replacing, setReplacing] = useState(false);
  const [showingQr, setShowingQr] = useState(false);
  const ids = useId();
  // Being replaced, the old URL is on its way out: nothing is shown until the new one is here.
  const url = replace.isPending ? null : (shown.data?.url ?? null);
  const failed = !shown.isFetching && !replace.isPending && !url && (shown.isError || replace.isError);
  const error = replace.isError ? replace.error : shown.error;
  /** A 403 (may not invite, not verified) stays true however often it is asked: no "Prøv igen" for it. */
  const refused = isThetaError(error) && error.status === 403;
  /** What a failure says when the server said nothing (offline, say): a failed Udskift is not a failed read. */
  const fallback = replace.isError ? t.replaceFailed : ts.linkFailed;
  // Keyed by the URL: "Kopieret!" was about the old link, and goes with it.
  const status = statusOf(url);

  return (
    <section aria-labelledby={`${ids}-title`} className="flex flex-col gap-3">
      <h2 id={`${ids}-title`} className="text-base font-semibold text-foreground">
        {t.yourLink}
      </h2>
      <p className="text-sm text-muted-foreground">{t.linkIntro}</p>

      {failed ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">
            {refused ? errorText(error, fallback) : fallback}
          </p>
          {!refused && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn("shrink-0", TAP)}
              onClick={() => {
                replace.reset();
                void shown.refetch();
              }}
            >
              {ts.retry}
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <Input
              readOnly
              aria-label={t.linkLabel}
              value={url ?? ""}
              placeholder={ts.fetchingLink}
              onFocus={(e) => e.currentTarget.select()}
              className="h-11 min-w-0 flex-1 font-mono text-sm"
            />
            <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={!url} onClick={() => url && void copy(url, url)}>
              <span aria-live="polite">{status === "copied" ? ts.copied : ts.copy}</span>
            </Button>
          </div>
          {status === "failed" && (
            <p role="alert" className="text-sm text-destructive">
              {ts.copyFailed}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {url ? (
              <ShareButton label={t.share} title={t.yourLink} url={url} variant="primary" size="md" className={cn("flex", TAP)} />
            ) : (
              <Button type="button" className={TAP} disabled>
                {t.share}
              </Button>
            )}
            <Button type="button" variant="outline" className={TAP} disabled={!url} onClick={() => setShowingQr(true)}>
              {tq.open}
            </Button>
            {/* Out of the way and quiet: rarely needed. Waiting for the new
                link it keeps its focus (`aria-disabled`): the question's
                dialog hands focus back to it as it closes. */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-disabled={!url || undefined}
              className={cn("ml-auto text-muted-foreground underline underline-offset-2", BUSY, TAP)}
              onClick={() => url && setReplacing(true)}
            >
              {t.replaceLink}
            </Button>
          </div>
        </>
      )}

      {/* A failed replace says so even with the old link still shown (it may be dead now). */}
      {replace.isError && url && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(replace.error, t.replaceFailed)}
        </p>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {replace.isSuccess ? t.replaced : null}
      </p>
      <p className="text-sm text-muted-foreground">
        {t.moreLinks}{" "}
        <Link href="/inviter" className="text-primary underline underline-offset-2">
          {ti.title}
        </Link>
      </p>

      {url && showingQr && <QrDialog url={url} name={t.qrName} onClose={() => setShowingQr(false)} />}
      <ConfirmDialog
        open={replacing}
        title={t.replaceTitle}
        description={t.replaceBody}
        confirmLabel={t.replaceLink}
        onConfirm={() => {
          setReplacing(false);
          if (!replace.isPending) replace.mutate();
        }}
        onCancel={() => setReplacing(false)}
      />
    </section>
  );
}
