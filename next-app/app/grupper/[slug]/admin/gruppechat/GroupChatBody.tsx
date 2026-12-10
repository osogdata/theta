"use client";

import { useEffect, useState } from "react";
import type { components } from "@theta/api-client";
import { useRouter } from "next/navigation";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useTitle } from "@/lib/hooks/useTitle";
import { fetchGroupChatCount, useCreateGroupChat, useDeleteGroupChat, useGroupChat } from "@/lib/hooks/useGroupChat";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin";
import { AdminCard } from "@/components/GroupAdminFrame";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { useSettingSaves } from "../useSettingSaves";
import { GroupChatExplainer } from "./GroupChatExplainer";

type UpdateGroupInput = components["schemas"]["UpdateGroupBodyInput"];

/** The group fields this page saves. */
const FIELDS = ["sharePostsInChat", "shareEventsInChat"] as const satisfies readonly (keyof UpdateGroupInput)[];

/**
 * GRUPPECHAT — OSO-1634. The group's own chat (OSO-1016), whose switch off
 * deletes it (OSO-1693), and what goes in it by itself: new posts, new events, each on its own
 * switch and both off until an admin turns them on. Whatever they say, a
 * member with a seat can share one post by hand from its ⋯ menu, and the
 * page says so.
 */
export function GroupChatBody({ slug }: { slug: string }) {
  const t = useT(m);
  const { data: group, isLoading } = useV1Group(slug);
  const router = useRouter();
  useTitle(group ? t.groupChatTitle(group.name) : undefined);

  // `PATCH /groups/{ref}` and `PUT /groups/{ref}/chat` are admin-gated.
  const isAdmin = group?.can.administer ?? false;
  useEffect(() => {
    if (!isLoading && group && !isAdmin) router.replace(`/grupper/${slug}`);
  }, [isLoading, group, isAdmin, router, slug]);

  const { pending, failed, save } = useSettingSaves(slug, FIELDS);
  const chat = useGroupChat(slug, isAdmin);
  const createChat = useCreateGroupChat(slug);
  const [confirmingChat, setConfirmingChat] = useState(false);
  // Deleting: the chat's message count once asked for, `null` when not known.
  const [deletingChat, setDeletingChat] = useState<{ messages: number | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  // The count the warning rests on is asked for at the press, and only then.
  // The dialog opens only on a chat still there: another admin may have deleted it.
  const askDelete = () => {
    setCheckFailed(false);
    setChecking(true);
    fetchGroupChatCount(slug)
      .then((fresh) => {
        if (fresh.conversationId != null) setDeletingChat({ messages: fresh.messageCount });
      })
      .catch(() => setCheckFailed(true))
      .finally(() => setChecking(false));
  };

  if (isLoading || !group || !isAdmin) return null;

  const hasChat = chat.data?.conversationId != null;
  const switches = [
    {
      id: "share-posts-in-chat",
      label: t.sharePostsInChat,
      description: t.sharePostsInChatDescription,
      on: pending.sharePostsInChat ?? group.sharePostsInChat,
      flip: (on: boolean) => save({ sharePostsInChat: on }),
    },
    {
      id: "share-events-in-chat",
      label: t.shareEventsInChat,
      description: t.shareEventsInChatDescription,
      on: pending.shareEventsInChat ?? group.shareEventsInChat,
      flip: (on: boolean) => save({ shareEventsInChat: on }),
    },
  ];

  return (
    // The rows come together: the chat's own, which asks the server first,
    // would otherwise push the others down when it came.
    <AdminCard title={t.groupChat} ready={!chat.isLoading}>
      <div className="divide-y divide-border">
        {/* Only an admin who is a member may turn it on (`can.create`): an
            inherited parent-group admin would have no seat in it. */}
        <div className="p-4 flex items-center justify-between gap-4">
          <div>
            <p id="group-chat" className="text-sm font-medium text-foreground">{t.groupChat}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{t.groupChatDescription}</p>
            {!hasChat && chat.data && !chat.data.can.create && (
              <p className="text-xs text-muted-foreground mt-1">{t.groupChatMemberOnly}</p>
            )}
            {checkFailed && (
              <p role="alert" className="text-xs text-destructive mt-1">
                {t.groupChatDeleteFailed}
              </p>
            )}
            {createChat.isError && (
              <p role="alert" className="text-xs text-destructive mt-1">
                {t.groupChatFailed}
              </p>
            )}
          </div>
          {/* An admin who is a member sees the chat, seated or previewing it (group chat
              opt-in), and may delete it either way: `app_delete_group_chat` asks for no seat. */}
          <Switch
            aria-labelledby="group-chat"
            checked={hasChat}
            onChange={() => (hasChat ? askDelete() : setConfirmingChat(true))}
            disabled={hasChat ? checking : !chat.data?.can.create || createChat.isPending}
          />
        </div>
        {/* What it is, while there is a choice to make (off). */}
        {!hasChat && chat.data && <GroupChatExplainer />}
        {hasChat && (
          <>
            <div className="p-4">
              <h2 className="text-sm font-semibold text-foreground">{t.shareHeading}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t.shareIntro}</p>
            </div>
            {switches.map((row) => (
              <div key={row.id} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p id={row.id} className="text-sm font-medium text-foreground">{row.label}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{row.description}</p>
                </div>
                <Switch aria-labelledby={row.id} checked={row.on} onChange={() => row.flip(!row.on)} />
              </div>
            ))}
            {/* What snapped back did not save. */}
            {failed && (
              <p role="alert" className="px-4 py-3 text-xs text-destructive">
                {t.settingSaveFailed}
              </p>
            )}
            <div className="px-4 py-3 bg-surface-2/50">
              <p className="text-xs text-muted-foreground">{t.shareByHandNote}</p>
            </div>
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmingChat}
        title={t.groupChatOnTitle}
        description={t.groupChatOnBody}
        confirmLabel={t.groupChatOn}
        variant="primary"
        pending={createChat.isPending}
        onConfirm={() => createChat.mutate(undefined, { onSettled: () => setConfirmingChat(false) })}
        onCancel={() => setConfirmingChat(false)}
      />
      {deletingChat && (
        <DeleteChatDialog
          slug={slug}
          groupName={group.name}
          messages={deletingChat.messages}
          onClose={() => setDeletingChat(null)}
        />
      )}
    </AdminCard>
  );
}

/**
 * DELETING THE CHAT (OSO-1693): every message, for every member, for good.
 * An empty chat asks once. One with messages says how many, and holds the button until the group's name is typed: a red button alone is
 * one tap from a mistake nobody can undo. Mounted only while open, so the name
 * typed last time is gone.
 */
function DeleteChatDialog({
  slug,
  groupName,
  messages,
  onClose,
}: {
  slug: string;
  groupName: string;
  /** `null`: not known, so asked about as a full chat is. */
  messages: number | null;
  onClose: () => void;
}) {
  const t = useT(m);
  const deleteChat = useDeleteGroupChat(slug);
  const [typed, setTyped] = useState("");
  const full = messages !== 0;
  const named = typed.trim().toLocaleLowerCase() === groupName.trim().toLocaleLowerCase();
  return (
    <ConfirmDialog
      open
      title={t.groupChatDeleteTitle}
      // The warning is the description, so it is read out as the dialog opens.
      // A full chat's gets a destructive `Notice`'s red box, drawn here: a
      // `Notice` is a `<p>`, and cannot sit in the description's.
      description={
        full && messages != null ? (
          <span className="mt-1 block rounded-lg bg-destructive-muted px-3 py-2 text-destructive-muted-foreground">
            {t.groupChatDeleteFull(messages)}
          </span>
        ) : (
          t.groupChatDeleteEmpty
        )
      }
      confirmLabel={t.groupChatDelete}
      pending={deleteChat.isPending}
      confirmDisabled={full && !named}
      onConfirm={() => deleteChat.mutate(undefined, { onSuccess: onClose })}
      onCancel={onClose}
    >
      {/* Children only when there are some: an empty body would pad the plain confirm. */}
      {full || deleteChat.isError ? (
        <>
          {full && (
            <Field label={t.groupChatDeleteTypeName(groupName)}>
              {(input) => (
                <Input {...input} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              )}
            </Field>
          )}
          {/* The server's own sentence: a waiting report or a running call is one. */}
          {deleteChat.isError && (
            <p role="alert" className="text-xs text-destructive">
              {errorText(deleteChat.error, t.groupChatDeleteFailed)}
            </p>
          )}
        </>
      ) : undefined}
    </ConfirmDialog>
  );
}
