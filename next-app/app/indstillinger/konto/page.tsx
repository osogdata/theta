"use client";

import { useState } from "react";
import Link from "next/link";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { Button } from "@/components/ui/Button";
import { PasswordModal } from "@/components/PasswordModal";
import { DeleteAccountDialog } from "@/components/DeleteAccountDialog";
import { EmailChangeModal } from "@/components/EmailChangeModal";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsAccount";
import { SettingsPage } from "@/components/SettingsSidebar";
import { useTwoStep } from "@/lib/hooks/useTwoStep";

/** A row that opens a page of its own (Totrinsbekræftelse, Aktive sessioner, OSO-2225): the whole row is the link. */
function SecurityRow({ href, label, hint, status }: { href: string; label: string; hint: string; status?: string }) {
  return (
    <Link
      href={href}
      className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-xl px-2 py-1 hover:bg-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
        {status}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </span>
    </Link>
  );
}

export default function KontoPage() {
  const t = useT(m);
  useTitle(t.title);
  const { data: me, isLoading } = useMe();
  const { data: twoStep } = useTwoStep();
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);


  return (
    <SettingsPage path="/indstillinger/konto" ready={!isLoading}>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.profileHeading}
        </h3>
        {/* Read-only rows: a name over its value, not a form label without a field (WCAG 1.3.1). */}
        <div className="space-y-4">
          <div>
            <p className="block text-xs font-medium text-muted-foreground mb-1">
              {t.userId}
            </p>
            {/* THE ID IS THE ADDRESS. `username` is gone from the wire
                (O-21/O-22) and `/profil/{id}` is the only profile URL there
                is, so this row shows the number the rest of the product
                actually uses. */}
            <p className="text-sm text-foreground px-3 py-2 bg-surface-2 rounded-xl">
              {me?.id ?? "—"}
            </p>
            <p className="text-xs text-subtle-foreground mt-1">
              {t.userIdHint}
            </p>
          </div>
          <div>
            <p className="block text-xs font-medium text-muted-foreground mb-1">
              {t.name}
            </p>
            <p className="text-sm text-foreground px-3 py-2 bg-surface-2 rounded-xl">
              {me?.name || "—"}
            </p>
            <p className="text-xs text-subtle-foreground mt-1">
              {t.nameHint((text) => (
                <a
                  href={me ? `/profil/${me.id}` : "/profil"}
                  className="text-primary hover:underline"
                >
                  {text}
                </a>
              ))}
            </p>
          </div>
          <div>
            <p className="block text-xs font-medium text-muted-foreground mb-1">
              {t.email}
            </p>
            {/* `GET /me` carries the viewer's OWN address, so the screen no
                longer has to claim it is hidden for privacy — it was hidden
                because the legacy session document did not return it. */}
            <div className="flex items-center gap-2">
              <p className="flex-1 min-w-0 break-all text-sm text-foreground px-3 py-2 bg-surface-2 rounded-xl">
                {me?.email ?? "—"}
              </p>
              <Button variant="secondary" size="sm" onClick={() => setEmailModalOpen(true)} aria-label={t.changeEmail}>
                {t.change}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.securityHeading}
        </h3>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-foreground">{t.password}</p>
              {/* No password (an event sign-up's account, OSO-1081): say how they sign in instead. */}
              <p className="text-xs text-muted-foreground">
                {me?.hasPassword === false ? t.noPasswordHint : t.passwordHint}
              </p>
            </div>
            <button
              onClick={() => setPasswordModalOpen(true)}
              aria-label={me?.hasPassword === false ? t.choosePassword : t.changePassword}
              className="px-4 py-2 text-sm font-medium text-foreground bg-muted hover:bg-gray-200 dark:hover:bg-gray-700 rounded-xl transition-colors"
            >
              {me?.hasPassword === false ? t.choose : t.change}
            </button>
          </div>
          {/* Before `THETA_TWO_STEP_FROM` (`live`) a member sees no row (D13); staff come from the /admin lock. */}
          {twoStep && (twoStep.enabled || twoStep.live) && (
            <SecurityRow
              href="/indstillinger/konto/totrinsbekraeftelse"
              label={t.twoFactor}
              hint={t.twoFactorHint}
              status={twoStep.enabled ? t.twoFactorOn : t.twoFactorOff}
            />
          )}
          <SecurityRow href="/indstillinger/konto/sessioner" label={t.sessions} hint={t.sessionsHint} />
        </div>
      </div>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-destructive uppercase tracking-wide mb-4">
          {t.dangerZone}
        </h3>
        <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">{t.deleteAccount}</p>
            <p className="text-xs text-muted-foreground">
              {t.deleteAccountHint}
            </p>
          </div>
          <Button variant="destructive" size="sm" onClick={() => setDeleteDialogOpen(true)}>
            {t.deleteAccount}
          </Button>
        </div>
      </div>

      {passwordModalOpen && me && (
        <PasswordModal
          hasPassword={me.hasPassword !== false}
          email={me.email}
          onClose={() => setPasswordModalOpen(false)}
        />
      )}
      {emailModalOpen && me && (
        <EmailChangeModal
          hasPassword={me.hasPassword !== false}
          email={me.email}
          onClose={() => setEmailModalOpen(false)}
        />
      )}
      {deleteDialogOpen && me && (
        <DeleteAccountDialog
          // Missing (an older server) reads as a password: asking for one is the safe mistake.
          hasPassword={me.hasPassword !== false}
          email={me.email}
          onClose={() => setDeleteDialogOpen(false)}
        />
      )}
    </SettingsPage>
  );
}
