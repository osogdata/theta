"use client";

import { useId, useRef, useState } from "react";
import type { Group } from "@theta/api-client";
import { GroupPicture } from "@/components/GroupInitial";
import { ParentGroupChip, ParentGroupSpoken } from "@/components/GroupCard";
import { Input } from "@/components/ui/Input";
import { cn } from "@/components/ui/cn";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useFitBelow } from "@/lib/hooks/useFitBelow";
import { memberCountLabel } from "@/lib/counts";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroupPicker";

/** What the picker needs of a group: a `Group` from `useMyGroups`, or an event's `GroupSummary`. */
export type PickerGroup = Pick<Group, "id" | "name"> &
  Partial<Pick<Group, "memberCount" | "coverSquareUrl2x" | "coverImageUrl" | "ancestors">>;

/**
 * CHOOSE GROUPS FROM A LIST (OSO-1488): a search field over `options`, the
 * chosen ones as chips with a ✕ above it. A combobox in the shape
 * `ParticipantPicker` and `PlaceField` already use: the caret stays in the
 * field, the arrows move a highlight (`aria-activedescendant`), Enter takes
 * it, Escape closes the list and leaves the caret where it was. The list is
 * in the flow, not floating, so a dialog's scroll area cannot clip it.
 *
 * `value` is ids, and an id with no group in `options` or `named` is kept
 * without a chip: a change never drops what the caller could not name.
 */
export function GroupPicker({
  label,
  labelledBy,
  options,
  value,
  onChange,
  named = [],
  fixed,
  disabledReason,
  max,
  describedBy,
  onQuery,
  showPath = false,
  autoFocus,
  id,
  invalid,
}: {
  /** The search field's accessible name. */
  label: string;
  /** A visible label's id to name the field by instead; `label` is then only its placeholder. */
  labelledBy?: string;
  /** The groups that can be picked. */
  options: PickerGroup[];
  value: Group["id"][];
  onChange: (ids: Group["id"][]) => void;
  /** Groups that may be chosen but are not `options` (an event's groups the viewer cannot pick), for their chips. */
  named?: PickerGroup[];
  /** A chosen group the reader may not remove: its chip has no ✕. */
  fixed?: (id: Group["id"]) => boolean;
  /** Why an option cannot be picked, shown under its name; nothing when it can. */
  disabledReason?: (group: PickerGroup) => string | null | undefined;
  max?: number;
  /** The help under the field, read out as its description. */
  describedBy?: string;
  /** Told what is typed, for a caller that searches the server for `options` (OSO-1510). */
  onQuery?: (query: string) => void;
  /** Each option's path over its name, as `GroupCard`'s chip: which "Udvalg" this is (OSO-1572). */
  showPath?: boolean;
  /** The caret in the field, and so the list open, as it appears: a dialog that is only this picker. */
  autoFocus?: boolean;
  /** The field's id, for a `<label htmlFor>` and for focusing it on a refused save. */
  id?: string;
  /** Refused on save: the reason is in `describedBy`. */
  invalid?: boolean;
}) {
  const t = useT(m);
  const locale = useLocale();
  const ids = useId();
  const listId = `${ids}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  /** The highlighted group by id, so a list that changes under it does not hand Enter another one. */
  const [activeId, setActiveId] = useState<Group["id"] | null>(null);

  const byId = (id: Group["id"]) => options.find((g) => g.id === id) ?? named.find((g) => g.id === id);
  const atMax = max !== undefined && value.length >= max;
  const term = query.trim().toLocaleLowerCase(locale);
  const shown = options.filter((g) => !value.includes(g.id) && g.name.toLocaleLowerCase(locale).includes(term));
  const reasonOf = (g: PickerGroup) => (atMax ? t.maxReached(max!) : disabledReason?.(g) || null);
  const remembered = shown.findIndex((g) => g.id === activeId);
  const active = remembered >= 0 ? remembered : shown.length > 0 ? 0 : -1;
  const listOpen = open && (shown.length > 0 || term !== "");
  const optionId = (i: number) => `${listId}-${i}`;

  const containerRef = useDismissable<HTMLDivElement>(listOpen, () => setOpen(false), { returnFocus: inputRef });
  // No further down than the dialog's footer or the screen allows (16rem at most).
  const listRef = useFitBelow<HTMLDivElement>(listOpen, 256);

  function pick(g: PickerGroup) {
    if (reasonOf(g)) return;
    onChange([...value, g.id]);
    setQuery("");
    onQuery?.("");
    setActiveId(null);
  }

  function remove(id: Group["id"]) {
    onChange(value.filter((v) => v !== id));
    inputRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!listOpen) {
        setOpen(true);
        return;
      }
      if (shown.length === 0) return;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setActiveId(shown[(active + delta + shown.length) % shown.length]!.id);
    } else if (e.key === "Enter" && listOpen && active >= 0) {
      e.preventDefault();
      pick(shown[active]!);
    }
  }

  const chips = value.flatMap((id) => {
    const g = byId(id);
    return g ? [g] : [];
  });

  return (
    <div ref={containerRef} className="space-y-2">
      {chips.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {chips.map((g) => (
            <li
              key={g.id}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-muted py-0.5 pl-1 pr-1.5 text-sm text-foreground"
            >
              <Picture group={g} className="size-6 rounded-full" />
              <span className="truncate">{g.name}</span>
              {!fixed?.(g.id) && (
                <button
                  type="button"
                  onClick={() => remove(g.id)}
                  aria-label={t.remove(g.name)}
                  // 24px to see, 44px to tap.
                  className="relative flex size-6 shrink-0 items-center justify-center rounded-full text-subtle-foreground after:absolute after:-inset-2.5 hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <svg aria-hidden="true" viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                    <path d="M1 1l10 10M11 1L1 11" />
                  </svg>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        value={query}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        aria-autocomplete="list"
        aria-expanded={listOpen}
        aria-controls={listOpen ? listId : undefined}
        aria-activedescendant={listOpen && active >= 0 ? optionId(active) : undefined}
        placeholder={label}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQuery(e.target.value);
          onQuery?.(e.target.value);
          setActiveId(null);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        // Tabbing on closes it; a pick keeps the focus here (the rows take none).
        onBlur={(e) => {
          if (!containerRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />
      {listOpen && (
        <div ref={listRef} className="max-h-64 overflow-auto rounded-xl border border-border bg-surface">
          <ul id={listId} role="listbox" aria-label={t.suggestions}>
            {shown.map((g, i) => {
              const reason = reasonOf(g);
              return (
                <li key={g.id} role="presentation">
                  <button
                    type="button"
                    role="option"
                    id={optionId(i)}
                    aria-selected={i === active}
                    aria-disabled={reason ? true : undefined}
                    // Not a tab stop: focus stays in the field (`aria-activedescendant`).
                    tabIndex={-1}
                    onMouseMove={() => setActiveId(g.id)}
                    // The caret stays in the field for the next pick; the row is gone after this one.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(g)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left",
                      i === active && "bg-surface-2",
                      reason && "cursor-default opacity-60",
                    )}
                  >
                    <Picture group={g} />
                    <span className="min-w-0">
                      {showPath && g.ancestors && <ParentGroupChip ancestors={g.ancestors} className="mb-0.5" />}
                      <span className="block truncate text-sm font-medium text-foreground">{g.name}</span>
                      {showPath && g.ancestors && <ParentGroupSpoken ancestors={g.ancestors} />}
                      {(reason || g.memberCount !== undefined) && (
                        // A reason wraps under the name: it is a sentence, and cut it says nothing.
                        <span className={cn("block text-xs text-muted-foreground", reason ? "break-words" : "truncate")}>
                          {reason ?? memberCountLabel(g.memberCount!, locale)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && (
            <p role="status" className="px-3 py-2 text-sm text-subtle-foreground">
              {t.noneFound}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The group's picture beside its name: decoration, so its initials are not read out as part of it. */
function Picture({ group, className }: { group: PickerGroup; className?: string }) {
  return (
    <span aria-hidden="true" className="shrink-0">
      <GroupPicture id={group.id} name={group.name} src={group.coverSquareUrl2x ?? group.coverImageUrl} className={className} />
    </span>
  );
}
