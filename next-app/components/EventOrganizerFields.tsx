"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Group } from "@theta/api-client";
import { MY_GROUPS_KEY } from "@/lib/hooks/myGroupsKey";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import { useSetEventEditor } from "@/lib/hooks/useEventOrganizers";
import { useUserSearch } from "@/lib/hooks/useUserSearch";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/eventOrganizers";
import eventMessages from "@/lib/i18n/messages/cEvents";
import grouplessMessages from "@/lib/i18n/messages/grouplessEvents";
import { Avatar } from "./ui/Avatar";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "./ui/Dialog";
import { CreateSubGroupForm } from "./SubGroups";
import { GroupPicker } from "./GroupPicker";

const SELECT =
  "w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent disabled:opacity-60";

/** An ACTIVE admin of the group: who may stand a group as an event's organizer (the server's `settleHost`). */
export function administers(myGroups: Group[], groupId: Group["id"] | null | undefined): boolean {
  return myGroups.some(
    (g) => g.id === groupId && g.viewerMembership?.status === "active" && g.viewerMembership.role === "admin",
  );
}

/**
 * "ARRANGØR *" (OSO-1488, which merged the form's Afsender into OSO-1228's
 * Arrangør): the group the event belongs to, `groupIds[0]`, picked from the
 * reader's groups. Under it, for an ACTIVE ADMIN of that group, "Vises som":
 * the group or the creator, saved as `hostGroupId` (`null` is the creator:
 * "Mig" to the creator and on a new event, their name to anybody else).
 *
 * Locked where moving it would be refused: an organizing group the reader
 * does not administer (only its admins may change it, 403), or on an edit a
 * group the reader is not in.
 *
 * `canCreateGroup` adds "+ Ny gruppe" (OSO-1385): groups stay required, so the
 * field makes one in place, in a dialog over the form, and chooses it.
 *
 * A new event searches for it (OSO-1714): a pick takes the old one's place,
 * and ✕ empties it. An edit (`editEvent`, "Redigér begivenhed") has ONE search
 * for all its groups, `groupIds`, the first the Arrangør: past the first only
 * groups the reader administers, as the new event's "Medarrangør-grupper".
 * A group the reader is not in, or the Arrangør when locked, has no ✕.
 */
export function OrganizerField({
  groupId,
  onGroupChange,
  groupIds = [],
  onGroupsChange,
  hostGroupId,
  onHostChange,
  myGroups,
  editEvent,
  viewerId,
  emptyText,
  missingText,
  canCreateGroup = false,
  onClear,
}: {
  groupId: Group["id"] | undefined;
  onGroupChange: (id: Group["id"]) => void;
  /** An edit's groups, `groupId` first, and their change. */
  groupIds?: Group["id"][];
  onGroupsChange?: (ids: Group["id"][]) => void;
  hostGroupId: Group["id"] | null;
  onHostChange: (value: Group["id"] | null) => void;
  myGroups: Group[];
  editEvent?: ThetaEvent;
  viewerId: number | undefined;
  /** In place of the select while there are no groups to choose from: loading, unreadable or none. */
  emptyText: string;
  /** "Vælg en gruppe som arrangør." once a save stopped on it. */
  missingText?: string;
  /** Offer "+ Ny gruppe": only once the reader's groups are read. */
  canCreateGroup?: boolean;
  /** A new event's ✕ on the chosen group; none, no ✕. */
  onClear?: () => void;
}) {
  const t = useT(m);
  const tGroupless = useT(grouplessMessages);
  const te = useT(eventMessages);
  const id = useId();
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  /**
   * The group "+ Ny gruppe" made, until it is chosen. Chosen once `myGroups`
   * has it, through the handler of THAT render: the one from the click knew
   * the form and the groups as they were then (OSO-1385 review). `unlisted`:
   * the list was read again without it, said under the field; it is still
   * chosen when the list comes. A pick in the select forgets it.
   */
  const [pending, setPending] = useState<{ id: Group["id"]; unlisted: boolean } | null>(null);
  const pendingListed = pending !== null && pending.id !== groupId && myGroups.some((g) => g.id === pending.id);
  // Once per new group: a later change of the Arrangør by any other way stands.
  const applied = useRef<Group["id"] | null>(null);
  useEffect(() => {
    if (!pending || !pendingListed || applied.current === pending.id) return;
    applied.current = pending.id;
    onGroupChange(pending.id);
  }, [pending, pendingListed, onGroupChange]);
  const locked = hostGroupId != null && !administers(myGroups, hostGroupId);
  const mine = myGroups.find((g) => g.id === groupId);
  // An edit's group the reader is not in: named from the event, and not theirs to move.
  const foreign = groupId !== undefined && !mine ? editEvent?.groups.find((g) => g.id === groupId) : undefined;
  const groupName = mine?.name ?? foreign?.name;

  // Not "Mig" while the viewer is still loading (`undefined`), nor for a
  // creator who is gone (`null`): both used to compare equal or blank.
  const creatorIsViewer = !editEvent || (viewerId !== undefined && editEvent.createdBy?.id === viewerId);
  const creatorName = creatorIsViewer ? t.me : (editEvent?.createdBy?.name ?? t.noGroup);
  const lockedName = editEvent?.hostGroup?.id === hostGroupId ? editEvent?.hostGroup?.name : undefined;
  const missingId = `${id}-missing`;
  const labelId = `${id}-label`;
  const helpId = `${id}-groups-help`;
  const moveId = `${id}-move`;
  /** A personal event with a group picked: it moves into it on save. */
  const moving = !!editEvent?.groupless && groupIds.length > 0;

  return (
    <div className="space-y-2">
      <div>
        <label id={labelId} htmlFor="event-host-group" className="block text-xs font-medium text-muted-foreground mb-1">
          {/* A group event's groups are required; a personal event's are its move. */}
          {editEvent?.groupless ? t.organizedBy : t.organizerRequired}
        </label>
        {myGroups.length === 0 && !foreign ? (
          <p className="text-sm text-subtle-foreground">{emptyText}</p>
        ) : !editEvent ? (
          <GroupPicker
            id="event-host-group"
            label={tGroupless.groupSearch}
            // Named by "Arrangør *" as shown (WCAG 2.5.3); the search is its placeholder.
            labelledBy={labelId}
            options={myGroups}
            value={groupId === undefined ? [] : [groupId]}
            onChange={(ids) => {
              setPending(null);
              const next = ids.find((g) => g !== groupId);
              if (next !== undefined) onGroupChange(next);
              else onClear?.();
            }}
            fixed={() => locked || !onClear}
            disabledReason={locked ? () => t.organizerLocked : undefined}
            invalid={!!missingText}
            describedBy={missingText ? missingId : undefined}
          />
        ) : (
          <GroupPicker
            id="event-host-group"
            label={tGroupless.groupSearch}
            labelledBy={labelId}
            options={myGroups}
            value={groupIds}
            onChange={(ids) => onGroupsChange?.(ids)}
            named={editEvent.groups}
            fixed={(g) => !myGroups.some((mine) => mine.id === g) || (locked && g === groupId)}
            // The first is the Arrangør, any of the reader's groups; the rest are groups they administer.
            disabledReason={(g) => (groupIds.length > 0 && !administers(myGroups, g.id) ? te.coGroupsOnlyAdmin : null)}
            invalid={!!missingText}
            describedBy={[helpId, moving && moveId, missingText && missingId].filter(Boolean).join(" ")}
          />
        )}
        {editEvent && (
          <p id={helpId} className="mt-1 text-xs text-subtle-foreground">
            {t.groupsHelp}
          </p>
        )}
        {/* A personal event with a group picked moves into it on save, for good (OSO-1643). */}
        {moving && (
          <p id={moveId} role="status" className="mt-1 text-sm text-muted-foreground">
            {tGroupless.moveNote}
          </p>
        )}
        {/* A button, not an option in the select: arrowing through a select picks as it goes (Chrome, Firefox on Windows and Linux). */}
        {canCreateGroup && !locked && !foreign && (
          <Button
            id="event-new-group"
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            // Focused by a refused save when there is no field: the reason is read with it.
            aria-describedby={missingText ? missingId : undefined}
            onClick={() => setNewGroupOpen(true)}
          >
            {t.newGroup}
          </Button>
        )}
        {pending?.unlisted && !pendingListed && pending.id !== groupId && (
          <p role="status" className="mt-1 text-xs text-destructive">
            {t.newGroupUnlisted}
          </p>
        )}
        {newGroupOpen && (
          <NewGroupDialog
            onClose={() => setNewGroupOpen(false)}
            onCreated={(id) => setPending({ id, unlisted: false })}
            onUnlisted={(id) => setPending((p) => (p?.id === id ? { id, unlisted: true } : p))}
          />
        )}
        {missingText && (
          <p id={missingId} className="mt-1 text-xs text-destructive">
            {missingText}
          </p>
        )}
      </div>
      {locked ? (
        <div>
          <p className="text-sm text-foreground">
            <span className="text-muted-foreground">{t.shownAs}:</span> {lockedName}
          </p>
          <p className="text-xs text-subtle-foreground">{t.organizerLocked}</p>
        </div>
      ) : groupName && administers(myGroups, groupId) ? (
        <fieldset aria-describedby={`${id}-help`}>
          <legend className="text-xs font-medium text-muted-foreground">{t.shownAs}</legend>
          <div className="flex flex-wrap gap-x-4">
            {[
              { value: groupId!, label: groupName },
              { value: null, label: creatorName },
            ].map((o) => (
              // The whole row picks it, and is 44px to tap.
              <label key={o.value ?? "me"} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="radio"
                  name={`${id}-shown-as`}
                  checked={(hostGroupId === groupId ? groupId : null) === o.value}
                  onChange={() => onHostChange(o.value)}
                  className="h-4 w-4 shrink-0 accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:forced-color-adjust-auto"
                />
                {o.label}
              </label>
            ))}
          </div>
          <p id={`${id}-help`} className="text-xs text-subtle-foreground">
            {t.shownAsHelp}
          </p>
        </fieldset>
      ) : (
        // Why there is no choice: the reader is no admin of the group.
        groupName && <p className="text-xs text-subtle-foreground">{t.shownAsHelp}</p>
      )}
    </div>
  );
}

/**
 * "NY GRUPPE" (OSO-1385): the short create form (name, description,
 * visibility) the channel experiment's "Opret gruppe" uses, over the event
 * form, so nothing typed there is lost. The field chooses the new group once
 * the reader's groups have it; `onUnlisted` when they were read again without.
 */
function NewGroupDialog({
  onClose,
  onCreated,
  onUnlisted,
}: {
  onClose: () => void;
  onCreated: (id: Group["id"]) => void;
  onUnlisted: (id: Group["id"]) => void;
}) {
  const t = useT(m);
  const queryClient = useQueryClient();
  return (
    <Dialog open onClose={onClose} className="max-w-lg">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.newGroupTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <CreateSubGroupForm
          framed={false}
          onClose={onClose}
          onCreated={(group) => {
            onCreated(group.id);
            onClose();
            void queryClient.refetchQueries({ queryKey: MY_GROUPS_KEY }, { cancelRefetch: false }).then(() => {
              if (!queryClient.getQueryData<Group[]>(MY_GROUPS_KEY)?.some((g) => g.id === group.id)) onUnlisted(group.id);
            });
          }}
        />
      </DialogBody>
    </Dialog>
  );
}

/**
 * "REDAKTØRER" (OSO-1228) — the event's co-editors, added and removed at once
 * rather than with the form's save: each is its own `PUT`/`DELETE`, and the
 * event re-read shows the list. Only for `can.manageEditors`. The picker is
 * the @-mention search (`useUserSearch`), in one of the event's groups at a
 * time — the server takes an active member of any of them.
 */
export function EventEditorsField({ event, myGroups }: { event: ThetaEvent; myGroups: Group[] }) {
  const t = useT(m);
  const tGroupless = useT(grouplessMessages);
  const id = useId();
  const setEditor = useSetEventEditor(event.id);
  const [term, setTerm] = useState("");
  // Until one is picked, it searches a group the manager is an active member
  // of: the search answers only for a group whose members they may read, and
  // an admin of one group can manage an event that also sits in a secret one.
  // Derived rather than set once, because `myGroups` may still be loading.
  const [picked, setGroupId] = useState<Group["id"]>();
  const groupId =
    picked ??
    event.groups.find((g) => myGroups.some((mine) => mine.id === g.id && mine.viewerMembership?.status === "active"))
      ?.id ??
    event.discussionGroupId ??
    event.groups[0]?.id;
  const taken = new Set([event.createdBy?.id, ...event.editors.map((u) => u.id)]);
  // An event with no group (OSO-1643) finds them among its own people: who is
  // going or interested. Anybody else is a 422, whose sentence shows below.
  const found = useUserSearch(term, groupId, true, event.groupless ? event.id : null).filter((u) => !taken.has(u.id));
  const searchLabel = event.groupless ? tGroupless.findAttendee : t.searchMembers;

  return (
    <div>
      <p className="block text-xs font-medium text-muted-foreground">{t.editors}</p>
      <p className="text-xs text-subtle-foreground mb-2">{t.editorsHelp}</p>
      {event.editors.length === 0 ? (
        <p className="text-sm text-subtle-foreground">{t.noEditors}</p>
      ) : (
        <ul className="space-y-1.5">
          {event.editors.map((u) => (
            <li key={u.id} className="flex items-center gap-2">
              <Avatar url={u.avatar.medium} name={u.name ?? ""} alt="" size="sm" />
              <span className="flex-1 min-w-0 truncate text-sm text-foreground">{u.name}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={t.removeEditor(u.name ?? "")}
                disabled={setEditor.isPending}
                onClick={() => setEditor.mutate({ userId: u.id, editor: false })}
              >
                {t.remove}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 space-y-2">
        {event.groups.length > 1 && (
          <div>
            <label htmlFor={`${id}-group`} className="block text-xs text-muted-foreground mb-1">
              {t.searchIn}
            </label>
            <select
              id={`${id}-group`}
              value={groupId ?? ""}
              onChange={(e) => setGroupId(Number(e.target.value) as Group["id"])}
              className={SELECT}
            >
              {event.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <Input
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        {found.length > 0 && (
          <ul className="space-y-1">
            {found.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  aria-label={t.addEditor(u.name ?? "")}
                  disabled={setEditor.isPending}
                  onClick={() => setEditor.mutate({ userId: u.id, editor: true }, { onSuccess: () => setTerm("") })}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-foreground hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                >
                  <Avatar url={u.avatar.medium} name={u.name ?? ""} alt="" size="sm" />
                  <span className="truncate">{u.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {setEditor.isError && (
          <p role="alert" className="text-xs text-destructive">
            {errorText(setEditor.error, t.editorFailed)}
          </p>
        )}
      </div>
    </div>
  );
}
