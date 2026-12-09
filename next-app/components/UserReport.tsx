"use client";

import { Dialog, DialogBody, DialogHeader, DialogTitle } from "./ui/Dialog";
import { ReasonReportForm } from "./GroupReport";
import { reportUser, USER_REPORT_REASONS, type UserReportReason } from "@/lib/api/userReports";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/userReport";

/** The Anmeld page's address for a person's profile: `/anmeld?profil=7`. */
export function userReportHref(userId: number): string {
  return `/anmeld?profil=${userId}`;
}

/**
 * ANMELD PROFIL: a group report's form (`ReasonReportForm`) about a person,
 * to Theta's own team only. The person is never told who reported them.
 */
export function UserReportForm({ userId, onDone }: { userId: number; onDone: () => void }) {
  const t = useT(m);
  return (
    <ReasonReportForm
      reasons={USER_REPORT_REASONS}
      t={t}
      send={(reason: UserReportReason, text) => reportUser(userId, { reason, text })}
      onDone={onDone}
    />
  );
}

/**
 * "Anmeld profil" from the profile's "⋯": a dialog from `sm` up and the
 * Anmeld page on a phone, as "Anmeld gruppe" (`useGroupReport`).
 */
export function useUserReport(userId: number) {
  const t = useT(m);
  const { open, start, close } = usePageOrDialog(() => userReportHref(userId));
  const dialog = open ? (
    <Dialog open onClose={close} align="top">
      <DialogHeader onClose={close}>
        <DialogTitle>{t.reportPerson}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <UserReportForm userId={userId} onDone={close} />
      </DialogBody>
    </Dialog>
  ) : null;
  return { start: () => start(), dialog };
}
