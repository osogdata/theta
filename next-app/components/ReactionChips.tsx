"use client";

import { endPillTip } from "@/lib/pillTip";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Emoji } from "@/components/ui/Emoji";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import { EmojiReactionPicker } from "@/components/EmojiReactionPicker";
import { WhoReactedCard, WhoReactedDrawer, type ReactionCount, type YourReactions } from "@/components/WhoReacted";
import { useDrawerChoice } from "@/components/ui/Drawer";
import { isPhone } from "@/lib/hooks/useIsDesktop";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { tapSplitter } from "@/lib/doubleTap";
import type { ReactionSource } from "@/lib/hooks/useWhoReacted";
import { useT } from "@/lib/i18n/client";
import mReactions from "@/lib/i18n/messages/cReactions";
import common from "@/lib/i18n/messages/common";

type Counts = readonly ReactionCount[];

/**
 * 24px on a desktop, as Slack's; on touch 32px, and the `after:` box takes the
 * tap target to 44px (it is part of the button, so it takes the tap).
 */
const CHIP =
  "relative inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition-colors pointer-coarse:h-8 pointer-coarse:px-2.5 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5 pointer-coarse:after:content-['']";

// Mine: a soft outline (Niels, OSO-1242: the full primary read as heavy); the
// tinted fill and the primary count carry the "yours" as much as the edge.
const chipColours = (mine: boolean) =>
  mine
    ? `border-primary/35 bg-primary-muted text-primary [.dark.high-contrast_&]:text-primary-muted-foreground ${CHOSEN_FILL}`
    : "border-transparent bg-foreground/[0.08] text-foreground forced-colors:border-[color:ButtonText]";

/** `.animate-pill-out`'s length in globals.css: how long a pill that went is still drawn. */
const PILL_LEAVE_MS = 140;

/**
 * The pills as drawn (OSO-1242): the current ones, and for PILL_LEAVE_MS any
 * that just went, at the place it had, so a pill is seen to arrive and to
 * leave rather than the row jumping. Those there on the first render do not
 * grow in: a feed scrolling into view is not news. Kept as state adjusted
 * during render (React's escape hatch for "derived from the previous props"),
 * keyed on the emojis so a new `counts` array with the same pills is no change.
 */
function usePillTransitions(chips: Counts) {
  const key = chips.map((c) => c.emoji).join("\n");
  // Counts and colours too, so a pill that goes leaves as it last looked.
  const look = chips.map((c) => `${c.emoji}|${c.count}|${c.mine}|${c.url}`).join("\n");
  const [prev, setPrev] = useState(() => ({ key, look, chips, settled: new Set(chips.map((c) => c.emoji)) }));
  const [leaving, setLeaving] = useState<{ chip: Counts[number]; at: number }[]>([]);
  if (prev.look !== look) {
    const now = new Set(chips.map((c) => c.emoji));
    setPrev({ key, look, chips, settled: new Set([...prev.settled].filter((e) => now.has(e))) });
    if (prev.key !== key) {
      const gone = prev.chips.flatMap((chip, at) => (now.has(chip.emoji) ? [] : [{ chip, at }]));
      setLeaving((l) => [...l.filter((x) => !now.has(x.chip.emoji)), ...gone]);
    }
  }
  useEffect(() => {
    if (leaving.length === 0) return;
    const timer = setTimeout(() => setLeaving([]), PILL_LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const shown: { chip: Counts[number]; enter: boolean; leave: boolean }[] = chips.map((chip) => ({
    chip,
    enter: !prev.settled.has(chip.emoji),
    leave: false,
  }));
  for (const { chip, at } of leaving) shown.splice(Math.min(at, shown.length), 0, { chip, enter: false, leave: true });
  return shown;
}

/**
 * How many lines a row of elements takes: they are counted by their middles,
 * so a taller "Vis flere" on a pills' line is the same line.
 */
function linesOf(els: readonly HTMLElement[]): number {
  const middles = els.filter((el) => !el.hidden).map((el) => el.offsetTop + el.offsetHeight / 2).sort((a, b) => a - b);
  let lines = 0;
  let last = -Infinity;
  for (const m of middles) {
    if (m - last > 6) lines++;
    last = m;
  }
  return lines;
}

/** No pill held back. */
const UNCUT = { hidden: new Set<string>() as ReadonlySet<string>, more: false };

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focus the first control after `node` in the page (skipping hidden and inert ones). */
function focusAfter(node: Element) {
  const next = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
    (el) =>
      node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING &&
      !el.closest('[inert], [aria-hidden="true"], [hidden]'),
  );
  next?.focus();
}

/**
 * ONE PILL (Thea, 2026-11-22): a click or tap opens who reacted with it, and
 * a DOUBLE click or tap adds or takes back your own. On a phone a tap
 * waits `DOUBLE_TAP_MS` for a second, since the drawer would cover the pill.
 * Elsewhere a click opens the card at once (Thea, 2026-11-23: the wait felt slow): the
 * card leaves the pill free, so a second click lands on it and adds or takes
 * back yours while the card shows it. The keyboard (Enter or Space) cannot
 * double: it opens the list at once, and its "Dig" row adds or takes back yours.
 */
function ReactionChip({
  chip,
  onOpen,
  onToggle,
  onClose,
  open,
  canList,
  inert = false,
  readOnly = false,
  enter = false,
  hidden = false,
  buttonRef,
}: {
  chip: ReactionCount;
  /** The single click: who reacted (`null` while signed out: then a click is the double click's). */
  onOpen: (() => void) | null;
  /** The double click: join or leave (or the join prompt, or nothing). */
  onToggle: () => void;
  /** Closes this pill's open card (a mouse click on the pill again). */
  onClose: () => void;
  open: boolean;
  canList: boolean;
  /** No list to show and nothing a press could do (signed out, no join prompt). */
  inert?: boolean;
  /** Only the count: no button at all (`ReactionChips`' `readOnly`). */
  readOnly?: boolean;
  /** Arrived after the row was first drawn: it grows in (OSO-1242). */
  enter?: boolean;
  /** Held back behind "Vis flere": out of sight, of the tab order and of a screen reader. */
  hidden?: boolean;
  buttonRef: (el: HTMLElement | null) => void;
}) {
  const t = useT(mReactions);
  // Once grown in, not again: a pill the server re-orders is MOVED in the
  // DOM, and a moved node with the class would replay the animation.
  const [entering, setEntering] = useState(enter);
  const [splitter] = useState(() => tapSplitter());
  useEffect(() => () => splitter.cancel(), [splitter]);
  const yoursId = useId();
  // A press on the pill whose card is open closes the card (an outside
  // press, to the card): the click that follows must not open it again.
  const openAtPress = useRef(false);

  const click = (e: MouseEvent<HTMLButtonElement>) => {
    // No list to show (signed out): the press is the join prompt, or the
    // reaction, at once — never a dead Enter.
    if (!onOpen) return onToggle();
    if (e.detail === 0) return onOpen();
    // A card, not a drawer: where the page is wide enough for one.
    if (!isPhone()) {
      if (splitter.tap()) {
        endPillTip();
        return onToggle();
      }
      return open ? onClose() : onOpen();
    }
    const reopen = openAtPress.current ? undefined : onOpen;
    openAtPress.current = false;
    if (splitter.tap(reopen)) {
      endPillTip();
      onToggle();
    }
  };

  if (readOnly) {
    return (
      <span ref={buttonRef} hidden={hidden} className={`${CHIP} ${chipColours(chip.mine)} select-none`}>
        <span aria-hidden="true" className="contents">
          <Emoji emoji={chip.emoji} url={chip.url} size="sm" noto />
          <span className="tabular-nums">{chip.count}</span>
        </span>
        <span className="sr-only">
          {t.reactionChip(chip.emoji, chip.count)}
          {chip.mine && `, ${t.yours}`}
        </span>
      </span>
    );
  }

  return (
    <>
    <button
      ref={buttonRef}
      type="button"
      hidden={hidden}
      onClick={click}
      onPointerDown={() => {
        openAtPress.current = open;
      }}
      aria-haspopup={canList ? "dialog" : undefined}
      aria-expanded={canList ? open : undefined}
      aria-label={t.reactionChip(chip.emoji, chip.count)}
      aria-describedby={chip.mine ? yoursId : undefined}
      aria-disabled={inert || undefined}
      // No text selection or iOS callout under a finger. Someone else's
      // chip is a translucent fill (as Slack's), not bg-muted: the thread
      // panel is bg-muted, and there a bg-muted chip had no pill at all.
      className={`${CHIP} ${chipColours(chip.mine)} select-none touch-manipulation [-webkit-touch-callout:none] ${
        // A pointer over a pill darkens it and turns the hand: it can be clicked.
        // Nothing happens on the hover itself (Thea, 2026-11-23). Your own
        // keeps its selection fill under the pointer in high contrast.
        inert ? "cursor-default!" : chip.mine ? "cursor-pointer hover:border-primary/60 hover:bg-primary/15 forced-colors:hover:border-[color:Highlight] forced-colors:hover:bg-[color:Highlight]" : "cursor-pointer hover:border-border hover:bg-foreground/[0.14]"
      }${entering ? " animate-pill-in" : ""}`}
      onAnimationEnd={() => setEntering(false)}
    >
      <Emoji emoji={chip.emoji} url={chip.url} size="sm" noto />
      <span className="tabular-nums">{chip.count}</span>
    </button>
    {chip.mine && <span id={yoursId} hidden>{t.yours}</span>}
    </>
  );
}

/**
 * One pill per reaction with its count, in the order the server sends (first
 * used first), Slack's way (OSO-1242), on posts, comments and messages alike.
 * Yours are tinted and outlined. A click opens who reacted — the one drawer
 * on a phone (tabs: everyone, then each emoji; it opens on the pill's), a card
 * by the pill on a computer — and a double click adds or takes back yours.
 *
 * `addChip` ends the row with an add-reaction chip, for a surface with no
 * "Reagér" button of its own (a channel row). Without `onBlocked` a viewer who
 * may not react sees the pills (and who reacted) but no add chip.
 *
 * `className` puts the pills in a row of their own that is drawn only while
 * there is a pill: mount this whether or not there are reactions yet, so the
 * first one grows in and the last one is seen to go (OSO-1242).
 */
/** The lines of pills each "Vis flere" adds. */
const MORE_ROWS = 4;

export function ReactionChips({
  source,
  groupId,
  conversationId,
  counts,
  onReact,
  canReact,
  onBlocked,
  addChip = false,
  readOnly = false,
  rows,
  className,
}: {
  source: ReactionSource;
  groupId?: number;
  conversationId?: number;
  counts: readonly ReactionCount[];
  /** Adds the emoji, or takes it back when it is yours. */
  onReact: (emoji: string, url?: string | null) => void;
  canReact: boolean;
  onBlocked?: () => void;
  addChip?: boolean;
  /**
   * The pills as counts only, not buttons: a group chat's preview (group chat
   * opt-in), whose reader may not ask who reacted (`GET /messages/{id}/reactions`
   * is the seated's) nor react.
   */
  readOnly?: boolean;
  /**
   * At most this many lines of pills (a post 4, a comment or a message 1):
   * past them, "Vis flere" shows `MORE_ROWS` lines more per press.
   */
  rows?: number;
  className?: string;
}) {
  const t = useT(mReactions);
  const tc = useT(common);
  const signedIn = useSignedIn();
  const chips = counts.filter((c) => c.count > 0);
  const shown = usePillTransitions(chips);
  // Which pill's list is open. The row holds it, not the pill: taking back
  // the last reaction of the pill it was opened from must not shut the drawer.
  const [who, setWho] = useState<string | null>(null);
  const { drawer, popover, drawerGone } = useDrawerChoice(who !== null);
  const pills = useRef(new Map<string, HTMLElement>());
  // The open card's pill, looked up when the card measures it (not while rendering).
  const anchor = useMemo(() => ({ get current() { return who ? (pills.current.get(who) ?? null) : null; } }), [who]);
  const opened = who ? chips.find((c) => c.emoji === who) : undefined;
  // A card hangs off its pill: with the pill gone, it goes too, and focus,
  // which was in the card, goes on to what follows the pill (the next pill,
  // or Reagér) rather than back to the top of the page.
  const [refocusAfter, setRefocusAfter] = useState<string | null>(null);
  if (popover && who && !opened) {
    setWho(null);
    setRefocusAfter(who);
  }
  const rowId = useId();
  useEffect(() => {
    if (refocusAfter === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-shot request, consumed here because the focus move needs the committed DOM
    setRefocusAfter(null);
    // The pill is still drawn for a moment on its way out, where it was.
    const gone = [...document.querySelectorAll<HTMLElement>("[data-leaving]")].find(
      (el) => el.dataset.pills === rowId && el.dataset.leaving === refocusAfter,
    );
    if (gone) focusAfter(gone);
  }, [refocusAfter, rowId]);
  const yours: YourReactions = { onToggle: (emoji, url) => onReact(emoji, url), canReact, onBlocked };
  // Signed out a post's list is a 401 (OSO-695). Until `/me` has answered a
  // click still opens the list: as a toggle it would add or take back a
  // reaction for someone who only meant to look. A message is only ever read
  // signed in.
  const canList = source.kind === "message" || signedIn !== false;

  // NOT ENDLESS (Thea, 2026-11-23): a row of pills takes at most `rows` lines.
  // Yours stay, then the most used; they keep their places, and the last place
  // is "Vis flere" — words, not a pill — which lets in as many lines again per
  // press, on touch and on a computer alike, until all are there. Measured
  // before the paint, on the drawn pills, so nothing is seen to jump.
  const [presses, setPresses] = useState(0);
  const [cut, setCut] = useState(UNCUT);
  const [width, setWidth] = useState(0);
  const moreRef = useRef<HTMLButtonElement>(null);
  const firstNew = useRef<ReadonlySet<string> | null>(null);
  // Each "Vis flere" shows MORE_ROWS lines more, wherever it starts (Thea, 2026-11-24).
  const limit = rows ? rows + MORE_ROWS * presses : Infinity;
  const fitKey = chips.map((c) => `${c.emoji}|${c.count}|${c.mine}`).join("\n");
  useLayoutEffect(() => {
    const more = moreRef.current;
    const els = chips.map((c) => pills.current.get(c.emoji)).filter((el): el is HTMLElement => !!el);
    if (!rows || !more || els.length === 0) return setCut((c) => (c === UNCUT ? c : UNCUT));
    for (const el of els) el.hidden = false;
    more.hidden = true;
    if (linesOf(els) <= limit) return setCut((c) => (c === UNCUT ? c : UNCUT));
    const order = chips
      .map((c, i) => ({ c, i }))
      .sort((a, b) => Number(b.c.mine) - Number(a.c.mine) || b.c.count - a.c.count || a.i - b.i);
    more.hidden = false;
    let hidden = new Set<string>();
    for (let keep = chips.length - 1; keep >= 1; keep--) {
      hidden = new Set(order.slice(keep).map((o) => o.c.emoji));
      for (const c of chips) {
        const el = pills.current.get(c.emoji);
        if (el) el.hidden = hidden.has(c.emoji);
      }
      if (linesOf([...els, more]) <= limit) break;
    }
    const same = (a: ReadonlySet<string>) => a.size === hidden.size && [...a].every((e) => hidden.has(e));
    setCut((c) => (c.more && same(c.hidden) ? c : { hidden, more: true }));
  }, [fitKey, limit, width, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // A narrower or wider row fits other pills: measured again.
  useEffect(() => {
    const first = chips.length ? pills.current.get(chips[0].emoji) : undefined;
    const box = first?.parentElement;
    if (!rows || !box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setWidth(box.clientWidth));
    watch.observe(box);
    return () => watch.disconnect();
  }, [rows, chips.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // After "Vis flere", focus goes to the first pill it let in.
  useEffect(() => {
    const before = firstNew.current;
    if (!before) return;
    firstNew.current = null;
    const fresh = chips.find((c) => before.has(c.emoji) && !cut.hidden.has(c.emoji));
    if (fresh) pills.current.get(fresh.emoji)?.focus();
  }, [cut]); // eslint-disable-line react-hooks/exhaustive-deps
  const showMore = () => {
    firstNew.current = cut.hidden;
    setPresses((n) => n + 1);
  };

  const addButton = (onClick?: () => void) => (
    <button type="button" onClick={onClick} aria-label={t.addReaction} className={`${CHIP} border-border bg-surface text-muted-foreground hover:bg-muted`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M22 11v1a10 10 0 1 1-9-10" />
        <path d="M8 14s1.5 2 4 2 4-2 4-2" />
        <line x1="9" y1="9" x2="9.01" y2="9" />
        <line x1="15" y1="9" x2="15.01" y2="9" />
        <path d="M16 5h6" />
        <path d="M19 2v6" />
      </svg>
    </button>
  );

  if (shown.length === 0 && !addChip && !drawer) return null;
  const row = (
    <>
      {/* A row cut short by "Vis flere" lets the next pill straight into
          the place of one that goes: fading it out there left a gap for a
          moment (Thea, 2026-11-24). */}
      {shown.filter(({ leave }) => !(leave && cut.more)).map(({ chip: c, enter, leave }) =>
        leave ? (
          // Gone already: drawn on its way out, for the eye only.
          <span
            key={c.emoji}
            aria-hidden="true"
            data-pills={rowId}
            data-leaving={c.emoji}
            className={`${CHIP} ${chipColours(c.mine)} pointer-events-none animate-pill-out`}
          >
            <Emoji emoji={c.emoji} url={c.url} size="sm" noto />
            <span className="tabular-nums">{c.count}</span>
          </span>
        ) : (
          <ReactionChip
            key={c.emoji}
            chip={c}
            open={who === c.emoji}
            canList={canList}
            inert={!canList && !canReact && !onBlocked}
            readOnly={readOnly}
            onOpen={canList ? () => setWho(c.emoji) : null}
            onToggle={() => (canReact ? onReact(c.emoji, c.url) : onBlocked?.())}
            onClose={() => setWho(null)}
            enter={enter}
            hidden={cut.hidden.has(c.emoji)}
            buttonRef={(el) => {
              if (el) pills.current.set(c.emoji, el);
              else pills.current.delete(c.emoji);
            }}
          />
        ),
      )}
      {rows !== undefined && chips.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          hidden={!cut.more}
          onClick={showMore}
          aria-label={t.showMoreReactions(cut.hidden.size)}
          className="relative inline-flex h-6 min-w-6 items-center rounded px-1 text-xs font-medium text-primary hover:underline hover:underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary forced-colors:text-[LinkText] pointer-coarse:h-8 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5 pointer-coarse:after:content-['']"
        >
          {tc.showMore}
        </button>
      )}
      {addChip &&
        (canReact ? (
          <EmojiReactionPicker
            groupId={groupId}
            conversationId={conversationId}
            onSelect={onReact}
            selected={chips.filter((c) => c.mine)}
            startExpanded
            closeOnEscape
          >
            {addButton()}
          </EmojiReactionPicker>
        ) : (
          onBlocked && addButton(onBlocked)
        ))}
      {popover && opened && (
        <WhoReactedCard anchorRef={anchor} onClose={() => setWho(null)} source={source} chip={opened} yours={yours} />
      )}
      {drawer && (
        <WhoReactedDrawer
          open={who !== null}
          onClose={() => setWho(null)}
          onGone={drawerGone}
          source={source}
          counts={chips}
          initialEmoji={who ?? ""}
          yours={yours}
        />
      )}
    </>
  );
  return className ? <div className={className}>{row}</div> : row;
}
