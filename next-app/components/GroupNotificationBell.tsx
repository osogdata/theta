"use client";

import { useEffect, useRef, useState } from "react";
import {
  useDeleteGroupOverride,
  useNotificationPreferences,
  useSetGroupOverride,
} from "@/lib/hooks/useNotificationPreferences";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useAnchoredPosition } from "@/lib/hooks/useAnchoredPosition";
import {
  accountDefaults,
  deriveSummary,
  draftFrom,
  GroupFeedSwitch,
  GroupNotificationSettings,
  resolveDraft,
  summaryLabel,
  type GroupOverrideDraft,
} from "./GroupNotificationSettings";
import { cn } from "./ui/cn";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroupNotifications";
import { OverlayScrollArea, PANEL_INSET } from "./ui/OverlayScrollArea";
import { DropdownHeader } from "./ui/DropdownHeader";
import { Loader } from "./ui/Loading";
import { Drawer, useDrawerChoice } from "./ui/Drawer";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "./ui/Dialog";

/** The panel's own width — `w-80`, as it was. */
const PANEL_WIDTH = 320;
/**
 * The sticky `SiteHeader`'s real box: `sticky top-0` around one `h-14` row
 * plus its `border-b`, so 57 — NOT the 4.5rem sticky offset layouts use to
 * clear it with room to spare. Shrinking the observer root by the larger
 * number closed the popover while the bell was still fully visible.
 */
const SITE_HEADER_PX = 57;
/**
 * How much room the loaded panel asks for — deliberately LESS than it is. The
 * four switches and the e-mail question are ~520 tall, more than the room
 * under the bell on most screens, and this number is what `top` is computed
 * from when the panel hangs ABOVE the bell: asking for the full height flipped
 * it above and drew it over the bell. Asking for 300 keeps it opening below,
 * as it always has, capped to the room there and scrolling the rest
 * (`overflowY`); `preferred: "below"` is the other half of the same answer.
 */
const PANEL_HEIGHT_ESTIMATE = 300;
/**
 * And while the document is in flight the panel is one line — 32 (`p-4`) + 32
 * (heading) + 20 ("Henter indstillinger …"). Handing the loaded estimate over
 * for that state is the same over-reserve by another route: a short viewport
 * flips it above and hangs a one-line box 300px clear of the bell, which then
 * jumps down as the settings arrive. `desiredHeight` is one of `measure`'s own
 * dependencies, so the swap re-measures without any help.
 *
 * Passed as `minHeight` TOO, or this arithmetic describes a number the maths
 * never sees: `computeAnchoredPosition` floors both the reserved height and
 * `maxHeight` at its own 96 otherwise, and in the 12px band where the room
 * below is between this and that floor the reservation outgrows the room, `top`
 * clamps back upward, and the loading box is drawn over the bell.
 */
const PANEL_LOADING_HEIGHT = 84;

/**
 * THE BELL IN THE GROUP HEADER — OSO-395
 *
 * "Hvad vil du høre om i denne gruppe?", asked where the question comes up
 * rather than on a settings page the member has to go and find. The dialog on
 * /indstillinger/notifikationer stays: it is where you see every group you
 * have an opinion about at once. This is where you form one.
 *
 * ONLY FOR ACTIVE MEMBERS. A pending applicant and a stranger get no
 * notifications from the group to configure, and the endpoint would refuse
 * them anyway (`can.update` is the active-membership predicate).
 *
 * THE DOCUMENT IS FETCHED ON MOUNT, not on first open. Deferring it to the
 * open saved a request and cost the icon its meaning: with nothing in the
 * cache the bell drew its outline state on every group page — muted groups
 * included — and only ever became true for a member who happened to open the
 * popover (OSO-540). The state is the reason this button is in the header at
 * all, so it is worth a request. It is ONE request, not one per group: `GET
 * /me/notification-preferences` carries the account-wide switches AND every
 * override embedded, and the query is shared with a staleTime, so a session
 * pays for it once however many groups it walks through.
 *
 * THE ICON IS STILL HONEST ABOUT NOT KNOWING. Until that first response lands
 * there is no muted/active state to draw, so it draws a plain bell rather than
 * guessing at one — but the window is now a request, not the whole visit.
 */
/**
 * A small framed picture-button beside the group's name — the bell, and the
 * membership button next to it (`GroupHeader`): one size, one frame.
 */
export const GROUP_ICON_BUTTON = "h-9 px-3 text-sm font-medium rounded-lg border transition-colors flex items-center";
/** A bordered 36px square holding one icon — the event page's edit, share and calendar buttons. */
export const OUTLINE_ICON_BUTTON = `${GROUP_ICON_BUTTON} shrink-0 bg-surface text-foreground border-border hover:bg-muted`;

export function GroupNotificationBell({
  groupId,
  groupSlug,
  hiddenFromFeed,
  className,
}: {
  groupId: number;
  groupSlug: string;
  /** The member's "Skal gruppen med i dit feed?"; its switch is drawn when given. */
  hiddenFromFeed?: boolean;
  /** The button's, e.g. the group card's 44px height beside Medlem and Del. */
  className?: string;
}) {
  const t = useT(m);
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  // On a phone the switches are in the one drawer from the bottom, as every
  // menu there is; from `sm` up, the popover by the bell.
  const { drawer, popover, drawerGone } = useDrawerChoice(open);
  /** The anchor, for both the placement and the visibility check below — and where Escape puts focus back. */
  const bellRef = useRef<HTMLButtonElement>(null);
  const panelRef = useDismissable<HTMLDivElement>(popover, () => setOpen(false), { returnFocus: bellRef });

  const { prefs, draft, resolved, defaults, settings } = useGroupNotificationSettings(groupId, groupSlug, hiddenFromFeed);

  /**
   * WHERE THE POPOVER GOES — OSO-761.
   *
   * It was `absolute left-0 top-full` under a `max-w-[calc(100vw-2rem)]` cap.
   * The cap narrows the box; it cannot MOVE it, and `left-0` pins its left edge
   * to a bell that sits at the right-hand end of the group header, so on a
   * phone the panel ran off the right edge unreadable. `lib/anchoredPosition.ts`
   * already clamps both edges to the viewport, so this asks it instead of
   * inventing a second set of rules.
   *
   * `fixed` rather than a portal, as `ReactionTooltipCard` does it: it escapes
   * ancestor clipping while staying inside `panelRef`, which is what keeps
   * `useDismissable`'s outside-click working.
   *
   * NOTHING RENDERS UNTIL `pos` HAS AN ANSWER — the hook measures in a passive
   * effect, and a frame with no panel is invisible where a frame with the panel
   * in the wrong place is not.
   */
  const pos = useAnchoredPosition(bellRef, popover, {
    preferred: "below",
    desiredHeight: prefs ? PANEL_HEIGHT_ESTIMATE : PANEL_LOADING_HEIGHT,
    minHeight: prefs ? undefined : PANEL_LOADING_HEIGHT,
    // Its OWN width: the anchor is a 42px bell, so an anchor-derived width
    // would both size the panel wrong and clamp its left edge against a width
    // it does not have.
    width: PANEL_WIDTH,
  });

  /**
   * IT CLOSES WHEN THE BELL GOES BEHIND THE SITE HEADER.
   *
   * `fixed` is what made this a question: the old `absolute` panel scrolled
   * away with the header, while this one is clamped INTO the viewport and so
   * sat parked against the top edge over the sticky `SiteHeader` (same `z-50`,
   * later in the DOM) attached to nothing. `useDismissable` is mousedown and
   * Escape only, so no scroll closed it.
   *
   * `rootMargin` IS THE FIX, NOT `threshold`. IntersectionObserver models
   * clipping, never OCCLUSION: a bell that has gone behind the header is
   * invisible but still intersecting, so a default root reports nothing.
   * Shrinking the root by the header's own height makes "hidden" and "not
   * intersecting" the same event.
   *
   * Guarded like `useThreadFocus`: jsdom ships no IntersectionObserver, so
   * without this a test that opens the popover throws instead of simply going
   * without scroll-dismissal.
   */
  useEffect(() => {
    const bell = bellRef.current;
    if (!popover || !bell || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) setOpen(false);
      },
      { threshold: 0, rootMargin: `-${SITE_HEADER_PX}px 0px 0px 0px` },
    );
    observer.observe(bell);
    return () => observer.disconnect();
  }, [popover]);

  /**
   * THE SETTING, IN WORDS — OSO-546. The glyph has three states and the
   * switches many combinations, so the button also SAYS which one it is
   * drawing: "Lydløs", "Kun når det angår mig" or "Tilpasset" — the reading
   * `deriveSummary` makes of the switches — in the same words as the panel's
   * header, which reaches a screen reader where a fill state never did.
   *
   * Only once `prefs` has landed. Until then the shipped defaults would name a
   * setting nobody has chosen, which is exactly the guess the icon refuses to
   * make (OSO-540).
   */
  const summary = prefs ? deriveSummary(draft, defaults) : null;
  const muted = summary === "lydloes";
  const bellLabel = summary
    ? t.fromTheGroupWithSummary(summaryLabel(summary, locale))
    : t.fromTheGroup;

  return (
    <div className="relative" ref={panelRef}>
      <button
        ref={bellRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={bellLabel}
        title={bellLabel}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        // Muted is drawn like its neighbours: the line through the bell says
        // it, in every colour mode. A grey button on a grey fill read as
        // switched off rather than as a setting.
        className={cn(GROUP_ICON_BUTTON, "bg-surface text-foreground border-border hover:bg-muted", className)}
      >
        <BellIcon muted={muted} active={!muted && (resolved.posts || resolved.comments)} />
      </button>

      {drawer && (
        <Drawer open={open} onClose={() => setOpen(false)} title={t.fromTheGroup} onGone={drawerGone}>
          {settings}
        </Drawer>
      )}
      {popover && pos && (
        <div
          role="dialog"
          aria-label={t.fromTheGroup}
          style={{
            position: "fixed",
            top: pos.top,
            left: pos.left,
            width: pos.width,
            // The verdict on HEIGHT is used too, not just the one on which
            // side: a short viewport holds the panel on neither, and without
            // the cap it is drawn past the edge with nothing to scroll.
            // `overflowY`, never the `overflow` shorthand — jsdom does not
            // expand it, so a test asserting on that asserts on nothing.
            maxHeight: pos.maxHeight,
          }}
          className="bg-surface rounded-xl border border-border shadow-lg z-50 flex flex-col overflow-hidden"
        >
          {/* THE SAME PANEL AS THE HEADER'S NOTIFICATIONS AND MESSAGES: a
              title row that stays put (`DropdownHeader`) over a list that
              scrolls with the site's own scrollbar (`OverlayScrollArea`). The
              scroll is contained: reaching the end must not chain to the
              document, which moves the bell behind the header and closes the
              popover under the finger. */}
          <DropdownHeader title={t.fromTheGroup} />
          <OverlayScrollArea className="min-h-0 flex-1" inset={PANEL_INSET} thumbClassName="right-0.5">
          {settings}
          </OverlayScrollArea>
        </div>
      )}
    </div>
  );
}

/**
 * Three states in one glyph: struck through for a muted group, filled for one
 * the member follows, outline for everything else — including the moment
 * before the document arrives, which is the only thing `active: false` can
 * mean while it is still in flight.
 *
 * THREE, NOT FOUR, AND THAT IS THE ANSWER (OSO-546). "Kun når det angår mig"
 * and "ingen holdning" share the outline: for the shipped defaults an
 * untouched group IS that setting, so they are one state, not two that look
 * alike. What the button owes the member is the NAME of the state, and
 * `bellLabel` above is where it says it.
 */
function BellIcon({ muted, active }: { muted: boolean; active: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill={active ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      {muted && <line x1="3" y1="3" x2="21" y2="21" />}
    </svg>
  );
}

/**
 * ONE GROUP'S NOTIFICATION SWITCHES, wherever they are drawn: the bell's
 * popover and the membership menu's "Administrer notifikationer" dialog
 * (OSO-1818). `settings` is the panel's body; the rest is what the bell
 * draws its state from. With `hiddenFromFeed`, the feed question too.
 */
export function useGroupNotificationSettings(groupId: number, groupSlug: string, hiddenFromFeed?: boolean) {
  const t = useT(m);
  const [pending, setPending] = useState<GroupOverrideDraft | null>(null);
  const { data: prefs } = useNotificationPreferences();
  const setOverride = useSetGroupOverride();
  const removeOverride = useDeleteGroupOverride();

  const stored = prefs?.groupOverrides.find((o) => o.groupId === groupId);
  const defaults = accountDefaults(prefs);
  // The optimistic copy wins until the write lands. The mutation writes the
  // answer straight into the cached document, so by the time this clears the
  // two agree and nothing flickers back.
  const draft = pending ?? draftFrom(stored);
  const resolved = resolveDraft(draft, defaults);

  /**
   * NOTHING IS DISABLED WHILE A SAVE IS IN FLIGHT. It used to be, and every tap
   * dimmed all five switches and brightened them again. The switch shows the
   * new position at once (`pending`), the saves run one at a time in the order
   * they were made (the mutation's `scope`), and `mutate`'s own `onSettled`
   * fires for the newest call only — so a second tap is never undone by the
   * first one's answer.
   */
  const save = (next: GroupOverrideDraft) => {
    setPending(next);
    // THE WHOLE ROW, EVERY TIME. The PUT is an upsert and an absent field is
    // cleared, not kept — see `SetGroupOverrideBodySchema`.
    setOverride.mutate(
      { ref: groupSlug, input: next },
      { onSettled: () => setPending(null) },
    );
  };

  const reset = () => {
    setPending(null);
    removeOverride.mutate({ ref: groupSlug, groupId });
  };

  // The switches alone: the dialog gives them its own padding (`DialogBody`).
  const body = (
    <>
      {!prefs ? (
        <Loader fill={false} label={t.loadingSettings} className="py-6" />
      ) : (
        <GroupNotificationSettings
          draft={draft}
          defaults={defaults}
          onChange={save}
          onReset={stored ? reset : undefined}
          idPrefix={`gruppe-${groupId}`}
          feed={
            hiddenFromFeed === undefined ? undefined : (
              <GroupFeedSwitch groupSlug={groupSlug} hidden={hiddenFromFeed} idPrefix={`gruppe-${groupId}`} />
            )
          }
        />
      )}
    </>
  );

  const settings = <div className="p-4">{body}</div>;

  return { prefs, draft, resolved, defaults, body, settings };
}

/**
 * "ADMINISTRER NOTIFIKATIONER" (OSO-1818): the same switches as the bell's,
 * in a dialog opened from the membership menu, where people looked for how
 * to stop a group's notifications. The bell is back beside it on the card.
 */
export function GroupNotificationsDialog({
  groupId,
  groupSlug,
  hiddenFromFeed,
  onClose,
}: {
  groupId: number;
  groupSlug: string;
  hiddenFromFeed?: boolean;
  onClose: () => void;
}) {
  const t = useT(m);
  const { body } = useGroupNotificationSettings(groupId, groupSlug, hiddenFromFeed);
  return (
    <Dialog open onClose={onClose} align="top">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.fromTheGroup}</DialogTitle>
      </DialogHeader>
      <DialogBody>{body}</DialogBody>
    </Dialog>
  );
}
