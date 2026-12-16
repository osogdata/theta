/**
 * WINDOWS HIGH CONTRAST (forced colors) — the looks several elements share.
 * The mode throws every ground and shadow away and repaints text and borders
 * in a few system colours, so whatever was told apart by a fill alone (a
 * field, a filled button, the chosen option) needs a border or a system
 * colour of its own there. `forced-colors:` only: the normal Lys and Mørk
 * looks are untouched.
 *
 * Colours are written `[color:…]`, so Tailwind cannot read a bare system
 * colour name as some other kind of value and drop the class.
 */

/** A field drawn as a grey pill with no edge (comment, post, message): a 1px edge. */
export const FIELD_EDGE = "forced-colors:border forced-colors:border-[color:CanvasText]";

/** A filled button, whose fill is all that made it a button: a 1px edge. */
export const BUTTON_EDGE = "forced-colors:border forced-colors:border-[color:ButtonText]";

/**
 * THE SELECTION FILL, and what it tells everything inside: the one list
 * `CHOSEN_FILL` and a ⋮ menu's lit row (`ActionMenuItem`) share, once for
 * each state that lights it. Tailwind only makes the classes it finds written
 * out whole, so a copy built from a prefix at run time would draw nothing:
 * each state's copy is spelled out here, the same list under its own prefix,
 * and `__tests__/forcedColors.test.ts` checks they stay the same list.
 */
export const SELECTION_FILL = {
  chosen:
    "forced-colors:forced-color-adjust-none forced-colors:bg-[color:Highlight] forced-colors:text-[color:HighlightText] forced-colors:**:text-[color:HighlightText] forced-colors:**:!bg-transparent forced-colors:**:border-[color:HighlightText] forced-colors:**:[box-shadow:none]",
  hover:
    "forced-colors:enabled:hover:forced-color-adjust-none forced-colors:enabled:hover:bg-[color:Highlight] forced-colors:enabled:hover:text-[color:HighlightText] forced-colors:enabled:hover:**:text-[color:HighlightText] forced-colors:enabled:hover:**:!bg-transparent forced-colors:enabled:hover:**:border-[color:HighlightText] forced-colors:enabled:hover:**:[box-shadow:none]",
  active:
    "forced-colors:enabled:active:forced-color-adjust-none forced-colors:enabled:active:bg-[color:Highlight] forced-colors:enabled:active:text-[color:HighlightText] forced-colors:enabled:active:**:text-[color:HighlightText] forced-colors:enabled:active:**:!bg-transparent forced-colors:enabled:active:**:border-[color:HighlightText] forced-colors:enabled:active:**:[box-shadow:none]",
  focusVisible:
    "forced-colors:focus-visible:forced-color-adjust-none forced-colors:focus-visible:bg-[color:Highlight] forced-colors:focus-visible:text-[color:HighlightText] forced-colors:focus-visible:**:text-[color:HighlightText] forced-colors:focus-visible:**:!bg-transparent forced-colors:focus-visible:**:border-[color:HighlightText] forced-colors:focus-visible:**:[box-shadow:none]",
} as const;

/**
 * The CHOSEN option of a choice drawn as buttons: the system's selection
 * colours, filled, so the choice survives the mode (its normal fill does not).
 * The fill is kept by `forced-color-adjust-none`, which also stops the mode
 * repainting what is inside, and it is inherited. So everything inside is told
 * the selection's text colour too (`**:`), or it would keep its normal look on
 * the Highlight: text and icons, edges (a face's ring), and no ground or
 * shadow of its own (a tinted chip, a group's coloured initials, whose colour
 * is an inline style, hence the `!`). The option's own edge and ring go the
 * same way. A child that must keep a fill (a count, a tick) takes
 * `CHOSEN_INVERSE`.
 *
 * It reaches EVERYTHING inside, so it goes on the element that holds the
 * option alone, never round a ⋯ whose menu opens inside it: that menu would
 * lose its ground and its hover.
 *
 * `chosen-fill` names it for `globals.css`: a link or button inside it draws
 * its focus outline in HighlightText, as the Highlight one would vanish on the
 * fill.
 */
export const CHOSEN_FILL = `chosen-fill ${SELECTION_FILL.chosen} forced-colors:border-[color:Highlight] forced-colors:[box-shadow:none]`;

/**
 * A count or tick inside a `CHOSEN_FILL` option that is drawn as a filled
 * pill: the selection's colours turned round, so it stands out on the
 * Highlight. `[&&]:!` is a selector strong enough to win over the option's
 * rule for what is inside it. That rule also reaches what is inside the pill
 * (a tick's svg), so `[&&_*]:!` tells those the pill's text colour too.
 */
export const CHOSEN_INVERSE =
  "forced-colors:[&&]:!bg-[color:HighlightText] forced-colors:[&&]:!text-[color:Highlight] forced-colors:[&&_*]:!text-[color:Highlight]";

/**
 * A tab that is NOT chosen. Its bar is see-through, which the mode paints in
 * the text colour — a bar under every tab, so none looks chosen. The page's
 * own Canvas instead, so only the chosen tab keeps a bar.
 */
export const UNCHOSEN_TAB = "forced-colors:border-b-[color:Canvas]";

/**
 * A dot drawn by its fill alone (an event on a day, a filter that is on, a
 * status): the mode drops the fill and the dot is gone. Kept, in the text
 * colour, by `forced-color-adjust-none`.
 */
export const DOT_FILL = "forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText]";
