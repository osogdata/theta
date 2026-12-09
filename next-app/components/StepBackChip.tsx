"use client";

import { BackLink } from "./BackLink";
import { useBackPlace } from "./BackPlace";
import { cn } from "./ui/cn";
import { useLocale, useT } from "@/lib/i18n/client";
import backPlace from "@/lib/i18n/messages/cBackPlace";

const NOWHERE = { href: "", label: "" };

/**
 * "‹ Opret konto" ON A PAGE READ ON THE WAY: the privacy policy and the terms
 * of use, linked from under every form that makes an account and from the
 * login (OSO-1923). They open in the same tab, so this takes the reader back
 * to the form, which has kept what they typed (`useSignupDraft`, the login's
 * address).
 *
 * Named as the page behind it is (`useBackPlace`, which falls back to the
 * title that page's tab had), and only when there is one it can name. Opened
 * from a shared link, a reload or Native's own browser, there is nowhere to
 * step back to, and the page has no chip at all rather than one that goes
 * somewhere else.
 */
export function StepBackChip({ className }: { className?: string }) {
  const back = useBackPlace(NOWHERE);
  const tBack = useT(backPlace);
  // In Theta's language, inside a page that may be Danish whatever it is (the terms).
  const locale = useLocale();
  // A page it cannot name gets no chip: "‹ Forrige side" says nothing (OSO-1923).
  if (!back.href || back.label === tBack.previousPage) return null;
  return (
    <BackLink href={back.href} lang={locale} className={cn("native:hidden", className)}>
      {back.label}
    </BackLink>
  );
}
