"use client";

import type { ReactNode } from "react";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin";

/**
 * WHAT A GROUP CHAT IS, BEFORE IT IS TURNED ON (group chat opt-in). Three
 * small wireframes, each with its caption: the tab after Opslag, the preview
 * every member reads, and joining to write. The drawings are aria-hidden; the
 * captions carry the meaning for a screen reader.
 */
export function GroupChatExplainer() {
  const t = useT(m);
  const steps: { title: string; body: string; frame: ReactNode }[] = [
    {
      title: t.groupChatHowTabTitle,
      body: t.groupChatHowTab,
      frame: (
        <>
          <div className="h-5 rounded bg-border-strong" />
          <div className="mt-2 flex gap-3 border-b border-border text-[10px] leading-4">
            <span className="pb-1 text-muted-foreground">{t.groupChatHowPosts}</span>
            <span className="-mb-px border-b-2 border-primary pb-1 font-semibold text-foreground">
              {t.groupChatHowChat}
            </span>
            <span className="pb-1 text-muted-foreground">{t.groupChatHowAbout}</span>
          </div>
          <Bubble className="mt-2 w-3/4" />
          <Bubble className="mt-1.5 w-1/2" />
        </>
      ),
    },
    {
      title: t.groupChatHowReadTitle,
      body: t.groupChatHowRead,
      frame: (
        <>
          <Bubble className="w-3/4" />
          <Bubble className="mt-1.5 w-1/2" />
          <Bubble className="mt-1.5 w-2/3" />
          <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-2">
            <span className="h-2 w-1/2 rounded-full bg-border" />
            <span className="rounded-full bg-primary px-2 text-[10px] leading-4 font-semibold text-primary-foreground">
              {t.groupChatHowJoinButton}
            </span>
          </div>
        </>
      ),
    },
    {
      title: t.groupChatHowJoinTitle,
      body: t.groupChatHowJoin,
      frame: (
        <>
          <Bubble className="w-2/3" />
          <span className="mt-1.5 ml-auto block h-3 w-1/2 rounded-full bg-primary" />
          <Bubble className="mt-1.5 w-1/2" />
          <div className="mt-auto flex items-center gap-2 rounded-full border border-border bg-surface px-2 py-1">
            <span className="h-2 flex-1 rounded-full bg-border" />
            <span className="size-2.5 rounded-full bg-primary" />
          </div>
        </>
      ),
    },
  ];

  return (
    <section aria-labelledby="group-chat-how" className="p-4">
      <h2 id="group-chat-how" className="text-sm font-semibold text-foreground">
        {t.groupChatHow}
      </h2>
      <ol className="mt-3 grid gap-4 sm:grid-cols-3">
        {steps.map((step) => (
          <li key={step.title}>
            <div aria-hidden className="flex h-28 flex-col rounded-lg border border-border bg-surface-2 p-3">
              {step.frame}
            </div>
            <p className="mt-2 text-sm font-medium text-foreground">{step.title}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Someone else's message, drawn as a bar. */
function Bubble({ className }: { className: string }) {
  return <span className={`block h-3 rounded-full bg-border-strong ${className}`} />;
}
