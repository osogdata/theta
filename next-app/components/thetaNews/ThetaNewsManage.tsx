"use client";

import { useState } from "react";
import type { PostCard } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { useDeleteThetaNews, useUpdateThetaNews } from "@/lib/hooks/useThetaNews";
import { errorText } from "@/lib/errors";
import { toLocalDatetime } from "@/lib/eventDates";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import { HEADLINE_MAX } from "./ThetaNewsComposer";

/**
 * A SITE ADMIN'S "OVERSKRIFT OG TID" AND "SLET" UNDER A NYT POST (OSO-2326, D13): its
 * headline, its time while it is still scheduled, and its comments. The body
 * and pictures are the post's own Redigér, in its ⋮ menu. Deleting takes the
 * post and its card away everywhere, and a scheduled one is never sent;
 * `onDeleted` is for the post's own page, which has nothing left to show.
 */
export function ThetaNewsManage({
  post,
  onDeleted,
}: {
  post: Pick<PostCard, "id" | "thetaNews">;
  onDeleted?: () => void;
}) {
  const t = useT(m);
  const news = post.thetaNews;
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteThetaNews();
  if (!news?.canManage) return null;
  return (
    <div className="flex justify-end gap-2 px-1 pt-2">
      <Button variant="outline" onClick={() => setEditing(true)} aria-label={t.editLabel(news.headline)}>
        {t.edit}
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
    </div>
  );
}

function EditDialog({ post, onClose }: { post: Pick<PostCard, "id" | "thetaNews">; onClose: () => void }) {
  const t = useT(m);
  const news = post.thetaNews!;
  const [headline, setHeadline] = useState(news.headline);
  const initialAt = toLocalDatetime(news.publishAt);
  const [at, setAt] = useState(initialAt);
  const [closed, setClosed] = useState(news.commentsClosed);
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
          ...(closed !== news.commentsClosed ? { commentsClosed: closed } : {}),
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
        <Checkbox label={t.closeComments} checked={closed} onChange={(e) => setClosed(e.target.checked)} />
        <p className="text-xs text-muted-foreground">{t.editBodyHint}</p>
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
