"use client";

import { useId, useState } from "react";
import { memberCountLabel } from "@/lib/counts";
import Link from "next/link";
import { isThetaError, type Group } from "@theta/api-client";
import { useCreateGroup, useV1Groups, flatGroups } from "@/lib/hooks/useGroups";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { Input } from "./ui/Input";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cSubGroups";
import common from "@/lib/i18n/messages/common";
import groupCreate from "@/lib/i18n/messages/groupCreate";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { LoadGate } from "@/components/ui/Loading";
import { WhoChoice } from "@/components/WhoChoice";
import { WHO_CHOICES, WHO_PAIRS, type Who } from "@/lib/subGroupWho";
import { CREATE_DEFAULTS, createGroupBody } from "@/lib/groupKinds";
import tree from "@/lib/i18n/messages/cSubGroupTree";

const PRIVACY_OPTIONS = [
  { value: "public_group" as const, label: "public" as const },
  { value: "private_group" as const, label: "private" as const },
  { value: "secret_group" as const, label: "secret" as const },
];

/**
 * The server's own words for a refusal it means the member to read (a 4xx:
 * the daily cap on new groups, a name that is taken), else null and the
 * generic text. The app's `serverMessage` does the same.
 */
function refusal(error: unknown): string | null {
  if (!isThetaError(error) || error.status >= 500) return null;
  const fields = [...new Set(error.fields.map((f) => f.message.trim()).filter(Boolean))];
  if (fields.length) return fields.join(" ");
  // `HTTP 4xx` is the client's stand-in when the body had no message.
  return error.message.trim() && !/^HTTP \d+/.test(error.message) ? error.message.trim() : null;
}

function SubGroupCard({ group, parentName }: { group: Group; parentName: string }) {
  const locale = useLocale();
  const tt = useT(tree);
  return (
    <Link
      href={`/grupper/${group.slug}`}
      // A plain row in the page's one card, not a box of its own.
      className="-mx-2 flex items-center gap-3 rounded-lg p-2 hover:bg-surface-2 transition-colors"
    >
      {group.coverImageUrl ? (
        <img
          src={group.coverSquareUrl2x ?? group.coverImageUrl}
          alt=""
          className="w-12 h-12 rounded-lg object-cover shrink-0"
        />
      ) : (
        <div className="w-12 h-12 rounded-lg bg-violet-400 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        {/* The link's name, not a heading: under the page's h1 there is no h2 for it to sit in. */}
        <span className="block font-medium text-foreground text-sm truncate">
          {group.name}
        </span>
        <p className="text-xs text-muted-foreground">
          {memberCountLabel(group.memberCount, locale)}
        </p>
        {group.audience === "members_only" && (
          <p className="text-xs text-muted-foreground">{tt.membersOnlyMarker(parentName)}</p>
        )}
      </div>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-subtle-foreground shrink-0"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </Link>
  );
}

export function CreateSubGroupForm({
  parentId,
  parentName,
  onClose,
  onCreated,
  framed = true,
}: {
  /** Absent for a new TOP-LEVEL group — channel mode's "Opret gruppe" (OSO-855). */
  parentId?: Group["id"];
  /** The parent's name, for "Medlemmer af …" (D17). */
  parentName?: string;
  onClose: () => void;
  /** Handed the new group instead of closing — channel mode's two-step flow (OSO-855). */
  onCreated?: (group: Group) => void;
  /** `false` inside a dialog, which already has the title. */
  framed?: boolean;
}) {
  const t = useT(m);
  const tc = useT(common);
  const tg = useT(groupCreate);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const fieldId = useId();

  // A new top-level group (channel mode, the event form's "Ny gruppe") keeps
  // Offentlig / Privat / Skjult, and is otherwise Opret gruppe's: Privat first,
  // the same defaults (CREATE_DEFAULTS), so web and app make the same group (OSO-1385).
  const [privacy, setPrivacy] = useState<Group["privacyLevel"]>(CREATE_DEFAULTS.privacyLevel);
  // A sub-group asks one question instead (D17): the parent's members, open
  // to them, unless chosen otherwise (D5). The answer is the pair it sends.
  const [who, setWho] = useState<Who>(WHO_CHOICES[0]);
  const isSubGroup = parentId != null;

  // `useCreateGroup` owns the invalidation, so the two hand-written keys that
  // stood here — one of which (`group-by-slug`) no longer exists — are gone.
  const mutation = useCreateGroup();
  // A double click on Opret made two groups: the lock holds from the first click.
  const lock = useSubmitLock();

  return (
    // No box of its own (Niels 2026-11-09): in the list's card it opens under a thin line.
    <div className={framed ? "border-t border-border pt-4 space-y-3" : "space-y-3"}>
      {framed && (
        // The page's h1 is above it, with no other heading between.
        <h2 className="font-medium text-sm text-foreground">
          {t.createSubGroup}
        </h2>
      )}
      <div>
        <label htmlFor={`${fieldId}-name`} className="block text-xs font-medium text-muted-foreground mb-1">
          {t.name}
        </label>
        <Input
          id={`${fieldId}-name`}
          type="text"
          // The form opens on a click: the caret goes where the typing starts.
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={isSubGroup ? t.namePlaceholder : tg.groupNamePlaceholder}
          className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        />
      </div>
      <div>
        <label htmlFor={`${fieldId}-description`} className="block text-xs font-medium text-muted-foreground mb-1">
          {t.descriptionOptional}
        </label>
        <Input
          id={`${fieldId}-description`}
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        />
      </div>
      {isSubGroup ? (
        <WhoChoice value={who} onChange={setWho} parentName={parentName ?? null} />
      ) : (
      <div>
        <label htmlFor={`${fieldId}-privacy`} className="block text-xs font-medium text-muted-foreground mb-1">
          {t.visibility}
        </label>
        <select
          id={`${fieldId}-privacy`}
          value={privacy}
          onChange={(e) => setPrivacy(e.target.value as Group["privacyLevel"])}
          className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        >
          {PRIVACY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {t[opt.label]}
            </option>
          ))}
        </select>
      </div>
      )}
      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 px-3 py-1.5 text-sm font-medium text-foreground bg-surface rounded-lg border border-border hover:bg-surface-2 transition-colors"
        >
          {tc.cancel}
        </button>
        <button
          type="button"
          onClick={() =>
            lock(() =>
              mutation.mutateAsync(
                isSubGroup
                  ? { name, description: description || null, parentGroupId: parentId, ...WHO_PAIRS[who] }
                  : createGroupBody(
                      { ...CREATE_DEFAULTS, privacyLevel: privacy },
                      { name, description, coverImageUploadId: null, baseLocation: null, rules: [], questions: [], parentGroupId: null },
                    ),
                { onSuccess: (group) => (onCreated ? onCreated(group) : onClose()) },
              ),
            )
          }
          disabled={!name.trim() || mutation.isPending}
          className={`min-h-11 px-3 py-1.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
        >
          {mutation.isPending ? t.creating : tc.create}
        </button>
      </div>
      {mutation.isError && (
        <p className="text-xs text-destructive">
          {refusal(mutation.error) ?? (isSubGroup ? t.createFailed : tg.createGroupFailed)}
        </p>
      )}
    </div>
  );
}

/**
 * A group's sub-groups, newest first — `?parent=` on the groups collection;
 * `/theta/groups/:id/sub-groups` was the same query behind a route of its own
 * (§2.14). The admin page asks for the same (`SubGroupsBody`).
 */
export function useSubGroupsOf(slug: string, options: { enabled?: boolean } = {}) {
  return useV1Groups({ parent: slug, sort: "newest" }, options);
}

/**
 * The Undergrupper admin page's card body (`SubGroupsBody` is the card and
 * the page's title): the list, then "+ Opret undergruppe", which opens the
 * form in the same card. No card or heading of its own (Niels 2026-11-09:
 * "so many boxes inside boxes").
 */
export function SubGroups({ group }: { group: Group }) {
  const t = useT(m);
  const tc = useT(common);
  const [showCreate, setShowCreate] = useState(false);
  // Closed (Annullér, or made): the caret goes back to "Opret", which had it.
  const [returnFocus, setReturnFocus] = useState(false);

  const query = useSubGroupsOf(group.slug);
  const isLoading = query.isLoading;

  // Only a parent's ADMIN may hang a sub-group off it, and only above the
  // bottom level (D2): `can.createSubGroup` is the server's verdict, the
  // predicate `POST /groups` checks, not the role the viewer holds here.
  const canCreate = group.can.createSubGroup;

  const subGroups = flatGroups(query.data);
  const hasSubGroups = subGroups.length > 0;

  // Don't render anything if no sub-groups and user can't create them
  if (!hasSubGroups && !canCreate && !isLoading) {
    return null;
  }

  return (
    <div>
      {/* In the card's own room, not stretched to the window's bottom. */}
      <LoadGate ready={!isLoading} once fill={false}>
        {hasSubGroups && (
          <div className="space-y-1">
            {subGroups.map((sg) => (
              <SubGroupCard key={sg.id} group={sg} parentName={group.name} />
            ))}
            {query.hasNextPage && (
              <button
                type="button"
                onClick={() => query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
                className="w-full py-2 text-xs text-primary hover:underline disabled:opacity-50"
              >
                {query.isFetchingNextPage ? t.loadingDots : tc.showMore}
              </button>
            )}
          </div>
        )}

        {!hasSubGroups && canCreate && !showCreate && (
          <p className="text-sm text-muted-foreground">
            {t.noneYet}
          </p>
        )}
      </LoadGate>

      {canCreate && !showCreate && (
        <button
          type="button"
          autoFocus={returnFocus}
          onClick={() => setShowCreate(true)}
          // 44pt to tap; the negative margin lines its words up with the list's.
          className="mt-2 -ml-2 inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline transition-colors"
        >
          {t.addSubGroup}
        </button>
      )}

      {showCreate && (
        <div className={hasSubGroups ? "mt-4" : "mt-3"}>
          <CreateSubGroupForm
            parentId={group.id}
            parentName={group.name}
            onClose={() => {
              setReturnFocus(true);
              setShowCreate(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
