"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import type { AdminReportedContent } from "@/lib/api/contentReports";
import { mediaAttachments, readyAttachments } from "@/lib/attachments";
import { describable } from "@/lib/altText";
import { ImageLightbox, LightboxThumb } from "@/components/ImageLightbox";
import { AttachedFiles } from "@/components/AttachedFiles";
import { unlinkHashtags } from "@/components/PostHtml";
import { TimeAgo } from "@/components/TimeAgo";
import { personNameIn } from "@/app/beskeder/participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/staffVerdicts";
import mi from "@/lib/i18n/messages/cImage";
import illegalMessages from "@/lib/i18n/messages/illegalReport";
import { ContentReportVerdict } from "./ContentReportVerdict";

const CHIP = "rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground";

/**
 * ONE REPORTED POST OR COMMENT on `/admin/reports`, with every report on it:
 * where it is and who wrote it, what was reported (the copy taken with the
 * report, cut at six lines with "Vis mere"), its pictures as they are now
 * (thumbnails that open the lightbox, with what each is said to show), the
 * reports newest first, and Theta's verdict.
 */
export function ReportedContentCard({ item }: { item: AdminReportedContent }) {
  const t = useT(m);
  const ti = useT(illegalMessages);
  const name = personNameIn(useLocale());
  const comment = item.kind === "comment";

  return (
    <article aria-labelledby={`reported-${item.postId}`} className="space-y-3">
      <div>
        <h4 id={`reported-${item.postId}`} className="font-semibold text-sm text-foreground">
          {comment ? t.commentIn(item.group.name) : t.postIn(item.group.name)}
        </h4>
        <div className="flex flex-wrap items-center gap-2 text-xs mt-1">
          <span className={CHIP}>{t.state(item.contentState)}</span>
          {item.state !== "open" && <span className={CHIP}>{t.closed(item.state)}</span>}
          <span className="text-subtle-foreground">
            {item.author ? t.author(name(item.author)) : t.anonymousAuthor}
          </span>
        </div>
      </div>

      <Preview item={item} />

      <Link href={item.permalink} className="inline-block text-xs font-medium text-primary hover:underline">
        {comment ? ti.openComment : ti.openPost}
      </Link>

      <section aria-labelledby={`reports-of-${item.postId}`}>
        <h5 id={`reports-of-${item.postId}`} className="text-xs font-medium text-subtle-foreground mb-1">
          {t.reportCount(item.reports.length)}
        </h5>
        <ul className="space-y-2">
          {item.reports.map((report) => (
            <li key={report.id} className="text-sm">
              <p className="text-foreground">
                {t.reportBy(name(report.reportedBy), ti.category(report.category))}
              </p>
              <p className="text-xs text-subtle-foreground">
                <TimeAgo date={report.createdAt} />
                {report.status !== "pending" && (
                  <>
                    {" · "}
                    {report.status === "dismissed" ? t.closed("dismissed") : t.closed(report.outcome ?? "deleted")}
                  </>
                )}
              </p>
              {report.text && (
                <p className="italic text-muted-foreground whitespace-pre-wrap break-words">{report.text}</p>
              )}
              {report.note && <p className="text-xs text-muted-foreground">{t.noteShown(report.note)}</p>}
              {report.reply && <p className="text-xs text-muted-foreground">{t.replyShown(report.reply)}</p>}
            </li>
          ))}
        </ul>
      </section>

      <ContentReportVerdict item={item} />
    </article>
  );
}

/** What was reported: the copy's title and text, cut at six lines, and the pictures as they are now. */
function Preview({ item }: { item: AdminReportedContent }) {
  const t = useT(m);
  const ti = useT(mi);
  const body = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const media = readyAttachments(mediaAttachments(item.attachments));
  const html = item.snapshot?.bodyHtml;

  useLayoutEffect(() => {
    const el = body.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [html, expanded]);

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-subtle-foreground">{t.reported}</p>
      {item.snapshot ? (
        <div className="text-sm text-foreground bg-surface rounded-lg p-3 border border-border">
          {item.snapshot.title && <p className="font-semibold mb-1">{item.snapshot.title}</p>}
          <div
            id={`reported-body-${item.postId}`}
            ref={body}
            /* The post's own sanitized HTML, as ModerationQueue shows it. */
            className={`prose prose-sm dark:prose-invert prose-p:my-1 prose-headings:my-2 theta-emoji-scale break-words ${
              expanded ? "" : "line-clamp-6"
            }`}
            dangerouslySetInnerHTML={{ __html: unlinkHashtags(item.snapshot.bodyHtml) }}
          />
          {(overflows || expanded) && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={`reported-body-${item.postId}`}
              onClick={() => setExpanded((v) => !v)}
              className="mt-1 text-xs font-medium text-primary hover:underline"
            >
              {expanded ? t.showLess : t.showMore}
            </button>
          )}
        </div>
      ) : (
        <p className="text-sm text-subtle-foreground">{t.noCopy}</p>
      )}

      {media.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {media.map((a, i) => (
            <button
              key={a.id}
              type="button"
              aria-label={(a.kind === "video" ? ti.playVideo : ti.showImage)(i + 1, media.length)}
              onClick={() => setLightbox(i)}
              className="w-24 h-24 rounded-lg overflow-hidden border border-border hover:opacity-90"
            >
              <LightboxThumb item={a} />
            </button>
          ))}
        </div>
      )}
      {media.some((a) => describable(a.kind) && a.altText) && (
        <ul className="space-y-1">
          {media.map((a, i) =>
            describable(a.kind) && a.altText ? (
              <li key={a.id} className="text-xs text-muted-foreground wrap-anywhere">
                <span className="font-medium text-foreground">
                  {a.kind === "video" ? t.videoDescription(i + 1) : t.pictureDescription(i + 1)}
                </span>{" "}
                {a.altText}
              </li>
            ) : null,
          )}
        </ul>
      )}
      <AttachedFiles attachments={item.attachments} gap="" />
      {lightbox !== null && media[lightbox] && (
        <ImageLightbox
          items={media}
          initialIndex={lightbox}
          onClose={() => setLightbox(null)}
          sidebar={(i: number) =>
            media[i]?.altText ? <p className="p-4 text-sm text-muted-foreground">{media[i]!.altText}</p> : null
          }
        />
      )}
    </div>
  );
}
