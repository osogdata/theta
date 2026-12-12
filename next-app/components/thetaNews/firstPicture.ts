import type { Attachment } from "@theta/api-client";
import { readyAttachments } from "@/lib/attachments";

export interface ArticlePicture {
  id: number;
  /** The grid rendition: the index card's picture. */
  grid: string;
  /** The display rendition: the article's own, drawn wide. */
  display: string;
  alt: string;
  width: number | null;
  height: number | null;
}

/**
 * AN ARTICLE'S PICTURES (OSO-2326): its ready images in the order the writer
 * put them. The first is the index card's picture and the link preview's.
 */
export function articlePictures(attachments: readonly Attachment[]): ArticlePicture[] {
  return readyAttachments(attachments.filter((a) => a.kind === "image")).map((a) => ({
    id: a.id,
    grid: a.renditions?.grid ?? a.url,
    display: a.renditions?.display ?? a.url,
    alt: a.altText ?? "",
    width: a.width,
    height: a.height,
  }));
}

export function firstPicture(attachments: readonly Attachment[]): ArticlePicture | null {
  return articlePictures(attachments)[0] ?? null;
}
