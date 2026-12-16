"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError, type UserProfile } from "@theta/api-client";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/components/ui/cn";
import { Glyph } from "@/components/ui/Glyph";
import { Notice, useNotice } from "@/components/Notice";
import { errorText } from "@/lib/errors";
import {
  useAcceptContactRequest,
  useDeclineContactRequest,
  useRemoveContact,
  useSendContactRequest,
  useWithdrawContactRequest,
} from "@/lib/hooks/useContacts";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import { openVerificationSheet } from "@/lib/verificationSheet";

export type ContactState = "none" | "outgoing" | "incoming" | "contact";

/** Busy, a button keeps its focus (`aria-disabled`, not `disabled`) and only looks it. */
const BUSY = "aria-disabled:opacity-50";

/** A finger's 44px, as on /inviter. */
const TAP = "min-h-11";

/** The outline button's look, for the two states whose button opens a menu. */
const MENU_TRIGGER =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control border border-border px-4 py-1.5 text-sm font-medium text-foreground hover:bg-muted transition-colors";

/**
 * THE PROFILE'S CONTACT BUTTON (OSO-2340, spec D12), on somebody else's
 * profile: the viewer's own relation to them, as `GET /users/{id}` says it.
 *
 *   none      "Tilføj som kontakt": a request (or accepting theirs)
 *   outgoing  "Anmodning sendt", its ⋯ "Træk tilbage". A request they
 *             declined reads the same, on purpose (D6)
 *   incoming  "Accepter anmodning" and "Afvis"; only "Afvis" when the
 *             sender can no longer be a contact (`canAccept`, a vouch since)
 *   contact   "Kontakt ✓", its ⋯ "Fjern som kontakt", asking first
 *
 * Sending and accepting are for verified people only, whatever the date of
 * mandatory verification (D6): known unverified, the press opens the
 * verification sheet instead; not yet known, the server's `403
 * identityVerificationRequired` opens it (`lib/verificationSheet.ts`).
 */
export function ContactButton({
  userId,
  name,
  state,
  requestId,
  canAccept = true,
}: {
  userId: number;
  name: string;
  state: ContactState;
  requestId: number | null;
  canAccept?: boolean;
}) {
  const t = useT(m);
  const { verification, intercept } = useVerificationGate();
  const queryClient = useQueryClient();
  const send = useSendContactRequest();
  const accept = useAcceptContactRequest();
  const decline = useDeclineContactRequest();
  const withdraw = useWithdrawContactRequest();
  const remove = useRemoveContact();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What a press did, said out loud: the new button taking focus says the state, not what happened. */
  const [notice, setNotice] = useNotice();
  /** One press at a time, from the first click: `busy` is drawn a tick late, and a double click sent two. */
  const lock = useSubmitLock();
  const busy = send.isPending || accept.isPending || decline.isPending || withdraw.isPending || remove.isPending;

  /**
   * FOCUS FOLLOWS THE PRESS. A new state swaps the control that had focus for
   * another one (Tilføj → Anmodning sendt), and focus would fall to the page:
   * so once a press has been answered, the new state's first control takes it.
   * Not while the remove dialog is open: it hands focus back as it closes, to
   * a "Kontakt" that is gone, and this follows.
   */
  const box = useRef<HTMLDivElement>(null);
  /** The state a press was made in, until the new one has taken focus. */
  const pressed = useRef<ContactState | null>(null);
  useEffect(() => {
    if (pressed.current === null || pressed.current === state || removing) return;
    pressed.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !box.current?.contains(active)) return;
    box.current?.querySelector<HTMLElement>("button")?.focus();
  }, [state, removing]);

  /** A press's answer: the last one's error goes as it is sent; `done` is said when it worked. */
  const handlers = (done: string | null) => {
    pressed.current = state;
    const before = state;
    setError(null);
    return {
      onSuccess: () => done && setNotice(done),
      /**
       * After the profile's read again (`useContacts`). The same state, or no
       * profile read at all, is no change to follow: the claim on focus goes,
       * or a later, unrelated change would take it.
       */
      onSettled: () => {
        const now = queryClient.getQueryData<UserProfile>(["v1", "user", userId])?.contactState;
        if (now === undefined || now === before) pressed.current = null;
      },
      onError: (e: unknown) => {
        // Gone already (the profile is read again), or the verification sheet says it.
        if (isThetaError(e, "notFound") || isThetaError(e, "identityVerificationRequired")) return;
        setError(errorText(e, t.actionFailed));
      },
    };
  };
  /**
   * Sending is for the verified only, whatever the date (D6): known unverified,
   * the sheet instead. Accepting is any write: read-only, the sheet (`intercept`).
   */
  const verifyFirst = () => {
    if (!verification || verification.isVerified) return false;
    openVerificationSheet();
    return true;
  };

  return (
    <>
      {/* `contents`: the controls stay items of the profile's row of buttons. */}
      <div ref={box} className="contents">
      {state === "none" && (
        <Button
          variant="outline"
          aria-disabled={busy || undefined}
          className={cn(BUSY, TAP)}
          onClick={() => {
            if (busy || verifyFirst()) return;
            const { onSuccess, ...rest } = handlers(t.accepted(name));
            // Said only when it made you contacts (they had asked first): "Anmodning sendt" taking focus says the rest.
            lock(() => send.mutateAsync(userId, { ...rest, onSuccess: (rel) => rel.state === "contact" && onSuccess() }));
          }}
        >
          <PersonPlusGlyph />
          {t.addContact}
        </Button>
      )}

      {state === "incoming" && requestId != null && (
        <>
          {canAccept && (
            <Button
              aria-disabled={busy || undefined}
              className={cn(BUSY, TAP)}
              onClick={() => {
                if (!busy && !intercept()) lock(() => accept.mutateAsync(requestId, handlers(t.accepted(name))));
              }}
            >
              {t.acceptRequest}
            </Button>
          )}
          <Button
            variant="outline"
            aria-disabled={busy || undefined}
            className={cn(BUSY, TAP)}
            onClick={() => !busy && lock(() => decline.mutateAsync(requestId, handlers(t.declined)))}
          >
            {t.decline}
          </Button>
        </>
      )}

      {state === "outgoing" && requestId != null && (
        <ActionMenu
          label={t.requestSent}
          triggerClassName={cn(MENU_TRIGGER, busy && "opacity-50")}
          triggerContent={
            <>
              <ClockGlyph />
              {t.requestSent}
              <ChevronGlyph />
            </>
          }
          panelClassName="top-full mt-1 w-56"
          align="left"
        >
          <ActionMenuItem disabled={busy} onSelect={() => !busy && lock(() => withdraw.mutateAsync(requestId, handlers(t.withdrawn)))}>
            {t.withdraw}
          </ActionMenuItem>
        </ActionMenu>
      )}

      {state === "contact" && (
        <ActionMenu
          // "Kontakt ✓" read out: the tick is a picture.
          label={t.isContactLabel}
          triggerClassName={cn(MENU_TRIGGER, busy && "opacity-50")}
          triggerContent={
            <>
              <CheckGlyph />
              {t.isContact}
              <ChevronGlyph />
            </>
          }
          panelClassName="top-full mt-1 w-56"
          align="left"
        >
          <ActionMenuItem destructive disabled={busy} onSelect={() => setRemoving(true)}>
            {t.removeContact}
          </ActionMenuItem>
        </ActionMenu>
      )}

      </div>
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={removing}
        title={t.removeTitle(name)}
        description={t.removeBody(name)}
        confirmLabel={t.remove}
        pending={remove.isPending}
        pendingLabel={t.removing}
        onConfirm={() => {
          if (busy) return;
          const { onSettled, ...rest } = handlers(t.removed(name));
          lock(() =>
            remove.mutateAsync(userId, {
              ...rest,
              onSettled: () => {
                onSettled();
                setRemoving(false);
              },
            }),
          );
        }}
        onCancel={() => setRemoving(false)}
      />
      <Notice notice={notice} />
    </>
  );
}

const PersonPlusGlyph = () => (
  <Glyph size={14}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M19 8v6" />
    <path d="M22 11h-6" />
  </Glyph>
);
const CheckGlyph = () => (
  <Glyph size={14}>
    <path d="M20 6 9 17l-5-5" />
  </Glyph>
);
/** "Anmodning sendt": waiting, so it does not read as "Kontakt ✓". */
const ClockGlyph = () => (
  <Glyph size={14}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </Glyph>
);
const ChevronGlyph = () => (
  <Glyph size={14}>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);
