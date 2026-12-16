"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { BadgeCheckIcon } from "@/components/NameBadge";
import { errorText } from "@/lib/errors";
import { useMe } from "@/lib/hooks/useCurrentUser";
import {
  NAME_MITID_HREF,
  clearNameOffer,
  legalNameWords,
  readNameOffer,
  usePickVerifiedName,
  useRemoveVerifiedName,
  type VerifiedNameOffer,
} from "@/lib/hooks/useVerifiedName";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verifiedName";

/** The shown name: the kept words, in order. */
export const shownName = (words: string[], keep: number[]) => keep.map((i) => words[i] ?? "").join(" ").trim();

/**
 * Where the picker starts: the words of the name shown now, found in order in
 * the legal name; otherwise (and for a new offer) every word.
 */
function startingPick(words: string[], current: { firstName?: string | null; lastName?: string | null } | undefined): number[] {
  const all = words.map((_, i) => i);
  const shown = `${current?.firstName ?? ""} ${current?.lastName ?? ""}`.trim().split(/\s+/).filter(Boolean);
  if (shown.length < 2) return all;
  const keep: number[] = [];
  let from = 0;
  for (const word of shown) {
    const at = words.indexOf(word, from);
    if (at < 0) return all;
    keep.push(at);
    from = at + 1;
  }
  return keep;
}

/**
 * "BEKRÆFTET NAVN" in Indstillinger › Verificering (tier 2), for a verified
 * person only:
 *  - off, verified with MitID: "Verificér dig med navn" runs MitID for the name
 *    (`/verificer?formaal=navn`), which comes back with an offer of the name's
 *    words, and the picker;
 *  - off, verified by Theta: Theta confirms the name from an ID, so text only;
 *  - on: the legal name and the shown one, "Skift viste navn" (the picker over
 *    the stored name, which spends the one free name change, drizzle/0201),
 *    "Har du skiftet navn?" (MitID again: a NEW legal name is picked from for
 *    free, the same one says so and is a re-pick), and "Slå fra" (free).
 *
 * With no free name change left (`Me.nameChangesLeft` 0) a re-pick is not
 * offered: the words are shown read-only with where to ask for another.
 */
export function VerifiedNameSection({ method }: { method: "mitid" | "theta" }) {
  const t = useT(m);
  const { data: me } = useMe();
  const verifiedName = me?.verifiedName ?? null;
  // The offer `/verificer` left: read once, as the page opens after MitID.
  const [offer, setOffer] = useState<VerifiedNameOffer | null>(readNameOffer);
  const [changing, setChanging] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [saved, setSaved] = useState(false);
  const pick = usePickVerifiedName();
  const remove = useRemoveVerifiedName();

  const dropOffer = () => {
    clearNameOffer();
    setOffer(null);
    pick.reset();
  };

  const changesLeft = me?.nameChangesLeft ?? 1;
  // A re-pick spends the free change; turning on and a new legal name do not.
  const repickHint = changesLeft > 0 ? t.nameChangeOnce : null;

  const closePicker = () => {
    if (offer) dropOffer();
    setChanging(false);
    pick.reset();
  };

  /**
   * THE PICKER AND "NAVNESKIFT BRUGT" ARE DIALOGS (Figma "Skift viste navn"
   * and "1j · Navneskift brugt", PR #203), over the section as it stands:
   * after MitID for the name (`offer`), or from "Skift viste navn".
   */
  let dialog = null;
  if (offer) {
    const repick = offer.sameLegalName && !!verifiedName;
    const notice = repick ? t.sameLegalName : verifiedName ? t.newLegalName : null;
    dialog =
      repick && changesLeft <= 0 ? (
        <NoChangeLeft notice={notice} onClose={dropOffer} />
      ) : (
        <PickerDialog title={verifiedName ? t.change : t.turnOn} pending={pick.isPending} onClose={closePicker}>
          <NamePicker
            inDialog
            words={offer.words}
            start={repick ? startingPick(offer.words, me ?? undefined) : startingPick(offer.words, undefined)}
            notice={notice}
            hint={repick ? repickHint : null}
            pending={pick.isPending}
            error={pick.isError ? errorText(pick.error, t.failed) : null}
            onCancel={dropOffer}
            onSave={(keep) =>
              pick.mutate(
                { token: offer.token, keep },
                {
                  onSuccess: () => {
                    clearNameOffer();
                    setOffer(null);
                    setSaved(true);
                  },
                },
              )
            }
          />
        </PickerDialog>
      );
  } else if (verifiedName && changing) {
    const words = legalNameWords(verifiedName.legalName);
    dialog =
      changesLeft <= 0 ? (
        <NoChangeLeft notice={null} onClose={() => setChanging(false)} />
      ) : (
        <PickerDialog title={t.change} pending={pick.isPending} onClose={closePicker}>
          <NamePicker
            inDialog
            words={words}
            start={startingPick(words, me ?? undefined)}
            hint={repickHint}
            pending={pick.isPending}
            // No free change left after all (another tab spent it): the server's sentence says so.
            error={pick.isError ? errorText(pick.error, t.failed) : null}
            onCancel={closePicker}
            onSave={(keep) =>
              pick.mutate(
                { keep },
                {
                  onSuccess: () => {
                    setChanging(false);
                    setSaved(true);
                  },
                },
              )
            }
          />
        </PickerDialog>
      );
  }

  let heading;
  let body;
  if (verifiedName) {
    // As Figma's "Slået til · verificeret med MitID".
    heading = (
      <h3 id="bekraeftet-navn" className="flex items-center gap-2 text-base font-semibold text-info">
        <BadgeCheckIcon size={16} className="shrink-0" />
        {method === "mitid" ? t.onHeadingMitid : t.heading}
      </h3>
    );
    body = (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{t.onIntro}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
          <dt className="min-w-[76px] text-muted-foreground">{t.legalName}</dt>
          <dd className="font-semibold text-foreground">{verifiedName.legalName}</dd>
          <dt className="min-w-[76px] text-muted-foreground">{t.shownName}</dt>
          <dd className="font-semibold text-foreground">{me?.name}</dd>
        </dl>
        {saved && (
          <Notice tone="success" role="status">
            {t.saved}
          </Notice>
        )}
        {remove.isError && (
          <Notice tone="destructive" role="alert">
            {errorText(remove.error, t.failed)}
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              pick.reset();
              setSaved(false);
              setChanging(true);
            }}
          >
            {t.change}
          </Button>
          <Button type="button" variant="outline" disabled={remove.isPending} onClick={() => setConfirmingOff(true)}>
            {t.turnOff}
          </Button>
        </div>
        {/* A new legal name (marriage, a name change) is picked from for free; MitID again tells. */}
        {method === "mitid" && (
          <p className="text-sm">
            <Link href={NAME_MITID_HREF} className="text-primary hover:underline">
              {t.reverify}
            </Link>
          </p>
        )}
        <ConfirmDialog
          open={confirmingOff}
          title={t.turnOffTitle}
          description={t.turnOffBody}
          confirmLabel={t.turnOff}
          cancelLabel={t.cancel}
          pending={remove.isPending}
          pendingLabel={t.turningOff}
          onConfirm={() => remove.mutate(undefined, { onSettled: () => setConfirmingOff(false), onSuccess: () => setSaved(false) })}
          onCancel={() => setConfirmingOff(false)}
        />
      </div>
    );
  } else if (method === "mitid") {
    // As Figma's "1a · Slået fra · verificeret med MitID".
    heading = (
      <h3 id="bekraeftet-navn" className="text-base font-semibold text-muted-foreground">
        {t.turnOn}
      </h3>
    );
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t.offIntro}</p>
        <Button asChild variant="outline">
          <Link href={NAME_MITID_HREF}>
            <BadgeCheckIcon size={16} className="text-info" />
            {t.turnOn}
          </Link>
        </Button>
      </div>
    );
  } else {
    heading = (
      <h3 id="bekraeftet-navn" className="text-base font-semibold text-muted-foreground">
        {t.heading}
      </h3>
    );
    body = (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t.offIntro}</p>
        <p className="text-sm text-muted-foreground">{t.thetaOff}</p>
      </div>
    );
  }

  return (
    <section aria-labelledby="bekraeftet-navn" className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3">
      {heading}
      {body}
      {dialog}
    </section>
  );
}

/** The picker's dialog: its title, and the ✕ as a way back while nothing is being saved. */
function PickerDialog({
  title,
  pending,
  onClose,
  children,
}: {
  title: string;
  pending: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open onClose={pending ? undefined : onClose} className="max-w-lg">
      <DialogHeader onClose={onClose} closeDisabled={pending}>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      {children}
    </Dialog>
  );
}

/**
 * Which words of the legal name are shown: every word is a chip, kept (solid,
 * with ×) or left out (dashed, struck through, with +), and the same button
 * flips it, so focus stays where it was. At least two stay; the last kept
 * word is the last name. The name as it will be shown is read out as it
 * changes.
 */
export function NamePicker({
  words,
  start,
  pending,
  error,
  onSave,
  onCancel,
  cancelLabel,
  notice = null,
  hint = null,
  inDialog = false,
}: {
  words: string[];
  start: number[];
  /** Above the words: what MitID showed ("det samme som før", a new name). */
  notice?: string | null;
  /** Under the intro: the one free name change, when this pick spends it. */
  hint?: string | null;
  pending: boolean;
  error: string | null;
  onSave: (keep: number[]) => void;
  onCancel: () => void;
  /** "Spring over" straight after MitID, where leaving stores nothing. */
  cancelLabel?: string;
  /** In a `Dialog`: the fields in its body, Gem over Annuller in its footer. */
  inDialog?: boolean;
}) {
  const t = useT(m);
  const hintId = useId();
  const [kept, setKept] = useState<ReadonlySet<number>>(() => new Set(start));
  const keep = words.map((_, i) => i).filter((i) => kept.has(i));
  const atMinimum = keep.length <= 2;
  const valid = keep.length >= 2;
  const lastName = valid ? words[keep[keep.length - 1]!] : null;

  const toggle = (i: number) =>
    setKept((now) => {
      const next = new Set(now);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (valid && !pending) onSave(keep);
  };
  const fields = (
    <>
      {notice && (
        <p role="status" className="text-sm text-foreground">
          {notice}
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t.pickerIntro}</p>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      <ul aria-label={t.pickerWords} className="flex flex-wrap gap-2">
        {words.map((word, i) => {
          const on = kept.has(i);
          const locked = on && atMinimum;
          return (
            <li key={i}>
              <button
                type="button"
                aria-label={on ? t.pickerRemove(word) : t.pickerAdd(word)}
                aria-describedby={locked ? hintId : undefined}
                aria-disabled={locked || undefined}
                onClick={() => {
                  if (!locked) toggle(i);
                }}
                className={
                  "inline-flex min-h-11 items-center gap-2 rounded-full border-2 px-4 text-sm font-medium " +
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 " +
                  "forced-colors:border-[ButtonText] " +
                  (on
                    ? "border-primary bg-primary-muted text-foreground"
                    : "border-dashed border-border bg-transparent text-muted-foreground line-through") +
                  (locked ? " cursor-not-allowed" : " cursor-pointer")
                }
              >
                <span>{word}</span>
                <span aria-hidden="true" className="text-base leading-none no-underline">
                  {on ? "×" : "+"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {atMinimum && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {t.pickerMinimum}
        </p>
      )}
      <div className="text-sm text-muted-foreground" aria-live="polite">
        <p>
          {t.pickerPreview} <strong className="font-semibold text-foreground">{shownName(words, keep)}</strong>
        </p>
        {lastName && <p>{t.pickerLastName(lastName)}</p>}
      </div>
      {error && (
        <Notice tone="destructive" role="alert">
          {error}
        </Notice>
      )}
    </>
  );

  if (inDialog) {
    return (
      <form onSubmit={submit}>
        <DialogBody className="space-y-4">{fields}</DialogBody>
        <DialogFooter className="flex-col [&>button]:w-full">
          <Button type="submit" disabled={!valid || pending}>
            {pending ? t.saving : t.save}
          </Button>
          <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
            {cancelLabel ?? t.cancel}
          </Button>
        </DialogFooter>
      </form>
    );
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      {fields}
      {/* Full width, Gem over the way out (Figma "2b · Verificeret · vælg ord"). */}
      <div className="flex flex-col gap-2">
        <Button type="submit" className="w-full min-h-10" disabled={!valid || pending}>
          {pending ? t.saving : t.save}
        </Button>
        <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={onCancel}>
          {cancelLabel ?? t.cancel}
        </Button>
      </div>
    </form>
  );
}

/**
 * No free name change left, as Figma's "1j · Navneskift brugt": what MitID
 * showed, if anything, and where to ask for another.
 */
function NoChangeLeft({ notice, onClose }: { notice: string | null; onClose: () => void }) {
  const t = useT(m);
  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.usedTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4 text-sm text-muted-foreground">
        {notice && <p role="status">{notice}</p>}
        <p>{t.usedBody}</p>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>
          {t.cancel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
