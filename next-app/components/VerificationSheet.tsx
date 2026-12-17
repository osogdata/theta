"use client";

import { useCallback, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { errorText } from "@/lib/errors";
import { useKeptJoinsSync, useMyVerification, useRequestVerificationMeeting, useVerificationGate } from "@/lib/hooks/useVerification";
import { THETA_TIME_ZONE } from "@/lib/dates";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/verificationGate";
import settingsVerification from "@/lib/i18n/messages/settingsVerification";
import orgMessages from "@/lib/i18n/messages/organisations";
import vouchMessages from "@/lib/i18n/messages/organisationVouches";
import { useMe } from "@/lib/hooks/useCurrentUser";
import {
  closeVerificationSheet,
  openVerificationSheet,
  subscribeToVerificationSheet,
  verificationSheetView,
} from "@/lib/verificationSheet";
import { MitidChoice } from "./MitidChoice";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Checkbox";
import { cn } from "./ui/cn";
import { Dialog, DialogBody, DialogDescription, DialogHeader, DialogTitle } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { Notice } from "./ui/Notice";
import { Textarea } from "./ui/Textarea";

/** "15. januar 2027" from the rule's `YYYY-MM-DD`: a calendar date, so no zone may move it. */
export function formatRuleDate(day: string, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_TAG[locale], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/**
 * The day an instant fell on, in Theta's zone and not the reader's or UTC's:
 * a request sent at 00:30 Danish time was sent "today", whatever `slice(0, 10)`
 * of its UTC timestamp says.
 */
export function formatDay(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_TAG[locale], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: THETA_TIME_ZONE,
  }).format(new Date(iso));
}

/**
 * A BLOCKED CONTROL THAT LOOKS LIKE ANY OTHER (OSO-1577).
 *
 * Wrap what an unverified person may not use once verification is mandatory:
 * a composer, a reaction row, a join button. Nothing is dimmed or hidden. A
 * click (which is also Enter or Space on a button), an attempt to type, Enter
 * in a field (a composer sends on it, and a restored draft needs no typing)
 * or a form's submit opens the verification sheet instead, in the capture
 * phase, so the control underneath never hears it. Tabbing THROUGH is left
 * alone: focus arriving is not an attempt, and a sheet on every Tab stop would
 * trap a keyboard user.
 *
 * FOR ANYBODY ELSE IT ADDS NOTHING AT ALL, not even an element: a wrapper
 * `<div>`, `display: contents` or not, takes its children out of a parent's
 * `space-y-*` and `>` selectors, and with no date set the page must be the
 * page it was. The element exists only while the person is read-only.
 */
export function VerificationGate({ children, className }: { children: ReactNode; className?: string }) {
  const { readOnly } = useVerificationGate();
  const stop = readOnly
    ? (e: { preventDefault(): void; stopPropagation(): void }) => {
        e.preventDefault();
        e.stopPropagation();
        openVerificationSheet();
      }
    : undefined;
  if (!stop) return <>{children}</>;
  return (
    <div
      className={cn("contents", className)}
      onClickCapture={stop}
      onBeforeInputCapture={stop}
      onPasteCapture={stop}
      onDropCapture={stop}
      onSubmitCapture={stop}
      onKeyDownCapture={(e) => {
        if (e.key === "Enter") stop(e);
      }}
    >
      {children}
    </div>
  );
}

/**
 * A WHOLE PAGE SOMEBODY READ-ONLY CANNOT USE (the write-a-post page, create a
 * group): said plainly in the page's place, with the way to the sheet. The
 * page's own way back stays the caller's to draw, outside any gate, so nobody
 * is left in a form whose every control opens a sheet.
 */
export function VerificationWall({ children }: { children?: ReactNode }) {
  const t = useT(m);
  return (
    <div className="mx-auto max-w-md space-y-3 p-8 text-center">
      <h1 className="text-base font-semibold text-foreground">{t.enforcedTitle}</h1>
      <p className="text-sm text-muted-foreground">{t.enforcedBody}</p>
      <Button type="button" onClick={() => openVerificationSheet()}>
        {t.dmVerify}
      </Button>
      {children}
    </div>
  );
}

/**
 * The request for a meeting with Theta, for somebody without MitID, and its
 * "sendt" state once one is open. Shared by the sheet and
 * `/indstillinger/verificering`.
 */
export function VerificationRequestForm() {
  const t = useT(m);
  const locale = useLocale();
  const { data } = useMyVerification();
  const send = useRequestVerificationMeeting();
  const [reason, setReason] = useState("");
  const [consent, setConsent] = useState(false);

  const sent = send.data ?? data?.request;
  if (sent) {
    return (
      <div role="status" className="space-y-1">
        <p className="text-sm font-semibold text-foreground">{t.sentTitle}</p>
        <p className="text-sm text-muted-foreground">{t.sentBody}</p>
        <p className="text-xs text-subtle-foreground">{t.sentOn(formatDay(sent.createdAt, locale))}</p>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim() && consent) send.mutate(reason.trim());
      }}
    >
      <p className="text-sm text-muted-foreground">{t.requestIntro}</p>
      <Field label={t.reasonLabel}>
        {(input) => (
          <Textarea {...input} required maxLength={1000} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        )}
      </Field>
      <Checkbox
        required
        checked={consent}
        onChange={(e) => setConsent(e.target.checked)}
        label={t.consentLabel}
      />
      {send.isError && <Notice tone="destructive" role="alert">{errorText(send.error, t.requestFailed)}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="submit" disabled={send.isPending || !reason.trim() || !consent}>
          {send.isPending ? t.sending : t.send}
        </Button>
      </div>
    </form>
  );
}

/**
 * THE VERIFICATION SHEET, ONCE, IN THE ROOT LAYOUT.
 *
 * Why Theta verifies, the MitID button, and "Har du ikke MitID?" for the
 * meeting. `lib/verificationSheet.ts` says who opens it. It closes when the
 * page changes, which is also what pressing the MitID button does.
 */
export function VerificationSheetHost() {
  const view = useSyncExternalStore(subscribeToVerificationSheet, verificationSheetView, () => null);
  const pathname = usePathname();
  useEffect(() => closeVerificationSheet, [pathname]);
  useKeptJoinsSync();
  const { data: me } = useMe();
  if (!view) return null;
  // An organisation's account is verified by two-step and its owner, never MitID (drizzle/0216).
  if (me?.organisation) return <OrganisationSheet ownerActive={me.organisation.ownerActive} />;
  // A component of its own, so the "Har du ikke MitID?" step starts over each time the sheet opens.
  return <Sheet held={view === "held"} vouchedBy={view === "scope" ? (me?.vouchedBy ?? []) : null} />;
}

/** Why Theta verifies, at the foot of the settings page. */
const WHY_HREF = "/indstillinger/verificering#hvorfor";
/** On the settings page itself the address does not change, so close and move the view by hand. */
const toWhy = () => {
  closeVerificationSheet();
  document.getElementById("hvorfor")?.scrollIntoView();
};
/** The sheet for an organisation's own account: what makes it able to write, and the way to two-step. */
function OrganisationSheet({ ownerActive }: { ownerActive: boolean }) {
  const t = useT(orgMessages);
  return (
    <Dialog open onClose={closeVerificationSheet} className="max-w-md">
      <DialogHeader onClose={closeVerificationSheet}>
        <DialogTitle>{t.setUpTwoStep}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-6">
        <DialogDescription as="div" className="space-y-2">
          <p>{t.gateBody}</p>
          {!ownerActive && <p>{t.ownerInactive}</p>}
        </DialogDescription>
        <Button asChild>
          <Link href={TWO_STEP_SETTINGS} onClick={closeVerificationSheet}>
            {t.setUpTwoStep}
          </Link>
        </Button>
      </DialogBody>
    </Dialog>
  );
}

/** Where two-step is turned on (the two-step stack's settings page). */
export const TWO_STEP_SETTINGS = "/indstillinger/konto/totrinsbekraeftelse";

/**
 * `vouchedBy` (not null): refused outside the groups of the organisations
 * that vouch for the reader (`organisationScopeOnly`, drizzle/0217). The
 * same sheet, with MitID as the way on, and the reason named.
 */
function Sheet({ held, vouchedBy }: { held: boolean; vouchedBy: readonly { name: string }[] | null }) {
  const t = useT(m);
  const tv = useT(vouchMessages);
  const scopeNames = vouchedBy?.map((o) => o.name).join(", ") ?? "";
  const [asking, setAsking] = useState(false);
  /**
   * A step swapped under the reader: focus goes to the new step's heading, or
   * it is left on a button that no longer exists and a screen reader hears
   * nothing. Not on opening, where `Dialog` places focus itself.
   */
  const titleId = useId();
  const go = (next: boolean) => {
    setAsking(next);
    requestAnimationFrame(() => document.getElementById(titleId)?.focus());
  };
  const locale = useLocale();
  const ts = useT(settingsVerification);
  const { verification: rule } = useVerificationGate();
  // Asked for as the sheet opens, so "Har du ikke MitID?" knows about a request already sent.
  useMyVerification();

  return (
    <Dialog open onClose={closeVerificationSheet} className="max-w-lg">
      {/* The top carries MitID's mark, its title the content's heading; on
          "Har du ikke MitID?" the ‹ back, the title stepping down under it
          (ui/Dialog, Figma 2026-12-03). */}
      <DialogHeader onClose={closeVerificationSheet} onBack={asking ? () => go(false) : undefined} backLabel={t.back}>
        {asking ? (
          <DialogTitle id={titleId} tabIndex={-1} className="outline-none">
            {t.requestTitle}
          </DialogTitle>
        ) : (
          <span
            aria-hidden="true"
            className="mt-1.5 block h-3 aspect-[606/159] bg-[#0060e6] [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText]"
          />
        )}
      </DialogHeader>
      <DialogBody className="space-y-4">
        {!asking && (
          <DialogTitle id={titleId} tabIndex={-1} className="mb-2 text-xl leading-7 text-foreground outline-none">
            {vouchedBy ? tv.scopeTitle : held ? t.heldTitle : t.sheetTitle}
          </DialogTitle>
        )}
        {asking ? (
          <VerificationRequestForm />
        ) : (
          <>
            {/* The settings page's words (Figma "Arket · desktop", PR #203). */}
            <DialogDescription as="div" className="space-y-2 text-muted-foreground">
              {held && <p>{t.heldBody}</p>}
              {vouchedBy && <p>{scopeNames ? tv.scopeBody(scopeNames) : tv.scopeBodyNoName}</p>}
              {/* Opened from the nudge before the date: nothing is blocked yet, so it says from when. */}
              {rule?.requiredFrom && !rule.enforced && <p>{t.sheetWhyAnnounced(formatRuleDate(rule.requiredFrom, locale))}</p>}
              <p>
                {ts.intro}{" "}
                <Link href={WHY_HREF} onClick={toWhy} className="text-primary hover:underline">
                  {ts.introMore}
                </Link>
              </p>
            </DialogDescription>
            {/* In the app's WebViews this link never loads: the shell takes `/verificer`
                over and runs MitID itself, then reloads the page (mobile Shell.tsx, OSO-846). */}
            <MitidChoice compact />
            <div className="flex flex-col">
              <Button variant="ghost" className="w-full" onClick={() => go(true)}>
                {t.noMitid}
              </Button>
              <Button asChild variant="ghost" className="w-full">
                <Link href={WHY_HREF} onClick={toWhy}>
                  {t.whyLink}
                </Link>
              </Button>
            </div>
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}

/**
 * WHAT STANDS WHERE A JOIN BUTTON WAS once the server has kept the join
 * (`403 joinHeld`): one line, and the verification sheet.
 *
 * THE LINE TAKES FOCUS BEFORE THE SHEET OPENS, and the order is the point.
 * The button that was pressed is gone, so focus would fall to `<body>`; the
 * sheet records what had focus as it opens and gives it back on closing. So
 * the line is focused as it is drawn (the ref), and the sheet is opened from
 * here afterwards (the effect) rather than by the API client's catch-all,
 * which could not know the line existed.
 */
export function HeldJoinStatus({ className, fresh = true }: { className?: string; fresh?: boolean }) {
  const t = useT(m);
  // `fresh` is the press that was just kept. A join kept on an earlier visit
  // (`useIsJoinKept`) draws the same line on arrival, and must neither take
  // focus nor open a sheet nobody asked for.
  const focus = useCallback((el: HTMLParagraphElement | null) => { if (fresh) el?.focus(); }, [fresh]);
  useEffect(() => { if (fresh) openVerificationSheet("held"); }, [fresh]);
  return (
    <p ref={focus} tabIndex={-1} role="status" className={cn("outline-none", className)}>
      {t.heldTitle}
    </p>
  );
}

/**
 * An invitation's page once the join is kept: the line above, what it means,
 * and the way back to the sheet after it has been closed.
 */
export function HeldJoinNotice({ className, fresh = true }: { className?: string; fresh?: boolean }) {
  const t = useT(m);
  return (
    <div className={cn("space-y-3", className)}>
      <div className="rounded-lg bg-success-muted px-3 py-2 text-sm text-success-muted-foreground">
        <HeldJoinStatus className="font-semibold" fresh={fresh} />
        <p>{t.heldBody}</p>
      </div>
      <Button type="button" className="w-full" onClick={() => openVerificationSheet("held")}>
        {t.dmVerify}
      </Button>
    </div>
  );
}

/**
 * WHERE SOMETHING WAITS ON MITID, IN ITS PLACE (OSO-1821, Figma "OSO-1821 —
 * in context"): MitID's mark, what it waits for, and "Bliv verificeret",
 * which opens the sheet (not MitID itself: the sheet says why first), on the
 * light-blue ground. A conversation's reply field (`MessageComposer`), under
 * it; a group whose join is kept (`GroupHeader`), beside it (`beside`).
 */
export function MitidPrompt({
  title,
  body,
  view,
  beside = false,
}: {
  title: string;
  body: string;
  view?: "held";
  beside?: boolean;
}) {
  const t = useT(m);
  return (
    <div
      className={cn(
        "flex gap-3 rounded-xl bg-highlight-muted p-5 text-sm text-foreground",
        beside ? "flex-col sm:flex-row sm:items-center" : "flex-col",
      )}
    >
      <div className="min-w-0 flex-1 space-y-2">
        {/* MitID's own blue (#0060e6, as `MitidButton`): a brand colour, no token. */}
        <span
          aria-hidden="true"
          className="block h-2.5 aspect-[606/159] bg-[#0060e6] [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText]"
        />
        <div className="space-y-1">
          <p className="font-semibold">{title}</p>
          <p>{body}</p>
        </div>
      </div>
      <Button type="button" className={cn("shrink-0", !beside && "w-full")} onClick={() => openVerificationSheet(view)}>
        {t.dmVerify}
      </Button>
    </div>
  );
}
