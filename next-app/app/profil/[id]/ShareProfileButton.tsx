"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { OUTLINE_ICON_BUTTON } from "@/components/GroupNotificationBell";
import { ShareButton, ShareIcon } from "@/components/ShareButton";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/Input";
import { profileHref } from "@/lib/profileHref";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/contacts";
import share from "@/lib/i18n/messages/groupShare";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/**
 * DEL DIN PROFIL (R3, R8): beside Redigér on your own profile, one dialog with
 * the link to your profile, Kopiér, Del where the device has a share sheet, and
 * the QR code. A contact is made only by a request, so what you send people is
 * your profile, where they press Tilføj som kontakt; not `contactable` (an
 * organisation, a vouch-only account), the dialog does not say so. The origin
 * is read on the press, so the button renders on the server.
 */
export function ShareProfileButton({
  userId,
  name,
  contactable = true,
}: {
  userId: number;
  name: string | null;
  contactable?: boolean;
}) {
  const t = useT(m);
  const ts = useT(share);
  const { statusOf, copy } = useCopyToClipboard();
  const [open, setOpen] = useState<{ url: string; canShare: boolean } | null>(null);
  const path = profileHref(userId);
  if (!path) return null;
  const url = open?.url ?? null;
  const status = statusOf(url);

  return (
    <>
      <button
        type="button"
        aria-label={t.shareProfile}
        title={t.shareProfile}
        className={cn(OUTLINE_ICON_BUTTON, "size-11 justify-center")}
        onClick={() => setOpen({ url: `${window.location.origin}${path}`, canShare: typeof navigator.share === "function" })}
      >
        <ShareIcon />
      </button>
      {open && (
        <QrDialog url={open.url} name={t.qrName} title={t.shareProfile} help={t.qrHelp} onClose={() => setOpen(null)}>
          <p className="text-sm text-muted-foreground">{contactable ? t.shareProfileIntro : t.shareProfileIntroPlain}</p>
          <div className="flex gap-2">
            <Input
              readOnly
              aria-label={t.profileLinkLabel}
              value={open.url}
              onFocus={(e) => e.currentTarget.select()}
              className="h-11 min-w-0 flex-1 font-mono text-sm"
            />
            <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => void copy(open.url, open.url)}>
              <span aria-live="polite">{status === "copied" ? ts.copied : ts.copy}</span>
            </Button>
          </div>
          {status === "failed" && (
            <p role="alert" className="text-sm text-destructive">
              {ts.copyFailed}
            </p>
          )}
          {/* Only with a share sheet: without one, Del would be Kopiér again. Outline: the dialog's one filled button is Hent PNG. */}
          {open.canShare && (
            <ShareButton label={t.share} title={name ? t.shareTitle(name) : t.shareProfile} url={open.url} variant="outline" size="md" fullWidth className="flex min-h-11" />
          )}
        </QrDialog>
      )}
    </>
  );
}
