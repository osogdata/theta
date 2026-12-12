import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadPost } from "@/lib/api/server-reads";
import { parsePostId } from "@/lib/postHref";
import m from "@/lib/i18n/messages/thetaNews";
import { ThetaNewsPostClient } from "./ThetaNewsPostClient";

/**
 * AN ARTICLE FROM "NYHEDER FRA THETA" (OSO-2326 v2). Public once published
 * (D7), so it is read on the server with the viewer's cookie and put in the
 * HTML. Its link preview: a drawn card with the headline, who wrote it and
 * when, and its first picture (`opengraph-image.tsx`). A site admin's
 * read of a scheduled article resolves too; anybody else's is a 404, the
 * generic card and "findes ikke".
 *
 * An id that is an ordinary post goes to that post's own page: this address
 * only ever names the blog's.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const t = m.da;
  const { id } = await params;
  const postId = parsePostId(id);
  const post = postId === null ? null : await loadPost(postId);
  const news = post?.thetaNews ? post : null;
  const title = news?.thetaNews?.headline ?? t.title;
  const description = news ? news.excerpt.slice(0, 200) || t.description : t.description;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: "Theta",
      type: "website",
      // The drawn card (`opengraph-image.tsx`): headline, byline, first picture.
      images: [{ url: `/om/nyheder/${id}/opengraph-image`, width: 1200, height: 630, alt: title }],
    },
  };
}

export default async function ThetaNewsPostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const postId = parsePostId(id);
  const post = postId === null ? null : await loadPost(postId);
  if (post && !post.thetaNews && post.permalink) redirect(post.permalink);
  return <ThetaNewsPostClient postId={postId} initialPost={post?.thetaNews ? post : null} />;
}
