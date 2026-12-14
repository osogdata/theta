"use client";

import { useRouter } from "next/navigation";
import { isThetaError, type Post } from "@theta/api-client";
import { BackLink } from "@/components/BackLink";
import { ShareIcon } from "@/components/HeaderIcons";
import { PostShareMenu } from "@/components/PostActionRow";
import { RichContent } from "@/components/RichContent";
import { ScrollToTopOnMount } from "@/components/ScrollToTopOnMount";
import { ThetaNewsByline } from "@/components/thetaNews/ThetaNewsByline";
import { ThetaNewsManage } from "@/components/thetaNews/ThetaNewsManage";
import { articlePictures } from "@/components/thetaNews/firstPicture";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { MENTION_PILL } from "@/lib/mentionPill";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { useFeedItem } from "@/lib/hooks/useFeedItem";
import { ThetaNewsContext } from "@/lib/hooks/useGrouplessEvent";
import { useMarkOpenedRead } from "@/lib/hooks/useNotifications";
import { useSeenOnOpen } from "@/lib/hooks/useThetaNews";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import mg from "@/lib/i18n/messages/groups";
import common from "@/lib/i18n/messages/common";

/** The article's text column: about 70 characters a line. Pictures take the whole card. */
const TEXT_COLUMN = "mx-auto w-full max-w-[70ch]";

/**
 * AN ARTICLE FROM "NYHEDER FRA THETA" (OSO-2326 v2): as wide as
 * Brugervejledning, the headline as the page's h1, who and when, the body in
 * a ~70-character column with the pictures as wide as the card, then Del.
 * No reactions and no comments: an article is read, not discussed.
 *
 * Opening it reads its bell row and counts as seeing the feed's card. A site
 * admin gets headline and time, text and pictures, and delete under it.
 * Read once, not polled: an article does not change while it is read, and a
 * site admin's own edit re-reads it.
 */
export function ThetaNewsPostClient({ postId, initialPost }: { postId: number | null; initialPost: Post | null }) {
  const t = useT(m);
  const tg = useT(mg);
  const tc = useT(common);
  const router = useRouter();
  const { data: post, error, isFetching, refetch } = useFeedItem(postId ?? 0, initialPost, { live: false });
  useMarkOpenedRead(post ? { postId: post.id } : null);
  useSeenOnOpen(post);
  const news = post?.thetaNews ?? null;
  const gone = (isThetaError(error, "notFound") && !isFetching) || (post != null && !news);
  useTitle(gone ? t.title : news?.headline);

  const frame = (children: React.ReactNode) => (
    <div className="min-h-screen bg-ground">
      <div className="mx-auto max-w-6xl px-4 py-4">
        {/* In the app the native header's back button does this. */}
        <BackLink href={THETA_NEWS_PATH} className="mb-4 native:hidden">
          {t.title}
        </BackLink>
        {children}
      </div>
    </div>
  );

  if (postId === null || gone) {
    return frame(
      <>
        <ScrollToTopOnMount />
        <Card className="p-8 text-center">
          <p className="text-sm text-muted-foreground">{t.notFound}</p>
        </Card>
      </>,
    );
  }

  // A 5xx or no network is not "findes ikke" (`SinglePostClient` says why).
  if (error && !post) {
    return frame(
      <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-subtle-foreground">
        <div>{tg.postLoadFailedHeading}</div>
        <div className="text-sm">{tg.checkConnection}</div>
        <button type="button" onClick={() => refetch()} className="text-primary underline">
          {tg.tryAgain}
        </button>
      </div>,
    );
  }

  if (!post || !news) return frame(<Loader />);

  const pictures = articlePictures(post.attachments);
  return frame(
    // The blog's hidden group is never asked anything (Del's group read, the editor's scope).
    <ThetaNewsContext value>
      <Card className="px-5 py-6 sm:px-8 sm:py-10">
        <article className="space-y-6">
          <header className={`${TEXT_COLUMN} space-y-3`}>
            <h1 className="text-2xl font-bold leading-tight text-foreground sm:text-4xl">{news.headline}</h1>
            <ThetaNewsByline post={post} />
          </header>
          {/* The column holds the text AND what RichContent draws beside it
              (a link's preview card, a video), so nothing sits out at the
              card's edge while the words start further in. */}
          <div className={TEXT_COLUMN}>
            <RichContent
              density="post"
              html={post.bodyHtml}
              dismissedLinkPreviewUrl={post.dismissedLinkPreviewUrl}
              className={`text-content leading-relaxed text-foreground prose wrap-anywhere ${MENTION_PILL} [&_a]:text-primary`}
            />
          </div>
          {pictures.map((p) => (
            <figure key={p.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a served upload at its display size */}
              <img
                src={p.display}
                alt={p.alt}
                width={p.width ?? undefined}
                height={p.height ?? undefined}
                className="h-auto w-full rounded-control"
              />
            </figure>
          ))}
          {news.published && (
            <div className={`${TEXT_COLUMN} flex border-t border-border pt-4`}>
              <PostShareMenu
                share={{ path: `${THETA_NEWS_PATH}/${post.id}`, groupSlug: post.group.slug, isPublic: true }}
                triggerClassName="inline-flex min-h-11 items-center gap-2 rounded-control border border-border px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                triggerContent={
                  <>
                    <ShareIcon strokeWidth={1.5} />
                    <span>{tc.share}</span>
                  </>
                }
              />
            </div>
          )}
        </article>
      </Card>
      <ThetaNewsManage post={post} onDeleted={() => router.replace(THETA_NEWS_PATH)} />
    </ThetaNewsContext>,
  );
}
