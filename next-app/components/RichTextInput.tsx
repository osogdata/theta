"use client";

import {
  useState,
  useRef,
  useCallback,
  useImperativeHandle,
  forwardRef,
  useEffect,
  useMemo,
  type KeyboardEvent,
  type ClipboardEvent,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { MentionDropdown, type MentionSelection } from "./MentionDropdown";
import { EmojiSuggestionDropdown } from "./EmojiSuggestionDropdown";
import { rankEmojiSuggestions, type EmojiSuggestion } from "@/lib/emoji/suggestions";
import { emojiPermissions } from "@/lib/emoji/permissions";
import { useUserSearchState } from "@/lib/hooks/useUserSearch";
import { mentionClosesOnSpace, mentionQueryAt } from "@/lib/peopleMatch";
import { useGrouplessEventId, useHiddenGroup } from "@/lib/hooks/useGrouplessEvent";
import { hasKeyboardPointer, recordSubmitShortcutUse } from "@/lib/hooks/useSubmitShortcut";
import { getCustomEmojis } from "@/lib/api/emojis";
import { useEmojiCatalog } from "@/lib/hooks/useEmojiCatalog";
import {
  findDomPositionAtOffset,
  getTextRepresentation,
  getCaretOffsetInText,
  setCaretOffsetInText,
} from "@/lib/contentEditable";
import type { CustomEmoji } from "@/lib/api/emojis";
import {
  insertBrAtCaret,
  isRangeFullyWrapped,
  mentionEveryoneFragment,
  mentionFragment,
  renderTextIntoEditor,
  replaceTextRangeWithFragment,
  serializeEditorToRaw,
  stripCaretScaffolding,
  toggleInlineTag,
  trimMentionBeforeCaret,
  applyLeadingHighlight,
} from "@/lib/richText/editorDom";
import { customEmojiImg, mentionLabelsFromEditor, mentionLabelsFromHtml } from "@/lib/richText/editorDom";
import type { InlineTag, MentionLabels } from "@/lib/richText/editorDom";
import { activeBlock, liftBlockAtStart, splitBlockAtCaret, toggleBlock, type BlockFormat } from "@/lib/richText/blocks";
import { pasteBlocks, pastedCustomEmojis, pastedHtmlToEditor } from "@/lib/richText/paste";
import { RichTextLinkForm } from "./RichTextLinkForm";
import { customEmojisKey, useV1Group } from "@/lib/hooks/useGroupPage";
import { isShortcodePrefix } from "@/lib/emoji/shortcode";
import { scrollCaretIntoView } from "@/lib/caretInView";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cComposer";
import type { AltTextFor } from "@/lib/postRaw";
import { pastedAltTexts } from "@/lib/pastedAltText";

export interface RichTextInputHandle {
  /** Return the text with @DisplayName mentions converted to `@[id]` and inline emoji imgs to :shortcode:. */
  getRaw: () => string;
  /** The names the mention chips show, keyed by the `@[…]` token's body: for the comment placeholder. */
  getMentionLabels: () => MentionLabels;
  /** Clear internal state — called after a successful submit. */
  clearMentions: () => void;
  /** Focus the input. */
  focus: (options?: FocusOptions) => void;
  /** Take focus off the input, leaving its text alone. */
  blur: () => void;
  /**
   * Open an EMPTY editor with one mention chip and a trailing space, caret
   * after it — what pressing Svar does (OSO-596).
   *
   * A REAL CHIP, not the text `@[id]`: the same `span[data-user-id]` the
   * autocomplete builds, so `getRaw()` serializes it to `@[id]` and the
   * reader sees a name. Does nothing if there is already text in the editor,
   * so a restored draft is never overwritten.
   *
   * IT DOES NOT EMIT `onChange`. The suggestion is in the editor and nowhere
   * else until the author types — so it is never saved as a draft, and the box
   * still counts as empty for whoever is deciding whether there is anything to
   * send. See the implementation for what went wrong when it did emit.
   */
  prefillMention: (mention: { userId: number; displayName: string }) => void;
  /**
   * Append an emoji — a character, or `:shortcode:` for a custom one, drawn as
   * its image — AS AN EDIT (OSO-805). The pickers used to append it to the
   * parent's `value`, which this component then re-rendered from scratch:
   * `value` is the DISPLAY text, so every chip and every bold run in the box
   * was flattened into plain text and the post was saved without them.
   */
  insertEmoji: (text: string) => void;
}

interface RichTextInputProps {
  value: string;
  onChange: (value: string) => void;
  /**
   * The RAW text (`getRaw()`) after every edit and every draw from `value`
   * (an empty `value` is not drawn), so a caller can keep the raw form —
   * which a chip or bold changes and `onChange`'s display text does not.
   */
  onRawChange?: (raw: string) => void;
  placeholder?: string;
  /**
   * THE FIELD'S ACCESSIBLE NAME, and it has to be a prop because the visible
   * placeholder cannot supply one: it is drawn by CSS
   * (`.theta-rich-text-input::before { content: attr(data-placeholder) }`), so
   * it is decoration, not text, and a `contenteditable` is not a plain text
   * field whose `placeholder` a screen reader would fall back to anyway. Without it
   * axe counted 29 unnamed textboxes — 20 on /feed alone, one per post's
   * comment box (OSO-640).
   *
   * Every caller passes one. Optional only so the two dozen render-prop tests
   * that construct the component directly do not have to.
   */
  ariaLabel?: string;
  /** The field's own error or hint, by id: said with the field, as `Field` does for an input. */
  ariaDescribedBy?: string;
  disabled?: boolean;
  className?: string;
  /** Announce the field as multiline to assistive tech. Enter inserts a newline (unless `submitOnEnter`). */
  multiline?: boolean;
  /** Min height for the editable area: px, or a CSS length (`calc(3lh + 1rem)`) that follows the text size. */
  minHeight?: number | string;
  /** Reserved — contenteditable always autosizes. */
  autoResize?: boolean;
  autoFocus?: boolean;
  /** Called on Cmd/Ctrl+Enter — and on plain Enter when `submitOnEnter` is set. */
  onSubmit?: () => void;
  /**
   * Enter SENDS and Shift+Enter makes a newline, on a device with a keyboard;
   * a phone keeps Enter as a newline and sends with its button. Cmd/Ctrl+Enter
   * still sends. Only the channel experiment's inline composer opts in: the
   * messenger did (OSO-870) until OSO-1525 gave it the comment field's Enter.
   */
  submitOnEnter?: boolean;
  /** Called when Escape is pressed (and no autocomplete or `:code` query is open). */
  onEscape?: () => void;
  /** Group context for custom emoji autocomplete and @-mention suggestions (optional). */
  groupId?: number;
  /**
   * The same group's SLUG, when the caller has it. Only used to key the
   * `can.moderate` lookup behind the `@alle` suggestion (OSO-681) on the SAME
   * cache entry the group pages already hold (`useV1Group` keys by slug), so
   * a composer on a group page adds no second fetch and cannot disagree with
   * the page. Without it the lookup falls back to an id-keyed fetch — the
   * event surfaces have only `discussionGroupId` and no slug-keyed twin
   * exists there to duplicate.
   */
  groupSlug?: string;
  /**
   * Suppress the `@alle` suggestion because the write path would not honour
   * the chip: pass it while composing ANONYMOUSLY (the server refuses @alle
   * on anonymous posts — the chip would prove the author moderates) and from
   * EDIT composers (edits produce no notifications, so the row's promise
   * would be false). Personal mentions are unaffected.
   */
  hideMentionAll?: boolean;
  /**
   * The cooked body `value` was loaded from, so an EDIT composer can open with
   * real chips instead of the raw `@[id]` tokens (OSO-702). PARSED FOR THE
   * MENTION NAMES AND NOTHING ELSE — never rendered — which is what keeps the
   * editor's verdict on "is this a mention" identical to the page's; see
   * `mentionLabelsFromHtml`.
   *
   * Kept simple: the html rather than a prepared map, so callers hand over the
   * field they already hold and the one `useMemo` here covers all of them.
   *
   * A composer that starts empty passes nothing: there is no stored text to
   * re-chip, and typing goes through the autocomplete, which builds its own.
   */
  mentionSourceHtml?: string | null;
  /** Called when files (e.g. pasted images) are in the clipboard. When provided and files are present, the paste is consumed for file upload instead of inserting text. `altTextFor` carries a pasted web image's own `alt` (OSO-1339, `pastedAltTexts`). */
  onPasteFiles?: (files: File[], altTextFor?: AltTextFor) => void;
  /** Controls whether the bold/italic/underline row is shown. Omit to let the component manage this itself (and render its own "Aa" toggle icon above the editor). Pass this (with onFormattingOpenChange) when a parent composer renders its own trigger elsewhere — e.g. alongside its other icons in a bottom toolbar — via hideFormattingIcon. */
  formattingOpen?: boolean;
  onFormattingOpenChange?: (open: boolean) => void;
  /** Suppress the built-in "Aa" toggle icon. The bold/italic/underline row still renders above the editor when open — either because a parent drives formattingOpen from its own trigger, or because a formatting shortcut revealed it (OSO-647); a shortcut-revealed row closes again when the parent clears the value after submit. */
  hideFormattingIcon?: boolean;
  /**
   * Light up this many characters at the start of the text (after leading
   * whitespace) — the DM composer's "Kære <navn>" (lib/botAddress.ts). They
   * are wrapped in a styled span (`applyLeadingHighlight`), re-checked after
   * every change and never touched while an IME composition is in flight:
   * moving DOM under a composing keyboard cancels the composition, and a
   * Danish name on a phone keyboard is composed one autocorrect at a time.
   */
  highlightLeading?: number | null;
  /**
   * WHAT KIND OF TEXT THIS IS, which decides what the formatting row offers
   * (OSO-1226). `comment`, the default (comments and messages): bold,
   * italic, underline and links. `post` adds a heading and bulleted and
   * numbered lists. `description` (an event's or a group's) is `post` with
   * the row open from the start, and Enter starting a new paragraph while
   * Shift+Enter breaks the line: a description is read as paragraphs, and
   * one Enter used to leave it one long one.
   */
  kind?: "comment" | "post" | "description";
}

type Format = InlineTag | BlockFormat | "a";

/**
 * One button of the formatting row. `onMouseDown` is cancelled so the
 * editor keeps focus and its selection, which is what the button acts on.
 */
function FormatButton({
  label,
  title,
  pressed,
  onPress,
  className,
  children,
}: {
  label: string;
  title?: string;
  pressed: boolean;
  onPress: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
      className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${className ?? ""} ${
        pressed ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

/** A 14px stroke icon for the row: lists and links have no letter to show. */
function RowIcon({ d }: { d: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/**
 * THE PLACEHOLDER IS DRAWN OFF THE EDITOR, NOT OFF `value` (OSO-670).
 *
 * `[data-empty="true"]::before` (globals.css) is the placeholder, and `value`
 * is not a safe proxy for "the editor is empty": `prefillMention` puts a chip
 * in it and deliberately does not emit, so `value` sits at `""` with a chip on
 * screen. Once the two have diverged React stops being able to correct it —
 * the prop it would write is unchanged, so backspacing that chip away left an
 * empty box flagged non-empty and the placeholder never came back.
 *
 * So every path that changes the editor's content ends here. `text` is the
 * same text representation `onChange` emits, which keeps this exactly the
 * emptiness test the render path makes from `value`.
 */
function setEmptyFlag(el: HTMLElement, text: string): void {
  // `.trim()`, not `=== ""`: backspacing every character out of a
  // contenteditable div commonly leaves a lone `<br>` behind (Chrome's way of
  // keeping a caret line to sit on), which `getTextRepresentation` renders as
  // `"\n"`. Left untrimmed, that reads as non-empty forever — the caret sits
  // in a visually empty box with no placeholder and no way back, since typing
  // and deleting again produces the same lone `<br>`.
  el.dataset.empty = text.trim() === "" ? "true" : "false";
}

/** The link the selection starts in, if any. */
function linkAt(root: HTMLElement, range: Range): HTMLAnchorElement | null {
  const node = range.startContainer;
  const a = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest("a");
  return a && root.contains(a) ? a : null;
}

/** Detect a `:shortcode` token at cursor. Returns null if not in one. */
function extractEmojiQuery(text: string, cursorPos: number): { query: string; startIndex: number } | null {
  for (let i = cursorPos - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === ":" && (i === 0 || /\s/.test(text[i - 1]))) {
      const query = text.slice(i + 1, cursorPos);
      if (!isShortcodePrefix(query)) return null;
      return { query, startIndex: i };
    }
    if (/\s/.test(text[i])) return null;
    if (cursorPos - i > 32) return null;
  }
  return null;
}

export const RichTextInput = forwardRef<RichTextInputHandle, RichTextInputProps>(
  function RichTextInput(
    {
      value,
      onChange,
      onRawChange,
      placeholder,
      ariaLabel,
      ariaDescribedBy,
      disabled,
      className,
      multiline,
      minHeight,
      autoFocus,
      onSubmit,
      submitOnEnter = false,
      onEscape,
      groupId: groupIdProp,
      groupSlug: groupSlugProp,
      hideMentionAll,
      mentionSourceHtml,
      onPasteFiles,
      formattingOpen: formattingOpenProp,
      onFormattingOpenChange,
      hideFormattingIcon,
      highlightLeading,
      kind = "comment",
    },
    ref
  ) {
    const t = useT(m);
    /**
     * In a groupless event's discussion (OSO-1643) the group a card names is
     * the hidden host, which answers nothing: its members, emoji and `@alle`
     * are not asked for, and `@` names the event's people instead.
     */
    const grouplessEventId = useGrouplessEventId();
    // A Nyt post's group (OSO-2326) is hidden too, and has no event to ask instead.
    const hiddenGroup = useHiddenGroup();
    const groupId = hiddenGroup ? undefined : groupIdProp;
    const groupSlug = hiddenGroup ? undefined : groupSlugProp;
    const editorRef = useRef<HTMLDivElement>(null);
    /** The last text representation we computed and emitted via onChange — used to detect external value changes. */
    const lastEmitted = useRef<string>("");
    /**
     * Memoised because it is a dependency of the render-into-editor effect
     * below, and that effect rewrites the editor's DOM: a fresh map per render
     * would re-run it and flatten every chip.
     */
    const labels = useMemo(() => mentionLabelsFromHtml(mentionSourceHtml), [mentionSourceHtml]);

    /**
     * HAS ANYBODY TOUCHED THIS BOX YET?
     *
     * The two lists below — the group's members, for `@`, and its custom
     * emoji, for `:` — are per GROUP, not per composer, so react-query fetches
     * each once however many cards share it. That was still two requests per
     * group ON MOUNT, and a feed page carries a composer under every card:
     * measured against production, nine groups on the first page meant
     * eighteen requests of 266–454 ms each, fired ~1.8 s into the load, for
     * suggestion lists nobody had asked to see. They competed with the
     * avatars and attachments that make the feed look finished.
     *
     * FOCUS IS THE SIGNAL, not the first `@` or `:`. Waiting for the trigger
     * character would put a network round trip between the keystroke and the
     * dropdown; waiting for focus does the fetch while the author is still
     * deciding what to type, and a composer that is never focused — which on
     * a feed is nearly all of them — costs nothing at all.
     *
     * It is sticky: once fetched, the lists stay in the query cache under
     * their own keys and blurring does not throw them away.
     */
    const [engaged, setEngaged] = useState(false);

    // Mention state
    const [mentionQuery, setMentionQuery] = useState("");
    const [mentionStart, setMentionStart] = useState(-1);
    const [mentionIndex, setMentionIndex] = useState(0);
    const prevMentionQuery = useRef("");
    const { users: mentionUsers, settled: mentionSettled } = useUserSearchState(
      mentionQuery.trimEnd(),
      groupId,
      engaged,
      grouplessEventId,
    );
    /**
     * @-TAGGING ACROSS SPACES (OSO-2363, Kontakter R15): "@chem niels" is one
     * query, for at most three words, while somebody still matches. The open
     * query's `@` and where the caret was, so `mentionQueryAt` continues it
     * past a space only while the caret stays where the typing is; and
     * whether its list showed anybody (or has not answered yet), for the
     * space that closes it when nobody matched (`mentionClosesOnSpace`).
     */
    const mentionSession = useRef<{ start: number; cursor: number } | null>(null);
    const mentionMatched = useRef(false);

    /**
     * The group document, for ONE bit: `can.moderate` gates the `@alle`
     * suggestion (OSO-681) — admins/moderators only, the same boolean the
     * server enforces at write time (`composePost`), so the dropdown never
     * offers what the write would refuse. `useV1Group` — the SAME hook the
     * group pages use, so one cache key has one behaviour (retry included) —
     * gated on `engaged` like the member list and the emoji above by handing
     * it an empty ref until somebody focuses. Keyed by SLUG when the caller
     * has one — the exact entry a group page already holds, so no second
     * fetch and no two answers; the id-keyed fallback exists for the event
     * surfaces, which know only `discussionGroupId` and load no slug-keyed
     * twin.
     */
    const groupRef = groupSlug ?? (groupId != null ? String(groupId) : "");
    const { data: mentionGroup } = useV1Group(engaged ? groupRef : "");

    /**
     * WHERE `@alle` RANKS — never the default Enter target of a partial name
     * (review of PR #386): with it first at query "a", a moderator tagging
     * "@a<Enter>" for Anna would blast the whole group. So it leads ONLY when
     * the query says exactly "alle"; for a prefix it trails the people, still
     * reachable by arrow keys but never by accident — and for a prefix with
     * NO people (the search still debouncing, or nobody matching) it is not
     * offered at all, because the only row in a list IS the Enter default,
     * whatever it is ranked.
     *
     * `hideMentionAll` is the caller saying the write path would not honour
     * the chip here — composing anonymously (the server refuses @alle on
     * anonymous posts), or an EDIT composer (edits produce no notifications,
     * so the row's "giv alle besked" would be a false promise).
     */
    const mentionQ = mentionQuery.toLowerCase();
    const mentionAllRank: "first" | "last" | undefined =
      !hideMentionAll &&
      mentionGroup?.can?.moderate === true &&
      mentionQ.length > 0 &&
      "alle".startsWith(mentionQ)
        ? mentionQ === "alle"
          ? "first"
          : mentionUsers.length > 0
            ? "last"
            : undefined
        : undefined;

    /**
     * The dropdown's rows, in the order it draws them. One list, so the
     * keyboard's index and the pointer's row can never disagree about which
     * entry is which.
     */
    const mentionRows: MentionSelection[] = useMemo(() => {
      const people = mentionUsers.map((u) => ({
        kind: "user" as const,
        userId: u.id,
        displayName: u.name ?? "",
      }));
      if (mentionAllRank === "first") return [{ kind: "all" as const }, ...people];
      if (mentionAllRank === "last") return [...people, { kind: "all" as const }];
      return people;
    }, [mentionAllRank, mentionUsers]);

    // Emoji state
    const [emojiQuery, setEmojiQuery] = useState<string | null>(null);
    const [emojiStart, setEmojiStart] = useState(-1);
    const [emojiIndex, setEmojiIndex] = useState(0);
    const prevEmojiQuery = useRef<string | null>(null);

    // Formatting toolbar state — controlled by the parent when it passes
    // formattingOpen (e.g. driving it from its own "Aa" button elsewhere),
    // otherwise managed internally so the built-in icon works standalone.
    // A description's row starts open: lists and headings are the point there.
    const [internalToolbarOpen, setInternalToolbarOpen] = useState(kind === "description");
    const toolbarOpen = formattingOpenProp ?? internalToolbarOpen;
    const blocks = kind !== "comment";
    const setToolbarOpen = useCallback(
      (next: boolean | ((prev: boolean) => boolean)) => {
        // Resolved OUTSIDE the updater: an updater must be pure, and this one
        // used to call the parent's setState from inside it — StrictMode runs
        // updaters more than once. The parent hears only actual changes, so a
        // shortcut held down doesn't re-notify it on every repeat.
        const resolved = typeof next === "function" ? next(toolbarOpen) : next;
        if (resolved !== toolbarOpen) onFormattingOpenChange?.(resolved);
        setInternalToolbarOpen(resolved);
      },
      [toolbarOpen, onFormattingOpenChange]
    );
    const [activeFormats, setActiveFormats] = useState<Set<Format>>(new Set());
    /** The link row's starting text while it is open; the selection it will replace. */
    const [linkText, setLinkText] = useState<string | null>(null);
    const linkRange = useRef<Range | null>(null);

    // Lazy-load custom emojis once per group, from the first focus — see
    // `engaged` above for why that is the trigger and not mount.
    const { data: emojiData } = useQuery({
      queryKey: customEmojisKey(groupId),
      queryFn: () => getCustomEmojis(groupId!),
      enabled: !!groupId && engaged,
      staleTime: 5 * 60 * 1000,
    });
    const allEmojis: CustomEmoji[] = emojiData?.items ?? [];
    const emojisByShortcode = useMemo(() => {
      const m = new Map<string, CustomEmoji>();
      for (const e of allEmojis) m.set(e.shortcode, e);
      return m;
    }, [allEmojis]);

    // Downloaded the first time a `:` is typed, never on mount — the catalog
    // is ~66 KB and most posts contain no shortcode at all.
    const emojiCatalog = useEmojiCatalog(emojiQuery !== null);

    const emojiSuggestions: EmojiSuggestion[] = useMemo(() => {
      if (emojiQuery === null) return [];
      const standard = emojiCatalog?.search(emojiQuery, 20) ?? [];
      return rankEmojiSuggestions(emojiQuery, standard, allEmojis, 20);
    }, [emojiQuery, allEmojis, emojiCatalog]);

    /** Every edit ends here: what the caller is told, and the placeholder flag. */
    const emit = useCallback(
      (el: HTMLElement, text = getTextRepresentation(el)) => {
        lastEmitted.current = text;
        setEmptyFlag(el, text);
        onChange(text);
        onRawChange?.(serializeEditorToRaw(el));
      },
      [onChange, onRawChange]
    );

    // Initial value & external resets
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      // Re-render content from value when it differs from what we emitted.
      // This handles parent-driven resets (e.g. after submit) and initial mount.
      if (value !== lastEmitted.current) {
        renderTextIntoEditor(el, value, emojisByShortcode, labels, blocks);
        lastEmitted.current = value;
        setEmptyFlag(el, value);
        // A parent-driven CLEAR (the post-submit reset) also closes the
        // internally-held row, so a composer that revealed it via a shortcut
        // (OSO-647: the icon-less ones have no other close) starts compact
        // again for the next message. Internal state only — a parent driving
        // the row through formattingOpen closes it in its own reset.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (value === "") setInternalToolbarOpen(kind === "description");
        // ...and any @ or : query left open by the text just sent, which the
        // Enter-to-send guard below would otherwise still see (OSO-870).
        if (value === "") {
          mentionSession.current = null;
          setMentionStart(-1);
          setMentionQuery("");
          setEmojiQuery(null);
          setEmojiStart(-1);
        }
        onRawChange?.(serializeEditorToRaw(el)); // edits report via `emit`
      }
    }, [value, emojisByShortcode, labels, onRawChange, blocks, kind]);

    // The leading-text highlight. Re-applied after every change, because the
    // browser may have typed into (or out of) the span; the caret is put
    // back only when the DOM actually moved, and only if it was in here.
    const composingRef = useRef(false);
    const highlightPendingRef = useRef(false);
    const highlightLeadingRef = useRef(highlightLeading);
    useEffect(() => {
      highlightLeadingRef.current = highlightLeading;
    }, [highlightLeading]);
    const syncLeadingHighlight = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      if (composingRef.current) {
        highlightPendingRef.current = true;
        return;
      }
      highlightPendingRef.current = false;
      const sel = window.getSelection();
      const hadCaret = !!sel && sel.rangeCount > 0 && el.contains(sel.anchorNode);
      const offset = hadCaret ? getCaretOffsetInText(el) : 0;
      if (applyLeadingHighlight(el, highlightLeadingRef.current ?? null) && hadCaret) {
        setCaretOffsetInText(el, offset);
      }
    }, []);
    useEffect(() => {
      syncLeadingHighlight();
    }, [highlightLeading, value, syncLeadingHighlight]);

    // autoFocus
    // This used to be one line inside the effect above, and therefore ran only
    // when the incoming value DIFFERED from what the editor last emitted. The
    // common case is the opposite: a composer opening on an empty draft has
    // `value === ""` and `lastEmitted === ""`, so the body was skipped and
    // `autoFocus` did nothing at all — the modal opened with the caret still
    // behind it, on whatever the trigger was (OSO-402).
    //
    // ON MOUNT AND ON EVERY FLIP TO TRUE — which is exactly when an effect
    // keyed on `autoFocus` runs. A re-render with `autoFocus` unchanged does
    // not re-run it, so the caret is never grabbed back from wherever the
    // author moved it. A caller that turns it OFF and ON again means it twice:
    // `PostComposer` passes `autoFocus={!showTitle}`, and hiding the title
    // field unmounts the focused input, so the body must take focus back.
    //
    // NO "ALREADY FOCUSED" LATCH. There used to be a ref remembering the last
    // value, which made this a no-op when React re-ran the effect for the same
    // mount — as development mode's StrictMode does on purpose. In that
    // re-run the modal's cleanup had just handed focus back to the trigger,
    // the latch said "done", and the modal fell back to its first button:
    // the composer opened with the caret on "Luk" instead of the text.
    useEffect(() => {
      if (autoFocus) editorRef.current?.focus();
    }, [autoFocus]);

    // Native paste listener for files
    // Attached directly to the contentEditable element to bypass React's
    // synthetic clipboard handling, which does not reliably fire for file
    // pastes on a contentEditable. stopImmediatePropagation prevents React's
    // onPaste from also running for file pastes.
    useEffect(() => {
      const el = editorRef.current;
      if (!el || !onPasteFiles) return;
      const handler = (e: globalThis.ClipboardEvent) => {
        const dt = e.clipboardData;
        if (!dt) return;
        const files: File[] = [];
        if (dt.files && dt.files.length > 0) {
          files.push(...Array.from(dt.files));
        } else if (dt.items) {
          for (const it of Array.from(dt.items)) {
            if (it.kind === "file") {
              const f = it.getAsFile();
              if (f) files.push(f);
            }
          }
        }
        if (files.length > 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const html = dt.getData("text/html");
          onPasteFiles(files, html ? pastedAltTexts(html, files) : undefined);
        }
      };
      el.addEventListener("paste", handler);
      return () => el.removeEventListener("paste", handler);
    }, [onPasteFiles]);

    // Backspace into a mention drops its last word (OSO-1127). `beforeinput`,
    // not keydown: a phone keyboard's Backspace arrives as keyCode 229.
    // `n` keys the announcement, so a second identical one is read out again.
    const [trimmed, setTrimmed] = useState({ text: "", n: 0 });
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      const handler = (e: InputEvent) => {
        // Only a Backspace we can cancel: otherwise the browser deletes too.
        if (e.inputType !== "deleteContentBackward" || !e.cancelable || e.isComposing) return;
        // At the start of a heading or a list item it takes that off first
        // (OSO-1226), on the same event for the same reason.
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && liftBlockAtStart(el, sel.getRangeAt(0))) {
          e.preventDefault();
          emit(el);
          return;
        }
        const label = trimMentionBeforeCaret(el);
        if (label === null) return;
        e.preventDefault();
        emit(el);
        setTrimmed((was) => ({ text: t.mentionTrimmed(label), n: was.n + 1 }));
      };
      el.addEventListener("beforeinput", handler);
      return () => el.removeEventListener("beforeinput", handler);
    }, [emit, t]);

    // Native drop listener for files
    // Without this, a dragged-in image falls through to the browser's
    // default contentEditable drop behavior, which inserts it as an inline
    // <img> (a data: URL) rather than routing it through onPasteFiles like a
    // pasted file — landing as an inline image instead of an attachment
    // (OSO-359). Same reasoning as the paste listener above: native, not
    // React's synthetic handling, so it is attached directly to the element.
    useEffect(() => {
      const el = editorRef.current;
      if (!el || !onPasteFiles) return;
      const handleDragOver = (e: globalThis.DragEvent) => {
        e.preventDefault();
      };
      const handleDrop = (e: globalThis.DragEvent) => {
        const dt = e.dataTransfer;
        if (!dt) return;
        const files = Array.from(dt.files ?? []);
        if (files.length > 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          onPasteFiles(files);
        }
      };
      el.addEventListener("dragover", handleDragOver);
      el.addEventListener("drop", handleDrop);
      return () => {
        el.removeEventListener("dragover", handleDragOver);
        el.removeEventListener("drop", handleDrop);
      };
    }, [onPasteFiles]);

    // Trigger detection. `typed`: called for an edit, so a caret that moved
    // with the typing does not close a query of several words.
    const checkTriggers = useCallback((typed = false) => {
      const el = editorRef.current;
      if (!el) return;
      const text = getTextRepresentation(el);
      const cursor = getCaretOffsetInText(el);

      // Mention. One with spaces in it only goes on from the query that is
      // open, and only while the caret has not been moved away from it.
      const session = mentionSession.current;
      const open = session && (typed || session.cursor === cursor) ? session.start : null;
      const m = mentionQueryAt(text, cursor, open);
      // A chip's own `@` is not a query: a one-word (or trimmed, OSO-1127)
      // chip right before the caret reads "@Lisa" and would open the list.
      const inChip = m && findDomPositionAtOffset(el, m.start + 1)?.node.parentElement?.closest(".theta-mention");
      // The space just typed after a word nobody matched, or after the third
      // word, ends the query: what was typed stays as plain text.
      const closes =
        m && typed && open === m.start && !/\s$/.test(prevMentionQuery.current) &&
        mentionClosesOnSpace(m.query, mentionMatched.current);
      if (m && !inChip && !closes) {
        mentionSession.current = { start: m.start, cursor };
        if (m.query !== prevMentionQuery.current) {
          setMentionIndex(0);
          prevMentionQuery.current = m.query;
        }
        setMentionQuery(m.query);
        setMentionStart(m.start);
        setEmojiQuery(null);
        setEmojiStart(-1);
        prevEmojiQuery.current = null;
        return;
      }
      mentionSession.current = null;
      setMentionQuery("");
      setMentionStart(-1);
      prevMentionQuery.current = "";

      // Emoji
      const e = extractEmojiQuery(text, cursor);
      if (e) {
        if (e.query !== prevEmojiQuery.current) {
          setEmojiIndex(0);
          prevEmojiQuery.current = e.query;
        }
        setEmojiQuery(e.query);
        setEmojiStart(e.startIndex);
        return;
      }
      setEmojiQuery(null);
      setEmojiStart(-1);
      prevEmojiQuery.current = null;
    }, []);

    // Imperative handle
    useImperativeHandle(ref, () => ({
      getRaw: () => {
        const el = editorRef.current;
        if (!el) return value;
        return serializeEditorToRaw(el);
      },
      getMentionLabels: () =>
        editorRef.current ? mentionLabelsFromEditor(editorRef.current) : new Map(),
      clearMentions: () => {
        // No-op: with contenteditable, mention state is in the DOM and clears
        // when the editor is reset to "".
      },
      focus: (options) => editorRef.current?.focus(options),
      blur: () => editorRef.current?.blur(),
      insertEmoji: (text) => {
        const el = editorRef.current;
        if (!el) return;
        const custom = /^:([^:\s]+):$/.exec(text);
        const emoji = custom ? emojisByShortcode.get(custom[1]) : undefined;
        // At the END, where the picker always put it, and at the ROOT: inside a
        // trailing bold run its trailing space would break the `**…**`. The gap
        // is judged without caret scaffolding, so "hej" after a bold toggle
        // gets one and a fresh line does not.
        const typed = stripCaretScaffolding(getTextRepresentation(el));
        if (typed.length > 0 && !/\s$/.test(typed)) el.append(" ");
        el.append(emoji ? customEmojiImg(emoji) : text, " ");
        setCaretOffsetInText(el, getTextRepresentation(el).length);
        // What `handleInput` does after any edit.
        emit(el);
        checkTriggers();
        scrollCaretIntoView(el);
      },
      prefillMention: ({ userId, displayName }) => {
        const el = editorRef.current;
        if (!el || getTextRepresentation(el).trim() !== "") return;
        const { fragment, text } = mentionFragment(userId, displayName);
        el.innerHTML = "";
        el.appendChild(fragment);
        setCaretOffsetInText(el, text.length);
        // The chip is content, and `value` will not say so (see below), so the
        // placeholder is told here — OSO-670, and `setEmptyFlag`'s header.
        setEmptyFlag(el, text);
        /**
         * IT DOES NOT CALL `onChange`, AND THAT IS THE WHOLE POINT.
         *
         * `onChange` is the caller's draft setter on the uncontrolled path, so
         * emitting here saved the chip's PLAIN TEXT — "@Bo Bendtsen ", with no
         * `data-user-id` anywhere — to localStorage the instant the box
         * opened. Re-open it and the draft hydrated as inert text, this method
         * refused because the box was no longer empty, and the reply went out
         * naming somebody it did not tag: no `post_mentions` row, no
         * notification, the opposite of what the prefill is for. It also left
         * a stored draft behind every Svar that was never written, and made
         * Send live on a box the author had not typed in.
         *
         * `lastEmitted` is deliberately left at the empty string it already
         * holds, for the same reason: it must keep MATCHING `value`, or the
         * effect below — which re-runs whenever the group's custom emoji land,
         * asynchronously, some time after mount — sees them differ and renders
         * `value` back into the editor, flattening the chip.
         *
         * Nothing is persisted until the author types, and their first
         * keystroke goes through `handleInput`, which emits the whole text,
         * chip included.
         */
      },
    }));

    // Handlers
    const handleInput = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      let text = getTextRepresentation(el);
      if (text.trim() === "" && el.innerHTML !== "") {
        // The lone `<br>` a backspace-to-empty leaves behind (see
        // `setEmptyFlag`) is still a real line in the box, stacked under the
        // placeholder `::before` once `data-empty` flips back to "true" —
        // doubling its height. Nothing of value survives clearing it: there
        // is no non-whitespace text to lose.
        el.innerHTML = "";
        setCaretOffsetInText(el, 0);
        text = "";
      }
      emit(el, text);
      checkTriggers(true);
      // The box has just grown by whatever was typed into it — see
      // lib/caretInView.ts for why the browser's own scrolling is not enough.
      // Last, and before React re-renders: the mention/emoji dropdowns measure
      // the caret in a layout effect, so they anchor against the final scroll
      // position rather than the one from before this keystroke.
      scrollCaretIntoView(el);
    }, [emit, checkTriggers]);

    // Recompute which of strong/em/u the current selection sits fully inside,
    // for the toolbar's pressed-button state. Only while the toolbar is open —
    // this runs on every selection change (key up / mouse up), so skipping it
    // otherwise avoids doing that work on every keystroke of normal typing.
    const refreshActiveFormats = useCallback(() => {
      if (!toolbarOpen) return;
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
        setActiveFormats(new Set());
        return;
      }
      const range = sel.getRangeAt(0);
      const next = new Set<Format>();
      (["strong", "em", "u"] as const).forEach((tag) => {
        if (isRangeFullyWrapped(range, tag)) next.add(tag);
      });
      const block = activeBlock(el, range);
      if (block) next.add(block);
      if (linkAt(el, range)) next.add("a");
      setActiveFormats(next);
    }, [toolbarOpen]);

    // The pressed states, computed on the render where the row OPENS —
    // whichever path opened it: a shortcut, the Aa icon, or a parent's own
    // trigger (PostComposer/PostEditor — a prop change no handler in here
    // sees, which is why this is an effect and not part of setToolbarOpen).
    // The guard above keeps them frozen the whole time the row is closed, so
    // without this the row would come up showing the state from when it was
    // last open — B unpressed over bold text (OSO-623 review). The state it
    // sets is derived from the live DOM selection, unreadable during render;
    // it runs only on the closed→open transition, so no cascade.
    useEffect(() => {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (toolbarOpen) refreshActiveFormats();
    }, [toolbarOpen, refreshActiveFormats]);

    // Toggle strong/em/u formatting around the current selection (or, if the
    // caret is collapsed, open an empty tag to type into). See toggleInlineTag
    // below for the DOM mechanics — this is real WYSIWYG formatting, not
    // literal markdown characters typed into the text. Returns whether it
    // actually toggled anything — false when there is no usable selection.
    /** The selection, when it is in the editor: what the row's buttons act on. */
    const editorRange = useCallback((): Range | null => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return null;
      const range = sel.getRangeAt(0);
      return el.contains(range.commonAncestorContainer) ? range : null;
    }, []);

    const applyInlineToggle = useCallback(
      (tag: InlineTag): boolean => {
        const el = editorRef.current;
        const range = editorRange();
        if (!el || !range) return false;
        toggleInlineTag(el, range, tag);
        handleInput();
        refreshActiveFormats();
        return true;
      },
      [editorRange, handleInput, refreshActiveFormats]
    );

    const applyBlockToggle = useCallback(
      (format: BlockFormat) => {
        const el = editorRef.current;
        const range = editorRange();
        if (!el || !range) return;
        toggleBlock(el, range, format);
        handleInput();
        refreshActiveFormats();
      },
      [editorRange, handleInput, refreshActiveFormats]
    );

    /**
     * The link button: on a link it takes the link off (its text stays), as
     * B takes bold off bold text; anywhere else it opens the link row with
     * the selected text filled in. The selection is kept, because focus is
     * about to move into the row and take the editor's selection with it.
     */
    const openLink = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const range = editorRange();
      const existing = range && linkAt(el, range);
      if (existing) {
        existing.replaceWith(...Array.from(existing.childNodes));
        handleInput();
        refreshActiveFormats();
        return;
      }
      linkRange.current = range?.cloneRange() ?? null;
      setLinkText(stripCaretScaffolding(range?.toString() ?? ""));
    }, [editorRange, handleInput, refreshActiveFormats]);

    const closeLink = useCallback(
      (text?: string, href?: string) => {
        setLinkText(null);
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        let range = linkRange.current;
        linkRange.current = null;
        if (!range || !el.contains(range.commonAncestorContainer)) {
          // Never placed in the editor: at its end, as the emoji pickers do.
          range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
        }
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        if (text === undefined || href === undefined) return;
        const a = document.createElement("a");
        a.href = href;
        a.textContent = text;
        range.deleteContents();
        range.insertNode(a);
        // The caret goes after the link and OUTSIDE it, behind a zero-width
        // space as `insertBrAtCaret` does, so what is typed next is not link.
        const after = document.createTextNode("​");
        a.after(after);
        range.setStartAfter(after);
        range.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(range);
        handleInput();
      },
      [handleInput]
    );

    const handleMentionSelect = useCallback(
      (sel: MentionSelection) => {
        const el = editorRef.current;
        if (!el || mentionStart < 0) return;
        const cursor = getCaretOffsetInText(el);
        // Replace [mentionStart, cursor) with the chip + its trailing space.
        // `@[id]` (or `@[alle]`) is what `getRaw()` serializes the chip to —
        // an ID, never a handle (O-21/O-22). See `lib/richText/editorDom.ts`.
        const chip =
          sel.kind === "all"
            ? mentionEveryoneFragment()
            : mentionFragment(sel.userId, sel.displayName);
        replaceTextRangeWithFragment(el, mentionStart, cursor, chip.fragment);

        setCaretOffsetInText(el, mentionStart + chip.text.length);

        mentionSession.current = null;
        setMentionQuery("");
        setMentionStart(-1);
        prevMentionQuery.current = "";

        emit(el);
      },
      [mentionStart, emit]
    );

    const handleEmojiSelect = useCallback(
      (suggestion: EmojiSuggestion) => {
        const el = editorRef.current;
        if (!el || emojiStart < 0) return;
        const cursor = getCaretOffsetInText(el);

        const fragment = document.createDocumentFragment();
        let insertedLen = 0;

        if (suggestion.kind === "standard") {
          fragment.appendChild(document.createTextNode(suggestion.emoji.char));
          insertedLen = suggestion.emoji.char.length;
        } else {
          fragment.appendChild(customEmojiImg(suggestion.emoji));
          insertedLen = `:${suggestion.emoji.shortcode}:`.length;
        }
        // Trailing space (only if next char isn't already whitespace)
        const text = getTextRepresentation(el);
        const nextChar = text[cursor] ?? "";
        if (nextChar !== " " && nextChar !== "\n") {
          fragment.appendChild(document.createTextNode(" "));
          insertedLen += 1;
        }

        replaceTextRangeWithFragment(el, emojiStart, cursor, fragment);

        setCaretOffsetInText(el, emojiStart + insertedLen);

        setEmojiQuery(null);
        setEmojiStart(-1);
        prevEmojiQuery.current = null;

        emit(el);
      },
      [emojiStart, emit]
    );

    const mentionActive = mentionQuery.length > 0 && mentionRows.length > 0;
    useEffect(() => {
      mentionMatched.current = mentionRows.length > 0 || !mentionSettled;
    }, [mentionRows, mentionSettled]);
    const emojiActive = emojiQuery !== null && emojiSuggestions.length > 0;
    /**
     * THE LIST IS ABOUT TO GROW AT THE TOP. The standard rows arrive with the
     * catalog (once per tab, see `useEmojiCatalog`), and they are ranked in
     * among the group's own emoji (OSO-1415) — so a highlight moved with the arrow keys in that
     * window points at a different emoji by the time Enter is pressed, and the
     * composer inserts one nobody chose. `emojiIndex` only resets when the
     * query TEXT changes, which this is not. So while the catalog is in
     * flight the highlight is pinned to the first row and the arrow keys are
     * left to the browser; the custom-emoji suggestions stay usable
     * throughout, which is why this is not simply "hide the dropdown".
     */
    const emojiLoading = emojiQuery !== null && !emojiCatalog;
    const emojiSelected = emojiLoading ? 0 : emojiIndex;
    /**
     * "Tilføj emoji" under the `:` list (OSO-1412), for whoever the group lets
     * add one: a link to the group's Emojis tab, where the upload form is.
     * It opens in a new tab, so nothing written here is lost: a draft keeps
     * only the body, not a post's title, files or poll, and an edit keeps
     * nothing at all. It shows even when nothing
     * matched, which is when it is wanted most, but not while the catalog is
     * still on its way and "nothing matched" is not yet true.
     */
    const addEmojiHref =
      mentionGroup && emojiPermissions(mentionGroup).canAdd ? `/grupper/${mentionGroup.slug}/emojis` : null;
    const emojiDropdownShown = emojiActive || (emojiQuery !== null && !emojiLoading && addEmojiHref !== null);

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLDivElement>) => {
        // While an IME candidate window is open (Chinese/Japanese/Korean input),
        // Enter confirms the candidate — it must not reach the submit, mention
        // or emoji handlers. keyCode 229 is the Safari/older-browser fallback.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;

        // Formatting shortcuts: Cmd/Ctrl+B/I/U for bold/italic/underline. None
        // of these keys are used by the mention or emoji autocomplete (which
        // only reacts to Escape/Enter/Tab/arrows), so this is safe to check
        // unconditionally, dropdown open or not.
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
          const key = e.key.toLowerCase();
          const tag: InlineTag | null =
            key === "b" ? "strong" : key === "i" ? "em" : key === "u" ? "u" : null;
          if (tag) {
            e.preventDefault();
            // Edge-triggered: a held key auto-repeats keydown, and re-running
            // the toggle every repeat makes the final state a coin flip on how
            // long the key was down (each run also writes the draft).
            if (e.repeat) return;
            // A shortcut also REVEALS the B/I/U row (OSO-623): its pressed
            // buttons are the only feedback that the toggle took — most of all
            // at a collapsed caret, where nothing visible changes until you
            // type. Goes through setToolbarOpen so a parent driving the row
            // from its own "Aa" button (formattingOpen) hears about it too.
            // In the minimal composers (inline comments, DMs, in-place edits,
            // all hideFormattingIcon with no parent trigger) the reveal is the
            // ONLY way the row ever shows (OSO-647) — there it closes again
            // when the parent clears the field after submit, see the external-
            // reset effect. Only when the toggle actually took — a keystroke
            // with no usable selection reveals nothing.
            if (applyInlineToggle(tag)) setToolbarOpen(true);
            return;
          }
          // Ctrl+K, the link shortcut of every editor (OSO-1226): the link
          // row, and the formatting row with it, as the shortcuts above.
          if (key === "k") {
            e.preventDefault();
            if (e.repeat) return;
            setToolbarOpen(true);
            openLink();
            return;
          }
        }

        if (mentionActive) {
          if (e.key === "Escape") {
            e.preventDefault();
            mentionSession.current = null;
            setMentionQuery("");
            setMentionStart(-1);
            prevMentionQuery.current = "";
            return;
          }
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            const row = mentionRows[mentionIndex] ?? mentionRows[0];
            if (row) handleMentionSelect(row);
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setMentionIndex((i) => Math.min(i + 1, mentionRows.length - 1));
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setMentionIndex((i) => Math.max(i - 1, 0));
            return;
          }
        }
        // Keyed on the QUERY, not on `emojiActive` (OSO-752): while the
        // catalog is still downloading there may be no rows yet, and an
        // Escape that fell through to `onEscape` there cancelled the whole
        // edit instead of the `:code` being typed. An open query always eats
        // the first Escape; the next one reaches `onEscape` as usual — which
        // holds only because `onKeyUp` does not re-run `checkTriggers` on
        // Escape and reopen the query from the `:code` still at the caret.
        if (emojiQuery !== null && e.key === "Escape") {
          e.preventDefault();
          setEmojiQuery(null);
          setEmojiStart(-1);
          prevEmojiQuery.current = null;
          return;
        }
        // Where Enter SENDS, it only picks an emoji once the query has two
        // characters (Slack's rule), so "haha :D" + Enter sends the message.
        const emojiTakesEnter = !submitOnEnter || (emojiQuery?.length ?? 0) >= 2;
        if (emojiActive) {
          if (e.key === "Tab" || (e.key === "Enter" && emojiTakesEnter)) {
            e.preventDefault();
            const em = emojiSuggestions[emojiSelected] ?? emojiSuggestions[0];
            if (em) handleEmojiSelect(em);
            return;
          }
          if (e.key === "ArrowDown" && !emojiLoading) {
            e.preventDefault();
            setEmojiIndex((i) => Math.min(i + 1, emojiSuggestions.length - 1));
            return;
          }
          if (e.key === "ArrowUp" && !emojiLoading) {
            e.preventDefault();
            setEmojiIndex((i) => Math.max(i - 1, 0));
            return;
          }
        }
        // Enter behaviour: in posts and comments Enter inserts a newline and
        // Cmd/Ctrl+Enter submits — Enter-to-submit kept catching people out
        // mid-thought, and a half-finished comment is public and permanent
        // while an extra keystroke costs nothing. A composer that opts into
        // `submitOnEnter` (the channel experiment) sends on plain Enter
        // instead, on a device with a keyboard. (An IME's Enter never gets
        // here: the handler returned at its top.)
        if (e.key === "Enter") {
          // NOT while suggestions are on their way: a sent "hej @ni" is
          // permanent, where the old newline was harmless. Only where they can
          // come — @ mentions need a group (without one there are none, and an
          // open "@niels" must not swallow Enter for good); emoji are waiting
          // for the catalog. Answered with nobody ("@lisa kommer", OSO-2363),
          // or failed, nothing is on its way: Enter sends.
          const mentionPending =
            (groupId !== undefined || grouplessEventId != null) &&
            mentionStart >= 0 &&
            mentionQuery.length > 0 &&
            mentionRows.length === 0 &&
            !mentionSettled;
          const emojiPending = emojiLoading && (emojiQuery?.length ?? 0) >= 2;
          const queryOpen = mentionPending || emojiPending;
          if (
            submitOnEnter &&
            onSubmit &&
            !e.shiftKey &&
            !e.altKey &&
            !e.metaKey &&
            !e.ctrlKey &&
            !queryOpen &&
            hasKeyboardPointer()
          ) {
            e.preventDefault();
            // Held-down Enter repeats; only the first press sends.
            if (e.repeat) return;
            onSubmit();
            return;
          }
          if (e.metaKey || e.ctrlKey) {
            e.preventDefault();
            if (onSubmit) {
              recordSubmitShortcutUse();
              onSubmit();
            }
            return;
          }
          // Insert a single <br> manually so browsers don't wrap text in <div>/<p>.
          e.preventDefault();
          const el = editorRef.current;
          const range = editorRange();
          // In a heading or a list item: the next item, or out (OSO-1226).
          if (el && range && !e.shiftKey && splitBlockAtCaret(el, range)) {
            handleInput();
            return;
          }
          insertBrAtCaret();
          // A description's Enter is a new paragraph: a blank line. Not on a
          // line that is already empty, where it would only add space the
          // page does not show.
          if (el && kind === "description" && !e.shiftKey) {
            const before = stripCaretScaffolding(getTextRepresentation(el).slice(0, getCaretOffsetInText(el)));
            if (before.trim() && !/\n\n$/.test(before)) insertBrAtCaret();
          }
          handleInput();
          return;
        }
        if (e.key === "Escape" && onEscape) {
          // MARKED HANDLED, like the two suggestion dismissals above. This
          // one is a React-root listener, so it runs BEFORE the document-level
          // surfaces — without the flag, the Escape that cancelled a reply in
          // a lightbox's comment sidebar also tore the lightbox down.
          e.preventDefault();
          onEscape();
        }
      },
      [
        mentionActive,
        mentionRows,
        mentionSettled,
        mentionIndex,
        handleMentionSelect,
        emojiQuery,
        emojiActive,
        emojiSuggestions,
        emojiSelected,
        emojiLoading,
        handleEmojiSelect,
        onSubmit,
        submitOnEnter,
        mentionStart,
        mentionQuery,
        groupId,
        grouplessEventId,
        onEscape,
        handleInput,
        applyInlineToggle,
        setToolbarOpen,
        editorRange,
        kind,
        openLink,
      ]
    );

    const handlePaste = useCallback(
      (e: ClipboardEvent<HTMLDivElement>) => {
        e.preventDefault();
        const el = editorRef.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        // Formatted text (Word, Google Docs, a web page) keeps what this
        // editor can hold; see `pastedHtmlToEditor`. Plain text otherwise,
        // and when the HTML held no text at all.
        const html = e.clipboardData.getData("text/html");
        let fragment = html ? pastedHtmlToEditor(html, blocks) : null;
        if (!fragment?.textContent?.trim()) {
          fragment = document.createDocumentFragment();
          e.clipboardData
            .getData("text/plain")
            .split("\n")
            .forEach((part, i) => {
              if (i > 0) fragment!.appendChild(document.createElement("br"));
              if (part) fragment!.appendChild(document.createTextNode(part));
            });
        }
        pastedCustomEmojis(fragment, emojisByShortcode);
        if (fragment.querySelector("h2, ul, ol")) {
          pasteBlocks(el, range, fragment, emojisByShortcode, labels);
        } else {
          range.deleteContents();
          range.insertNode(fragment);
          // Place caret at end of inserted content
          sel.collapseToEnd();
        }
        handleInput();
      },
      [handleInput, blocks, emojisByShortcode, labels]
    );

    // Empty-state placeholder via attribute (CSS handles the rest). This is
    // the FIRST-PAINT value only; from the first change on, `setEmptyFlag`
    // owns the attribute — see its header for why `value` cannot.
    const isEmpty = !value || value.length === 0;

    /**
     * The formatting row is the only thing that overlaps the editor, so it is
     * also the only reason to move the focus ring (OSO-671, on the editor's
     * className below).
     */
    const formattingRowShown = !hideFormattingIcon || toolbarOpen;

    return (
      <div className="relative">
        {formattingRowShown && (
          /**
           * IT STAYS PUT WHILE THE COMPOSER SCROLLS (OSO-593). The row sits
           * above the editor, so on a long post it scrolled off the top and
           * B/I/U went out of reach. `sticky top-0` pins it to whichever
           * scrollport it is in — for the post composer and editor that is
           * the dialog's own `overflow-y-auto` body. Sticky only holds while
           * its containing block is in view, so the short inline comment
           * composers are unaffected. `pb-1` rather than `mb-1` puts the same
           * 4px gap INSIDE the opaque box, so text scrolling under the row
           * does not surface in it.
           */
          <div className="sticky top-0 z-10 flex items-center gap-0.5 pb-1 bg-surface">
            {!hideFormattingIcon && (
              <button
                type="button"
                aria-label={t.formatting}
                title={t.textFormatting}
                aria-pressed={toolbarOpen}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setToolbarOpen((o) => !o)}
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold transition-colors ${
                  toolbarOpen
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                Aa{/* i18n-ignore: the formatting glyph */}
              </button>
            )}
            {toolbarOpen && (
              <>
                <FormatButton label={t.bold} title={t.boldShortcut} pressed={activeFormats.has("strong")} onPress={() => applyInlineToggle("strong")} className="font-bold">
                  B
                </FormatButton>
                <FormatButton label={t.italic} title={t.italicShortcut} pressed={activeFormats.has("em")} onPress={() => applyInlineToggle("em")} className="italic">
                  I
                </FormatButton>
                <FormatButton label={t.underline} title={t.underlineShortcut} pressed={activeFormats.has("u")} onPress={() => applyInlineToggle("u")} className="underline">
                  U
                </FormatButton>
                {blocks && (
                  <>
                    <FormatButton label={t.heading} pressed={activeFormats.has("h2")} onPress={() => applyBlockToggle("h2")} className="font-bold text-xs">
                      H{/* i18n-ignore: the heading glyph */}
                    </FormatButton>
                    <FormatButton label={t.bulletList} pressed={activeFormats.has("ul")} onPress={() => applyBlockToggle("ul")}>
                      <RowIcon d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
                    </FormatButton>
                    <FormatButton label={t.numberedList} pressed={activeFormats.has("ol")} onPress={() => applyBlockToggle("ol")}>
                      <RowIcon d="M10 6h10M10 12h10M10 18h10M4 4v4M3 18h3l-3 3h3" />
                    </FormatButton>
                  </>
                )}
                <FormatButton label={t.link} title={t.linkShortcut} pressed={activeFormats.has("a") || linkText !== null} onPress={openLink}>
                  <RowIcon d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
                </FormatButton>
              </>
            )}
          </div>
        )}
        {linkText !== null && (
          <RichTextLinkForm initialText={linkText} onInsert={closeLink} onCancel={() => closeLink()} />
        )}
        {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- contentEditable makes it focusable; the rule only counts tabIndex */}
        <div
          ref={editorRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-multiline={multiline ? "true" : "false"}
          data-placeholder={placeholder ?? ""}
          data-empty={isEmpty ? "true" : "false"}
          /**
           * `ring-inset` — THE FORMATTING ROW MUST NOT CLIP THE FOCUS RING
           * (OSO-671). Callers put the pill AND its `focus-visible:ring-2` here, and a
           * Tailwind ring is a box-shadow drawn 2px OUTSIDE the border box —
           * the 2px the row above already owns, opaque and `z-10` on purpose
           * (see the row). So the ring's top arc vanished and the pill looked
           * broken. The ring belongs to the pill, so it moves inside it.
           *
           * ONLY WHILE THE ROW IS UP, because only the row clips: the bordered
           * callers (CommentEditor, MessageBubble) keep the outer ring they
           * have always had for the whole time their row is closed, which is
           * almost always. An inset ring is 2px of an already-small `py-1.5`,
           * and taking it from a composer nothing overlaps buys nothing.
           */
          className={`theta-rich-text-input ${formattingRowShown ? "ring-inset" : ""} ${className ?? ""}`}
          style={minHeight ? { minHeight } : undefined}
          onInput={handleInput}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            if (highlightPendingRef.current) syncLeadingHighlight();
          }}
          onFocus={() => setEngaged(true)}
          onKeyDown={handleKeyDown}
          onKeyUp={(e) => {
            // Not on Escape: the keydown just dismissed a suggestion list, and
            // re-reading the `:code` / `@name` still at the caret would reopen
            // it — so the NEXT Escape would dismiss again instead of reaching
            // `onEscape`, and the edit could never be cancelled (OSO-752).
            // Escape moves neither text nor caret, so nothing is missed.
            if (e.key !== "Escape") checkTriggers();
            refreshActiveFormats();
          }}
          onMouseUp={() => {
            checkTriggers();
            refreshActiveFormats();
          }}
          onPaste={handlePaste}
          onBlur={() => {
            // Hide dropdowns on blur (delayed so click on dropdown works)
            setTimeout(() => {
              if (document.activeElement !== editorRef.current) {
                mentionSession.current = null;
                setMentionQuery("");
                setMentionStart(-1);
                setEmojiQuery(null);
                setEmojiStart(-1);
              }
            }, 150);
          }}
        />
        <span className="sr-only" aria-live="polite">
          <span key={trimmed.n}>{trimmed.text}</span>
        </span>
        {mentionActive && (
          <MentionDropdown
            users={mentionUsers}
            allRank={mentionAllRank}
            selectedIndex={mentionIndex}
            onSelect={handleMentionSelect}
            anchorRef={editorRef}
          />
        )}
        {emojiDropdownShown && (
          <EmojiSuggestionDropdown
            suggestions={emojiSuggestions}
            selectedIndex={emojiSelected}
            onSelect={handleEmojiSelect}
            anchorRef={editorRef}
            addHref={addEmojiHref}
          />
        )}
      </div>
    );
  }
);
