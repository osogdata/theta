"use client";

import { useState } from "react";
import type { AdminGroupReport } from "@/lib/api/groupReports";
import { useSetSuspended } from "@/lib/hooks/useAdminUserInvites";
import { personNameIn } from "@/app/beskeder/participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/suspendAccount";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { errorText } from "@/lib/errors";

/**
 * "Suspendér konto" / "Ophæv suspendering" for one person (OSO-1596), Theta's
 * staff only: signed out everywhere and unable to sign in until lifted. Both
 * ways ask first. Nothing for one of Theta's own administrators, whom the
 * server refuses to suspend.
 */
export function SuspendAccount({
  user,
  suspended,
  siteAdmin,
}: {
  user: { id: number; name: string };
  suspended: boolean;
  siteAdmin: boolean;
}) {
  const t = useT(m);
  const toggle = useSetSuspended(user.id);
  const [confirming, setConfirming] = useState(false);
  if (siteAdmin) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {suspended && <span className="text-xs font-medium text-destructive">{t.suspended}</span>}
      <Button
        type="button"
        size="sm"
        variant={suspended ? "secondary" : "destructive"}
        aria-label={suspended ? t.liftFor(user.name) : t.suspendFor(user.name)}
        onClick={() => {
          toggle.reset();
          setConfirming(true);
        }}
      >
        {suspended ? t.lift : t.suspend}
      </Button>
      <ConfirmDialog
        open={confirming}
        title={suspended ? t.liftTitle(user.name) : t.suspendTitle(user.name)}
        description={suspended ? t.liftBody : t.suspendBody}
        confirmLabel={suspended ? t.lift : t.suspend}
        variant={suspended ? "primary" : "destructive"}
        pending={toggle.isPending}
        pendingLabel={t.working}
        onConfirm={() => toggle.mutate(!suspended, { onSuccess: () => setConfirming(false) })}
        onCancel={() => setConfirming(false)}
      >
        {toggle.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(toggle.error, t.failed)}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** A reported group's own admins on /admin/reports, each with "Suspendér konto". */
export function GroupAdminsSuspend({ report }: { report: AdminGroupReport }) {
  const t = useT(m);
  const name = personNameIn(useLocale());
  // `?? []`: a server from before the field (a rolling deploy).
  const admins = report.admins ?? [];
  if (admins.length === 0) return null;
  return (
    <div className="w-full mt-1">
      <p className="text-xs font-medium text-foreground">{t.groupAdmins}</p>
      <ul className="mt-1 space-y-1">
        {admins.map((admin) => (
          <li key={admin.user.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-foreground">{name(admin.user)}</span>
            <SuspendAccount
              user={{ id: admin.user.id, name: name(admin.user) }}
              suspended={admin.suspended}
              siteAdmin={admin.siteAdmin}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
