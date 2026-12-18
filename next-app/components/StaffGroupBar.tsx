"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { Group } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Textarea } from "@/components/ui/Textarea";
import { formatTime, THETA_TIME_ZONE } from "@/lib/dates";
import { errorText } from "@/lib/errors";
import { invalidateGroupDocuments } from "@/lib/hooks/useGroupPage";
import { flatMembers, useV1Members } from "@/lib/hooks/useMembers";
import { useModeratorMode } from "@/lib/hooks/useModeratorMode";
import { useStaffDeleteGroup, useStaffOpenGroup } from "@/lib/hooks/useStaffGroup";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/staffGroup";
import people from "@/lib/i18n/messages/dms";
import { profileHref } from "@/lib/profileHref";

/**
 * THETAS TEAM ON A GROUP'S PAGE (backend drizzle/0222), above the group's
 * card. Only Theta's staff (site admins and moderators) are sent `group.staff`,
 * so for everybody else this draws nothing; and staff see it only with
 * Moderatortilstand switched on under Anmeldelser (`useModeratorMode`).
 *
 *  - A group they cannot read as members: "Åbn gruppen som Theta-moderator",
 *    with a reason, opens it read-only for two hours. The tabs then read as
 *    a member's do (`can.readContent`), and no write is offered, because no
 *    other capability follows from the peek.
 *  - While they can read it: who its admins are, as links to their profiles.
 *  - Always: "Slet gruppen", with a reason the group's admins are told.
 */
export function StaffGroupBar({ group }: { group: Group }) {
  const t = useT(m);
  const locale = useLocale();
  const staff = group.staff;
  const peekingUntil = staff?.peekingUntil ?? null;
  const [dialog, setDialog] = useState<"open" | "delete" | null>(null);
  const queryClient = useQueryClient();
  const [modeOn] = useModeratorMode();

  // When the two hours run out the group closes again: read it anew then, so
  // the page shows the lock instead of failing on its next read.
  useEffect(() => {
    if (!peekingUntil) return;
    const ms = new Date(peekingUntil).getTime() - Date.now();
    const timer = setTimeout(() => invalidateGroupDocuments(queryClient), Math.max(ms, 0) + 1000);
    return () => clearTimeout(timer);
  }, [peekingUntil, queryClient]);

  if (!staff || !modeOn) return null;
  const readable = group.can.readContent;

  // One quiet line, not a card: it is a tool for the few, on a page that is
  // the group's (2026-12-18, "too prominent").
  return (
    <section
      aria-label={t.region}
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="font-medium text-foreground">{t.mode}</span>
      {peekingUntil && <span>{t.peekingShort(formatTime(peekingUntil, locale, THETA_TIME_ZONE))}</span>}
      {readable && <GroupAdmins group={group} />}
      <span className="ms-auto flex flex-wrap gap-2">
        {staff.canPeek && !peekingUntil && !readable && (
          <Button size="sm" variant="outline" onClick={() => setDialog("open")}>
            {t.open}
          </Button>
        )}
        {staff.canDelete && (
          <Button size="sm" variant="outline" onClick={() => setDialog("delete")}>
            {t.delete}
          </Button>
        )}
      </span>
      {dialog === "open" && <OpenDialog group={group} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteDialog group={group} onClose={() => setDialog(null)} />}
    </section>
  );
}

function GroupAdmins({ group }: { group: Group }) {
  const t = useT(m);
  const tp = useT(people);
  const { data, isSuccess } = useV1Members(group.slug, { role: "admin", limit: 50 });
  const admins = flatMembers(data);
  if (!isSuccess) return null;
  if (admins.length === 0) return <span>{t.noAdmins}</span>;
  return (
    <span>
      {t.admins}{" "}
      {admins.map((a, i) => {
        const href = profileHref(a.user.id);
        const name = a.user.name ?? tp.unknownPerson;
        return (
          <span key={a.user.id}>
            {i > 0 && ", "}
            {href ? (
              <Link href={href} className="text-foreground underline underline-offset-2">
                {name}
              </Link>
            ) : (
              name
            )}
          </span>
        );
      })}
    </span>
  );
}

function OpenDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useT(m);
  const open = useStaffOpenGroup(group.id);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    try {
      await open.mutateAsync(reason.trim());
      onClose();
    } catch (e) {
      setError(errorText(e, t.openFailed));
    }
  }

  return (
    <ConfirmDialog
      open
      title={t.openTitle}
      description={t.openBody}
      confirmLabel={t.openConfirm}
      cancelLabel={t.cancel}
      variant="primary"
      pending={open.isPending}
      confirmDisabled={reason.trim() === ""}
      onConfirm={() => void submit()}
      onCancel={onClose}
    >
      <ReasonField label={t.reason} help={t.reasonHelp} value={reason} onChange={setReason} error={error} />
    </ConfirmDialog>
  );
}

function DeleteDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = useT(m);
  const router = useRouter();
  const remove = useStaffDeleteGroup(group.id);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    try {
      await remove.mutateAsync(reason.trim());
      router.push("/admin/reports");
    } catch (e) {
      // The sub-group refusal arrives as the server's own sentence.
      setError(errorText(e, t.deleteFailed));
    }
  }

  return (
    <ConfirmDialog
      open
      title={t.deleteTitle(group.name)}
      description={t.deleteBody}
      confirmLabel={t.deleteConfirm}
      cancelLabel={t.cancel}
      variant="destructive"
      pending={remove.isPending}
      confirmDisabled={reason.trim() === ""}
      onConfirm={() => void submit()}
      onCancel={onClose}
    >
      <ReasonField label={t.deleteReason} help={t.deleteReasonHelp} value={reason} onChange={setReason} error={error} />
    </ConfirmDialog>
  );
}

function ReasonField({
  label,
  help,
  value,
  onChange,
  error,
}: {
  label: string;
  help: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  return (
    <Field label={label} error={error ?? undefined}>
      {(input) => (
        <>
          <Textarea
            {...input}
            aria-describedby={[input["aria-describedby"], `${input.id}-help`].filter(Boolean).join(" ")}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            maxLength={1000}
            rows={3}
            required
          />
          <p id={`${input.id}-help`} className="mt-1 text-xs text-muted-foreground">
            {help}
          </p>
        </>
      )}
    </Field>
  );
}
