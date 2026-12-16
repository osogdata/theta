"use client";

import Link from "next/link";
import type { Me } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { requestStepUp, setupPath } from "@/lib/twoStep";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";

/**
 * THE STAFF LOCK (OSO-2225, spec D5), on the admin pages only (no banner
 * anywhere else, decision 8): a staff account whose session has not
 * passed two-step recently has a member's powers, and `/me` says why
 * (`staffLocked`). `enrol`: the account has no two-step, so set it up.
 * `verify`: the window ran out, so confirm again in the step-up sheet, which
 * reads `/me` anew once passed.
 */
export function StaffLockBanner({ lock }: { lock: NonNullable<Me["staffLocked"]> }) {
  const t = useT(m);
  useTitle(t.staffLockHeading);
  return (
    <section
      aria-labelledby="staff-lock-heading"
      className="mx-4 mt-10 max-w-lg sm:mx-auto rounded-card border border-border bg-surface p-6 space-y-3"
    >
      <h1 id="staff-lock-heading" className="text-lg font-semibold text-foreground">
        {t.staffLockHeading}
      </h1>
      <p className="text-sm text-foreground">{lock === "enrol" ? t.staffLockEnrol : t.staffLockVerify}</p>
      {lock === "enrol" ? (
        <Button asChild>
          <Link href={setupPath("/admin")}>{t.staffLockEnrolButton}</Link>
        </Button>
      ) : (
        <Button type="button" onClick={() => void requestStepUp()}>
          {t.staffLockVerifyButton}
        </Button>
      )}
    </section>
  );
}
