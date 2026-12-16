"use client";

import { useState } from "react";
import Link from "next/link";
import type { UserSummary } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { useEventRemovals, useSetEventRemoval } from "@/lib/hooks/useEventRemovals";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/grouplessEvents";
import { Avatar } from "./ui/Avatar";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Loader } from "./ui/Loading";

/**
 * "FJERN FRA BEGIVENHEDEN" (OSO-1643, D8): an organiser of an event with no
 * group takes a person off it, asked first. Their answer goes, and until it
 * is undone under "Fjernet" they cannot answer again or read the discussion.
 */
export function RemoveFromEventButton({ event, user }: { event: ThetaEvent; user: UserSummary }) {
  const t = useT(m);
  const tc = useT(common);
  const remove = useSetEventRemoval(event.id);
  const [open, setOpen] = useState(false);
  const name = user.name ?? "";
  return (
    <>
      <button
        type="button"
        onClick={() => {
          remove.reset();
          setOpen(true);
        }}
        aria-label={t.removeNamed(name)}
        title={t.removeFromEvent}
        className="shrink-0 rounded-control p-1 text-muted-foreground hover:bg-surface-2 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <ConfirmDialog
        open={open}
        title={t.removeTitle(name)}
        description={
          <>
            {t.removeBody}
            {remove.isError && (
              <span role="alert" className="mt-2 block text-destructive">
                {errorText(remove.error, t.failed)}
              </span>
            )}
          </>
        }
        confirmLabel={t.removeFromEvent}
        cancelLabel={tc.cancel}
        pending={remove.isPending}
        pendingLabel={t.removing}
        onConfirm={() => remove.mutate({ userId: user.id, removed: true }, { onSuccess: () => setOpen(false) })}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

/** "Fjernet": the people taken off, newest first, each with its undo. */
export function EventRemovedList({ event }: { event: ThetaEvent }) {
  const t = useT(m);
  const removals = useEventRemovals(event.id, true);
  const undo = useSetEventRemoval(event.id);
  if (removals.isLoading) return <Loader />;
  if (removals.isError) {
    return <p role="alert" className="text-sm text-destructive py-4 text-center">{t.failed}</p>;
  }
  const people = removals.data ?? [];
  if (people.length === 0) {
    return <p className="text-sm text-subtle-foreground py-4 text-center">{t.noneRemoved}</p>;
  }
  return (
    <div className="space-y-2">
      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {people.map(({ user }) => (
          <li key={user.id} className="flex min-w-0 items-center gap-2.5 p-2">
            <Avatar url={user.avatar.medium} name={user.name ?? ""} alt="" size="sm" />
            <Link href={`/profil/${user.id}`} className="min-w-0 flex-1 truncate text-sm font-medium text-foreground hover:underline">
              {user.name}
            </Link>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t.undoNamed(user.name ?? "")}
              disabled={undo.isPending}
              onClick={() => undo.mutate({ userId: user.id, removed: false })}
            >
              {t.undo}
            </Button>
          </li>
        ))}
      </ul>
      {undo.isError && (
        <p role="alert" className="text-xs text-destructive">
          {errorText(undo.error, t.failed)}
        </p>
      )}
    </div>
  );
}
