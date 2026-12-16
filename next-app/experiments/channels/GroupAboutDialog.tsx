"use client";

import Link from "next/link";
import type { Group } from "@theta/api-client";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { GroupInfoSidebar } from "@/components/GroupInfoSidebar";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";

export const ICON_BUTTON =
  "p-2 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors";

export function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

/** The group's Om section in a dialog — from the channel name and from the sidebar's "…" menu. */
export function GroupAboutDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useT(m);
  return (
    <Dialog open onClose={onClose} className="max-w-2xl">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.showAbout(group.name)}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-3">
        <GroupInfoSidebar group={group} />
        {/* Closes itself: opened from the sidebar, the dialog outlives the
            navigation, and would sit on top of the page it just opened. */}
        <Link
          href={`/grupper/${group.slug}/om`}
          onClick={onClose}
          className="block text-sm text-primary hover:underline"
        >
          {t.fullAbout}
        </Link>
      </DialogBody>
    </Dialog>
  );
}
