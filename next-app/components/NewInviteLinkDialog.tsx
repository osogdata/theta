"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { EntityId } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import {
  useCreateMyInviteLink,
  useMyInviteLinkUrl,
  useUpdateMyInviteLink,
  type MyInviteLink,
} from "@/lib/hooks/useInvites";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { Button } from "@/components/ui/Button";
import { GroupPicker } from "@/components/GroupPicker";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Switch } from "@/components/ui/Switch";
import { FIELD_LABEL } from "@/components/ui/Field";
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/inviter";
import qr from "@/lib/i18n/messages/cQr";
import { Loader } from "./ui/Loading";
import { showNotice } from "@/lib/notice";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";

// Loaded on the first press: the QR encoder is not worth carrying on every visit (OSO-1543).
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/** The server's own bounds on a link (`POST /me/invite-links`). */
const MAX_GROUPS = 20;
const MAX_LABEL = 80;
const MAX_MESSAGE = 500;

/**
 * NYT LINK (OSO-1015), and since 2026-12-04 "Rediger link": an optional name,
 * a personal message the friend reads when they open the link, and any of my
 * groups — Skjult ones too — to recommend. Every field is optional, so "Lav
 * link" straight away makes the link it always made, with the message it
 * starts out with.
 *
 * Made, it shows the link to copy: a copy after two requests has lost the
 * click that allowed it, so the reader presses Kopiér themselves. Editing
 * (`link`) saves and closes. Mount it to open it; it starts afresh each time.
 */
export function NewInviteLinkForm({
  onClose,
  groupIds = [],
  link,
  frame,
}: {
  onClose: () => void;
  groupIds?: EntityId<"group">[];
  /** The link to edit, or none to make a new one. */
  link?: MyInviteLink;
  /**
   * Where the form is drawn: a dialog, or on a phone the new-link page
   * (OSO-1532). `busy` while the link is being made or saved, which a dialog
   * holds open through.
   */
  frame: (parts: { title: string; body: ReactNode; footer: ReactNode; busy: boolean }) => ReactNode;
}) {
  const tm = useT(m);
  const tc = useT(common);
  const tq = useT(qr);
  const id = useId();
  const [showingQr, setShowingQr] = useState(false);
  const groups = useMyGroups();
  const create = useCreateMyInviteLink();
  const update = useUpdateMyInviteLink();
  const mint = useMyInviteLinkUrl();
  const { status, copy } = useCopyToClipboard();
  const editing = link !== undefined;
  const [label, setLabel] = useState(link?.label ?? "");
  // A new link starts with a message the reader may keep, change or remove.
  const [message, setMessage] = useState(editing ? (link.message ?? "") : tm.defaultMessage);
  const [ids, setIds] = useState<EntityId<"group">[]>(link ? link.groups.map((g) => g.id) : groupIds);
  const [notify, setNotify] = useState(true);
  const [made, setMade] = useState<{ url: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Both requests, and the step between them, as one.
  const [busy, setBusy] = useState(false);
  /**
   * LEFT WHILE THE LINK WAS BEING MADE. The dialog holds itself open, but a
   * page cannot stop the phone's back (OSO-1532), and the link is made all the
   * same. It is not lost: it is in "Dine links" on Inviter en ven, and a
   * notice says so when it arrives.
   */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      if (editing) {
        // Blank is none: the server clears a blank name or message.
        await update.mutateAsync({ linkId: link.id, label: label.trim(), message: message.trim(), groupIds: ids });
        if (mounted.current) onClose();
        return;
      }
      // Only when off: a backend from before the switch rejects the unknown field (422).
      const { id } = await create.mutateAsync({
        groupIds: ids,
        label: label.trim() || undefined,
        message: message.trim() || undefined,
        ...(notify ? {} : { notifySignups: false }),
      });
      if (!mounted.current) {
        showNotice(tm.madeNoUrl);
        return;
      }
      try {
        setMade({ url: (await mint.mutateAsync(id)).url });
      } catch {
        setMade({ url: null });
      }
    } catch (e) {
      setError(errorText(e, editing ? tm.couldNotSave : tm.couldNotCreate));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const fields = (
    <>
      <div>
        <label htmlFor={`${id}-label`} className={FIELD_LABEL}>
          {tm.label}
        </label>
        <Input
          id={`${id}-label`}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={MAX_LABEL}
          placeholder={tm.labelPlaceholder}
        />
      </div>
      <div>
        <div className="mb-1 flex items-baseline justify-between gap-3">
          <label htmlFor={`${id}-message`} className="text-sm font-medium text-foreground">
            {tm.message}
          </label>
          {message !== "" && (
            <button
              type="button"
              onClick={() => setMessage("")}
              className="text-sm font-medium text-primary hover:underline"
            >
              {tm.removeMessage}
            </button>
          )}
        </div>
        <Textarea
          id={`${id}-message`}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={MAX_MESSAGE}
          rows={3}
          placeholder={tm.messagePlaceholder}
        />
      </div>
      <div>
        <p className={FIELD_LABEL}>{tm.recommend}</p>
        {groups.isPending && <Loader fill={false} className="py-4" />}
        {groups.isLoadingError && (
          <p className="text-sm text-muted-foreground">
            {tm.groupsFailed}{" "}
            <button type="button" onClick={() => void groups.refetch()} className="text-primary hover:underline">
              {tc.tryAgain}
            </button>
          </p>
        )}
        {/* OSO-1488: the event form's picker. A members-only sub-group (OSO-1492)
            is shown muted with why: the newcomer could never join it. */}
        {groups.data && (
          <GroupPicker
            label={tm.searchGroups}
            options={groups.data}
            named={link?.groups}
            value={ids}
            onChange={setIds}
            max={MAX_GROUPS}
            describedBy={`${id}-groups-hint`}
            disabledReason={(g) => (groups.data.find((x) => x.id === g.id)?.audience === "members_only" ? tm.membersOnly : null)}
          />
        )}
        <p id={`${id}-groups-hint`} className="mt-2 text-xs font-light text-muted-foreground">
          {tm.groupsHint}
        </p>
      </div>
      {!editing && (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <label htmlFor={`${id}-notify`} className="block text-sm font-medium text-foreground">
              {tm.notifySignups}
            </label>
            <p id={`${id}-notify-hint`} className="text-xs font-light text-muted-foreground">
              {tm.notifySignupsHint}
            </p>
          </div>
          <Switch id={`${id}-notify`} checked={notify} onChange={setNotify} aria-describedby={`${id}-notify-hint`} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );

  return frame({
    title: editing ? tm.editTitle : tm.linkTitle,
    busy,
    body: made ? (
      made.url ? (
        <>
          <p className="text-sm text-muted-foreground">{tm.made}</p>
          <div className="flex items-center gap-2">
            <Input
              readOnly
              value={made.url}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={tm.linkLabel}
              className="min-w-0 flex-1 font-mono text-xs"
            />
            <Button type="button" variant="outline" size="sm" onClick={() => void copy(made.url!)}>
              <span aria-live="polite">{status === "copied" ? tm.copied : tm.copy}</span>
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setShowingQr(true)}>
              {tq.open}
            </Button>
          </div>
          {status === "failed" && <p role="alert" className="text-xs text-destructive">{tm.couldNotCopy}</p>}
          {showingQr && <QrDialog url={made.url} name={label.trim()} onClose={() => setShowingQr(false)} />}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{tm.madeNoUrl}</p>
      )
    ) : editing ? (
      fields
    ) : (
      <>
        <div className="space-y-2">
          {/* `Heading/Section`: the dialog's name is the quiet label above it. */}
          <h3 className="text-xl font-semibold leading-7 text-foreground">{tm.personalHeading}</h3>
          <DialogDescription>{tm.personalBody}</DialogDescription>
        </div>
        {fields}
      </>
    ),
    footer: made ? (
      <Button type="button" onClick={onClose}>
        {tc.close}
      </Button>
    ) : (
      // Closing is the ✕ in the header, as in every dialog with a title.
      <Button type="button" disabled={busy} onClick={() => void submit()}>
        {editing ? (busy ? tm.saving : tm.done) : busy ? tm.creating : tm.create}
      </Button>
    ),
  });
}

/** The form as a dialog. Mount it to open it. */
function InviteLinkDialog({
  onClose,
  groupIds,
  link,
}: {
  onClose: () => void;
  groupIds?: EntityId<"group">[];
  link?: MyInviteLink;
}) {
  return (
    <NewInviteLinkForm
      onClose={onClose}
      groupIds={groupIds}
      link={link}
      frame={({ title, body, footer, busy }) => (
        // Held open while the link is being made: closed meanwhile, it would be
        // made all the same and never shown. As `ConfirmDialog` holds.
        <Dialog open onClose={busy ? undefined : onClose} className="max-w-lg">
          <DialogHeader onClose={onClose} closeDisabled={busy}>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-6">{body}</DialogBody>
          <DialogFooter>{footer}</DialogFooter>
        </Dialog>
      )}
    />
  );
}

/** "Nyt link" as a dialog, from `sm` up. Mount it to open it. */
export function NewInviteLinkDialog({ onClose, groupIds }: { onClose: () => void; groupIds?: EntityId<"group">[] }) {
  return <InviteLinkDialog onClose={onClose} groupIds={groupIds} />;
}

/**
 * "Rediger link" (2026-12-04): the name, the message and the groups of a link
 * already made. A dialog on every screen: it is opened from the link's own
 * row, and closing it lands back there.
 */
export function EditInviteLinkDialog({ link, onClose }: { link: MyInviteLink; onClose: () => void }) {
  return <InviteLinkDialog onClose={onClose} link={link} />;
}

/** The new-link page on a phone (OSO-1532), with the groups to recommend. */
export function newInviteLinkHref(groupIds: EntityId<"group">[] = []): string {
  return `/inviter/nyt-link${groupIds.length ? `?grupper=${groupIds.join(",")}` : ""}`;
}

/** "Nyt link": `start` opens the dialog, or on a phone the page; `dialog` is where the caller draws it. */
export function useNewInviteLink() {
  const { open, start, close } = usePageOrDialog((groupIds: EntityId<"group">[] | undefined) => newInviteLinkHref(groupIds));
  const dialog = open ? <NewInviteLinkDialog groupIds={open.value} onClose={close} /> : null;
  return { start: (groupIds?: EntityId<"group">[]) => start(groupIds), dialog };
}
