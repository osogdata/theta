"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PostCard } from "@theta/api-client";
import { PostEditor } from "@/components/PostEditor";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { useContentModeration } from "@/lib/hooks/useContentModeration";
import { postKey } from "@/lib/hooks/useFeedItem";
import { ThetaNewsContext } from "@/lib/hooks/useGrouplessEvent";
import { thetaNewsKey, useDeleteThetaNews, useUpdateThetaNews } from "@/lib/hooks/useThetaNews";
import { errorText } from "@/lib/errors";
import { toLocalDatetime } from "@/lib/eventDates";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import { HEADLINE_MAX } from "./ThetaNewsComposer";

type ManagedPost = Pick<PostCard, "id" | "thetaNews" | "group">;

/**
 * A SITE ADMIN'S "OVERSKRIFT OG TID", "TEKST OG BILLEDER" AND "SLET" UNDER AN
 * ARTICLE (OSO-2326, D13): its headline and its time while it is still
 * scheduled (`PATCH /theta-news/{id}`), its body and pictures (the post
 * editor, `PATCH /posts/{id}`, under the blog's upload scope). Deleting takes
 * the article and its card away everywhere, and a scheduled one is never
 * sent; `onDeleted` is for the article's own page, which has nothing left.
 */
export function ThetaNewsManage(props: { post: ManagedPost; onDeleted?: () => void }) {
  if (!props.post.thetaNews?.canManage) return null;
  // The blog's hidden group is never asked anything, and its files go up under the blog's scope.
  return (
    <ThetaNewsContext value>
      <Manage {...props} />
    </ThetaNewsContext>
  );
}

function Manage({ post, onDeleted }: { post: ManagedPost; onDeleted?: () => void }) {
  const t = useT(m);
  const news = post.thetaNews!;
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteThetaNews();
  const body = useContentModeration({
    postId: post.id,
    kind: "post",
    invalidateOnRemove: [],
    onDeleted: () => {},
    onHidden: () => {},
  });
  return (
    <div className="flex flex-wrap justify-end gap-2 px-1 pt-2">
      <Button variant="outline" onClick={() => setEditing(true)} aria-label={t.editLabel(news.headline)}>
        {t.edit}
      </Button>
      <Button
        variant="outline"
        onClick={() => void body.startEdit()}
        disabled={body.editLoading}
        aria-label={t.editBodyLabel(news.headline)}
      >
        {t.editBody}
      </Button>
      <Button
        variant="outline"
        onClick={() => {
          remove.reset();
          setDeleting(true);
        }} aria-label={t.deleteLabel(news.headline)}>
        {t.delete}
      </Button>
      {editing && <EditDialog post={post} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t.deleteTitle}
        description={t.deleteBody}
        confirmLabel={t.delete}
        pending={remove.isPending}
        onConfirm={() =>
          remove.mutate(post.id, {
            onSuccess: () => {
              setDeleting(false);
              onDeleted?.();
            },
          })
        }
        onCancel={() => {
          setDeleting(false);
          remove.reset();
        }}
      >
        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(remove.error, t.deleteFailed)}
          </p>
        )}
      </ConfirmDialog>
      {body.actionError && (
        <p role="alert" className="basis-full text-right text-sm text-destructive">
          {body.actionError}
        </p>
      )}
      {body.isEditing && (
        <PostEditor
          postId={post.id}
          initialText={body.editText}
          initialBodyHtml={body.editBodyHtml}
          initialAttachments={body.editAttachments}
          groupId={post.group.id}
          onClose={() => body.setIsEditing(false)}
          onSaved={() => {
            body.setIsEditing(false);
            void queryClient.invalidateQueries({ queryKey: postKey(post.id) });
            void queryClient.invalidateQueries({ queryKey: thetaNewsKey });
          }}
        />
      )}
    </div>
  );
}

function EditDialog({ post, onClose }: { post: ManagedPost; onClose: () => void }) {
  const t = useT(m);
  const news = post.thetaNews!;
  const [headline, setHeadline] = useState(news.headline);
  const initialAt = toLocalDatetime(news.publishAt);
  const [at, setAt] = useState(initialAt);
  // Said once Gem finds the time gone: "now" is the click's, not the render's.
  const [timePast, setTimePast] = useState(false);
  const update = useUpdateThetaNews();
  const trimmed = headline.trim();
  const headlineError = !trimmed
    ? t.headlineMissing
    : trimmed.length > HEADLINE_MAX
      ? t.headlineTooLong(HEADLINE_MAX)
      : undefined;
  const atMs = at ? new Date(at).getTime() : NaN;
  // Only a time that was moved, and only while scheduled: once out, the time
  // is history (the server answers 409), and a headline fixed a minute before
  // the post goes out must not wait on a time nobody touched.
  const timeChanged = !news.published && at !== initialAt;
  const timeError = !timeChanged
    ? undefined
    : Number.isNaN(atMs)
      ? t.timeMissing
      : timePast
        ? t.timePast
        : undefined;
  const save = () => {
    if (headlineError || timeError) return;
    if (timeChanged && atMs <= Date.now()) {
      setTimePast(true);
      return;
    }
    update.mutate(
      {
        id: post.id,
        change: {
          ...(trimmed !== news.headline ? { headline: trimmed } : {}),
          ...(timeChanged ? { publishAt: new Date(atMs).toISOString() } : {}),
        },
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Dialog open onClose={update.isPending ? undefined : onClose}>
      <DialogHeader onClose={onClose} closeDisabled={update.isPending}>
        <DialogTitle>{t.editTitle}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <Field label={t.headline} error={headlineError}>
          {(field) => <Input {...field} value={headline} onChange={(e) => setHeadline(e.target.value)} />}
        </Field>
        {!news.published && (
          <Field label={t.time} error={timeError}>
            {(field) => (
              <Input {...field} type="datetime-local" value={at} onChange={(e) => {
                  setAt(e.target.value);
                  setTimePast(false);
                }}
                className="max-w-xs"
              />
            )}
          </Field>
        )}
        {update.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(update.error, t.saveFailed)}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={save} disabled={update.isPending || !!headlineError || !!timeError}>
          {t.save}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
