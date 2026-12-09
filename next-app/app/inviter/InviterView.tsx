"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { isThetaError } from "@theta/api-client";
import { EditInviteLinkDialog, useNewInviteLink } from "@/components/NewInviteLinkDialog";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Notice, useNotice } from "@/components/Notice";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import {
  useDeactivateMyInviteLink,
  useMyInviteLinks,
  useMyInviteLinkUrl,
  useSetInviteLinkNotify,
  type MyInviteLink,
} from "@/lib/hooks/useInvites";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/inviter";
import qr from "@/lib/i18n/messages/cQr";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { cn } from "@/components/ui/cn";
import { SWITCH_TRACK_ON } from "@/components/ui/Switch";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/**
 * INVITER EN VEN (OSO-1015; "Inviter til Theta" until open signup,
 * 2026-12-04), the web's alone: the app opens this page too (its own screen,
 * OSO-975, was removed 2026-12-08). Why a link is worth making and one big way
 * to start, then my live links, newest first: each with its personal message,
 * what it recommends and how many came through it. Its ⋯ edits it (the name,
 * the message, the groups), deletes it (asking first) and switches
 * "Giv besked ved tilmelding".
 *
 * "Kan invitere" switched off (OSO-454's kill switch): the links are dead, so
 * nothing to make, copy or edit, and no sentence saying you can — but the
 * list stays, and so do Slet link and the switch.
 */
export function InviterView() {
  const tm = useT(m);
  useTitle(tm.title);
  const { data: me } = useMe();
  const canInvite = !!me?.can.invite;
  const links = useMyInviteLinks();
  const deactivate = useDeactivateMyInviteLink();
  // A dialog, or on a phone its own page (OSO-1532).
  const newLink = useNewInviteLink();
  const [deactivating, setDeactivating] = useState<MyInviteLink | null>(null);
  const [editing, setEditing] = useState<MyInviteLink | null>(null);
  const [notice, setNotice] = useNotice();
  const [deactivateError, setDeactivateError] = useState(false);
  // The frame is there at once — on the tap too (`InviterLoading`). Under it
  // nothing for a second, then the loader, then the page fading in (2026-10-23).
  const page = useLoadGate(!links.isPending && me !== undefined, { once: true });

  return (
    <div className="max-w-[548px] mx-auto px-6 py-10 sm:py-16">
      <div className="flex flex-col gap-10">
      {/* One top, loading or not: it stays put while what is under it arrives.
          Its button works once the page has (and `me`, so the right top). */}
      <InviterTop canInvite={me?.can.invite} onCreate={page.show ? () => newLink.start() : undefined} />
      {!page.show ? (
        <Loader />
      ) : (
        <div className={cn("flex flex-col gap-10", page.fade && "animate-arrive")}>
          {deactivateError && <p role="alert" className="text-sm text-destructive">{tm.couldNotDeactivate}</p>}

          {links.isLoadingError || !links.data ? (
            <p role="alert" className="text-sm text-muted-foreground">{tm.couldNotLoad}</p>
          ) : (
            links.data.length > 0 && (
              <section aria-labelledby="my-invite-links">
                <h2 id="my-invite-links" className="text-sm font-semibold text-muted-foreground pb-4 border-b border-border">
                  {tm.myLinks}
                </h2>
                <ul>
                  {links.data.map((l) => (
                    <LinkRow
                      key={l.id}
                      link={l}
                      canInvite={canInvite}
                      onEdit={() => setEditing(l)}
                      onDeactivate={() => setDeactivating(l)}
                    />
                  ))}
                </ul>
              </section>
            )
          )}
        </div>
      )}
      </div>

      {newLink.dialog}
      {editing && <EditInviteLinkDialog link={editing} onClose={() => setEditing(null)} />}

      <ConfirmDialog
        open={deactivating !== null}
        title={tm.deactivateTitle}
        description={tm.deactivateBody}
        confirmLabel={tm.deactivate}
        pending={deactivate.isPending}
        pendingLabel={tm.deactivating}
        onConfirm={() => {
          if (!deactivating) return;
          setDeactivateError(false);
          deactivate.mutate(deactivating.id, {
            // Said out loud: a row that just vanishes is nothing to a screen reader.
            onSuccess: () => setNotice(tm.deactivated),
            onError: () => setDeactivateError(true),
            onSettled: () => setDeactivating(null),
          });
        }}
        onCancel={() => setDeactivating(null)}
      />
      <Notice notice={notice} />
    </div>
  );
}

/**
 * THE PAGE'S TOP, THE SAME WHILE IT LOADS: the hero for anyone who may invite,
 * and while that is not yet known; the plain title for whom "Kan invitere" is off.
 * `me` is nearly always cached by then; on a cold load with the switch off the
 * hero gives way to the title once, accepted for the rare case it is.
 */
function InviterTop({ canInvite, onCreate }: { canInvite: boolean | undefined; onCreate?: () => void }) {
  const tm = useT(m);
  return canInvite === false ? <PageHeader title={tm.title} /> : <InviteHero onCreate={onCreate} />;
}

/**
 * WHAT A LINK IS FOR, BEFORE THE BUTTON THAT MAKES ONE — the page is often
 * opened by somebody who has never seen an invitation link. Its heading is
 * the page's.
 */
function InviteHero({ onCreate }: { onCreate?: () => void }) {
  const tm = useT(m);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-accent">{tm.heroEyebrow}</p>
        <h1 className="text-2xl font-bold leading-8 text-foreground">{tm.heroTitle}</h1>
        <p className="text-base font-light leading-[26px] text-foreground">{tm.heroBody}</p>
      </div>
      {/* Without `onCreate` (the page still on its way) the button is there, not yet usable. */}
      <Button type="button" size="lg" onClick={onCreate} disabled={!onCreate} className="w-full">
        {tm.createLink}
      </Button>
    </div>
  );
}

/**
 * One link. Kopiér link mints the URL (A9), copies it and shows it. Safari
 * refuses a clipboard write that waited for a request, so the URL stays in a
 * field, and the same button copies it from then on with nothing to wait for.
 * QR-kode (OSO-1543) asks for the same URL, once between the two buttons, and
 * opens it as a code; it copies nothing, so it does not show the field.
 */
function LinkRow({
  link,
  canInvite,
  onEdit,
  onDeactivate,
}: {
  link: MyInviteLink;
  canInvite: boolean;
  onEdit: () => void;
  onDeactivate: () => void;
}) {
  const tm = useT(m);
  const locale = useLocale();
  const mint = useMyInviteLinkUrl();
  const setNotify = useSetInviteLinkNotify();
  const { status, copy } = useCopyToClipboard();
  const [url, setUrl] = useState<string | null>(null);
  // The field appears once the link has been copied; the QR code alone does not show it.
  const [copiedOnce, setCopiedOnce] = useState(false);
  const tq = useT(qr);
  const [showingQr, setShowingQr] = useState(false);
  const groups = link.groups.map((g) => g.name).join(", ");
  const name = link.label ?? (groups || tm.noGroups);
  const titleId = `link-${link.id}-title`;

  /** The URL, asked for once and kept: it is the same every time. */
  const withUrl = (then: (url: string) => void) => {
    if (url) return then(url);
    mint.mutate(link.id, {
      onSuccess: ({ url }) => {
        setUrl(url);
        then(url);
      },
    });
  };

  const copyLink = () =>
    withUrl((url) => {
      setCopiedOnce(true);
      void copy(url);
    });

  const created = new Date(link.createdAt);

  return (
    <li className="py-4 border-b border-border">
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3">
            <p id={titleId} className="min-w-0 truncate text-sm font-semibold text-foreground">{name}</p>
            <time
              dateTime={link.createdAt}
              title={tm.createdOn(created.toLocaleDateString(INTL_TAG[locale]))}
              className="shrink-0 text-xs font-semibold text-subtle-foreground"
            >
              {created.toLocaleDateString(INTL_TAG[locale], { day: "numeric", month: "short", year: "numeric" })}
            </time>
          </div>
          <p className="text-xs font-light text-subtle-foreground">{tm.signups(link.signupCount)}</p>
        </div>
        {link.message && (
          <p className="text-sm font-light text-foreground line-clamp-2 whitespace-pre-line break-words">{link.message}</p>
        )}
        {link.label && groups && (
          <p className="truncate text-xs font-semibold text-subtle-foreground">{groups}</p>
        )}
      </div>

      <div className="mt-4 flex items-stretch gap-1">
        {canInvite && (
          <Button type="button" variant="outline" disabled={mint.isPending} onClick={copyLink} className="h-11 flex-1 gap-2">
            <CopyGlyph />
            <span aria-live="polite">{status === "copied" ? tm.copied : tm.copyLink}</span>
          </Button>
        )}
        {canInvite && (
          <Button
            type="button"
            variant="outline"
            disabled={mint.isPending}
            onClick={() => withUrl(() => setShowingQr(true))}
            className="h-11 flex-1 gap-2"
          >
            <QrGlyph />
            {tq.open}
          </Button>
        )}
        <ActionMenu
          label={tm.linkActions(name)}
          triggerTitle={tm.linkActions(name)}
          className={cn(!canInvite && "ml-auto")}
          triggerClassName="flex h-11 items-center justify-center rounded-control border border-border px-4 text-foreground hover:bg-muted transition-colors"
          triggerContent={<EllipsisGlyph />}
          panelClassName="top-full mt-1 w-80 overflow-hidden"
        >
          {canInvite && (
            <ActionMenuItem onSelect={onEdit}>
              <span className="flex items-center gap-2 font-medium">
                <PenGlyph />
                {tm.edit}
              </span>
            </ActionMenuItem>
          )}
          <ActionMenuItem onSelect={onDeactivate}>
            <span className="flex items-center gap-2 font-medium">
              <span className="text-destructive"><TrashGlyph /></span>
              {tm.deleteLink}
            </span>
          </ActionMenuItem>
          {/* A setting, not an action: it stays open, and reads its state with its name. */}
          <ActionMenuItem
            checked={link.notifySignups}
            keepOpen
            onSelect={() => setNotify.mutate({ linkId: link.id, notifySignups: !link.notifySignups })}
            className="mt-2 border-t border-border bg-surface-2 py-4"
          >
            <span className="flex items-start gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-foreground">{tm.notifySignups}</span>
                <span className="mt-1 block text-xs font-light text-muted-foreground">{tm.notifySignupsHint}</span>
              </span>
              <SwitchLook on={link.notifySignups} />
            </span>
          </ActionMenuItem>
        </ActionMenu>
      </div>

      {setNotify.isError && !isThetaError(setNotify.error, "notFound") && (
        <p role="alert" className="mt-2 text-xs text-destructive">{tm.couldNotSaveNotify}</p>
      )}
      {url && copiedOnce && (
        <Input
          readOnly
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          aria-label={tm.linkLabel}
          className="mt-2 w-full font-mono text-xs"
        />
      )}
      {status === "failed" && <p role="alert" className="mt-1 text-xs text-destructive">{tm.couldNotCopy}</p>}
      {/* Not on a 404: that link was deactivated elsewhere, and the row is about to go. */}
      {mint.isError && !isThetaError(mint.error, "notFound") && (
        <p role="alert" className="mt-1 text-xs text-destructive">{tm.couldNotFetch}</p>
      )}
      {url && showingQr && <QrDialog url={url} name={link.label} onClose={() => setShowingQr(false)} />}
    </li>
  );
}

/**
 * THE SWITCH'S LOOK, inside a menu row that is itself the control (a
 * `menuitemcheckbox`): a button in a button is not allowed, and the row
 * already says on or off. The same track and knob as `ui/Switch`.
 */
function SwitchLook({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
        on ? SWITCH_TRACK_ON : "bg-[#858d9a] dark:bg-[#6b7280]",
        "forced-colors:forced-color-adjust-none forced-colors:outline forced-colors:outline-[color:ButtonText]",
        on ? "forced-colors:bg-[color:Highlight]" : "forced-colors:bg-[color:Canvas]",
      )}
    >
      <span
        className={cn(
          "inline-block h-4 w-4 rounded-full bg-white transition-transform",
          on ? "translate-x-6 forced-colors:bg-[color:HighlightText]" : "translate-x-1 forced-colors:bg-[color:ButtonText]",
        )}
      />
    </span>
  );
}

/* Lucide's glyphs, at the buttons' 16px. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}
const CopyGlyph = () => (
  <Glyph>
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </Glyph>
);
const QrGlyph = () => (
  <Glyph>
    <rect width="5" height="5" x="3" y="3" rx="1" />
    <rect width="5" height="5" x="16" y="3" rx="1" />
    <rect width="5" height="5" x="3" y="16" rx="1" />
    <path d="M21 16h-3a2 2 0 0 0-2 2v3" />
    <path d="M21 21v.01" />
    <path d="M12 7v3a2 2 0 0 1-2 2H7" />
    <path d="M3 12h.01" />
    <path d="M12 3h.01" />
    <path d="M12 16v.01" />
    <path d="M16 12h1" />
    <path d="M21 12v.01" />
    <path d="M12 21v-1" />
  </Glyph>
);
const EllipsisGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </Glyph>
);
const PenGlyph = () => (
  <Glyph>
    <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
  </Glyph>
);
const TrashGlyph = () => (
  <Glyph>
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
  </Glyph>
);

/**
 * INVITER EN VEN BEFORE IT ARRIVES (`NavigationPending`): the page's top as it
 * will stand, there at once, and under it nothing for a second, then the loader.
 */
export function InviterLoading() {
  const { data: me } = useMe();
  return (
    <div className="max-w-[548px] mx-auto px-6 py-10 sm:py-16">
      <div className="flex flex-col gap-10">
        <InviterTop canInvite={me?.can.invite} />
        <Loader />
      </div>
    </div>
  );
}
