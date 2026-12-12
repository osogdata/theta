import { loadPost } from "@/lib/api/server-reads";
import { backendImageDataUri } from "@/lib/api/og-image";
import { parsePostId } from "@/lib/postHref";
import { formatDate } from "@/lib/dates";
import m from "@/lib/i18n/messages/thetaNews";
import { firstPicture } from "@/components/thetaNews/firstPicture";
import { NEWS_CARD_SIZE, newsCardImage } from "../newsCardImage";

export const size = NEWS_CARD_SIZE;
export const contentType = "image/png";
export const alt = m.da.title;

/**
 * An article's link preview: its headline, author and date, and its first
 * picture. What a crawler may not read (a scheduled article, an id that is
 * no article) draws the blog's own card, never the headline.
 */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const t = m.da;
  const { id } = await params;
  const postId = parsePostId(id);
  const post = postId === null ? null : await loadPost(postId);
  const news = post?.thetaNews ? post : null;
  if (!news?.thetaNews) return newsCardImage({ label: t.slimLabel.replace(/:$/, ""), title: t.title, footer: t.description, picture: null });
  const picture = firstPicture(news.attachments);
  const byline = [news.author?.name, formatDate(news.thetaNews.publishAt, "da")].filter(Boolean).join(" · ");
  return newsCardImage({
    label: t.slimLabel.replace(/:$/, ""),
    title: news.thetaNews.headline,
    footer: byline,
    picture: picture?.display.startsWith("/") ? await backendImageDataUri(picture.display) : null,
  });
}
