"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Notice } from "@/components/ui/Notice";
import { IdCardIcon } from "@/components/NameBadge";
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

/** The shown name: the first picked word and the last. */
export const shownName = (words: string[], first: number, last: number) => `${words[first] ?? ""} ${words[last] ?? ""}`.trim();

/**
 * Where the picker starts: the words of the name shown now when they are in
 * the legal name, otherwise its first word and its last.
 */
function startingPick(words: string[], current: { firstName?: string | null; lastName?: string | null } | undefined) {
  const last = words.length - 1;
  const f = current?.firstName ? words.indexOf(current.firstName) : -1;
  const l = current?.lastName ? words.lastIndexOf(current.lastName) : -1;
  return f >= 0 && l > f ? { first: f, last: l } : { first: 0, last };
}

/**
 * "BEKRÆFTET NAVN" in Indstillinger › Verificering (tier 2), for a verified
 * person only:
 *  - off, verified with MitID: "Vis bekræftet navn" runs MitID for the name
 *    (`/verificer?formaal=navn`), which comes back with an offer of the name's
 *    words, and the picker;
 *  - off, verified by Theta: Theta confirms the name from an ID, so text only;
 *  - on: the legal name and the shown one, "Skift viste navn" (the picker over
 *    the stored name, a name change with its 30-day wait) and "Slå fra".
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

  let body;
  if (offer) {
    body = (
      <NamePicker
        words={offer.words}
        start={startingPick(offer.words, undefined)}
        pending={pick.isPending}
        error={pick.isError ? errorText(pick.error, t.failed) : null}
        onCancel={dropOffer}
        onSave={(first, last) =>
          pick.mutate(
            { token: offer.token, first, last },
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
    );
  } else if (verifiedName && changing) {
    const words = legalNameWords(verifiedName.legalName);
    body = (
      <NamePicker
        words={words}
        start={startingPick(words, me ?? undefined)}
        pending={pick.isPending}
        // A re-pick inside the name's 30-day wait: the server's sentence has the date.
        error={pick.isError ? errorText(pick.error, t.failed) : null}
        onCancel={() => {
          setChanging(false);
          pick.reset();
        }}
        onSave={(first, last) =>
          pick.mutate(
            { first, last },
            {
              onSuccess: () => {
                setChanging(false);
                setSaved(true);
              },
            },
          )
        }
      />
    );
  } else if (verifiedName) {
    body = (
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-sm text-foreground">
          <IdCardIcon size={16} className="shrink-0 text-info" />
          {t.onIntro}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t.legalName}</dt>
          <dd className="font-medium text-foreground">{verifiedName.legalName}</dd>
          <dt className="text-muted-foreground">{t.shownName}</dt>
          <dd className="font-medium text-foreground">{me?.name}</dd>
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
          <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => setConfirmingOff(true)}>
            {t.turnOff}
          </Button>
        </div>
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
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t.offIntro}</p>
        <Button asChild variant="outline">
          <Link href={NAME_MITID_HREF}>
            <IdCardIcon size={16} className="text-info" />
            {t.turnOn}
          </Link>
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t.offIntro}</p>
        <p className="text-sm text-muted-foreground">{t.thetaOff}</p>
      </div>
    );
  }

  return (
    <section aria-labelledby="bekraeftet-navn" className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
      <h3 id="bekraeftet-navn" className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
        {t.heading}
      </h3>
      {body}
    </section>
  );
}

/**
 * Which words of the legal name are shown: a first name (any word but the
 * last) and a last name (a word after it). Two radio groups, each a
 * fieldset with its legend, and the name as it will be shown, read out as it
 * changes.
 */
export function NamePicker({
  words,
  start,
  pending,
  error,
  onSave,
  onCancel,
}: {
  words: string[];
  start: { first: number; last: number };
  pending: boolean;
  error: string | null;
  onSave: (first: number, last: number) => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const id = useId();
  const [first, setFirst] = useState(start.first);
  const [last, setLast] = useState(start.last);
  const lastIndex = words.length - 1;
  const valid = first >= 0 && last > first && last <= lastIndex;

  const radio = "h-4 w-4 shrink-0 accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:forced-color-adjust-auto";
  const row = "flex min-h-11 cursor-pointer items-center gap-3 text-sm text-foreground";

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending) onSave(first, last);
      }}
    >
      <p className="text-sm text-muted-foreground">{t.pickerIntro}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-foreground">{t.pickerFirst}</legend>
          {words.slice(0, lastIndex).map((word, i) => (
            <label key={i} className={row}>
              <input
                type="radio"
                name={`${id}-first`}
                value={i}
                checked={first === i}
                onChange={() => {
                  setFirst(i);
                  // The last name comes after the first: a pick that no longer does moves to the last word.
                  if (last <= i) setLast(lastIndex);
                }}
                className={radio}
              />
              {word}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-foreground">{t.pickerLast}</legend>
          {words.map((word, i) =>
            i > first ? (
              <label key={i} className={row}>
                <input
                  type="radio"
                  name={`${id}-last`}
                  value={i}
                  checked={last === i}
                  onChange={() => setLast(i)}
                  className={radio}
                />
                {word}
              </label>
            ) : null,
          )}
        </fieldset>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t.pickerPreview} <strong className="font-semibold text-foreground">{shownName(words, first, last)}</strong>
      </p>
      {error && (
        <Notice tone="destructive" role="alert">
          {error}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!valid || pending}>
          {pending ? t.saving : t.save}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}
