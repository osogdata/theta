import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadPost } from "@/lib/api/server-reads";
import { parsePostId } from "@/lib/postHref";
import m from "@/lib/i18n/messages/thetaNews";
import { cookedToPlainText } from "@/lib/processCooked";
import { ThetaNewsPostClient } from "./ThetaNewsPostClient";

/**
 * A "NYHEDER FRA THETA" POST'S OWN PAGE (OSO-2326, D1): the post page's frame
 * and card, with its comments. Public once published (D7), so the post is
 * read on the server with the viewer's cookie, put in the HTML, and its
 * headline is the share card's title. A site admin's read of a scheduled post
 * resolves too; anybody else's is a 404, the generic card and "findes ikke".
 *
 * An id that is an ordinary post goes to that post's own page: this address
 * only ever names the blog's.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const t = m.da;
  const { id } = await params;
  const postId = parsePostId(id);
  const post = postId === null ? null : await loadPost(postId);
  const title = post?.thetaNews?.headline ?? t.title;
  const description = post?.thetaNews
    ? (post.bodyHtml ? cookedToPlainText(post.bodyHtml) : post.excerpt).slice(0, 200)
    : t.description;
  return {
    title,
    description,
    openGraph: { title, description, siteName: "Theta", type: "website", images: ["/opengraph-image"] },
  };
}

export default async function ThetaNewsPostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const postId = parsePostId(id);
  const post = postId === null ? null : await loadPost(postId);
  if (post && !post.thetaNews && post.permalink) redirect(post.permalink);
  return <ThetaNewsPostClient postId={postId} initialPost={post?.thetaNews ? post : null} />;
}
