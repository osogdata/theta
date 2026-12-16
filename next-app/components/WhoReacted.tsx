"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { Emoji } from "@/components/ui/Emoji";
import { Avatar } from "@/components/ui/Avatar";
import { Loader } from "@/components/ui/Loading";
import { Drawer } from "@/components/ui/Drawer";
import { useAnchoredPosition } from "@/lib/hooks/useAnchoredPosition";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useWhoReacted, type ReactionSource } from "@/lib/hooks/useWhoReacted";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { useT } from "@/lib/i18n/client";
import { profileHref } from "@/lib/profileHref";
import mReactions from "@/lib/i18n/messages/cReactions";
import mFeed from "@/lib/i18n/messages/cFeed";
import { countPillTipShown, endPillTip, noteYourRowUsed, pillTipDue } from "@/lib/pillTip";
import common from "@/lib/i18n/messages/common";
import { cn } from "@/components/ui/cn";

/** One pill's numbers, as the post, comment and message summaries all carry them. */
export interface ReactionCount {
  emoji: string;
  url: string | null;
  count: number;
  mine: boolean;
}

/** What a "Dig" row does: add or take back the reader's own reaction. */
export interface YourReactions {
  /** Adds the emoji, or takes it back when it is yours (the pill's own toggle). */
  onToggle: (emoji: string, url: string | null) => void;
  /** May the reader react here? If not, `onBlocked` says why (or the add rows are left out). */
  canReact: boolean;
  onBlocked?: () => void;
}

/**
 * THE LIST BEHIND A PILL (Thea, 2026-11-22) — the drawer's on a phone and the
 * card's on a computer. The reader comes first, drawn from the pills and not
 * the list: "Dig / Fjern din reaktion" on each emoji that is theirs and,
 * on one emoji's own tab where they may react, "Tilføj" with the emoji (OSO-1607). Those
 * rows are buttons: they are how a keyboard or a screen reader adds and takes
 * back a reaction, which a double click on the pill cannot do (WCAG 2.1.1).
 * Everybody else is a face and a name that open the person's profile (OSO-1607).
 * More names load as the list scrolls.
 */
function ReactorList({
  source,
  counts,
  emoji,
  yours,
  showEmoji,
  compact = false,
  onNavigate,
}: {
  source: ReactionSource;
  counts: readonly ReactionCount[];
  /** The pill whose people these are. */
  emoji: string;
  yours: YourReactions;
  /** Each row ends with its emoji (the drawer's; a card is one emoji's). */
  showEmoji: boolean;
  /** A card's rows: closer together, with small faces. */
  compact?: boolean;
  /** A row's profile link was followed: the card closes, which may outlive the page under it (the chat dock). */
  onNavigate?: () => void;
}) {
  const t = useT(mReactions);
  const tc = useT(common);
  const me = useCurrentUser().data;
  const { data, isError, isPending, hasNextPage, isFetchingNextPage, fetchNextPage } = useWhoReacted(source, emoji, true);
  const others = (data ?? []).filter((r) => me == null || Number(r.user.id) !== Number(me.id));

  // More when the end of the list comes into view.
  const end = useInfiniteScrollRef(hasNextPage, isFetchingNextPage, fetchNextPage);

  // Yours to take back, or — where the reader may react, or be told why not — to add.
  const here = counts.filter((c) => c.emoji === emoji);
  const yourRows = here.filter((c) => c.mine || yours.canReact || yours.onBlocked != null);
  const total = here.reduce((n, c) => n + c.count, 0);
  const mineHere = here.some((c) => c.mine);
  // A face on every row, small in the card (Niels, 2026-11-25).
  const faceSize = compact ? "xs" : "md";
  const face = <Avatar url={me?.avatar_template} name={me?.name ?? t.you} alt="" size={faceSize} />;

  return (
    <ul className={cn("flex flex-col", compact ? "gap-0.5 px-2 pb-2" : "pb-2")}>
      {yourRows.map((c) => {
        const press = () => {
          if (!(c.mine || yours.canReact)) return yours.onBlocked?.();
          noteYourRowUsed();
          yours.onToggle(c.emoji, c.url);
        };
        return (
          <li key={`you-${c.emoji}`}>
            <button
              type="button"
              onClick={press}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary",
                // A card's row is as tall adding as taking back: nothing moves under the pointer.
                compact ? "min-h-12 gap-2 px-2 py-1.5" : "px-4 py-2",
              )}
            >
              {c.mine ? (
                face
              ) : (
                // Not yours yet: a "+" where your face would be.
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid shrink-0 place-items-center rounded-full bg-muted text-primary ring-1 ring-inset ring-primary/35 forced-colors:border forced-colors:border-[CanvasText]",
                    compact ? "h-6 w-6 text-base" : "h-10 w-10 text-xl",
                  )}
                >
                  +
                </span>
              )}
              {c.mine ? (
                <span className="min-w-0 flex-1">
                  <span className={cn("block font-semibold text-foreground", compact ? "text-sm" : "text-base")}>{t.you}</span>
                  <span className="block text-xs text-muted-foreground">{t.removeYours}</span>
                </span>
              ) : (
                // Not yours yet: what the row does, with the emoji it adds (OSO-1607).
                <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
                  {t.addYours}
                  <Emoji emoji={c.emoji} url={c.url} size={compact ? "md" : "lg"} noto />
                </span>
              )}
              {showEmoji && c.mine && <Emoji emoji={c.emoji} url={c.url} size="lg" noto />}
            </button>
          </li>
        );
      })}
      {others.map((r, i) => {
        const row = cn("flex items-center text-foreground", compact ? "gap-2 px-2 py-1 text-sm" : "gap-3 px-4 py-2 text-base");
        const inside = (
          <>
            <Avatar url={r.user.avatar.small} name={r.user.name ?? ""} alt="" size={faceSize} />
            <span className="min-w-0 flex-1 break-words">{r.user.name || t.unknownName}</span>
            {showEmoji && <Emoji emoji={r.emoji} url={r.url} size="lg" noto />}
          </>
        );
        // A row opens its person's profile (Niels, 2026-11-25); one whose account is gone is only a name.
        const href = profileHref(Number(r.user.id));
        return (
          // Two people may share a name, and a person may hold several emojis: the place is the key.
          <li key={i}>
            {href ? (
              <Link href={href} onClick={onNavigate} className={cn(row, "rounded-lg hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary")}>
                {inside}
              </Link>
            ) : (
              <div className={row}>{inside}</div>
            )}
          </li>
        );
      })}
      {isError ? (
        <li role="status" className="px-4 py-3 text-sm text-muted-foreground">
          {tc.somethingWentWrongTryAgain}
        </li>
      ) : isPending ? (
        // The card opens at its final height: a quiet row for each name still to
        // come (the pill's count less yours), not a loader it then grows from
        // (Thea, 2026-11-23). Past the card's height its names scroll anyway.
        Array.from({ length: Math.min(PLACEHOLDER_ROWS, Math.max(0, total - (mineHere ? 1 : 0))) }, (_, i) => (
          <li key={`wait-${i}`} aria-hidden="true" className={cn("flex items-center", compact ? "gap-2 px-2 py-1 text-sm" : "gap-3 px-4 py-2 text-base")}>
            <span className={cn("shrink-0 rounded-full bg-muted/70 placeholder-edge", compact ? "h-6 w-6" : "h-10 w-10")} />
            <span className="h-[1lh] w-full max-w-28 rounded bg-muted/70 placeholder-edge animate-pulse motion-reduce:animate-none" />
          </li>
        ))
      ) : isFetchingNextPage ? (
        <li>
          <Loader fill={false} className="py-4" />
        </li>
      ) : yourRows.length === 0 && others.length === 0 ? (
        <li role="status" className="px-4 py-3 text-sm text-muted-foreground">
          {t.noNames}
        </li>
      ) : null}
      <li ref={end} aria-hidden="true" className="h-px" />
    </ul>
  );
}

/**
 * ON A PHONE (and any touch screen narrow enough for the one drawer): a tap
 * on a pill opens who reacted with it, under a tab per emoji. No "Alle" tab
 * (Thea, 2026-11-24): a tab of everyone was the tallest by far, and either
 * set the drawer's height for every tab or jumped it.
 */
export function WhoReactedDrawer({
  open,
  onClose,
  onGone,
  source,
  counts,
  initialEmoji,
  yours,
}: {
  open: boolean;
  onClose: () => void;
  onGone: () => void;
  source: ReactionSource;
  counts: readonly ReactionCount[];
  initialEmoji: string;
  yours: YourReactions;
}) {
  const t = useT(mReactions);
  const [tab, setTab] = useState(initialEmoji);
  const mayAdd = yours.canReact || yours.onBlocked != null;
  // WHAT THE DRAWER OPENED WITH, kept until it closes (Thea, 2026-11-23): the
  // tabs in their order then, the emojis that were yours then, and the height
  // of its tallest tab then. A tab whose last reaction is taken back stays (at
  // 0), your taken-back row stays (as its undo), and the drawer neither jumps
  // to another tab nor shrinks: nothing moves under the finger.
  const [opened, setOpened] = useState(() => snapshot(counts, mayAdd));
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      // Each opening starts on the pill that was tapped.
      setTab(initialEmoji);
      setOpened(snapshot(counts, mayAdd));
    }
  }
  // The tabs: the opening's, in its order, with today's numbers (0 when gone),
  // and any emoji added since at the end.
  const live = new Map(counts.map((c) => [c.emoji, c]));
  const tabs: ReactionCount[] = [
    ...opened.order.map((o) => live.get(o.emoji) ?? { ...o, count: 0, mine: false }),
    ...counts.filter((c) => c.count > 0 && !opened.order.some((o) => o.emoji === c.emoji)),
  ];
  // The height: the opening's tallest tab, or more if something was added since.
  const rows = Math.max(opened.rows, tallest(tabs, mayAdd));
  const current = tabs.some((c) => c.emoji === tab) ? tab : (tabs[0]?.emoji ?? tab);
  const tabsKey = tabs.map((c) => `${c.emoji}${c.count}`).join(" ");

  // ONE PILL BEHIND THE CHOSEN TAB that slides to the next (left and width,
  // ¼ s), and the row scrolls smoothly to centre it — as the app's tab rows
  // (TabRow), so the eye keeps which emoji is where (Thea, 2026-11-23).
  const list = useRef<HTMLDivElement>(null);
  // THE ROW ENDS HALFWAY THROUGH A TAB where there are more than fit (Thea,
  // 2026-11-24): half an emoji at the edge says the row scrolls on. The space
  // between the tabs is chosen for that, once per opening.
  const [gap, setGap] = useState(TAB_GAP);
  // The row as it is drawn: the drawer draws its content only once it is up.
  const [rowEl, setRowEl] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const row = rowEl;
    if (!row) return;
    // Measured once the drawer has drawn the row: it opens into a panel that
    // may not be up yet (another drawer going down first), with no width.
    const fit = () => {
      if (row.clientWidth === 0) return false;
      const widths = [...row.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.offsetWidth);
      setGap(halfTabGap(widths, row.clientWidth, TAB_PAD));
      return true;
    };
    if (fit()) return;
    const watch = new ResizeObserver(() => fit() && watch.disconnect());
    watch.observe(row);
    return () => watch.disconnect();
    // Once per opening (and drawing): a gap that changed with every count would move the tabs under the finger
  }, [open, rowEl]);
  const [bar, setBar] = useState<{ x: number; w: number; slide: boolean } | null>(null);
  const placed = useRef(false);
  // The tab the row last scrolled to: it scrolls when the choice changes, not on every count.
  const scrolledTo = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) {
      placed.current = false;
      scrolledTo.current = undefined;
      return;
    }
    const row = list.current, on = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row || !on) return;
    const slide = placed.current;
    placed.current = true;
    setBar((b) => (b && b.x === on.offsetLeft && b.w === on.offsetWidth ? b : { x: on.offsetLeft, w: on.offsetWidth, slide }));
    if (scrolledTo.current === current) return;
    scrolledTo.current = current;
    // Opening, the row stays put where the tab is in view — so it ends on its half
    // tab; a tab chosen after is brought to the middle, sliding.
    if (!slide && on.offsetLeft + on.offsetWidth <= row.clientWidth) return;
    const target = Math.max(0, Math.min(on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2, row.scrollWidth - row.clientWidth));
    const still = !slide || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    row.scrollTo?.({ left: target, behavior: still ? "auto" : "smooth" });
    // A count's width changes with its number: the pill is measured again then too.
  }, [open, current, tabsKey, gap]);
  const tabClass = (on: boolean) =>
    cn(
      "relative z-10 inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold tabular-nums transition-colors duration-250",
      on ? "text-primary forced-colors:outline-2 forced-colors:outline-solid" : "text-muted-foreground",
    );
  return (
    <Drawer open={open} onClose={onClose} title={t.reactions} titleHidden onGone={onGone}>
      <div
        ref={(el) => {
          list.current = el;
          setRowEl(el);
        }}
        role="tablist"
        aria-label={t.reactions}
        data-no-scrollbar
        style={{ columnGap: gap }}
        className="no-scrollbar sticky top-0 z-10 flex overflow-x-auto border-b border-border bg-surface px-3 pb-2"
      >
        {bar && (
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-0 left-0 h-9 rounded-full bg-primary-muted forced-colors:hidden",
              bar.slide && "transition-[transform,width] duration-250 ease-[cubic-bezier(0.33,1,0.68,1)] motion-reduce:transition-none",
            )}
            style={{ width: bar.w, transform: `translateX(${bar.x}px)` }}
          />
        )}
        {tabs.map((c) => (
          <button
            key={c.emoji}
            type="button"
            role="tab"
            aria-selected={current === c.emoji}
            aria-label={t.reactionChip(c.emoji, c.count)}
            onClick={() => setTab(c.emoji)}
            className={tabClass(current === c.emoji)}
          >
            <Emoji emoji={c.emoji} url={c.url} size="md" noto />
            {c.count}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={t.whoReacted(current)} style={{ minHeight: rows * DRAWER_ROW + 8 + END_MARKER }}>
        <ReactorList key={current} source={source} counts={tabs} emoji={current} yours={yours} showEmoji />
      </div>
      <PillTip open={open} touch className="mx-4 mb-4" />
    </Drawer>
  );
}

/** The drawer's opening: its tabs' order and its tallest tab's rows. */
function snapshot(counts: readonly ReactionCount[], mayAdd: boolean) {
  const shown = counts.filter((c) => c.count > 0);
  return {
    order: shown.map(({ emoji, url }) => ({ emoji, url })),
    rows: tallest(shown, mayAdd),
  };
}

/** The rows of the drawer's tallest tab: an emoji's count, plus your add row where it is not yours. */
function tallest(tabs: readonly ReactionCount[], mayAdd: boolean) {
  return Math.max(0, ...tabs.map((c) => c.count + (!c.mine && mayAdd ? 1 : 0)));
}

/** The space between the drawer's tabs, and the row's padding at each end (`px-3`). */
const TAB_GAP = 6;
const TAB_PAD = 12;
/** From a tab's left edge to the middle of its emoji: `px-3` and half an `md` emoji (Thea, 2026-11-24: half an emoji, not half a tab). */
const TAB_EMOJI_MIDDLE = 12 + 10;

/**
 * The space between tabs at which the row's right edge falls in the middle of
 * a tab's emoji, as near the usual `TAB_GAP` as can be (between 4 and 16 px); the usual
 * gap where every tab fits, or no space between makes such a cut.
 */
function halfTabGap(widths: readonly number[], rowWidth: number, pad: number): number {
  const all = pad * 2 + widths.reduce((n, w) => n + w, 0) + TAB_GAP * (widths.length - 1);
  if (all <= rowWidth) return TAB_GAP;
  let best = TAB_GAP;
  let off = Infinity;
  let before = pad;
  for (let i = 1; i < widths.length; i++) {
    before += widths[i - 1];
    // Tab i's middle on the edge: pad + the i tabs before + i gaps + half of it = the row.
    // Tab i's EMOJI cut in half: its padding (px-3) and half the emoji (md, 20) past the edge's left.
    const g = (rowWidth - TAB_EMOJI_MIDDLE - before) / i;
    if (g >= 4 && g <= 16 && Math.abs(g - TAB_GAP) < off) {
      best = g;
      off = Math.abs(g - TAB_GAP);
    }
  }
  return best;
}

/** Enough waiting rows to fill a card or a drawer: more would only scroll. */
const PLACEHOLDER_ROWS = 12;
/** A drawer row's height: an avatar (40) and its padding (2 × 8). */
const DRAWER_ROW = 56;
/**
 * The list's last item, the 1px marker that asks for the next names. Left
 * out of the height, the tallest tab stood 1px over the others (Thea,
 * 2026-11-24: "tiny difference in drawer height").
 */
const END_MARKER = 1;

/** The card's width, and how tall it grows before its names scroll. */
const CARD_WIDTH = 224;
const CARD_HEIGHT = 320;

/**
 * ON A COMPUTER: a click on a pill opens this card by it, at once — not a
 * hover (Thea, 2026-11-22), and not after the wait for a double click (Thea,
 * 2026-11-23: it felt slow). White, the emoji big on top and how many, then the names one
 * per line; only the names scroll. Escape or a click outside closes it, and
 * focus goes back to the pill.
 */
export function WhoReactedCard({
  anchorRef,
  onClose,
  source,
  chip,
  yours,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  source: ReactionSource;
  chip: ReactionCount;
  yours: YourReactions;
}) {
  const t = useT(mReactions);
  const pos = useAnchoredPosition(anchorRef, true, {
    preferred: "below",
    desiredHeight: CARD_HEIGHT,
    minHeight: 160,
    width: CARD_WIDTH,
    align: "center",
  });
  // A press on its own pill is the pill's to answer (close, or a double click's reaction).
  const ref = useDismissable<HTMLDivElement>(true, onClose, { returnFocus: anchorRef, ignore: anchorRef });
  // Focus into the card once it is placed, on its first button (yours) or the card itself.
  const placed = pos !== null;
  useEffect(() => {
    if (!placed) return;
    const card = ref.current;
    (card?.querySelector<HTMLElement>("ul button, ul a[href]") ?? card)?.focus();
  }, [placed, ref]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t.whoReacted(chip.emoji)}
      tabIndex={-1}
      style={{
        position: "fixed",
        // Above the pill it hangs from its BOTTOM edge, so the gap to the pill is
        // the same however many names it holds (Thea, 2026-11-23: a short card was
        // placed for a tall one and floated far above).
        ...(pos?.placement === "above"
          ? { bottom: window.innerHeight - (pos.top + pos.maxHeight) }
          : { top: pos?.top ?? 0 }),
        left: pos?.left ?? 0,
        width: CARD_WIDTH,
        maxHeight: pos ? Math.min(CARD_HEIGHT, pos.maxHeight) : CARD_HEIGHT,
        visibility: placed ? "visible" : "hidden",
      }}
      className="z-50 flex flex-col overflow-hidden rounded-2xl border border-border bg-surface text-foreground shadow-lg outline-none forced-colors:border-[CanvasText]"
    >
      <div className="flex shrink-0 flex-col items-center gap-1 border-b border-border px-3 pb-2.5 pt-3.5">
        <Emoji emoji={chip.emoji} url={chip.url} size="3xl" noto />
        <span className="text-sm font-semibold tabular-nums">{t.reactionCount(chip.count)}</span>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain pt-1.5">
        <ReactorList source={source} counts={[chip]} emoji={chip.emoji} yours={yours} showEmoji={false} compact onNavigate={onClose} />
        <PillTip open touch={false} className="mx-2 mb-2" />
      </div>
    </div>
  );
}

/**
 * The double-tap tip (`lib/pillTip`), in the feed's tips card's look: the
 * "Tips" chip, small text, "OK" in the primary colour. Decided as the drawer
 * or card opens — before the paint, so it is there from the first frame.
 *
 * NOT FOR SCREEN READERS: with one, a double tap is an ordinary tap, so the
 * shortcut does not exist there; the "Dig" row is their way. Hidden from them,
 * and its "OK" is out of the Tab order.
 */
function PillTip({ open, touch, className }: { open: boolean; touch: boolean; className?: string }) {
  const t = useT(mReactions);
  const tf = useT(mFeed);
  // Decided as it opens, while rendering (the record is only read here), so
  // it is there in the first frame.
  const [opening, setOpening] = useState({ open: false, show: false });
  if (opening.open !== open) setOpening({ open, show: open && pillTipDue() });
  const show = opening.open && opening.show;
  // Counted once per opening that shows it, also under StrictMode's double effects.
  const counted = useRef(false);
  useEffect(() => {
    if (!show) {
      counted.current = false;
      return;
    }
    if (counted.current) return;
    counted.current = true;
    countPillTipShown();
  }, [show]);
  if (!show) return null;
  return (
    <div aria-hidden="true" className={cn("rounded-card border border-border bg-surface p-3", className)}>
      <span className="inline-block rounded-full border border-transparent bg-primary-muted px-3 py-1 text-xs font-semibold text-primary [.dark.high-contrast_&]:text-primary-muted-foreground forced-colors:border-[Highlight]">
        {tf.tipsChip}
      </span>
      <p className="mt-2 text-xs leading-relaxed text-foreground">{t.pillTip(touch)}</p>
      <button
        type="button"
        tabIndex={-1}
        onClick={() => {
          endPillTip();
          setOpening((o) => ({ ...o, show: false }));
        }}
        className="mt-2 text-xs font-medium text-primary hover:underline"
      >
        {t.pillTipOk}
      </button>
    </div>
  );
}
