"use client";

import { useId, useState } from "react";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { RichContent } from "./RichContent";
import { cn } from "./ui/cn";
import { MENTION_PILL } from "@/lib/mentionPill";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/eventFaq";

/**
 * AN EVENT'S FAQ (OSO-1227) on the event page and the sign-up page: each
 * question a button that folds its answer out under it. The caller leaves it
 * out when the list is empty. A folded answer is not rendered at all, so it is
 * out of the tab order and out of a screen reader's reach (CONVENTIONS.md, "Hidden
 * means out of reach"). The app's screen has its own (mobile/src/events/EventFaq.tsx).
 */
export function EventFaq({ faq, className }: { faq: ThetaEvent["faq"]; className?: string }) {
  const t = useT(m);
  return (
    <section className={className}>
      <h2 className="mb-1 text-base font-bold text-foreground">{t.heading}</h2>
      <ul className="divide-y divide-border">
        {faq.map((item, i) => (
          <FaqItem key={`${i}:${item.question}`} item={item} />
        ))}
      </ul>
    </section>
  );
}

function FaqItem({ item }: { item: ThetaEvent["faq"][number] }) {
  const [open, setOpen] = useState(false);
  const answerId = useId();
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? answerId : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 rounded py-3 text-left font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        <span className="min-w-0">{item.question}</span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && (
        <div id={answerId} className="pb-3">
          <RichContent density="post" html={item.answerHtml} className={cn("prose text-foreground", MENTION_PILL)} />
        </div>
      )}
    </li>
  );
}
