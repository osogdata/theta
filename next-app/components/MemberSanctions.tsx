"use client";

import { useState } from "react";
import { useMemberActions, useRemovalPreview, type Membership } from "@/lib/hooks/useMembers";
import { Input } from "@/components/ui/Input";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin2";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import people from "@/lib/i18n/messages/dms";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Field } from "@/components/ui/Field";
import common from "@/lib/i18n/messages/common";
import { errorText } from "@/lib/errors";

/**
 * A GROUP'S SANCTIONS ON ONE MEMBER: the ⋮ menu and its dialog, shared by
 * Medlemmer & roller and the moderation queue (the author of a flagged item).
 * Every item is the row's own `can`, so both screens offer exactly what the
 * server will honour.
 */
export type MemberAction = "temp_ban" | "expel" | "ban" | "lift";

/** Whether the menu has anything in it for this row. */
export function canSanction(can: Membership["can"]): boolean {
  return can.ban || can.expel || can.suspend || can.liftSuspension;
}

export function MemberActionMenu({
  name,
  can,
  onAction,
}: {
  name: string;
  can: Membership["can"];
  onAction: (action: MemberAction) => void;
}) {
  const t = useT(m);
  return (
    // The site's one ⋮ menu: its rows, keyboard and Escape (OSO-614).
    <ActionMenu label={t.actionsFor(name)} panelClassName="top-full mt-1 min-w-[160px] max-w-[calc(100vw-2rem)]">
      {/* OSO-1105: a moderator or admin cannot be suspended — `can.suspend`
          is false for them, and the role select is where that is changed. */}
      {can.liftSuspension && <ActionMenuItem onSelect={() => onAction("lift")}>{t.liftSuspension}</ActionMenuItem>}
      {can.suspend && <ActionMenuItem onSelect={() => onAction("temp_ban")}>{t.tempBan}</ActionMenuItem>}
      {can.expel && (
        <ActionMenuItem destructive onSelect={() => onAction("expel")}>
          {t.expel}
        </ActionMenuItem>
      )}
      {can.ban && (
        <ActionMenuItem destructive onSelect={() => onAction("ban")}>
          {t.banPermanently}
        </ActionMenuItem>
      )}
    </ActionMenu>
  );
}

/**
 * The confirmation for one sanction. It holds its own days and reason and
 * closes itself once the server has answered.
 */
export function MemberSanctionDialog({
  slug,
  member,
  action,
  onClose,
}: {
  slug: string;
  member: Membership;
  action: MemberAction;
  onClose: () => void;
}) {
  const t = useT(m);
  const tt = useT(tree);
  const tp = useT(people);
  const [tempBanDays, setTempBanDays] = useState("14");
  const [reason, setReason] = useState("");
  const { ban, expel, liftSuspension } = useMemberActions(slug);
  const isPending = ban.isPending || expel.isPending || liftSuspension.isPending;
  // A refusal (they left meanwhile, a moderator became an admin) says why.
  const error = ban.error ?? expel.error ?? liftSuspension.error;
  const tc = useT(common);

  function onConfirm() {
    const done = { onSuccess: onClose };
    const userId = member.user.id;
    if (action === "expel") {
      expel.mutate({ userId, reason: reason.trim() }, done);
      return;
    }
    if (action === "lift") {
      liftSuspension.mutate(userId, done);
      return;
    }
    // TEMPORARY AND PERMANENT ARE ONE ROUTE (settles SQ 15): `untilDays`
    // absent means permanent. Two legacy endpoints called one implementation.
    const days = action === "temp_ban" ? Number.parseInt(tempBanDays, 10) : NaN;
    ban.mutate({ userId, reason: reason.trim(), untilDays: Number.isFinite(days) && days > 0 ? days : null }, done);
  }
  const onCancel = onClose;
  const titles: Record<MemberAction, string> = {
    temp_ban: t.tempBan,
    expel: t.expelMember,
    ban: t.banPermanently,
    lift: t.liftSuspension,
  };

  const who = member.user.name ?? tp.unknownPerson;
  const descriptions: Record<MemberAction, string> = {
    temp_ban: t.tempBanDescription(who),
    expel: t.expelDescription(who),
    ban: t.banDescription(who),
    lift: t.liftSuspensionDescription(who),
  };

  const confirmLabels: Record<MemberAction, string> = {
    temp_ban: t.suspend,
    expel: t.expel,
    ban: t.ban,
    lift: t.lift,
  };
  // Lifting asks for no reason: it takes nothing away from anybody.
  const needsReason = action !== "lift";
  // D8/D15: an expulsion or a ban also removes the person from the
  // members-only sub-groups below, and this dialog is the only place that is
  // told. So the button waits for the server's dry run, and a failed read
  // says so. A suspension keeps the membership, so it removes nothing below.
  const removes = action === "expel" || action === "ban";
  const below = useRemovalPreview(slug, member.user.id, { enabled: removes });
  const lost = below.data?.alsoLeaves.map((g) => g.name) ?? [];
  const belowLine = lost.length > 0 ? tt.removalAlso(who, lost) : below.isError ? tt.removalUnknown(who) : null;

  return (
    // Held open while the sanction is on its way, as the ✕ is.
    <Dialog open onClose={isPending ? undefined : onCancel}>
      <DialogHeader onClose={onCancel} closeDisabled={isPending}>
        <DialogTitle>{titles[action]}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {descriptions[action]}
          {/* Arrives after the dialog opened: announced when it lands. */}
          <span role="status">{belowLine && ` ${belowLine}`}</span>
        </p>

        {action === "temp_ban" && (
          <Field label={t.numberOfDays}>
            {(input) => (
              <Input
                {...input}
                type="number"
                min="1"
                max="365"
                value={tempBanDays}
                onChange={(e) => setTempBanDays(e.target.value)}
                className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              />
            )}
          </Field>
        )}

        {/* REQUIRED on the wire now (§2.4) — the legacy body accepted a
            sanction with no recorded reason. */}
        {needsReason && (
        <Field label={t.reason}>
          {(input) => (
            <Input
              {...input}
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.reasonPlaceholder}
              required
              className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          )}
        </Field>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive-muted-foreground">
            {errorText(error, tc.somethingWentWrongTryAgain)}
          </p>
        )}
      </DialogBody>
      {/* Closing is the ✕ in the header, as in every dialog with a title. */}
      <DialogFooter>
        <button
          onClick={onConfirm}
          disabled={isPending || (needsReason && reason.trim().length === 0) || (removes && below.isLoading)}
          className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
            action === "ban"
              ? "bg-destructive-solid hover:bg-destructive-solid-hover text-destructive-foreground"
              : action === "expel"
              ? "bg-orange-100 hover:bg-orange-200 text-orange-900 dark:bg-orange-800 dark:hover:bg-orange-900 dark:text-white"
              : action === "lift"
              ? "bg-primary-solid hover:bg-primary-solid-hover text-primary-solid-foreground"
              : "bg-amber-100 hover:bg-amber-200 text-amber-900 dark:bg-amber-800 dark:hover:bg-amber-900 dark:text-white"
          }`}
        >
          {isPending ? t.wait : confirmLabels[action]}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
