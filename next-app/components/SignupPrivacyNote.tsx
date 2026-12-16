"use client";

import Link from "next/link";
import { PRIVACY_POLICY_PATH, TERMS_PATH } from "@/lib/privacy";
import { useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import { cn } from "./ui/cn";

/**
 * "NÅR DU OPRETTER EN KONTO …" (OSO-1390): one line under every button that
 * makes an account, linking the privacy policy. Information, not a consent
 * (Niels, 16 Nov 2026): the data is processed because the service needs it
 * (GDPR art. 6(1)(b)), and the policy is what art. 13 says to tell. So no
 * checkbox, and one piece of copy wherever an account is made. The same line
 * says that making an account accepts the terms of use (/vilkaar-for-brug).
 */
export function SignupPrivacyNote({ className }: { className?: string }) {
  const t = useT(auth);
  return (
    <p className={cn("text-xs text-subtle-foreground", className)}>
      {t.privacyNote(
        (text) => (
          <Link href={PRIVACY_POLICY_PATH} className="text-primary hover:underline">
            {text}
          </Link>
        ),
        (text) => (
          <Link href={TERMS_PATH} className="text-primary hover:underline">
            {text}
          </Link>
        ),
      )}
    </p>
  );
}
