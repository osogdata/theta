"use client";

import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { EMOJI_CATEGORIES, EMOJI_CATEGORY_KEYS, type EmojiCategory } from "@/lib/emoji/categories";
import { useEmojiCatalog } from "@/lib/hooks/useEmojiCatalog";
import type { StandardEmoji } from "@/lib/standard-emojis";
import type { CustomEmoji } from "@/lib/api/emojis";
import { Emoji } from "@/components/ui/Emoji";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cEmoji";
import { Loader } from "./ui/Loading";

interface EmojiGridProps {
  /**
   * Custom emoji to show, already resolved by the caller — one group's for
   * composing text, the post's own group's or every group DM participants
   * share (already combined into one flat list) for reacting. This
   * component doesn't know or care where they came from.
   */
  customEmojis: CustomEmoji[];
  search: string;
  onSelectStandard: (emoji: StandardEmoji) => void;
  onSelectCustom: (emoji: CustomEmoji) => void;
  /** Section label above the custom-emoji grid. */
  customSectionLabel?: string;
  /** Shown in place of the custom-emoji grid when there are none browsing
   * (not searching) and this is provided — omit to skip the section
   * entirely when there's nothing to show. */
  customEmptyMessage?: string;
  /**
   * Reacting: draw the standard set as Noto Color Emoji (OSO-1293), as the
   * pill it becomes. Composing text keeps the system's look, which is what
   * the text will have.
   */
  noto?: boolean;
  /**
   * Reacting: the emoji the reader already has on the item — a standard one
   * by its character, a custom one by its shortcode — drawn as chosen
   * wherever they show, in a category or a search (Thea, 2026-11-22). One
   * Set lookup per button.
   */
  selected?: ReadonlySet<string>;
}

/** The look of an emoji you already reacted with, in the grid and in the rows above it. */
export const CHOSEN =
  "bg-primary-muted ring-1 ring-inset ring-violet-300 dark:ring-violet-700 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2";

const NONE: ReadonlySet<string> = new Set();

/** Emoji per row, in every picker: the arrow keys move a row by this many. */
const COLUMNS = 8;

/** Every emoji button in the grid carries this; the frequent rows above do not. */
const EMOJI = "[data-emoji]";
const SEARCH = "[data-emoji-search]";

/**
 * KEYBOARD PICKING (OSO-880), spread onto the caller's search box: Enter picks
 * the first result, ↓ goes into the grid. The box is the caller's and the grid
 * is this component, so each finds the other as the nearest match up the DOM —
 * the picker's own panel is always nearer than another mounted picker.
 */
export const emojiSearchKeys = {
  "data-emoji-search": "",
  onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    const first = nearest(e.currentTarget, EMOJI);
    if (e.key === "Enter" && e.currentTarget.value) first?.click();
    else if (e.key === "ArrowDown") first?.focus();
    else return;
    e.preventDefault();
  },
};

function nearest(from: HTMLElement, selector: string): HTMLElement | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const hit = node.querySelector<HTMLElement>(selector);
    if (hit) return hit;
  }
  return null;
}

/**
 * The shared search-results / category-browsing grid behind both
 * EmojiPicker (composing text) and EmojiReactionPicker (reacting) — search
 * box and any "frequently used" row are each caller's own, this is just the
 * scrollable results area.
 *
 * ONE CATEGORY AT A TIME, which it did not used to be. The standard set was a
 * hand-written 390 and every category was stacked into one scroll; it is now
 * the whole of Unicode, and 1,914 buttons in a 320px-wide popover is both a
 * slow first paint and a list nobody reaches the end of. The tab strip is what
 * makes the extra 1,500 findable rather than merely present — and searching
 * still ignores it and looks in all nine.
 */
export function EmojiGrid({
  customEmojis,
  search,
  onSelectStandard,
  onSelectCustom,
  customSectionLabel: customSectionLabelProp,
  customEmptyMessage,
  noto = false,
  selected = NONE,
}: EmojiGridProps) {
  const t = useT(m);
  const customSectionLabel = customSectionLabelProp ?? t.groupEmojis;
  const [category, setCategory] = useState<EmojiCategory>("smileys");
  // Two pickers can be mounted at once (the composer's and a reaction
  // popover's), so the tab/panel wiring needs ids that cannot collide.
  const idPrefix = useId();
  // Downloaded on open, not bundled — see `loadEmojiCatalog`. The custom-emoji
  // half of the panel renders without waiting for it.
  const catalog = useEmojiCatalog(true);

  const filtered = search
    ? customEmojis.filter((e) => e.shortcode.includes(search.toLowerCase()))
    : customEmojis;
  const standardFiltered = search ? (catalog?.search(search, 60) ?? []) : [];

  /**
   * Arrows move between the emoji — a row is `COLUMNS` apart in the flat list
   * — and up past the first row goes back to the search box. Enter and Space
   * are the buttons' own. Keys on the tab strip are the strip's.
   */
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[e.key];
    if (step === undefined || !(e.target as HTMLElement).matches(EMOJI)) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>(EMOJI)];
    const to = all.indexOf(e.target as HTMLElement) + step;
    if (to < 0) nearest(e.currentTarget, SEARCH)?.focus();
    else all[to]?.focus();
  }

  if (search) {
    if (filtered.length === 0 && standardFiltered.length === 0) {
      // "Ingen resultater" is a claim about the whole catalog, so it may not be
      // made before the catalog is here — a search typed into a picker on its
      // first open would otherwise answer it, wrongly, for one frame.
      return (
        <p className="text-center text-xs text-subtle-foreground py-4">
          {catalog ? t.noResults : t.loadingEmojis}
        </p>
      );
    }
    return (
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys bubbling up from the emoji buttons inside, which are the focusable controls
      <div onKeyDown={onKeyDown}>
        {filtered.length > 0 && (
          <EmojiSection label={customSectionLabel}>
            {filtered.map((emoji) => (
              <CustomEmojiButton key={emoji.id} emoji={emoji} group={customSectionLabel} chosen={selected === NONE ? undefined : selected.has(emoji.shortcode)} onPick={() => onSelectCustom(emoji)} />
            ))}
          </EmojiSection>
        )}
        {standardFiltered.length > 0 && (
          <EmojiSection label={t.standard}>
            {standardFiltered.map((emoji) => (
              <StandardEmojiButton key={emoji.shortcode} emoji={emoji} group={t.category(emoji.category)} noto={noto} eager chosen={selected === NONE ? undefined : selected.has(emoji.char)} onPick={() => onSelectStandard(emoji)} />
            ))}
          </EmojiSection>
        )}
      </div>
    );
  }

  const list = catalog?.byCategory.get(category) ?? [];

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys bubbling up from the emoji buttons inside, which are the focusable controls
    <div onKeyDown={onKeyDown}>
      {(customEmojis.length > 0 || customEmptyMessage) && (
        <EmojiSection label={customSectionLabel}>
          {customEmojis.length === 0 ? (
            <p className="col-span-full text-center text-xs text-subtle-foreground py-3">{customEmptyMessage}</p>
          ) : (
            customEmojis.map((emoji) => (
              <CustomEmojiButton key={emoji.id} emoji={emoji} group={customSectionLabel} chosen={selected === NONE ? undefined : selected.has(emoji.shortcode)} onPick={() => onSelectCustom(emoji)} />
            ))
          )}
        </EmojiSection>
      )}

      <CategoryTabs
        selected={category}
        onSelect={setCategory}
        idPrefix={idPrefix}
      />

      {catalog ? (
        <EmojiSection
          label={t.category(category)}
          id={`${idPrefix}-panel`}
          labelledBy={`${idPrefix}-${category}`}
        >
          {list.map((emoji, i) => (
            <StandardEmojiButton key={emoji.shortcode} emoji={emoji} group={t.category(category)} noto={noto} eager={i < EAGER_EMOJI} chosen={selected === NONE ? undefined : selected.has(emoji.char)} onPick={() => onSelectStandard(emoji)} />
          ))}
        </EmojiSection>
      ) : (
        <Loader fill={false} label={t.loadingEmojis} className="py-4" />
      )}
    </div>
  );
}

/**
 * STICKY, so the nine categories stay reachable from the bottom of the 388
 * people emoji. It sits inside whichever scroll container the caller wrapped
 * the grid in, which is also why a tab change — click or arrow key — has to
 * find that container by hand: switching from flags to smileys while scrolled halfway down otherwise
 * lands you halfway down the new category.
 *
 * A REAL TAB STRIP, which means the keyboard contract that comes with the
 * role and not just the role. `role="tab"` promises a screen-reader user that
 * the arrow keys move between the nine and that Tab leaves the strip — so
 * there is one tab stop (roving `tabIndex`), Left/Right/Home/End move and
 * select, and each tab points at the grid through `aria-controls`. Declaring
 * the roles without any of that would announce "tab 1 of 9" and then not
 * respond to the keys it just advertised.
 */
function CategoryTabs({
  selected,
  onSelect,
  idPrefix,
}: {
  selected: EmojiCategory;
  onSelect: (category: EmojiCategory) => void;
  idPrefix: string;
}) {
  // ALL NINE ACROSS THE WHOLE WIDTH, sharing it (`flex-1 min-w-0`): ~30px
  // each in the 320px popovers once the grid's scrollbar has taken its 12px,
  // which is what sets them at 320 (OSO-1526). A minimum width here is what
  // overflowed the strip. `overflow-x-auto` is the safety net, not the plan:
  // a tab strip you have to scroll sideways to reach the flags in is one
  // nobody finds.
  const t = useT(m);
  const stripRef = useRef<HTMLDivElement>(null);

  /** Move the selection, and take the focus with it — the roving part. */
  function move(to: number) {
    const next = EMOJI_CATEGORY_KEYS[(to + EMOJI_CATEGORY_KEYS.length) % EMOJI_CATEGORY_KEYS.length]!;
    onSelect(next);
    scrollableParent(stripRef.current)?.scrollTo({ top: 0 });
    stripRef.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(`${idPrefix}-${next}`)}`)?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const at = EMOJI_CATEGORY_KEYS.indexOf(selected);
    if (e.key === "ArrowRight") move(at + 1);
    else if (e.key === "ArrowLeft") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(EMOJI_CATEGORY_KEYS.length - 1);
    else return;
    e.preventDefault();
  }

  return (
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- roving tabindex: focus goes to the selected tab, not the tablist (ARIA APG tabs pattern)
    <div
      ref={stripRef}
      role="tablist"
      aria-label={t.categories}
      onKeyDown={onKeyDown}
      className="sticky top-0 z-10 -mx-2 mb-1 flex gap-0.5 overflow-x-auto border-b border-border bg-surface px-2 py-1"
    >
      {EMOJI_CATEGORY_KEYS.map((key) => (
        <button
          key={key}
          id={`${idPrefix}-${key}`}
          type="button"
          role="tab"
          aria-selected={key === selected}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={key === selected ? 0 : -1}
          title={t.category(key)}
          onClick={(e) => {
            onSelect(key);
            scrollableParent(e.currentTarget)?.scrollTo({ top: 0 });
          }}
          className={`flex h-9 min-w-0 flex-1 items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
            key === selected ? `bg-muted text-primary ${CHOSEN_FILL}` : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          }`}
        >
          {/* One colour, as the app's: a tab, not an emoji to send. */}
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d={EMOJI_CATEGORIES[key].icon} />
          </svg>
          <span className="sr-only">{t.category(key)}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The scroll box the grid was placed in — `overflowY` rather than the
 * `overflow` shorthand because jsdom does not expand the shorthand, so a test
 * asserting this walk would pass against nothing.
 */
function scrollableParent(el: HTMLElement | null): HTMLElement | null {
  // Short of the page: `<html>` says `overflow-y: scroll` to keep the scrollbar's room.
  for (let node = el?.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

/** A labeled group of emoji buttons in the grid. */
function EmojiSection({
  label,
  children,
  id,
  labelledBy,
}: {
  label: string;
  children: React.ReactNode;
  /** Set only for the section the tab strip controls, which is its tabpanel. */
  id?: string;
  labelledBy?: string;
}) {
  return (
    <div className="mb-2" id={id} role={id ? "tabpanel" : undefined} aria-labelledby={labelledBy}>
      <p className="px-1 pb-1 pt-1 text-[0.625rem] font-semibold uppercase tracking-wide text-subtle-foreground">
        {label}
      </p>
      <div className="grid grid-cols-8 gap-1">{children}</div>
    </div>
  );
}

function CustomEmojiButton({
  emoji,
  group,
  chosen,
  onPick,
}: {
  /** `groupName` is set only in the DM reaction picker's merged multi-group
   * list — it's how a viewer confirms which shared group an emoji actually
   * belongs to instead of just trusting the generic "Gruppeemojis" label. */
  emoji: { shortcode: string; url: string; groupName?: string };
  /** The section it shows under, named in the name bar when no group is. */
  group: string;
  /** Reacting: whether it is yours (a pick takes it back). Undefined when composing. */
  chosen: boolean | undefined;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      data-emoji=""
      {...namedInBar(emoji.shortcode, emoji.url, emoji.groupName ?? group)}
      onClick={onPick}
      aria-pressed={chosen}
      className={`w-full aspect-square min-w-0 overflow-hidden rounded-lg flex items-center justify-center transition-colors ${chosen ? CHOSEN : "hover:bg-gray-100 dark:hover:bg-gray-700"}`}
    >
      <Emoji emoji={emoji.shortcode} url={emoji.url} size="xl" loading="lazy" />
    </button>
  );
}

/**
 * The first emoji of a category, drawn at once (not `lazy`): a lazy picture
 * waits for the page to see it, so the first screenful came in blank and filled
 * in again on every opening, from the cache though it was (Thea, 2026-11-24).
 */
const EAGER_EMOJI = 64;

function StandardEmojiButton({ emoji, group, noto, eager, chosen, onPick }: { emoji: StandardEmoji; group: string; noto: boolean; eager: boolean; chosen: boolean | undefined; onPick: () => void }) {
  return (
    <button
      type="button"
      data-emoji=""
      {...namedInBar(emoji.char, null, group)}
      onClick={onPick}
      aria-pressed={chosen}
      className={`w-full aspect-square rounded-lg flex items-center justify-center transition-colors ${chosen ? CHOSEN : "hover:bg-muted"}`}
    >
      <Emoji emoji={emoji.char} size="xl" noto={noto} loading={noto && !eager ? "lazy" : undefined} />
    </button>
  );
}

const NAMED = "[data-emoji-named]";

/**
 * Spread onto an emoji button for the picker's `EmojiNameBar` to name it: the
 * emoji (a character, or a custom one's shortcode with its picture) and the
 * section or group it belongs to.
 */
export function namedInBar(emoji: string, url: string | null, group: string) {
  return { "data-emoji-named": emoji, "data-emoji-url": url ?? undefined, "data-emoji-group": group };
}

interface Named {
  emoji: string;
  url: string | null;
  group: string;
}

function readNamed(el: Element | null): Named | null {
  const button = el?.closest<HTMLElement>(NAMED);
  if (!button) return null;
  const { emojiNamed = "", emojiUrl, emojiGroup = "" } = button.dataset;
  return { emoji: emojiNamed, url: emojiUrl ?? null, group: emojiGroup };
}

/** ❤ and ❤️ are one emoji: a stored reaction may lack the variation selector. */
const bare = (char: string) => char.replace(/\uFE0F/g, "");

/**
 * THE NAME OF THE EMOJI YOU POINT AT, in a line of its own at the foot of the
 * picker (Thea chose it, 2026-11-30): the emoji large, its `:name:` and its
 * section or group. It was a label over the button, which the grid's scroll
 * box cut off under the search field, and which covered the emoji next to it.
 * A line that covers nothing and comes from nothing over the page is not
 * content on hover (WCAG 1.4.13): no Escape owed, nothing to hold the pointer
 * over.
 *
 * Fed by the buttons inside `within` that carry `namedInBar`: a mouse over one,
 * or the keyboard on one (`:focus-visible`; a click's focus is not it). Its
 * state is its own, so the hundreds of buttons are not drawn again as the
 * pointer crosses them. Hidden from assistive tech: each button names itself.
 * Drawn where something can hover (`hover: hover`), at any width: a touch
 * screen has nothing to point with, and a mouse in a narrow window does.
 * STICKY at the foot: in the composer's drawer (a narrow window, a mouse) the
 * drawer scrolls, and the line stays in view under the grid.
 */
export function EmojiNameBar({ within, noto = false }: { within: RefObject<HTMLElement | null>; noto?: boolean }) {
  const catalog = useEmojiCatalog(true);
  const [named, setNamed] = useState<Named | null>(null);
  const shortcodes = useMemo(() => catalog && new Map(catalog.all.map((e) => [bare(e.char), e.shortcode])), [catalog]);

  useEffect(() => {
    const box = within.current;
    if (!box) return;
    const show = (next: Named | null) =>
      setNamed((now) => (now?.emoji === next?.emoji && now?.group === next?.group ? now : next));
    const keyboardOn = () => {
      const at = document.activeElement;
      return at && box.contains(at) && at.matches(":focus-visible") ? readNamed(at) : null;
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const hit = readNamed(e.target as Element);
      if (hit) show(hit);
    };
    const focus = (e: FocusEvent) => {
      if ((e.target as Element).matches(":focus-visible")) show(readNamed(e.target as Element));
    };
    // Leaving the picker, the line goes back to the emoji the keyboard is on, if any.
    const leave = (e: PointerEvent) => {
      if (e.pointerType !== "touch") show(keyboardOn());
    };
    // The keyboard leaving the picker takes its emoji's name with it.
    const blur = (e: FocusEvent) => {
      if (!box.contains(e.relatedTarget as Node | null)) show(null);
    };
    box.addEventListener("pointerover", over);
    box.addEventListener("focusin", focus);
    box.addEventListener("focusout", blur);
    box.addEventListener("pointerleave", leave);
    return () => {
      box.removeEventListener("pointerover", over);
      box.removeEventListener("focusin", focus);
      box.removeEventListener("focusout", blur);
      box.removeEventListener("pointerleave", leave);
    };
  }, [within]);

  const name = named && (named.url ? named.emoji : shortcodes?.get(bare(named.emoji)));

  return (
    <div
      aria-hidden="true"
      data-testid="emoji-name-bar"
      className="sticky bottom-0 z-10 hidden h-[52px] shrink-0 items-center gap-2.5 border-t border-border bg-surface-2 px-3 [@media(hover:hover)]:flex"
    >
      {/* Empty until an emoji is pointed at (Thea, 2026-11-30). */}
      {named && (
        <>
          <Emoji emoji={named.emoji} url={named.url} size="xl" noto={noto && !named.url} label="" />
          <span className="flex min-w-0 flex-col">
            {name && <span className="truncate text-[0.8125rem] font-semibold text-foreground">:{name}:</span>}{/* i18n-ignore: a shortcode */}
            <span className="truncate text-xs text-subtle-foreground">{named.group}</span>
          </span>
        </>
      )}
    </div>
  );
}
