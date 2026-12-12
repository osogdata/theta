"use client";

import { useState } from "react";
import type { Conversation } from "@/lib/api/messages";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useLeaveGroupChat } from "@/lib/hooks/useConversation";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsMenu";

/** A group's own chat you are seated in: the one place "Forlad chatten" stands in a header. */
export const showsLeaveGroupChat = (c: Conversation) => c.group != null && c.can.leave && !c.preview;

/**
 * "FORLAD CHATTEN" IN VIEW, beside the ⋯ that also has it (group chat opt-in):
 * on the group's Chat tab, atop the thread in Beskeder and in a docked window.
 * Only for a group's own chat you have joined; in its preview "Deltag i
 * chatten" is the action. The ⋯'s leave (`useLeaveGroupChat`): one press, no
 * question, and the thread turns into the preview where it stands, says so,
 * and puts focus on "Deltag i chatten" (`ConversationThread`).
 *
 * `iconOnly`: where the words give way to the icon, its name kept for a
 * screen reader and shown as the tooltip. `"narrow"`, the docked window's
 * header, in a window squeezed beside two others; `"phone"`, the thread's
 * header below `sm`, so the chat's name keeps its room (Niels, 2026-12-10).
 */
export function LeaveGroupChatButton({
  conversation,
  iconOnly,
  className,
}: {
  conversation: Conversation;
  iconOnly?: "narrow" | "phone";
  className?: string;
}) {
  const t = useT(m);
  const { leave, isPending } = useLeaveGroupChat(conversation.id);
  const [failed, setFailed] = useState(false);
  // The ⋯'s error box: closed by a click elsewhere or Escape.
  const ref = useDismissable<HTMLDivElement>(failed, () => setFailed(false));
  if (!showsLeaveGroupChat(conversation)) return null;
  return (
    <div ref={ref} className={cn("relative shrink-0", className)}>
      {/* `aria-disabled`, not `disabled`, while the leave is on its way, as
          "Deltag i chatten": a disabled button drops the focus it holds. */}
      <Button
        variant="outline"
        size="sm"
        aria-disabled={isPending || undefined}
        aria-busy={isPending || undefined}
        title={iconOnly ? t.leaveGroupChat : undefined}
        onClick={async () => {
          if (isPending) return;
          setFailed(false);
          setFailed(!(await leave()));
        }}
        // 44px under a finger (WCAG 2.5.5), as the house's tap targets.
        className={cn(
          "whitespace-nowrap pointer-coarse:min-h-11 aria-disabled:opacity-50 aria-disabled:cursor-default",
          iconOnly && "pointer-coarse:min-w-11",
          iconOnly === "narrow" && "@max-md:px-2",
          iconOnly === "phone" && "max-sm:px-2",
        )}
      >
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          // Without `iconOnly`, the words alone on a phone: the Chat tab's bar has room for them.
          className={iconOnly ? undefined : "max-sm:hidden"}
        >
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
        <span className={iconOnly === "narrow" ? "@max-md:sr-only" : iconOnly === "phone" ? "max-sm:sr-only" : undefined}>
          {t.leaveGroupChat}
        </span>
      </Button>
      {failed && (
        <p
          role="alert"
          className="absolute right-0 top-full mt-1 w-56 text-xs text-destructive bg-surface rounded-lg border border-border px-3 py-2 shadow-lg z-50"
        >
          {t.leaveFailed}
        </p>
      )}
    </div>
  );
}
