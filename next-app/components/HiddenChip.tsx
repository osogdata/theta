"use client";

import { useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cHidden";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "./ui/Dialog";

/** React bubbles a portal's events through the tree it was rendered from. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * The "Skjult" marker on a row the viewer can see but nobody else can — a
 * post or comment a moderator hid, or one `approval_mode` is holding. It is
 * drawn wherever `isHidden` is rendered (feed card, comment row, the
 * moderation queue) so the one word looks the same in all three places and
 * a moderator has something to read "Vis igen" against (OSO-378).
 *
 * PRESSED, IT SAYS WHY (OSO-1389): a member saw the yellow word now and then
 * and had nothing to ask. The row does not say which of the two reasons is
 * its own, so the dialog names both, and who can see it.
 *
 * Portalled to <body>: a row still making its video is drawn at
 * `opacity-60`, which would make the dialog see-through and, as a stacking
 * context of its own, put the cards after it and the sticky header on top. Its clicks and touches stop at
 * the portal, or a tap on its text would reach the row behind it and its own handlers.
 */
export function HiddenChip() {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        // 24px to tap, around a chip drawn 20px tall.
        className="relative text-xs bg-warning-muted text-warning-muted-foreground px-1.5 py-0.5 rounded shrink-0 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 before:absolute before:-inset-y-0.5 before:inset-x-0 before:content-['']"
      >
        {t.hidden}
      </button>
      {open &&
        createPortal(
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- only keeps the dialog's taps from reaching the row; the dialog has its own controls
          <div onClick={stop} onPointerDown={stop}>
            <Dialog open onClose={() => setOpen(false)}>
              <DialogHeader onClose={() => setOpen(false)}>
                <DialogTitle>{t.whyTitle}</DialogTitle>
              </DialogHeader>
              <DialogBody className="space-y-2 text-sm text-muted-foreground">
                <p>{t.whoSees}</p>
                <p>{t.why}</p>
              </DialogBody>
            </Dialog>
          </div>,
          document.body,
        )}
    </>
  );
}
