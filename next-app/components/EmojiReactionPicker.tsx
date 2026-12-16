"use client";

import { useState, useRef, useEffect, useLayoutEffect, useCallback, useImperativeHandle, useMemo, type Ref, type ReactNode } from "react";
import { useQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import { Emoji } from "@/components/ui/Emoji";
import { CHOSEN, EmojiGrid, EmojiNameBar, emojiSearchKeys, namedInBar } from "./EmojiGrid";
import { Drawer, useDrawerChoice } from "./ui/Drawer";
import { Input } from "./ui/Input";
import { cn } from "./ui/cn";
import { isPhone } from "@/lib/hooks/useIsDesktop";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { computeAnchoredPosition, popoverBoundsRect } from "@/lib/anchoredPosition";
import { REACTION_EMOJI, withSelected } from "@/lib/reactions";
import { isCustomShortcode } from "@/lib/emoji/shortcode";
import { getCustomEmojis } from "@/lib/api/emojis";
import { getEmojiFrequencies } from "@/lib/api/reactions";
import { useConversation } from "@/lib/hooks/useConversation";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { otherParticipants } from "@/app/beskeder/participants";
import type { EmojiUse } from "@/lib/api/reactions";
import { customEmojisKey } from "@/lib/hooks/useGroupPage";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cEmoji";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useHiddenGroup } from "@/lib/hooks/useGrouplessEvent";

// The line at the foot of the panel naming the emoji pointed at (`EmojiNameBar`).
// Drawn only where something can hover (`EmojiNameBar`), so budgeted only there:
// asked as the popover is placed. No `matchMedia` (jsdom) counts as a computer.
const NAME_BAR_HEIGHT = 52;
const nameBarHeight = () =>
  typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia("(hover: hover)").matches ? NAME_BAR_HEIGHT : 0;
const MENU_HEIGHT = 380;
// The scrolling emoji grid's natural cap (`max-h-56`), and what MENU_HEIGHT
// budgets for it — the difference is the panel's fixed chrome around it (the
// frequently-used row and the search box above; the name bar below is added
// where it is drawn), which is
// what has to be paid for before a single emoji is visible.
const GRID_HEIGHT = 244;
const PANEL_CHROME = MENU_HEIGHT - GRID_HEIGHT; // plus the name bar, where there is one
// Below this the grid is not worth rendering (roughly two rows), so a box too
// cramped for even that overflows deliberately rather than showing a sliver.
const MIN_GRID_HEIGHT = 96;
// The collapsed quick bar: one row of emoji buttons (~43px at QUICK_WIDTH)
// plus padding.
const QUICK_BAR_HEIGHT = 60;
// `mb-1.5`/`mt-1.5`: the small, fixed space between the button and the panel.
// No point between them: under it the grid's emoji were cut off by a white
// wedge (Thea, 2026-11-23); the panel sits right by its button instead.
const POPOVER_GAP = 6;
// A slow line may keep the reader's own bar from coming at once: drawn empty
// rather than not at all after this long.
const BAR_WAIT_MS = 400;
// The expanded panel: wide enough for the nine category tabs at ~30px each
// (OSO-1526; at 240px they were 23px). The collapsed quick bar keeps 240, so
// its seven buttons stay the size they were. Either yields to a narrower box
// (three chat docks side by side are ~317px each): see `panelWidth`.
const MENU_WIDTH = 320;
const QUICK_WIDTH = 240;

// Shown as the "frequently used" row until the caller has a real usage
// history — the same six sentiments the fixed reaction picker used to
// offer, so there's no empty-feeling first run.
/** `selected`'s default, one array for every render rather than a new `[]`. */
const NOTHING_SELECTED: readonly { emoji: string; url: string | null }[] = [];

/** How many emoji the quick bar shows before "+". */
const QUICK_COUNT = 6;

const DEFAULT_QUICK_EMOJI: EmojiUse[] = Object.values(REACTION_EMOJI).map((emoji) => ({
  emoji,
  url: null,
  count: 0,
}));

/** One emoji in the quick bar or the frequently-used row — same button in
 * both places, only the width differs (the bar shares one row, the row is a
 * grid cell). */
function FrequentEmojiButton({
  item,
  group,
  onPick,
  selected = false,
  className,
}: {
  item: EmojiUse;
  /** "Ofte brugt", for the name bar. */
  group: string;
  onPick: (emoji: string, url: string | null) => void;
  /** The reader already reacted with it: drawn as chosen, and a pick takes it off. */
  selected?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(item.emoji, item.url)}
      {...namedInBar(item.emoji, item.url, group)}
      aria-pressed={selected}
      className={cn(
        "aspect-square min-w-0 overflow-hidden rounded-lg flex items-center justify-center transition-colors",
        selected ? CHOSEN : "hover:bg-muted",
        className
      )}
    >
      <Emoji emoji={item.emoji} url={item.url} size="lg" noto />
    </button>
  );
}

interface EmojiReactionPickerProps {
  /** Called with the value to react with — a literal unicode character, or
   * a bare custom-emoji shortcode (no colons) — and its display URL when
   * it's a custom emoji. */
  onSelect: (emoji: string, customEmojiUrl?: string | null) => void;
  children: React.ReactNode;
  hoverMode?: boolean;
  /** Fires the default quick reaction on a plain click in hoverMode (the full picker opens on hover instead). */
  onQuickLike?: () => void;
  /** Custom-emoji source for the library below the frequently-used row — pass exactly one. */
  groupId?: number;
  conversationId?: number;
  /** Open on the full search/grid panel rather than the quick bar — channel mode's rows (OSO-855). */
  startExpanded?: boolean;
  /** Closing it with a pick hands focus back to the trigger — channel mode's
   * rows (OSO-855). Escape does that everywhere (OSO-1112). */
  closeOnEscape?: boolean;
  /**
   * The reactions the reader already has on this item — one for a post or a
   * comment, any number on a DM message. Marked wherever they show — the
   * quick bar, the frequently-used row, the whole library and a search — and
   * a pick of one takes it back.
   */
  selected?: readonly { emoji: string; url: string | null }[];
  /**
   * Opens it from somewhere other than its trigger: a double tap on the post,
   * comment or message it reacts to (touch only, Thea 2026-11-22).
   */
  handleRef?: Ref<EmojiPickerHandle>;
}

/** What `handleRef` gets: the picker opened on its quick bar, as a click on the trigger would. */
export interface EmojiPickerHandle {
  open: () => void;
}

/**
 * The reaction trigger + popover used everywhere a post/comment/DM message
 * can be reacted to (replaces the old fixed-six-icon ReactionPicker and the
 * DM-only multi-panel DmReactionPicker): a frequently-used row, a search
 * box, then one flat library of standard + relevant custom emoji — no
 * per-group sub-pickers to click through.
 */
export function EmojiReactionPicker({
  onSelect,
  children,
  hoverMode,
  onQuickLike,
  groupId: groupIdProp,
  conversationId,
  startExpanded = false,
  closeOnEscape = false,
  selected = NOTHING_SELECTED,
  handleRef,
}: EmojiReactionPickerProps) {
  const t = useT(m);
  // A groupless event's discussion (OSO-1643) or a Nyt post (OSO-2326): a hidden group has no emoji to ask for.
  const groupId = useHiddenGroup() ? undefined : groupIdProp;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [openAbove, setOpenAbove] = useState(true);
  const [horizontalOffset, setHorizontalOffset] = useState(0);
  // The width the panel is drawn at: MENU_WIDTH or QUICK_WIDTH, or less when
  // the box it opens in is narrower. Drawn from the same number the offset is
  // computed from, or a shrunk box would place one width and draw another.
  const [panelWidth, setPanelWidth] = useState(startExpanded ? MENU_WIDTH : QUICK_WIDTH);
  // How tall the scrolling emoji grid may be — the full GRID_HEIGHT wherever
  // there is room, less where the container is short.
  const [gridHeight, setGridHeight] = useState(GRID_HEIGHT);
  // The grid's height trimmed to end halfway down a row of emoji (see `halfRowCut`).
  const [cutHeight, setCutHeight] = useState<number | null>(null);
  // Starts collapsed to a short quick-reaction bar every time the picker
  // opens; the "+" button in that bar expands to the full search/grid panel.
  const [expanded, setExpanded] = useState(startExpanded);
  // Whether BAR_WAIT_MS has passed since it opened (see `shown`).
  const [waited, setWaited] = useState(false);
  // The panel's box, popover or drawer, which the name bar watches for the emoji pointed at.
  const panelRef = useRef<HTMLDivElement>(null);
  const gridContentRef = useRef<HTMLDivElement>(null);
  // Set once the reader scrolls the grid or searches: the cut stays put from then on.
  const cutSettled = useRef(false);


  // Clearing the search sits on the close path rather than in an effect
  // watching `open`: `open` is local state, so closing always routes through
  // one of these three call sites.
  const close = useCallback(() => {
    setOpen(false);
    setWaited(false);
    setSearch("");
    setExpanded(startExpanded);
    setCutHeight(null);
    cutSettled.current = false;
  }, [startExpanded]);

  const triggerRef = useRef<HTMLDivElement>(null);
  // Focus inside the panel would fall to <body> when it unmounts, and the
  // next Tab would start again at the top of the page.
  const closeFromInside = useCallback((escaped = false) => {
    // The trigger's parent is the whole picker (`ref` below).
    const active = document.activeElement;
    const inPanel =
      triggerRef.current?.parentElement?.contains(active) &&
      !triggerRef.current.contains(active);
    close();
    if ((escaped || closeOnEscape) && inPanel) {
      // Without scrolling: the page may have moved under the open panel.
      triggerRef.current?.querySelector<HTMLElement>("button, a[href], [tabindex]")?.focus({ preventScroll: true });
    }
  }, [close, closeOnEscape]);

  // A click outside only closes: focusing the trigger then could scroll a row
  // the reader has scrolled away from back into view.
  // Below `sm` the picker is the one drawer instead of the small anchored
  // popover (`useDrawerChoice`, asked as it opens), and its search box skips
  // autoFocus there so opening it doesn't summon the phone's keyboard.
  // A popover hangs off Reagér; where Reagér is not drawn (a message's hover
  // button on an iPad or a narrow window, opened from ⋮ or a double tap), there
  // is nothing to hang it off, so the drawer rises instead.
  const { drawer: isMobile, popover, drawerGone } = useDrawerChoice(
    open,
    () => {
      const button = triggerRef.current?.firstElementChild;
      return isPhone() || (!!button && getComputedStyle(button).display === "none");
    },
  );
  // A click outside only closes: it does not also focus or press what is under the
  // pointer (Thea, 2026-11-23: a comment field took focus from it).
  const ref = useDismissable<HTMLDivElement>(popover, close, { escape: false, swallowOutside: true });

  // THE LAST ROW SHOWS HALF (Thea, 2026-11-23: a sliver of emoji at the
  // bottom edge looked cut off; half a row reads as "scroll for more").
  // Measured again whenever the grid's content changes size — the group's own
  // emoji are fetched as the picker opens and push every row down when they
  // land (Thea, 2026-11-24: whole rows at the edge) — but only until the
  // reader scrolls or searches: trimming it then would move the panel under them.
  useLayoutEffect(() => {
    if (isMobile || !open || !expanded) return;
    const content = gridContentRef.current;
    if (!content) return;
    const fit = () => {
      if (cutSettled.current) return;
      const cut = halfRowCut(content, gridHeight);
      if (cut !== null) setCutHeight(cut);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    return () => observer.disconnect();
  }, [isMobile, open, expanded, gridHeight]);

  // Escape is `useDismissable`'s own rule (capture phase, spent with
  // preventDefault so a dialog behind does not close too), but it refocuses.
  // In the drawer, the drawer's own Escape closes it and gives focus back.
  useEffect(() => {
    if (!popover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      closeFromInside(true);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [popover, closeFromInside]);
  const hoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Single-group mode (posts/comments/lightbox): that group's own custom emoji.
  const groupEmojisQuery = useQuery({
    queryKey: customEmojisKey(groupId),
    queryFn: () => getCustomEmojis(groupId!),
    enabled: open && groupId != null,
  });

  // DM mode: only groups every participant in THIS conversation actually
  // shares — `sharedGroups` is the union of the groups the viewer shares with
  // any ONE participant (the details pane needs that to list each participant
  // separately), so a group only one of several people in a group DM belongs
  // to would otherwise put its emoji in front of everyone else in the room.
  // The server enforces the same intersection when it resolves a shortcode
  // (`dmsRepo.sharedCustomEmoji`, OSO-513); this filter is what keeps the
  // picker from offering something the server would then leave literal.
  //
  // ONE READ, NOT TWO: `/details` is folded into the conversation document
  // (§2.14), and this is the same cache entry the open thread already holds,
  // so the picker costs nothing where it is actually used.
  const { data: conversation } = useConversation(conversationId ?? 0);
  const otherParticipantCount = conversation
    ? otherParticipants(conversation.participants).length
    : undefined;
  const commonGroups = (conversation?.sharedGroups ?? []).filter(
    (g) => g.members.length === otherParticipantCount
  );
  // A NOTE TO YOURSELF has nobody to share with: every group of yours lends
  // its emoji, as `sharedCustomEmoji` renders them for a room of one.
  const toSelf = conversation?.isSelfConversation === true;
  const { data: myGroups } = useMyGroups({ enabled: open && toSelf });
  // A group's own chat (OSO-1016) shares exactly its group with everyone in
  // it — and carries no `sharedGroups` (OSO-1029).
  const dmGroupIds = conversation?.group
    ? [conversation.group.id]
    : toSelf
      ? (myGroups ?? []).map((g) => g.id)
      : otherParticipantCount == null
        ? []
        : commonGroups.map((g) => g.group.id);
  const dmEmojiQueries = useQueries({
    queries: dmGroupIds.map((id) => ({
      queryKey: customEmojisKey(id),
      queryFn: () => getCustomEmojis(id),
      enabled: open,
    })),
  });

  const customEmojis =
    groupId != null
      ? (groupEmojisQuery.data?.items ?? [])
      : dmGroupIds.flatMap((id, i) => {
          const groupName = toSelf
            ? myGroups?.find((g) => g.id === id)?.name
            : commonGroups.find((g) => g.group.id === id)?.group.name;
          return (dmEmojiQueries[i]?.data?.items ?? []).map((e) => ({ ...e, groupName }));
        });

  /**
   * The frequency table records what the viewer reacted with ANYWHERE, and
   * `?groups=` is what decides which of those may come back.
   *
   * IT IS THE SAME OSO-389 SCOPE, ON THE ROUTE THAT ENFORCES IT. `GET
   * /me/emoji-frequencies` takes the groups whose CUSTOM emoji may appear;
   * omitting it means standard emoji only — which is exactly what the DM
   * picker wants before its shared groups have resolved, and exactly wrong
   * everywhere else. Sending no groups at all is why a group that reacts with
   * nothing but its own `:tak:` was shown six generic emoji instead.
   *
   * The scope is the same set the picker is SHOWING, so the client-side filter
   * below is now defence in depth rather than the only thing holding the row
   * to this group.
   */
  const frequencyScope = groupId != null ? [groupId] : dmGroupIds;
  const frequentQuery = useQuery({
    // The scope is part of the answer, so it is part of the key: the group
    // picker and a DM picker must not share one cached row.
    queryKey: ["emoji-frequencies", frequencyScope],
    queryFn: () => getEmojiFrequencies(frequencyScope),
    enabled: open,
    staleTime: 60 * 1000,
  });
  // Asked for as the pointer reaches the button, so the bar has its emoji by the click.
  const queryClient = useQueryClient();
  const prefetch = () => {
    void queryClient.prefetchQuery({
      queryKey: ["emoji-frequencies", frequencyScope],
      queryFn: () => getEmojiFrequencies(frequencyScope),
      staleTime: 60 * 1000,
    });
  };

  // Defence in depth over the server-side scoping above: the response is
  // still filtered against the emoji this picker is actually showing.
  // `customEmojis` is rebuilt on every render (it's assembled from several
  // query results), so key the memo on its shortcodes and URLs rather than
  // the array.
  const customEmojiKey = customEmojis.map((e) => `${e.shortcode} ${e.url}`).join("\n");
  const customEmojiIndex = useMemo(() => {
    const byShortcode = new Map<string, string>();
    const urls = new Set<string>();
    for (const line of customEmojiKey.split("\n").filter(Boolean)) {
      const [shortcode, url] = line.split(" ") as [string, string];
      urls.add(url);
      // On a clash (a DM's shared groups) the first group listed here wins;
      // the server orders its groups its own way, so the two may differ.
      if (!byShortcode.has(shortcode)) byShortcode.set(shortcode, url);
    }
    return { byShortcode, urls };
  }, [customEmojiKey]);
  const frequentEmojis = frequentQuery.data?.items;
  // Falling back to the defaults happens *after* filtering: a frequent row
  // that the filter empties out would otherwise leave the quick bar with
  // nothing in it but the "+".
  const frequent = useMemo(() => {
    const resolved = (frequentEmojis ?? []).flatMap((item) => {
      if (item.url != null) return customEmojiIndex.urls.has(item.url) ? [item] : [];
      if (!isCustomShortcode(item.emoji)) return [item];
      // A custom one without its picture (an old row whose stored URL the
      // server will not publish): drawn from this group's own emoji if it is
      // one of them, and left out if not, rather than shown as its `:name:`
      // text (OSO-1627).
      const url = customEmojiIndex.byShortcode.get(item.emoji);
      return url ? [{ ...item, url }] : [];
    });
    return resolved.length ? resolved : DEFAULT_QUICK_EMOJI;
  }, [frequentEmojis, customEmojiIndex]);
  // The quick-reaction bar shown before the picker expands: ALWAYS six — the
  // reader's most used first, topped up with the default six they don't
  // already have (the app's `quickReactions`, OSO-820; a history of three used
  // to draw a bar of three) — and whatever they already reacted with leads it,
  // even when it is not among those six (`withSelected`).
  const top = frequent.slice(0, QUICK_COUNT);
  const quickEmoji = withSelected(
    [...top, ...DEFAULT_QUICK_EMOJI.filter((d) => !top.some((item) => item.emoji === d.emoji && item.url == null))].slice(0, QUICK_COUNT),
    selected.map((x) => ({ ...x, count: 0 })),
  );
  // Until the reader's own row is in, the bar is six placeholders, not the
  // defaults: drawing those first and then swapping in the real ones under
  // the pointer was a flash of wrong buttons. A failed read falls back to
  // the defaults above.
  const quickLoading = frequentQuery.isPending && !frequentQuery.isError;
  // The popover fades in once, whole: when its emoji are there (or after
  // BAR_WAIT_MS), not empty first and filled under the reader (Thea, 2026-11-23).
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setWaited(true), BAR_WAIT_MS);
    return () => clearTimeout(timer);
  }, [open]);
  const shown = !quickLoading || waited || expanded;
  // The button says, to a screen reader, that its picker is open.
  useEffect(() => {
    triggerRef.current?.querySelector("button")?.setAttribute("aria-expanded", String(open && !isMobile));
  }, [open, isMobile]);
  // The search box takes focus without scrolling the page to it (Thea, 2026-11-23).
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && expanded && !isMobile) searchRef.current?.focus({ preventScroll: true });
  }, [open, expanded, isMobile]);

  // Re-measured when the picker expands, not just when it opens: it opens as
  // the short quick bar and grows to the full panel on "+", and a direction
  // picked for ~50px of popover can leave the expanded panel hanging out of
  // a tight container (the chat dock, the lightbox sidebar).
  //
  // WHICH BOX IT IS MEASURED AGAINST IS THE WHOLE POINT (OSO-560). The
  // popover is `position: absolute` inside the trigger, so it cannot escape a
  // clipping ancestor — and in the chat dock the window has room above the
  // message while the dock does not, which is how it opened upward and hung
  // across the dock's own header with its top row of emoji unreachable.
  // `popoverBoundsRect` returns that ancestor when one is marked and the
  // viewport when none is, so the feed is bounded by the window as before.
  //
  // The panel also SHRINKS: in a box too short for it on either side, the
  // emoji grid gets the room that is actually there and scrolls inside it,
  // rather than a full-height panel being placed on the roomier side and
  // clipped anyway.
  // Before the paint (a layout effect): measured after it, the expanded panel
  // was drawn for a frame or two on the quick bar's side and width — above,
  // half off the screen — and then jumped below (Thea's recording, 2026-11-20).
  useLayoutEffect(() => {
    if (!open || !ref.current) return;

    const anchor = ref.current.getBoundingClientRect();
    const panelHeight = (expanded ? MENU_HEIGHT + nameBarHeight() : QUICK_BAR_HEIGHT) + POPOVER_GAP;
    const { placement, maxHeight, left, width } = computeAnchoredPosition({
      anchor,
      viewport: popoverBoundsRect(ref.current),
      preferred: "above",
      desiredHeight: panelHeight,
      minHeight: QUICK_BAR_HEIGHT + POPOVER_GAP,
      align: "center",
      width: expanded ? MENU_WIDTH : QUICK_WIDTH,
    });

    setOpenAbove(placement === "above");
    // Only meaningful for the expanded panel, and the effect re-runs when it
    // expands — measuring the quick bar's own 56px would cap the grid at the
    // floor for the frame before that.
    if (expanded) {
      setGridHeight(
        Math.max(
          MIN_GRID_HEIGHT,
          Math.min(GRID_HEIGHT, maxHeight - POPOVER_GAP - PANEL_CHROME - nameBarHeight())
        )
      );
    }

    // The popover is centred on the trigger by `translateX(-50%)`; the offset
    // is how far the clamped left edge ended up from that centre.
    setPanelWidth(width);
    setHorizontalOffset(left - (anchor.left + anchor.width / 2 - width / 2));
  }, [open, expanded]);

  useEffect(() => {
    return () => {
      if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    };
  }, []);

  const openPicker = useCallback(() => setOpen(true), []);
  // OSO-1577: read-only until verified. No picker; a click opens the sheet.
  const { readOnly, intercept } = useVerificationGate();
  useImperativeHandle(
    handleRef,
    () => ({
      open: () => {
        // OSO-1577: read-only until verified — the sheet, as Reagér's click.
        if (intercept()) return;
        // Opened from the item, not from Reagér: a popover hangs off Reagér,
        // which may be off screen under a long post, so it is brought into
        // view first. A phone's drawer rises from the bottom wherever it is.
        if (!isPhone()) triggerRef.current?.scrollIntoView?.({ block: "nearest" });
        openPicker();
      },
    }),
    [openPicker, intercept],
  );
  // Yours, marked in the whole library too: one lookup per emoji button.
  const chosen = useMemo(() => new Set(selected.map((x) => x.emoji)), [selected]);


  const handleMouseEnter = useCallback(() => {
    if (!hoverMode || readOnly) return;
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    hoverTimeout.current = setTimeout(openPicker, 300);
  }, [hoverMode, openPicker, readOnly]);

  const handleMouseLeave = useCallback(() => {
    if (!hoverMode) return;
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    hoverTimeout.current = setTimeout(() => {
      close();
    }, 200);
  }, [hoverMode, close]);

  const handleClick = useCallback(() => {
    if (intercept()) return;
    if (hoverMode && onQuickLike) {
      onQuickLike();
    } else if (open) {
      close();
    } else {
      openPicker();
    }
  }, [hoverMode, onQuickLike, open, close, openPicker, intercept]);

  const pick = (emoji: string, url: string | null = null) => {
    onSelect(emoji, url);
    // A pick closes it, the bar and the library alike, and focus goes back to
    // the trigger (Niels, 2026-11-25: left open and only marked, it read as not
    // having taken the pick). Another reaction is another click on Reagér.
    closeFromInside(true);
  };

  const translateX = `calc(-50% + ${horizontalOffset}px)`;

  // Collapsed state (the default on open): a short row of common reactions
  // plus a "+" that expands to the full search/grid panel below.
  const quickBar = (
    <div className="p-2 flex items-center gap-0.5">
      {quickLoading
        ? Array.from({ length: QUICK_COUNT }, (_, i) => (
            // Each button's room, empty until the emoji come (2026-10-23).
            <div key={i} aria-hidden="true" className="flex-1 aspect-square p-1.5" />
          ))
        : quickEmoji.map((item, i) => (
            <FrequentEmojiButton key={`${item.emoji}-${i}`} item={item} group={t.frequentlyUsed} onPick={pick} selected={selected.some((x) => x.emoji === item.emoji)} className="flex-1" />
          ))}
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t.showAllEmojis}
        title={t.showAllEmojis}
        // A round "+" as the app's bar has (Reactions.tsx `plus`): the circle is
        // the button's look, the whole cell its target (Thea, 2026-11-23).
        className="group flex-1 aspect-square rounded-lg flex items-center justify-center text-muted-foreground"
      >
        <span className="grid h-8 w-8 place-items-center rounded-full bg-muted transition-colors group-hover:bg-foreground/[0.14] forced-colors:border forced-colors:border-[CanvasText]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </span>
      </button>
    </div>
  );

  const panel = (
    <>
      <div
        data-testid="frequent-row"
        className="p-2 border-b border-border grid grid-cols-8 gap-0.5"
      >
        {frequent.map((item, i) => (
          <FrequentEmojiButton key={`${item.emoji}-${i}`} item={item} group={t.frequentlyUsed} onPick={pick} selected={selected.some((x) => x.emoji === item.emoji)} className="w-full" />
        ))}
      </div>

      <div className="p-2 border-b border-border">
        <Input
          type="text"
          value={search}
          onChange={(e) => {
            cutSettled.current = true;
            setSearch(e.target.value);
          }}
          {...emojiSearchKeys}
          aria-label={t.searchEmojiLabel}
          placeholder={t.searchEmoji}
          ref={searchRef}
          className="w-full bg-surface-2 border border-border rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        />
      </div>

      {/* The top padding is on the CONTENT, not the scroll box: a sticky
          element stops at the box's padding edge, so `p-2` here left the
          category bar stuck 8px down with emoji scrolling through the gap. */}
      <div
        className={isMobile ? "min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2" : "overflow-y-auto px-2 pb-2"}
        // Its full height from the start: as a cap it grew under the reader while the
        // emoji came in, and a panel above the bar moved up with it (2026-11-20).
        style={isMobile ? undefined : { height: cutHeight ?? gridHeight }}
        onScroll={() => (cutSettled.current = true)}
      >
        <div ref={gridContentRef} className="pt-2">
        <EmojiGrid
          customEmojis={customEmojis}
          search={search}
          onSelectStandard={(emoji) => pick(emoji.char)}
          onSelectCustom={(emoji) => pick(emoji.shortcode, emoji.url)}
          customSectionLabel={conversationId != null ? t.groupEmojisShort : undefined}
          selected={chosen}
          noto
        />
        </div>
      </div>

      <EmojiNameBar within={panelRef} noto />
    </>
  );

  return (
    <div
      className="relative"
      ref={ref}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- catches the click bubbling from the trigger button passed as children; Enter/Space on it fire the same click */}
      <div
        ref={triggerRef}
        onClick={handleClick}
        onPointerEnter={prefetch}
        onFocus={prefetch}
      >
        {children}
      </div>
      {isMobile && (
        <Drawer open={open} onClose={close} title={t.chooseReaction} titleHidden onGone={drawerGone}>
          <GrowingBox>
            {expanded ? (
              // A HEIGHT OF ITS OWN, the emoji scrolling inside it (Thea, 2026-11-24):
              // as tall as its emoji, the library grew past the drawer's cap, which cut
              // the growth short — a jump, and a different one each time. Now the drawer
              // grows to this height in one even move, and the search stays in view.
              // Contained: the box around it growing does not lay its hundreds of emoji out again each frame.
              <div ref={panelRef} className="flex h-[min(70dvh,34rem)] flex-col [contain:strict]">{panel}</div>
            ) : (
              quickBar
            )}
          </GrowingBox>
        </Drawer>
      )}
      {popover && (
        <div
          className={cn(
            "absolute left-1/2 z-50",
            openAbove ? "bottom-full mb-1.5" : "top-full mt-1.5",
            shown ? "animate-[fade-in_150ms_ease-out] motion-reduce:animate-none" : "invisible",
          )}
          style={{ width: panelWidth, transform: `translateX(${translateX})` }}
        >
          <div ref={panelRef} className="bg-surface rounded-xl shadow-lg border border-border overflow-hidden forced-colors:border-[CanvasText]">
            {expanded ? panel : quickBar}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The height, at most `cap`, at which the grid's box ends halfway down a row
 * of emoji: the middle of the lowest row whose middle still fits. Null while
 * everything fits (nothing to cut), and `cap` when no row's middle is far
 * enough down to be worth the cut.
 */
function halfRowCut(content: HTMLElement, cap: number): number | null {
  if (content.offsetHeight <= cap) return null;
  const top = content.getBoundingClientRect().top;
  let best = 0;
  for (const button of content.querySelectorAll("button")) {
    const r = button.getBoundingClientRect();
    const middle = r.top - top + r.height / 2;
    if (middle <= cap && middle > best) best = middle;
  }
  return best >= MIN_GRID_HEIGHT ? Math.round(best) : cap;
}

/**
 * The drawer GROWS from the bar to the library instead of jumping to its new
 * height (Thea, 2026-11-23): the box follows its content's height with a
 * transition. The first height is taken as it is: the drawer's own rise
 * brings it in.
 */
function GrowingBox({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div
      style={{ height: height ?? undefined }}
      className="overflow-hidden transition-[height] duration-250 ease-out motion-reduce:transition-none"
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}
