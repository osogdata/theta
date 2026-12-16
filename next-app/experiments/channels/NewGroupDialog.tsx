"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Group, UserSummary } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { CreateSubGroupForm } from "@/components/SubGroups";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useCreateInvite } from "@/lib/hooks/useInvites";
import { flatMembers, useV1Members } from "@/lib/hooks/useMembers";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useRecipientSearch } from "@/lib/hooks/useRecipientSearch";
import { useT } from "@/lib/i18n/client";
import m from "@/experiments/channels/messages";

/**
 * Create a group and invite its first members, in two steps, from channel
 * mode's sidebar (OSO-855). With a `parent` it is "Lav ny undergruppe" and
 * step 2 lists the parent's members; without, it is "Opret gruppe" and step
 * 2 searches the people you share a group with — the only people an invite
 * by user id can reach. Invited people join when they accept, as anywhere
 * else in the app: nobody is put into a group without saying yes.
 */
export function NewGroupDialog({ parent, onClose }: { parent?: Group; onClose: () => void }) {
  const t = useT(m);
  const router = useRouter();
  const [created, setCreated] = useState<Group | null>(null);

  const finish = () => {
    onClose();
    if (created) router.push(`/gruppe-kanal/${created.slug}`);
  };

  return (
    <Dialog open onClose={created ? finish : onClose} className="max-w-lg max-h-[90vh] flex flex-col">
      <DialogHeader onClose={created ? finish : onClose}>
        <div className="space-y-0.5">
          <p className="text-xs text-subtle-foreground">{t.stepOf(created ? 2 : 1, 2)}</p>
          <DialogTitle>
            {created
              ? t.inviteTitle(created.name)
              : parent
                ? t.newSubGroupTitle(parent.name)
                : t.newGroup}
          </DialogTitle>
        </div>
      </DialogHeader>
      <DialogBody>
        {created ? (
          <InviteStep parent={parent} group={created} onDone={finish} />
        ) : (
          <CreateSubGroupForm
            parentId={parent?.id}
            parentName={parent?.name}
            onClose={onClose}
            onCreated={setCreated}
            framed={false}
          />
        )}
      </DialogBody>
    </Dialog>
  );
}

export function InviteStep({
  parent,
  group,
  onDone,
}: {
  parent?: Group;
  group: Group;
  onDone: () => void;
}) {
  const t = useT(m);
  const { data: me } = useCurrentUser();
  const [term, setTerm] = useState("");
  // Kept by id so a pick survives changing the search.
  const [picked, setPicked] = useState<Map<number, UserSummary>>(new Map());
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(0);
  const invite = useCreateInvite(group.slug);

  const q = useDebounced(term.trim(), 200);
  const parentMembers = flatMembers(
    useV1Members(
      parent?.slug ?? "",
      { status: "active", limit: 50, ...(q ? { q } : {}) },
      { enabled: !!parent },
    ).data,
  ).map((mem) => mem.user);
  // Invitations, which reach only people one shares a group with (OSO-1576).
  const recipients = useRecipientSearch(parent ? "" : term, undefined, false, true).results;
  const people = (parent ? parentMembers : recipients).filter((u) => u.id !== me?.id);

  const toggle = (u: UserSummary) =>
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(u.id)) next.delete(u.id);
      else next.set(u.id, u);
      return next;
    });

  const send = async () => {
    setSending(true);
    const failures = new Map<number, UserSummary>();
    for (const u of picked.values()) {
      try {
        await invite.mutateAsync({ userId: u.id });
      } catch {
        failures.set(u.id, u);
      }
    }
    setSending(false);
    if (failures.size === 0) return onDone();
    // Only the failed ones stay picked, so trying again cannot re-invite
    // someone who already was — the server refuses that, and the error
    // would never clear.
    setPicked(failures);
    setFailed(failures.size);
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {parent ? t.inviteFromParent(parent.name) : t.inviteFromAnyone}
      </p>
      <Input
        type="search"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        placeholder={t.searchPeople}
        aria-label={t.searchPeople}
        autoFocus
        className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:border-transparent"
      />
      <ul className="max-h-72 overflow-y-auto divide-y divide-border rounded-lg border border-border">
        {people.map((u) => (
          <li key={u.id}>
            <div className="px-3 py-2 hover:bg-muted">
              <Checkbox
                checked={picked.has(u.id)}
                onChange={() => toggle(u)}
                label={
                  <span className="flex items-center gap-2">
                    <Avatar url={u.avatar.small} name={u.name ?? ""} size="xs" />
                    <span className="truncate text-sm text-foreground">{u.name}</span>
                  </span>
                }
              />
            </div>
          </li>
        ))}
        {people.length === 0 && (parent || q) && (
          <li className="px-3 py-4 text-center text-sm text-subtle-foreground">{t.noPeopleFound}</li>
        )}
      </ul>
      {failed > 0 && (
        <p role="alert" className="text-sm text-destructive">
          {t.inviteSomeFailed(failed)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>
          {failed > 0 ? t.goToGroup : t.skip}
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={() => void send()}
          disabled={picked.size === 0 || sending}
        >
          {sending ? t.inviting : t.inviteN(picked.size)}
        </Button>
      </div>
    </div>
  );
}
