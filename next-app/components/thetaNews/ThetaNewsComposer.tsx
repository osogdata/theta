"use client";

import { useId, useRef, useState } from "react";
import { RichTextInput, type RichTextInputHandle } from "@/components/RichTextInput";
import { AddAttachmentButton, AttachmentTray } from "@/components/AttachmentTray";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useCreateThetaNews, useThetaNewsAudience } from "@/lib/hooks/useThetaNews";
import { previewSrc } from "@/lib/postRaw";
import { formatCount } from "@/lib/counts";
import { formatShortDateTime } from "@/lib/dates";
import { errorText } from "@/lib/errors";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/** D3: the headline is the push text, at most this long (the server's own limit). */
export const HEADLINE_MAX = 80;

type When = "now" | "later";

/**
 * What stops a post from going out, in the order a writer meets them; `null`
 * when it may. The server says the same (`CreateThetaNews`); this says it
 * before the confirm, beside the field.
 */
export function composerProblems(input: {
  headline: string;
  body: string;
  hasPictures: boolean;
  uploading: boolean;
  when: When;
  at: string;
  now?: number;
}): { headline?: "missing" | "tooLong"; body?: "missing"; time?: "missing" | "past"; uploading?: true } | null {
  const problems: ReturnType<typeof composerProblems> & object = {};
  const headline = input.headline.trim();
  if (!headline) problems.headline = "missing";
  else if (headline.length > HEADLINE_MAX) problems.headline = "tooLong";
  if (!input.body.trim() && !input.hasPictures) problems.body = "missing";
  if (input.when === "later") {
    const at = input.at ? new Date(input.at).getTime() : NaN;
    if (Number.isNaN(at)) problems.time = "missing";
    else if (at <= (input.now ?? Date.now())) problems.time = "past";
  }
  if (input.uploading) problems.uploading = true;
  return Object.keys(problems).length ? problems : null;
}

/**
 * THE SITE ADMINS' COMPOSER (OSO-2326, D3, D5, D13): a headline, the body as
 * any post's (the post composer's text box and pictures, under the blog's own
 * upload scope), "Luk for kommentarer", and now or a chosen time. A preview
 * of the card under it, and a confirm that says who it goes to: "Udgiv og
 * send til N", N being the members who said yes to the push right now.
 */
export function ThetaNewsComposer() {
  const t = useT(m);
  const locale = useLocale();
  const { data: me } = useCurrentUser();
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [closed, setClosed] = useState(false);
  const [when, setWhen] = useState<When>("now");
  const [at, setAt] = useState("");
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState("");
  const editor = useRef<RichTextInputHandle>(null);
  const files = useAttachments({ type: "theta_news" });
  const create = useCreateThetaNews();
  const audience = useThetaNewsAudience(confirming);
  const counterId = useId();

  const problems = composerProblems({
    headline,
    body,
    hasPictures: files.hasContent,
    uploading: files.isUploading,
    when,
    at,
  });
  const shown = tried ? problems : null;
  const whenText = when === "later" && at ? formatShortDateTime(new Date(at).toISOString(), locale) : "";
  const count = audience.data != null ? formatCount(audience.data, locale) : null;

  const review = () => {
    setTried(true);
    setDone("");
    if (!problems) setConfirming(true);
  };

  const publish = () => {
    create.mutate(
      {
        headline: headline.trim(),
        bodyMarkdown: editor.current?.getRaw() ?? body,
        attachments: files.uploadIds,
        commentsClosed: closed,
        ...(when === "later" ? { publishAt: new Date(at).toISOString() } : {}),
      },
      {
        onSuccess: () => {
          setConfirming(false);
          setDone(when === "later" ? t.scheduled(whenText) : t.published);
          setHeadline("");
          setBody("");
          setClosed(false);
          setWhen("now");
          setAt("");
          setTried(false);
          files.reset();
          editor.current?.clearMentions();
        },
      },
    );
  };

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-foreground">{t.composerHeading}</h2>
      <div className="mt-4 space-y-4">
        <Field
          label={t.headline}
          error={
            shown?.headline === "missing"
              ? t.headlineMissing
              : shown?.headline === "tooLong"
                ? t.headlineTooLong(HEADLINE_MAX)
                : undefined
          }
        >
          {(field) => (
            <>
              <Input
                {...field}
                aria-describedby={[field["aria-describedby"], counterId].filter(Boolean).join(" ")}
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
              />
              <p
                id={counterId}
                className={
                  headline.trim().length > HEADLINE_MAX
                    ? "mt-1 text-xs text-destructive"
                    : "mt-1 text-xs text-muted-foreground"
                }
              >
                {t.headlineCount(headline.trim().length, HEADLINE_MAX)}
              </p>
            </>
          )}
        </Field>

        <div>
          <p className="mb-1 block text-sm font-medium text-foreground" aria-hidden="true">
            {t.body}
          </p>
          <div className="rounded-control border border-border px-3 py-2">
            <RichTextInput
              ref={editor}
              ariaLabel={t.body}
              value={body}
              onChange={setBody}
              kind="post"
              multiline
              minHeight={160}
              autoResize
              onPasteFiles={files.addFiles}
              className="w-full rounded-sm bg-transparent text-content leading-relaxed text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-surface"
            />
          </div>
          {files.attachments.length > 0 && (
            <AttachmentTray
              attachments={files.attachments}
              onRemove={files.remove}
              onMove={files.move}
              onAltTextChange={files.setAltText}
            />
          )}
          <div className="mt-2 flex items-center gap-2">
            <AddAttachmentButton onFiles={files.addFiles} accept="image/*" />
          </div>
          {files.error && <p className="mt-1 text-xs text-destructive">{files.error}</p>}
          {shown?.body && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {t.bodyMissing}
            </p>
          )}
        </div>

        <Checkbox label={t.closeComments} checked={closed} onChange={(e) => setClosed(e.target.checked)} />

        <div className="space-y-2">
          <Segmented
            label={t.when}
            radio
            value={when}
            onChange={setWhen}
            options={[
              { value: "now", label: t.publishNow },
              { value: "later", label: t.publishLater },
            ]}
          />
          {when === "later" && (
            <Field
              label={t.time}
              error={shown?.time === "missing" ? t.timeMissing : shown?.time === "past" ? t.timePast : undefined}
            >
              {(field) => (
                <Input
                  {...field}
                  type="datetime-local"
                  value={at}
                  onChange={(e) => setAt(e.target.value)}
                  className="max-w-xs"
                />
              )}
            </Field>
          )}
        </div>

        <section aria-label={t.preview}>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t.preview}</h3>
          <div className="overflow-hidden rounded-card border border-border bg-surface" aria-hidden="true">
            <div className="flex min-h-9 items-center border-b border-border px-gutter py-1.5 text-xs font-semibold text-foreground">
              {t.title}
            </div>
            <div className="px-gutter py-3">
              <div className="flex items-center gap-2.5">
                <Avatar url={me?.avatar_template ?? null} name={me?.name ?? ""} size="sm" />
                <span className="text-sm font-semibold text-foreground">{me?.name}</span>
                <Badge tone="primary">{t.badge}</Badge>
              </div>
              {headline.trim() && (
                <p className="mt-2 text-base font-semibold text-foreground">{headline.trim()}</p>
              )}
              {body.trim() && (
                <p className="mt-2 whitespace-pre-wrap text-content leading-relaxed text-foreground">{body}</p>
              )}
              {files.attachments.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {files.attachments.map((a) =>
                    previewSrc(a) ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a local preview, not a served image
                      <img key={a.id} src={previewSrc(a)} alt="" className="h-20 w-20 rounded-md object-cover" />
                    ) : null,
                  )}
                </div>
              )}
              {closed && <p className="mt-2 text-sm text-muted-foreground">{t.commentsClosed}</p>}
            </div>
          </div>
        </section>

        {shown?.uploading && (
          <p role="alert" className="text-xs text-destructive">
            {t.uploading}
          </p>
        )}
        <div className="flex items-center gap-3">
          <Button onClick={review}>{t.publish}</Button>
          <p role="status" className="text-sm text-foreground">
            {done}
          </p>
        </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title={t.confirmTitle}
        description={
          count == null ? t.audienceLoading : when === "later" ? t.confirmLater(whenText, count) : t.confirmNow(count)
        }
        confirmLabel={t.confirmLabel(count ?? "…")}
        variant="primary"
        pending={create.isPending}
        confirmDisabled={count == null}
        onConfirm={publish}
        onCancel={() => setConfirming(false)}
      >
        {create.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(create.error, t.publishFailed)}
          </p>
        )}
      </ConfirmDialog>
    </Card>
  );
}
