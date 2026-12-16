"use client";

import { useId, useState } from "react";
import dynamic from "next/dynamic";
import { ShareButton } from "@/components/ShareButton";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useConversationInviteLink, useMakeConversationInviteLink } from "@/lib/hooks/useConversationInvite";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmInvite";
import share from "@/lib/i18n/messages/groupShare";

// Only with a link to draw: the encoder stays out of the inbox's bundle.
const ConversationInviteQr = dynamic(() => import("./ConversationInviteQr").then((mod) => mod.ConversationInviteQr), {
  ssr: false,
});

/**
 * A GROUP CONVERSATION'S INVITATION LINK (OSO-1713), the link part of
 * "Tilføj deltagere" (`AddParticipantsDialog`): the link with Kopiér, Del,
 * its QR code right under it (`ConversationInviteQr`) and "Udskift
 * invitationslinket".
 *
 * A LINK NOBODY MEANT TO SHARE IS NEVER MADE: a conversation without a live
 * link shows "Del et link", and that press makes it. `createAtOnce` is the
 * one exception, for a chat just started in order to invite by link.
 *
 * `name` is the conversation's title, for the share sheet and the QR files.
 * The QR code is drawn only where the URL is shown, so never for a link that
 * may be gone. The "replace it?" question is the dialog's next step
 * (`ui/Dialog`), so it is rendered here, inside it.
 */
export function ConversationInviteLink({
  conversationId,
  name,
  createAtOnce = false,
}: {
  conversationId: number;
  name: string;
  createAtOnce?: boolean;
}) {
  const t = useT(m);
  const ts = useT(share);
  const ids = useId();
  const shown = useConversationInviteLink(conversationId, createAtOnce);
  const make = useMakeConversationInviteLink(conversationId);
  const { status, copy } = useCopyToClipboard();
  const [replacing, setReplacing] = useState(false);

  // A link being made or replaced is not here yet, and one being replaced is on its way out. A try that
  // failed may still have revoked the old one, so nothing from before is shown until a read has answered.
  const unsure = make.isPending || (make.isError && (shown.isFetching || shown.isError));
  const live = unsure ? null : (shown.data ?? null);
  const url = live?.url ?? null;
  const busy = shown.isFetching || make.isPending;
  const failed = !busy && (shown.isError || (make.isError && !url));
  /** Known to have no link: the one state that offers to make one. */
  const none = !busy && !failed && shown.data === null;
  /** Not known yet whether there is one: neither the button nor an empty field. */
  const asking = shown.data === undefined && !make.isPending && !createAtOnce && !failed;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t.shareLinkIntro}</p>

      {failed && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">
            {ts.linkFailed}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => {
              // What is live is read again; a try that failed is forgotten with it.
              make.reset();
              void shown.refetch();
            }}
          >
            {ts.retry}
          </Button>
        </div>
      )}

      {asking ? (
        <p className="text-sm text-subtle-foreground">{ts.fetchingLink}</p>
      ) : none ? (
        <Button type="button" className="self-start" onClick={() => make.mutate(false)}>
          {t.shareLink}
        </Button>
      ) : (
        !failed && (
          <>
            <div className="flex gap-2">
              <Input
                id={`${ids}-link`}
                readOnly
                aria-label={t.linkLabel}
                value={url ?? ""}
                placeholder={ts.fetchingLink}
                onFocus={(e) => e.currentTarget.select()}
                className="h-11 min-w-0 flex-1 font-mono text-sm"
              />
              <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={!url} onClick={() => url && void copy(url)}>
                {status === "copied" ? ts.copied : ts.copy}
              </Button>
            </div>
            {status === "failed" && (
              <p role="alert" className="text-sm text-destructive">
                {ts.copyFailed}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {url ? (
                <ShareButton label={ts.share} title={name} url={url} variant="primary" size="sm" />
              ) : (
                <Button type="button" size="sm" disabled>
                  {ts.share}
                </Button>
              )}
            </div>
            {url && <ConversationInviteQr url={url} name={name} />}
            {/* Out of the way and quiet: rarely needed, and never right after the link was made (Niels). */}
            {!createAtOnce && url && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-center text-muted-foreground underline underline-offset-2"
                onClick={() => setReplacing(true)}
              >
                {t.newLink}
              </Button>
            )}
          </>
        )
      )}

      {/* Said once somebody has used it; a new link starts from nothing. */}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {make.isSuccess && make.variables ? t.newLinkMade : live && live.link.joinCount > 0 ? t.joinCount(live.link.joinCount) : null}
      </p>

      <ConfirmDialog
        open={replacing}
        title={t.newLinkTitle}
        description={t.newLinkBody}
        confirmLabel={t.newLink}
        onConfirm={() => {
          setReplacing(false);
          make.mutate(true);
        }}
        onCancel={() => setReplacing(false)}
      />
    </div>
  );
}
