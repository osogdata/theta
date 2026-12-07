"use client";

import { useId, useState } from "react";
import { ThetaError } from "@theta/api-client";
import { useLiftSuspension, useSuspendUser } from "@/lib/hooks/useAdminUserInvites";
import type { AdminUserLookup } from "@/experiments/useUserFeatures";
import { formatShortDateTime } from "@/lib/dates";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/accountSuspension";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Select } from "./ui/Select";
import { Textarea } from "./ui/Textarea";

/**
 * SUSPEND OR BAN AN ACCOUNT (drizzle/0183). A suspension is for some days and
 * ends by itself; a ban is for good and blocks the person's MitID from
 * verifying another account. Either way they are signed out at once and
 * emailed the reason. Their content and groups are left as they are.
 */

const DAY_CHOICES = [1, 3, 7, 14, 30, 90, 365] as const;

const RADIO =
  "mt-0.5 h-4 w-4 shrink-0 accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:forced-color-adjust-auto";

const errorText = (error: unknown, fallback: string) =>
  error instanceof ThetaError && error.status === 409 && error.message ? error.message : fallback;

/** The "Suspendér eller udeluk" dialog, for one person. */
export function SuspendAccountDialog({
  userId,
  name,
  open,
  onClose,
}: {
  userId: number;
  name: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT(m);
  const ids = useId();
  const [kind, setKind] = useState<"suspension" | "ban">("suspension");
  const [days, setDays] = useState<number>(7);
  const [reason, setReason] = useState("");
  const suspend = useSuspendUser(userId);
  const close = () => {
    setKind("suspension");
    setDays(7);
    setReason("");
    suspend.reset();
    onClose();
  };
  const submit = () => {
    const trimmed = reason.trim();
    if (!trimmed) return;
    suspend.mutate(kind === "ban" ? { kind, reason: trimmed } : { kind, days, reason: trimmed }, { onSuccess: close });
  };

  return (
    <ConfirmDialog
      open={open}
      title={t.dialogTitle(name)}
      confirmLabel={kind === "ban" ? t.confirmBan : t.confirmSuspend}
      variant="destructive"
      pending={suspend.isPending}
      confirmDisabled={reason.trim() === ""}
      onConfirm={submit}
      onCancel={close}
    >
      <fieldset>
        <legend className="mb-1 text-sm font-medium text-foreground">{t.kindLegend}</legend>
        {(["suspension", "ban"] as const).map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
            <input
              type="radio"
              name={`${ids}-kind`}
              checked={kind === k}
              onChange={() => setKind(k)}
              className={RADIO}
            />
            <span className="text-sm text-foreground">
              {k === "ban" ? t.ban : t.suspend}
              <span className="block text-xs text-muted-foreground">{k === "ban" ? t.banHint : t.suspendHint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === "suspension" && (
        <div>
          <label htmlFor={`${ids}-days`} className="block text-sm font-medium text-foreground mb-1">
            {t.days}
          </label>
          <Select id={`${ids}-days`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {DAY_CHOICES.map((n) => (
              <option key={n} value={n}>
                {t.dayCount(n)}
              </option>
            ))}
          </Select>
        </div>
      )}
      <div>
        <label htmlFor={`${ids}-reason`} className="block text-sm font-medium text-foreground mb-1">
          {t.reason}
        </label>
        <Textarea
          id={`${ids}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-describedby={`${ids}-reason-hint`}
          maxLength={1000}
          rows={3}
          required
        />
        <p id={`${ids}-reason-hint`} className="text-xs text-subtle-foreground mt-1">
          {t.reasonHint}
        </p>
      </div>
      {suspend.isError && (
        <p role="alert" className="text-xs text-destructive">
          {errorText(suspend.error, t.failed)}
        </p>
      )}
    </ConfirmDialog>
  );
}

/** The person card's section: where they stand, and the way to change it. */
export function UserSuspension({ user }: { user: AdminUserLookup }) {
  const t = useT(m);
  const locale = useLocale();
  const [suspending, setSuspending] = useState(false);
  const [lifting, setLifting] = useState(false);
  const lift = useLiftSuspension(user.id);
  const s = user.suspension;

  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold text-foreground">{t.heading}</h4>
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">
            {s == null ? t.none : s.kind === "ban" ? t.banned : t.suspendedTill(formatShortDateTime(s.till, locale))}
          </p>
          {s != null && (
            <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">
              {s.reason ? t.reasonShown(s.reason) : t.byHand}
            </p>
          )}
          {s == null && user.admin && <p className="text-xs text-muted-foreground mt-0.5">{t.adminCannot}</p>}
        </div>
        <div className="flex gap-2">
          {s != null && (
            <Button type="button" variant="secondary" aria-label={t.liftFor(user.name)} onClick={() => setLifting(true)}>
              {t.lift}
            </Button>
          )}
          {!user.admin && (
            <Button type="button" variant="destructive" onClick={() => setSuspending(true)}>
              {t.suspendOrBan}
            </Button>
          )}
        </div>
      </div>
      <SuspendAccountDialog userId={user.id} name={user.name} open={suspending} onClose={() => setSuspending(false)} />
      <ConfirmDialog
        open={lifting}
        title={t.liftTitle}
        description={t.liftHint}
        confirmLabel={t.lift}
        variant="primary"
        pending={lift.isPending}
        onConfirm={() => lift.mutate(undefined, { onSuccess: () => setLifting(false) })}
        onCancel={() => {
          lift.reset();
          setLifting(false);
        }}
      >
        {lift.isError && (
          <p role="alert" className="text-xs text-destructive">
            {errorText(lift.error, t.failed)}
          </p>
        )}
      </ConfirmDialog>
    </section>
  );
}
