import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadPost } from "@/lib/api/server-reads";
import { parsePostId } from "@/lib/postHref";
import m from "@/lib/i18n/messages/thetaNews";
import { firstPicture } from "@/components/thetaNews/firstPicture";
import { ThetaNewsPostClient } from "./ThetaNewsPostClient";

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://app.theta.dk";

/**
 * AN ARTICLE FROM "NYHEDER FRA THETA" (OSO-2326 v2). Public once published
 * (D7), so it is read on the server with the viewer's cookie and put in the
 * HTML. Its link preview: the headline, the excerpt and its first picture
 * (absolute, as a crawler needs it), else Theta's own card. A site admin's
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
  const picture = news ? firstPicture(news.attachments) : null;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: "Theta",
      type: "website",
      images: [picture ? { url: new URL(picture.display, BASE_URL).toString(), alt: picture.alt || title } : "/opengraph-image"],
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
