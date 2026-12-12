"use client";

import { useEffect, useRef } from "react";
import { isThetaError } from "@theta/api-client";
import type { Conversation } from "@/lib/api/messages";
import { Button } from "@/components/ui/Button";
import { useJoinGroupChat } from "@/lib/hooks/useConversation";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dms";

/**
 * "DELTAG I CHATTEN" — where the composer stands in a group chat's preview
 * (group chat opt-in). An active member of the group who has not joined reads
 * the chat; one press seats them, silently and caught up, and the answer puts
 * the composer here in place (`useJoinGroupChat`). Leaving again is "Forlad
 * chatten" beside the chat's ⋯ and in it (`LeaveGroupChatButton`), also one
 * press.
 */
export function JoinGroupChatBar({
  conversation,
  compact = false,
  autoFocus = false,
}: {
  conversation: Conversation;
  compact?: boolean;
  /** The chat was just left here: focus comes to the way back in, not to the page. */
  autoFocus?: boolean;
}) {
  const t = useT(m);
  const join = useJoinGroupChat(conversation.id);
  const button = useRef<HTMLButtonElement>(null);
  // One press, one join: `isPending` is only seen after the next render, and
  // a double click lands both presses before it.
  const sending = useRef(false);
  useEffect(() => {
    if (autoFocus) button.current?.focus();
  }, [autoFocus]);
  return (
    <div
      className={`border-t border-border bg-surface flex flex-wrap items-center gap-x-3 gap-y-2 ${compact ? "px-3 pt-2 pb-4" : "px-4 py-3"}`}
    >
      <p className="flex-1 min-w-48 text-sm text-muted-foreground">{t.joinGroupChatIntro}</p>
      {/* `aria-disabled`, not `disabled`, while the join is on its way: a
          disabled button drops the focus it holds, and the reader would land
          on the page with nothing said. A second press is ignored instead.
          Its words stay: a shorter "Deltager …" re-wrapped the bar on a
          phone, and the composer takes its place a moment later anyway. */}
      <Button
        ref={button}
        aria-disabled={join.isPending || undefined}
        aria-busy={join.isPending || undefined}
        onClick={() => {
          if (join.isPending || sending.current) return;
          sending.current = true;
          join.mutate(undefined, {
            onSettled: () => {
              sending.current = false;
            },
          });
        }}
        // 44px under a finger (WCAG 2.5.5), as the house's tap targets.
        className="aria-disabled:opacity-50 aria-disabled:cursor-default max-sm:min-h-11 pointer-coarse:min-h-11"
      >
        {t.joinGroupChat}
      </Button>
      {/* Not for an unverified account (OSO-1577): the transport has opened
          the verification sheet, which says why and how — a "failed" line
          under it would only contradict it. */}
      {join.isError &&
        !isThetaError(join.error, "identityVerificationRequired") && (
        <p role="alert" className="basis-full text-xs text-destructive">
          {t.joinGroupChatFailed}
        </p>
      )}
    </div>
  );
}
