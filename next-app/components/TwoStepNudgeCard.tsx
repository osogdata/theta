"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Group } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { useTwoStep } from "@/lib/hooks/useTwoStep";
import { setupPath } from "@/lib/twoStep";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";

/** A group this big has enough to lose that its admins are asked (spec D12). */
export const NUDGE_FROM_MEMBERS = 50;

const KEY = "two_step_nudge_hidden";

/** As `InvitePeopleCard`'s: blocked site data shows the card, and hiding lasts the page. */
function readHidden(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function rememberHidden(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Quota or privacy mode: the card still goes away.
  }
}

const neverChanges = () => () => {};

/**
 * "BESKYT DIT FÆLLESSKAB MED TOTRINSBEKRÆFTELSE" (OSO-2225, spec D12): one
 * quiet card in a big group's admin settings for an admin who has not turned
 * it on. Group admins are never made to. Only once two-step is open to members
 * (`live`: from `THETA_TWO_STEP_FROM`), and hidden for good,
 * in this browser, with its X: the suggestion is the same in every group.
 */
export function TwoStepNudgeCard({ group }: { group: Group }) {
  const t = useT(m);
  const pathname = usePathname();
  const big = group.can.administer && group.memberCount > NUDGE_FROM_MEMBERS;
  const stored = useSyncExternalStore(neverChanges, readHidden, () => true);
  const [hidden, setHidden] = useState(false);
  const { data: twoStep } = useTwoStep({ enabled: big && !stored });

  if (!big || stored || hidden || !twoStep || twoStep.enabled || !twoStep.live) return null;

  return (
    <section aria-labelledby="two-step-nudge" className="mt-4 flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-muted text-primary">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="two-step-nudge" className="font-semibold text-foreground">
            {t.nudgeTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{t.nudgeBody}</p>
        </div>
        <CloseButton
          aria-label={t.nudgeHide}
          titleType="text-base leading-normal"
          onClick={() => {
            rememberHidden();
            setHidden(true);
          }}
        />
      </div>
      <Button asChild size="md" className="self-start">
        <Link href={setupPath(pathname)}>{t.nudgeAction}</Link>
      </Button>
    </section>
  );
}
