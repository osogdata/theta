"use client";

import { NameBadgeMark } from "@/components/NameBadge";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Input } from "@/components/ui/Input";
import { cn } from "@/components/ui/cn";
import { useRecipientSearch } from "@/lib/hooks/useRecipientSearch";
import { useDismissable } from "@/lib/hooks/useDismissable";
import type { UserSearchResult, UserSummary } from "@/lib/api/messages";
import { personNameIn, yourselfLabel } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsCompose";
import searchMessages from "@/lib/i18n/messages/cSearch";
import contactsMessages from "@/lib/i18n/messages/contacts";
import { OverlayScrollArea, PANEL_INSET } from "@/components/ui/OverlayScrollArea";

/** The server's cap on one conversation, counting the sender (`MAX_PARTICIPANTS` in backend/src/data/dms.ts). */
export const MAX_PARTICIPANTS = 100;
export const MAX_OTHERS = MAX_PARTICIPANTS - 1;

/**
 * The same shape the server accepts on `CreateInviteBody.email`. It is a
 * "does this look like an address" test and nothing more — the server is what
 * decides, and it answers with a Danish sentence when it disagrees.
 */
const EMAIL_RE = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/;

/**
 * An extra row, offered under the search results when the term is an ADDRESS.
 *
 * The picker searches PEOPLE — `useRecipientSearch` is `?messageableBy=me`,
 * which is the shared-group scope and cannot match a stranger's e-mail — so
 * without this, typing an address into it dead-ends at "Ingen personer
 * fundet". Group invitations need both roads from one field (OSO-441): a
 * person you already share a group with, or an address for somebody the
 * platform has never heard of.
 *
 * OPTIONAL, and absent for DMs: there is no such thing as messaging an address.
 */
export interface EmailOption {
  /** The row's label, e.g. `(e) => \`Send invitation til ${e}\``. */
  label: (email: string) => string;
  onSelect: (email: string) => void;
}

export function ParticipantPicker({
  value,
  onChange,
  excludeIds = [],
  maxOthers = MAX_OTHERS,
  tooMany,
  autoFocus = false,
  id,
  placeholder: placeholderProp,
  emailOption,
  inGroup,
  self,
  sharedGroupsOnly = false,
  notInGroup,
  invitableToEvent,
  browse,
  onTerm,
  onAdd,
}: {
  value: UserSummary[];
  onChange: (next: UserSummary[]) => void;
  /** People already in the conversation — never offered as results. */
  excludeIds?: number[];
  maxOthers?: number;
  /** What is said when `maxOthers` is reached; a conversation's limit by default. */
  tooMany?: string;
  autoFocus?: boolean;
  /** The field's id, for a visible `<label htmlFor>` above it: the label then names it, not the placeholder. */
  id?: string;
  placeholder?: string;
  /** See `EmailOption`. Omit it and the picker offers people only. */
  emailOption?: EmailOption;
  /** A group's slug: offer only its members (OSO-890). */
  inGroup?: string;
  /**
   * The viewer, for a note to yourself: the search then returns them too,
   * ranked where their name sorts like anyone else's, and their row reads
   * "<name> (dig)" — until somebody else is picked.
   */
  self?: UserSummary;
  /**
   * Only people one shares a group with (OSO-1576). A message reaches anybody
   * who takes messages from strangers, so the search finds them by name too;
   * a group invitation by name does not, and asks for this.
   */
  sharedGroupsOnly?: boolean;
  /** A group's id: its members are not offered (OSO-2343), in its own invitation picker. */
  notInGroup?: string;
  /** An event's id: only whom its "Inviter personer" would add (OSO-2342), typed or browsed. */
  invitableToEvent?: number;
  /**
   * WITH NOTHING TYPED, A LIST TO PICK FROM (Kontakter, OSO-2340, spec D9):
   * the field opens on your contacts, first by the server's ranking, and
   * `"everyone"` goes on with whoever else the search offers (the people you
   * share a group with). `"contacts"` is for a picker where those would be
   * noise: a group's invitation, whose shared groups include the group
   * itself. Omit it for a caller with its own list for an empty field.
   */
  browse?: "everyone" | "contacts";
  /** What is typed, as it is typed: a caller with its own list hides it meanwhile. */
  onTerm?: (term: string) => void;
  /** A "+" after the picked people, which brings the caller's list back to add more (Native's Til field). */
  onAdd?: () => void;
}) {
  const t = useT(m);
  const tSearch = useT(searchMessages);
  const tContacts = useT(contactsMessages);
  const locale = useLocale();
  const personName = personNameIn(locale);
  /** A chip or a row: you are "<name> (dig)", everybody else their name. */
  const label = (user: UserSummary) =>
    self && user.id === self.id ? yourselfLabel(user, locale) : personName(user);
  /** A row's label as the name and what follows it — " (dig)" on your own — so only the name truncates. */
  const nameAndMarker = (user: UserSummary) => {
    const name = personName(user);
    const full = label(user);
    return full.startsWith(name) ? { text: name, tail: full.slice(name.length) } : { text: full, tail: "" };
  };
  const placeholder = placeholderProp ?? t.searchPlaceholder;
  const [term, setTerm] = useState("");
  useEffect(() => onTerm?.(term), [term, onTerm]);
  const [limitHit, setLimitHit] = useState(false);
  const [open, setOpen] = useState(false);
  /** The `autoFocus` focus, still to come: see the field's `onFocus`. */
  const arrivalFocus = useRef(autoFocus);
  const blank = term.trim().length === 0;
  /**
   * ASKED FOR THE EMPTY-FIELD LIST ONLY ONCE IT IS WANTED: a click, ↓ or a
   * focus that is not the page's own on arrival. Somebody who types at once
   * never sends the empty search (a page of 100 and their shared groups).
   * A group's or an event's invitation reads it in the background as it
   * mounts (only your contacts, and not shown until asked for), so the
   * contacts it offers show at the first letter (`useRecipientSearch`).
   */
  const [wanted, setWanted] = useState(false);
  const { results, truncated, answered, failed } = useRecipientSearch(
    term,
    inGroup,
    self != null,
    sharedGroupsOnly,
    !!browse && wanted,
    notInGroup,
    invitableToEvent,
    !!browse,
  );

  // BY ID, not by handle: `username` is off the wire (O-21), and ten accounts
  // carried a numeric username equal to a different user's id (O-21a), so a
  // case-folded string compare was never an identity test.
  const excluded = new Set([...excludeIds, ...value.map((v) => v.id)]);
  const visible = results.filter(
    (u) =>
      !excluded.has(u.id) &&
      (u.id !== self?.id || value.length === 0) &&
      // Nothing typed, a "contacts" picker lists only them.
      !(blank && browse === "contacts" && !u.isContact),
  );

  // The address arm, when the caller wants one and the term looks like one.
  const typedEmail =
    emailOption && EMAIL_RE.test(term.trim()) ? term.trim().toLowerCase() : null;

  /**
   * THE LIST AS ONE SEQUENCE, because that is what a keyboard walks.
   *
   * The people and the address row were two separate pieces of JSX with the
   * precedence rule ("a person always wins") written only into the Enter
   * handler. One array puts the rule where the rows are built instead — the
   * address is last, so index 0 is the first person whenever there is one —
   * and the arrow keys, the highlight and Enter all read the same order.
   */
  const options: (
    | { kind: "user"; user: UserSearchResult }
    | { kind: "email"; email: string; label: string }
  )[] = [
    ...visible.map((user) => ({ kind: "user" as const, user })),
    ...(typedEmail && emailOption
      ? [{ kind: "email" as const, email: typedEmail, label: emailOption.label(typedEmail) }]
      : []),
  ];

  /**
   * THE HIGHLIGHT IS A PERSON, NOT A POSITION — and that is the difference
   * between Enter adding who you meant and Enter adding whoever slid into that
   * row.
   *
   * The list is replaced underneath a standing highlight every time the
   * debounced search answers, and adding a chip re-filters it too. Held as an
   * index, the highlight stayed on "row 5" while row 5 became somebody else,
   * with no keystroke in between — so a late response could hand Enter a
   * different person than the one on screen when the reader decided.
   *
   * Held as a key, the highlight FOLLOWS its row wherever the new list puts
   * it, and falls back to the top when that row is gone — which is also what
   * typing wants, and is why `onChange` simply clears it. No clamping, and
   * nothing to repair from an effect.
   */
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const keyOf = (option: (typeof options)[number]) =>
    option.kind === "user" ? `u${option.user.id}` : "email";

  const remembered = activeKey === null ? -1 : options.findIndex((o) => keyOf(o) === activeKey);
  /** The remembered row if it is still here, otherwise the first one. */
  const active = remembered >= 0 ? remembered : options.length > 0 ? 0 : -1;
  const activeOption = active >= 0 ? options[active] : undefined;
  /**
   * WHO IS ACTUALLY HIGHLIGHTED — the remembered row when it survived, and
   * whoever took the top when it did not. Distinct from `activeKey`, which is
   * the last intent expressed; this is the answer that intent resolved to
   * against the list on screen, and it is what "the row changed" means.
   */
  const shownKey = activeOption ? keyOf(activeOption) : null;

  /**
   * Whether the listbox is on screen — the input's ARIA state depends on it.
   * Drawn once something is typed, or with nothing typed for a picker that
   * browses and has somebody to offer: an empty list under an empty field
   * says nothing worth saying.
   */
  const listOpen = open && (!blank || (!!browse && options.length > 0));
  // Escape closes the suggestions, and only while they are on screen — an
  // Escape with nothing showing is the dialog's. The caret stays in the field.
  const containerRef = useDismissable<HTMLDivElement>(listOpen, () => setOpen(false));

  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-${index}`;
  const scrollerRef = useRef<HTMLDivElement>(null);

  /**
   * WHO MOVED THE HIGHLIGHT LAST. Sticky rather than per-event: a highlight
   * the keyboard owns should stay in view when the list is replaced under it,
   * and one the pointer owns is already under the pointer and needs nothing.
   */
  const byKeyboard = useRef(false);

  /**
   * ARROWING PAST THE FOLD BRINGS THE ROW WITH IT — the list is `max-h-72` and
   * scrolls.
   *
   * VERTICAL ONLY, AND BY HAND, which is not a style choice.
   * `scrollIntoView({ block: "nearest" })` does this half correctly and then
   * does one thing more: `inline` defaults to `"nearest"` as well, an
   * `overflow-y: auto` element computes `overflow-x` to `auto` too, and the
   * call is free to write `scrollLeft` — sliding an ancestor sideways with no
   * scrollbar to explain it. `MessageBubble`'s panel header documents the same
   * trap and the same workaround, measured: 19px of horizontal scroll on a
   * thread nobody had touched. There is no option to decline the inline axis,
   * so the vertical delta is computed and written to `scrollTop`, which is the
   * only axis that should ever move. A row already in view moves nothing.
   */
  useEffect(() => {
    // ONLY WHEN THE KEYBOARD IS STEERING. Scrolling to reveal the row under
    // the POINTER slides a different row beneath a pointer that is still
    // moving, which fires another `mousemove`, which moves the highlight,
    // which scrolls again — the list creeps under the cursor for as long as it
    // hovers near either fold. `MessageBubble` draws the same line: it scrolls
    // for the open it caused, and not otherwise.
    if (!byKeyboard.current) return;
    const scroller = scrollerRef.current;
    // Kept simple: `aria-selected` is already on the row and already means this.
    const row = scroller?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!scroller || !row) return;
    const r = row.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    const below = r.bottom - s.bottom;
    const above = s.top - r.top;
    if (below > 0) scroller.scrollTop += below;
    else if (above > 0) scroller.scrollTop -= above;
    // ON WHO IS HIGHLIGHTED AS WELL AS WHERE. The debounced search replaces
    // the list under a standing highlight: the same index can come to hold a
    // different person, and the remembered person can come to sit at a
    // different index. Either is a reason to look again.
  }, [active, shownKey]);

  function choose() {
    // Resolved from the key against the list as it is in THIS render, so Enter
    // takes the row the highlight is drawn on and not the one that index held
    // when the key was pressed. Not from a list that is shut: a second Enter
    // after a pick took whoever was on top of it, unseen.
    if (!listOpen || !activeOption) return;
    if (activeOption.kind === "user") add(activeOption.user);
    else pickEmail(activeOption.email);
  }

  function pickEmail(email: string) {
    setLimitHit(false);
    setTerm("");
    setOpen(false);
    emailOption?.onSelect(email);
  }

  function add(user: UserSummary) {
    if (value.length >= maxOthers) {
      setLimitHit(true);
      return;
    }
    setLimitHit(false);
    // A note to yourself is with nobody else: picking somebody next to you
    // makes it their conversation (you are seated in every one you start).
    onChange([...value.filter((v) => v.id !== self?.id), user]);
    setTerm("");
    // Shut after a pick, everywhere: what is under the field comes next (Ny besked's name,
    // the group invitation's answer). A click in the field brings the list back.
    setOpen(false);
  }

  function remove(userId: number) {
    setLimitHit(false);
    onChange(value.filter((v) => v.id !== userId));
  }

  /**
   * WITH NOTHING TYPED, YOUR CONTACTS ARE A GROUP named "Kontakter", seen and
   * read out (OSO-2340): the server ranks them first, and whoever else the
   * field offers follows outside it.
   * Inside the group a row says no "Kontakt" of its own: the group says it.
   */
  const firstOther = options.findIndex((o) => o.kind !== "user" || !o.user.isContact);
  const contactRows = blank && browse ? (firstOther < 0 ? options.length : firstOther) : 0;

  /** One row of the list: a person, or the typed address under them. */
  const optionRow = (option: (typeof options)[number], index: number) =>
    option.kind === "user" ? (
      <button
        key={`u${option.user.id}`}
        type="button"
        role="option"
        id={optionId(index)}
        aria-selected={index === active}
        /**
         * NOT A TAB STOP. `aria-activedescendant` is a promise that
         * focus STAYS in the field — it has to, or the next letter
         * lands somewhere else — and a real `<button>` in the tab
         * order breaks it from the other side: Tab out of the field
         * walked every suggestion, each announced as an option
         * belonging to a listbox nothing was focused inside.
         * `ActionMenuItem` makes the same move for the same reason.
         */
        tabIndex={-1}
        /**
         * ON A REAL MOVEMENT, never on `mouseenter`. The list opens
         * directly under the input, so a pointer left where somebody
         * clicked the field — the ordinary case — is over the list
         * the instant it appears, and `mouseenter` would hand the
         * highlight to whatever row happened to be under it. Someone
         * who typed a full name and pressed Enter would then add a
         * different person. `mousemove` only fires once the pointer
         * actually moves, which is the moment the reader is steering
         * with it.
         */
        onMouseMove={() => {
          byKeyboard.current = false;
          setActiveKey(keyOf(option));
        }}
        onClick={() => add(option.user)}
        className={cn(
          "flex items-center gap-3 w-full px-3 py-2 text-left transition-colors",
          index === active && "bg-surface-2",
        )}
      >
        {/* `alt=""`: the name is beside it, and the face would
            say it twice in the option's name. */}
        <Avatar
          url={option.user.avatar.small}
          name={personName(option.user)}
          alt=""
          size="sm"
        />
        {/* The second line is inside the option, so it is part
            of its name: "Arne Kristensen, 2 fælles grupper · Os &
            Data", as the search's people say it (OSO-1427, OSO-1310).
            On both lines only the long part truncates: what goes
            before or after it ("2 fælles grupper", "(dig)") does
            not shrink, so a narrow screen still shows it. */}
        <span className="min-w-0">
          <TruncatedWithTail
            className="text-sm text-foreground"
            {...nameAndMarker(option.user)}
            mark={<NameBadgeMark nameVerified={option.user.nameVerified} className="ml-1" />}
          />
          {option.user.sharedGroups ? (
            <TruncatedWithTail
              className="text-xs text-muted-foreground"
              lead={
                <span className="shrink-0 whitespace-pre">
                  <span className="sr-only">, </span>
                  {option.user.isContact && index >= contactRows && `${tContacts.contactMark} · `}
                  {`${tSearch.sharedGroups(option.user.sharedGroups.total)} · `}
                </span>
              }
              text={option.user.sharedGroups.groups.map((g) => g.name).join(", ")}
              tail=""
            />
          ) : (
            // One of your contacts (OSO-2340): said where the shared groups would be.
            option.user.isContact && index >= contactRows && (
              <span className="block text-xs text-muted-foreground">
                <span className="sr-only">, </span>
                {tContacts.contactMark}
              </span>
            )
          )}
        </span>
      </button>
    ) : (
      /* UNDER the people, never above them: the search is scoped to
         the groups you share, so a name match is the better answer
         whenever there is one, and the address is what you fall back
         to for somebody the platform does not know yet. */
      <button
        key="email"
        type="button"
        role="option"
        id={optionId(index)}
        aria-selected={index === active}
        /**
         * NOT A TAB STOP. `aria-activedescendant` is a promise that
         * focus STAYS in the field — it has to, or the next letter
         * lands somewhere else — and a real `<button>` in the tab
         * order breaks it from the other side: Tab out of the field
         * walked every suggestion, each announced as an option
         * belonging to a listbox nothing was focused inside.
         * `ActionMenuItem` makes the same move for the same reason.
         */
        tabIndex={-1}
        onMouseMove={() => {
          byKeyboard.current = false;
          setActiveKey(keyOf(option));
        }}
        onClick={() => pickEmail(option.email)}
        className={cn(
          "flex items-center gap-3 w-full px-3 py-2 text-left transition-colors",
          index > 0 && "border-t border-border",
          index === active && "bg-surface-2",
        )}
      >
        <span className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-subtle-foreground shrink-0">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="4" width="20" height="16" rx="2" />
            <path d="m22 7-10 6L2 7" />
          </svg>
        </span>
        <span className="min-w-0 text-sm text-foreground truncate">
          {option.label}
        </span>
      </button>
    );

  return (
    <div ref={containerRef} className="group/picker">
      {/* Open, the list CONTINUES the field (OSO-1172): its square top meets
          the field's square bottom on one line, the separator, so nothing
          under the field (Ny besked's hint, the limit line) comes between. */}
      <div className="relative">
      <div
        className={cn(
          "flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface px-2 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-violet-500",
          listOpen && "rounded-b-none",
        )}
      >
        {value.map((user) => (
          <span
            key={user.id}
            className="flex items-center gap-1.5 pl-1 pr-1.5 py-0.5 rounded-full bg-muted text-sm text-gray-800 dark:text-gray-200"
          >
            <Avatar url={user.avatar.small} name={personName(user)} size="sm" />
            <span className="max-w-[160px] truncate">{label(user)}</span>
            <NameBadgeMark nameVerified={user.nameVerified} />
            <button
              type="button"
              onClick={() => remove(user.id)}
              aria-label={t.removePerson(label(user))}
              className="w-4 h-4 rounded-full flex items-center justify-center text-subtle-foreground hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
              >
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </span>
        ))}
        {onAdd && value.length > 0 && (
          <button
            type="button"
            onClick={onAdd}
            aria-label={t.addPeople}
            title={t.addPeople}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-foreground hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        )}
        <Input
          type="text"
          id={id}
          value={term}
          autoFocus={autoFocus}
          role="combobox"
          /**
           * THE NAME, and it cannot come from the placeholder.
           *
           * `placeholder` below is blanked the moment the field holds a chip,
           * so the only name source disappeared exactly when the field started
           * doing something — and neither caller's visible "Til" heading is
           * tied to the input (no `htmlFor`, no wrapping label), so nothing
           * replaced it. A screen reader met an unnamed `combobox`, which is
           * worse than the unnamed textbox it used to be: this one promises a
           * popup. ARIA requires the role to have a name, and the placeholder
           * text is the one the caller already chose for this field.
           */
          aria-label={id ? undefined : placeholder}
          aria-autocomplete="list"
          aria-expanded={listOpen}
          aria-controls={listOpen ? listboxId : undefined}
          /**
           * WHAT ENTER WILL TAKE, said out loud. The rows keep roving focus
           * out of the way — the caret has to stay in the field so the next
           * letter still lands there — so the highlight is the only thing a
           * sighted reader has, and this is its half for everybody else.
           */
          aria-activedescendant={listOpen && active >= 0 ? optionId(active) : undefined}
          onChange={(e) => {
            setTerm(e.target.value);
            setOpen(true);
            byKeyboard.current = true;
            // A new term is a new list; the highlight goes back to the top of
            // it rather than following a person out of the old one.
            setActiveKey(null);
          }}
          onFocus={() => {
            // The page's own focus on arrival does not open the contacts over it
            // (Ny besked's "Giv samtalen et navn" is under the field); a typed
            // letter, a click or ↓ does.
            if (arrivalFocus.current) {
              arrivalFocus.current = false;
              if (blank) return;
            }
            setWanted(true);
            setOpen(true);
          }}
          // A click in the field it already has the caret in brings a dismissed or picked-from list back.
          onClick={() => {
            setWanted(true);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && term === "" && value.length > 0) {
              remove(value[value.length - 1].id);
              return;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              /**
               * THE FIELD CLAIMS THE KEY ONLY WHEN IT HAS SOMETHING TO DO
               * WITH IT — a list to bring back, or rows to move between.
               *
               * Both ways of getting this wrong swallow the key and leave the
               * reader with an arrow that does nothing at all: no highlight
               * moved, no caret moved, no page scrolled. An empty term has no
               * list and cannot grow one, which is the state the field is in
               * when it is autofocused and again after every chip; and an OPEN
               * list can still be empty, either saying "Ingen personer fundet"
               * or waiting on the debounced search.
               *
               * A list dismissed by an outside click is worth reopening even
               * with no rows in it yet, because the term survived the
               * dismissal — so that case reads the term, not the rows.
               */
              // Never asked yet, ↓ is the asking.
              const canReopen = !listOpen && (!blank || (!!browse && (options.length > 0 || !wanted)));
              const canMove = listOpen && options.length > 0;
              if (!canReopen && !canMove) return;

              // Past that point the field owns the key: otherwise the caret
              // jumps to the end of the term and the page scrolls underneath.
              e.preventDefault();
              if (canReopen) {
                // Bringing the list back IS the whole keystroke. Moving the
                // highlight at the same time would spend the press on a list
                // nobody could see, so the first row would be skipped before
                // it was ever shown.
                setWanted(true);
                setOpen(true);
                return;
              }
              const delta = e.key === "ArrowDown" ? 1 : -1;
              byKeyboard.current = true;
              setActiveKey(keyOf(options[(active + delta + options.length) % options.length]));
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              // A person always wins: `options` puts the address row last, so
              // the untouched highlight is the first person whenever the
              // search found one.
              choose();
            }
          }}
          placeholder={value.length === 0 ? placeholder : ""}
          className="flex-1 min-w-[140px] bg-transparent px-1 py-1 text-sm text-foreground placeholder:text-subtle-foreground border-0 rounded-none focus:outline-none focus-visible:ring-0"
        />
      </div>

      {listOpen && (
        // The site's own scrollbar, as in every dropdown; `scrollerRef` is
        // the element that scrolls, for the keyboard highlight above.
        // `-mt-px`: its top border lies on the field's bottom one, a single
        // separator. The focus ring goes on round the list too, clipped at
        // the top so it does not draw across the separator.
        <div className="absolute left-0 right-0 top-full -mt-px bg-surface rounded-b-xl border border-border shadow-lg z-50 max-h-72 flex flex-col overflow-hidden group-has-[:focus-visible]/picker:ring-2 group-has-[:focus-visible]/picker:ring-violet-500 [clip-path:inset(0_-4px_-24px_-4px)]">
          <OverlayScrollArea
            className="min-h-0 flex-1"
            inset={PANEL_INSET}
            thumbClassName="right-0.5"
            viewportRef={(el) => {
              scrollerRef.current = el;
            }}
          >
          <div>
          {/* The listbox holds the rows and NOTHING else. "Ingen personer
              fundet" and the "keep typing" line below are prose about the
              list, not entries in it, so they sit outside it — a `listbox`
              whose children are not all `option`s is one a screen reader
              reads wrong. */}
          <div role="listbox" id={listboxId} aria-label={t.suggestions}>
            {contactRows > 0 && (
              <div role="group" aria-labelledby={`${listboxId}-contacts`}>
                <div id={`${listboxId}-contacts`} role="presentation" className="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground">
                  {tContacts.title}
                </div>
                {options.slice(0, contactRows).map(optionRow)}
              </div>
            )}
            {options.slice(contactRows).map((option, i) => optionRow(option, i + contactRows))}
          </div>

          {/* "Nobody" only once the server has answered what is in the field
              (OSO-1172): it was said the moment the first letter was typed.
              Until then the line keeps its room, its words hidden, so it does
              not flash in and out; a status, so the answer is read out. */}
          {/* Under your contacts too (OSO-2363): a list that shows some
              while the search failed must still say the rest is missing. */}
          {options.length > 0 && failed && (
            <p role="status" className="px-4 py-2 text-xs text-subtle-foreground text-center border-t border-border">
              {typeof failed === "object" ? failed.said : t.searchFailed(failed)}
            </p>
          )}
          {options.length === 0 && (
            <p role="status" className="px-4 py-3 text-sm text-subtle-foreground text-center">
              {failed ? (
                typeof failed === "object" ? failed.said : t.searchFailed(failed)
              ) : answered ? (
                t.noneFound
              ) : (
                <span className="invisible" aria-hidden>
                  {t.noneFound}
                </span>
              )}
            </p>
          )}

          {/* The route answered `hasMore` at its own maximum: there are more
              matches than this list can be, and `excluded` has narrowed it
              further. Saying so is the difference between "they are not in
              here" and "keep typing" — without it the person simply is not on
              the list and there is no way to reach them. */}
          {truncated && !(blank && browse === "contacts") && (
            <p className="px-4 py-2 text-xs text-subtle-foreground text-center border-t border-border">
              {t.typeMore}
            </p>
          )}
          </div>
          </OverlayScrollArea>
        </div>
      )}
      </div>

      {limitHit && (
        <p role="alert" className="text-xs text-destructive mt-1">
          {tooMany ?? t.tooMany}
        </p>
      )}
    </div>
  );
}

/**
 * One line of a suggestion: `text` truncates, `tail` stays whole after it. A
 * long name keeps its "(dig)" and a long list of groups its "+2" (OSO-1232).
 * The tail carries its own leading space; `whitespace-pre` keeps it.
 */
function TruncatedWithTail({
  className,
  lead,
  text,
  tail,
  mark,
}: {
  className: string;
  lead?: ReactNode;
  text: string;
  tail: string;
  /** After the name, before the tail: "Navn bekræftet". */
  mark?: ReactNode;
}) {
  return (
    <span className={cn("flex min-w-0 items-center", className)}>
      {lead}
      <span className="truncate">{text}</span>
      {mark}
      {tail && <span className="shrink-0 whitespace-pre">{tail}</span>}
    </span>
  );
}
