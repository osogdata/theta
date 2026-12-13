"use client";

import { useState } from "react";
import { isThetaError } from "@theta/api-client";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/components/ui/cn";
import { errorText } from "@/lib/errors";
import {
  useAcceptContactRequest,
  useDeclineContactRequest,
  useRemoveContact,
  useSendContactRequest,
  useWithdrawContactRequest,
} from "@/lib/hooks/useContacts";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import { openVerificationSheet } from "@/lib/verificationSheet";

export type ContactState = "none" | "outgoing" | "incoming" | "contact";

/** The outline button's look, for the two states whose button opens a menu. */
const MENU_TRIGGER =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-control border border-border px-4 py-1.5 text-sm font-medium text-foreground hover:bg-muted transition-colors";

/**
 * THE PROFILE'S CONTACT BUTTON (OSO-2340, spec D12), on somebody else's
 * profile: the viewer's own relation to them, as `GET /users/{id}` says it.
 *
 *   none      "Tilføj som kontakt": a request (or accepting theirs)
 *   outgoing  "Anmodning sendt", its ⋯ "Træk tilbage". A request they
 *             declined reads the same, on purpose (D6)
 *   incoming  "Accepter anmodning" and "Afvis"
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
}: {
  userId: number;
  name: string;
  state: ContactState;
  requestId: number | null;
}) {
  const t = useT(m);
  const { verification } = useVerificationGate();
  const send = useSendContactRequest();
  const accept = useAcceptContactRequest();
  const decline = useDeclineContactRequest();
  const withdraw = useWithdrawContactRequest();
  const remove = useRemoveContact();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = send.isPending || accept.isPending || decline.isPending || withdraw.isPending || remove.isPending;

  /** A press's answer: the last one's error goes as it is sent. */
  const handlers = () => {
    setError(null);
    return {
      onError: (e: unknown) => {
        // Gone already (the profile is read again), or the verification sheet says it.
        if (isThetaError(e, "notFound") || isThetaError(e, "identityVerificationRequired")) return;
        setError(errorText(e, t.actionFailed));
      },
    };
  };
  /** Not verified, as far as `/me` has said: the sheet instead of the request. */
  const verifyFirst = () => {
    if (!verification || verification.isVerified) return false;
    openVerificationSheet();
    return true;
  };

  return (
    <>
      {state === "none" && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (!busy && !verifyFirst()) send.mutate(userId, handlers());
          }}
        >
          <PersonPlusGlyph />
          {t.addContact}
        </Button>
      )}

      {state === "incoming" && requestId != null && (
        <>
          <Button
            disabled={busy}
            onClick={() => {
              if (!busy && !verifyFirst()) accept.mutate(requestId, handlers());
            }}
          >
            {t.acceptRequest}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => !busy && decline.mutate(requestId, handlers())}>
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
          <ActionMenuItem disabled={busy} onSelect={() => !busy && withdraw.mutate(requestId, handlers())}>
            {t.withdraw}
          </ActionMenuItem>
        </ActionMenu>
      )}

      {state === "contact" && (
        <ActionMenu
          label={t.isContact}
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
        onConfirm={() => !busy && remove.mutate(userId, { ...handlers(), onSettled: () => setRemoving(false) })}
        onCancel={() => setRemoving(false)}
      />
    </>
  );
}

function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg aria-hidden width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {children}
    </svg>
  );
}
const PersonPlusGlyph = () => (
  <Glyph>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M19 8v6" />
    <path d="M22 11h-6" />
  </Glyph>
);
const CheckGlyph = () => (
  <Glyph>
    <path d="M20 6 9 17l-5-5" />
  </Glyph>
);
/** "Anmodning sendt": waiting, so it does not read as "Kontakt ✓". */
const ClockGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </Glyph>
);
const ChevronGlyph = () => (
  <Glyph>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);
