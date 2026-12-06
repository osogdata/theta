"use client";

import { useState } from "react";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { Button } from "@/components/ui/Button";
import { PasswordModal } from "@/components/PasswordModal";
import { DeleteAccountDialog } from "@/components/DeleteAccountDialog";
import { EmailChangeModal } from "@/components/EmailChangeModal";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsAccount";
import { SettingsPage } from "@/components/SettingsSidebar";

export default function KontoPage() {
  const t = useT(m);
  useTitle(t.title);
  const { data: me, isLoading } = useMe();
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
