"use client";

import { useId, useState } from "react";
import type { Group } from "@theta/api-client";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "./ui/Dialog";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { RichTextInput } from "./RichTextInput";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupSidebarCards";
import { Segmented } from "./ui/Segmented";
import { GroupPicker, type PickerGroup } from "./GroupPicker";
import { flatGroups, useUpdateGroup, useV1Groups } from "@/lib/hooks/useGroups";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { cardToWrite } from "@/lib/sidebarCards";

type Kind = Group["sidebarCards"][number]["kind"];
/** `MAX_GROUP_DEPTH` in backend/src/modules/groups/tree.ts: groups nest three deep. */
const MAX_GROUP_DEPTH = 3;
/** `MAX_SIDEBAR_CARD_GROUPS` in backend/src/lib/group-sidebar-card.ts. */
const MAX_CARD_GROUPS = 20;

/**
 * One card under Om, added or edited from the group page itself (OSO-594,
 * Niels' feedback): a title and the description's own editor. The list is
 * written whole through the same PATCH as Gruppeindstillinger, so a save
 * sends every card with this one appended, replaced or left out. Reordering
 * stays in Gruppeindstillinger. The caller only opens this for a group read
 * WITH its cards: one without them would save the others away.
 */
export function SidebarCardDialog({
  group,
  index,
  onClose,
}: {
  group: Group & { sidebarCards: NonNullable<Group["sidebarCards"]> };
  /** The card to edit; `null` adds one. */
  index: number | null;
  onClose: () => void;
}) {
  const t = useT(m);
  // The card as it was when the dialog opened. A refetch while it is open
  // (another admin, another tab) can move or remove it: a save goes to THAT
  // card, found again in the live list, never to whatever sits at `index` now.
  const [card] = useState(() => (index === null ? undefined : group.sidebarCards[index]));
  const [title, setTitle] = useState(card?.title ?? "");
  // As Gruppeindstillinger's description: the editor shows `text`, `body` is the markdown it writes.
  const [text, setText] = useState(card?.body ?? "");
  const [body, setBody] = useState(card?.body ?? "");
  // OSO-1510: what the card shows, chosen when it is made. A list card's title starts as its kind's name.
  const [kind, setKind] = useState<Kind>(card?.kind ?? "text");
  const [groupIds, setGroupIds] = useState<Group["id"][]>(card?.groupIds ?? []);
  // Here, not in GroupsField: that unmounts when the kind changes, and the picks outlive it.
  const [named, setNamed] = useState<PickerGroup[]>(card?.groups ?? []);
  const [confirming, setConfirming] = useState(false);
  const [gone, setGone] = useState(false);
  const save = useUpdateGroup(group.slug);
  const titleId = useId();
  const kindNames: Record<Kind, string> = { text: t.kindText, subgroups: t.kindSubgroups, groups: t.kindGroups };
  // Undergrupper only where the group may have some (groups nest three deep).
  const kinds: Kind[] = group.depth < MAX_GROUP_DEPTH || group.subGroupCount > 0 ? ["text", "subgroups", "groups"] : ["text", "groups"];
  const chooseKind = (next: Kind) => {
    if (!title.trim() || Object.values(kindNames).includes(title.trim())) setTitle(next === "text" ? "" : kindNames[next]);
    setKind(next);
  };

  // Every card goes back with what makes it (`cardToWrite`): a list card never comes back as text.
  const live = group.sidebarCards.map(cardToWrite);
  const at = card
    ? group.sidebarCards.findIndex((c) => c.title === card.title && c.body === card.body && (c.kind ?? "text") === (card.kind ?? "text"))
    : -1;
  const write = (sidebarCards: typeof live) => save.mutate({ sidebarCards }, { onSuccess: onClose });
  const ready = !!title.trim() && (kind === "text" ? !!body.trim() : kind === "groups" ? groupIds.length > 0 : true);
  /** Whether the edited card is still there; when it is not, that is said and nothing is sent. */
  const found = () => {
    if (at >= 0) return true;
    setConfirming(false);
    setGone(true);
    return false;
  };
  const submit = () => {
    if (!ready || save.isPending) return;
    const next = cardToWrite({ kind, title: title.trim(), body: body.trim(), groupIds });
    if (!card) write([...live, next]);
    else if (found()) write(live.map((c, i) => (i === at ? next : c)));
  };

  return (
    <>
      <Dialog open onClose={save.isPending ? undefined : onClose}>
        <DialogHeader onClose={onClose} closeDisabled={save.isPending}>
          <DialogTitle>{card ? t.editTitle : t.newCard}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {!card && (
            <Segmented
              label={t.kind}
              radio
              wrap
              fill
              options={kinds.map((k) => ({ value: k, label: kindNames[k] }))}
              value={kind}
              onChange={chooseKind}
            />
          )}
          <div>
            <label htmlFor={titleId} className="block text-xs font-medium text-muted-foreground mb-1">
              {t.title}
            </label>
            <Input
              id={titleId}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder={t.questionPlaceholder}
              autoFocus
            />
          </div>
          {kind === "subgroups" && <p className="text-sm text-muted-foreground">{t.subgroupsHelp}</p>}
          {kind === "groups" && <GroupsField group={group} named={named} onNamed={setNamed} value={groupIds} onChange={setGroupIds} />}
          {kind === "text" && (
          <div>
            <p aria-hidden="true" className="block text-xs font-medium text-muted-foreground mb-1">
              {t.text}
            </p>
            <RichTextInput
              kind="description"
              ariaLabel={t.text}
              value={text}
              onChange={setText}
              onRawChange={setBody}
              mentionSourceHtml={card?.bodyHtml}
              groupId={group.id}
              hideMentionAll
              multiline
              minHeight={96}
              onSubmit={submit}
              className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          </div>
          )}
          {(gone || save.isError) && (
            <p role="alert" className="text-sm text-destructive">
              {gone ? t.cardGone : errorText(save.error, t.saveFailed)}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {card && (
            <Button variant="outline" className="mr-auto" onClick={() => setConfirming(true)} disabled={save.isPending}>
              {t.deleteCard}
            </Button>
          )}
          <Button onClick={submit} disabled={!ready || save.isPending}>
            {save.isPending ? t.saving : t.save}
          </Button>
        </DialogFooter>
        {/* The dialog's next step (ui/Dialog), with the editor kept mounted
            under it: remounted, the editor would start from its display text
            and the markdown (lists, bold) be lost. */}
        {confirming && card && (
          <ConfirmDialog
            open
            title={t.confirmDelete(card.title)}
            confirmLabel={t.deleteCard}
            pending={save.isPending}
            onConfirm={() => found() && write(live.filter((_, i) => i !== at))}
            onCancel={() => setConfirming(false)}
          >
            {save.isError && <p role="alert" className="text-sm text-destructive">{errorText(save.error, t.saveFailed)}</p>}
          </ConfirmDialog>
        )}
      </Dialog>
    </>
  );
}

/**
 * "Anbefalede grupper" (OSO-1510): `GroupPicker` over a search of the groups
 * collection, so any group the admin can find may be picked. The chips are
 * named from the card as read and from what was picked in this dialog; a
 * picked group the admin cannot see keeps its place without a chip.
 */
function GroupsField({
  group,
  named,
  onNamed,
  value,
  onChange,
}: {
  group: Group;
  named: PickerGroup[];
  onNamed: (update: (known: PickerGroup[]) => PickerGroup[]) => void;
  value: Group["id"][];
  onChange: (ids: Group["id"][]) => void;
}) {
  const t = useT(m);
  const helpId = useId();
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim(), 250);
  const results = flatGroups(useV1Groups({ q: search || undefined, limit: 20 }).data).filter((g) => g.id !== group.id);
  return (
    <div>
      <GroupPicker
        label={t.findGroup}
        options={results}
        named={named}
        value={value}
        max={MAX_CARD_GROUPS}
        describedBy={helpId}
        onQuery={setQuery}
        onChange={(ids) => {
          onNamed((known) => [...known, ...results.filter((g) => ids.includes(g.id) && !known.some((k) => k.id === g.id))]);
          onChange(ids);
        }}
      />
      <p id={helpId} className="mt-1 text-xs text-muted-foreground">
        {t.groupsHelp}
      </p>
    </div>
  );
}
