"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { LANGUAGE_LABEL } from "@/components/LanguageSetting";
import { CloseButton } from "@/components/ui/CloseButton";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/hooks/useEscapeLayer";
import { answerLanguageQuestion, writeLocaleCookie } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/core";
import common from "@/lib/i18n/messages/common";

/**
 * Where the question stands in front of the page: the login and the pages
 * reached from it, and the pages a newcomer signs up on without ever seeing
 * the login (Niels, 2026-11-30): an invitation link, a member's personal
 * link, a Messenger name's invitation, a group conversation's link, and the launch page. Each folder's
 * `layout.tsx` is `login/layout.tsx`.
 *
 * NOT a link that signs the person in (`/login/opret-konto/<token>`,
 * `/opret-faellesskab/bekraeft/<token>`, and outside these folders `/u/…`,
 * `/tilmelding/<token>`): it is not held up, and a
 * browser it signs in before an answer is asked at its next login (the app's
 * rule). Nor `/invitationer/<token>`, which is for an existing account. The
 * old addresses (`/login/kode`, `/login/link/<token>`) only redirect.
 */
const ASKED_ON = [
  /^\/login(\/opret-konto|\/forgot-password)?$/,
  /^\/invitationer\/(link|personlig|messenger|samtale)\/[^/]+$/,
  /^\/opret-faellesskab$/,
];

/**
 * THE LANGUAGE QUESTION (OSO-1605): a browser whose first language is not
 * Danish is asked once, on the login or a sign-up, Dansk or the one other
 * language Theta has for it (`languageToOffer`, which `login/layout.tsx` asks
 * on the server, so it comes with the page's first paint).
 *
 * A SMALL CARD OVER THE PAGE, NOT IN FRONT OF IT (Niels, 2026-11-30): the page
 * is there, in Danish, underneath; the card sits bottom right on a desktop, as
 * `PushPrompt` does, and at the TOP of a phone or tablet: at the bottom it
 * covered the login's "Log ind" on a 375×667 phone, whose pitch puts its
 * buttons at the foot of the screen. Not a dialog: no backdrop,
 * no focus taken, so the login's email field keeps it; a region named by
 * Udseende's heading, which carries both languages already, in the other one.
 * Each answer is its language's own name, read in that voice (WCAG 3.1.2).
 *
 * The answer is the `theta_locale` cookie, so it is asked once. The other
 * language loads the same address anew (token and query with it) to speak it,
 * as Udseende's change does: the locale is resolved in the root layout. Dansk
 * only closes the card, as the page is Danish already, and is an answer like
 * the other (`answerLanguageQuestion`: the account is given it). ✕ and Esc
 * are "not now in this browser": Danish in the cookie and nothing more, so
 * nothing reaches the account.
 *
 * `other` is null when the request is not asked: the layout renders this
 * either way, so a later server render that drops the card does not change
 * the element around the page and remount it (losing what was typed). The
 * card comes first in the DOM, so it is read before the page (WCAG 1.3.2);
 * where it is drawn is its fixed position's business.
 */
export function LanguageQuestion({ other, children }: { other: Locale | null; children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <>
      {other && ASKED_ON.some((path) => path.test(pathname)) && <LanguageCard other={other} />}
      {children}
    </>
  );
}

/**
 * Answered in this document: the client router's cache keeps the server's
 * card for Back, and a remount would show it again. False on the server and
 * in every fresh document, so hydration agrees.
 */
let answered = false;
const markAnswered = () => {
  answered = true;
};

function LanguageCard({ other }: { other: Locale }) {
  const theirs = common[other];
  const [open, setOpen] = useState(() => !answered);
  const panel = useRef<HTMLElement>(null);
  // A layer under every dialog and sheet (`ESCAPE_LAYER`), so their Esc is theirs.
  const isTopmost = useEscapeLayer(open, ESCAPE_LAYER.languageCard, panel);
  const notNow = () => {
    markAnswered();
    writeLocaleCookie("da");
    setOpen(false);
  };
  const choose = (locale: Locale) => {
    markAnswered();
    answerLanguageQuestion(locale);
    if (locale === "da") setOpen(false);
    else window.location.reload();
  };
  // Esc as ✕, wherever focus is (the card never takes it), unless something over it answers.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // keyCode 229: Safari ends an IME composition before the Esc that cancels it arrives.
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229 || !isTopmost()) return;
      // Answered, so spent: no layer under the card acts on the same Esc.
      e.preventDefault();
      markAnswered();
      writeLocaleCookie("da");
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, isTopmost]);
  if (!open) return null;
  return (
    <section
      ref={panel}
      lang={other}
      aria-label={theirs.languageHeading}
      className="fixed inset-x-4 top-4 z-[45] mx-auto max-w-sm lg:inset-x-auto lg:top-auto lg:right-4 lg:bottom-4 lg:w-full lg:mx-0 animate-fade-in motion-reduce:animate-none"
    >
      <div className="bg-surface rounded-2xl border border-border shadow-lg p-4">
        <div className="flex items-start gap-3">
          <p className="flex-1 text-sm font-semibold text-foreground">{theirs.languageHeading}</p>
          <CloseButton onClick={notNow} aria-label={theirs.close} titleType="text-sm" />
        </div>
        <div className="mt-3 flex gap-2">
          {(["da", other] as const).map((locale) => (
            <button
              key={locale}
              type="button"
              lang={locale}
              onClick={() => choose(locale)}
              className="flex-1 h-9 rounded-control border border-border text-sm font-medium text-foreground hover:bg-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {common[locale][LANGUAGE_LABEL[locale]]}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
