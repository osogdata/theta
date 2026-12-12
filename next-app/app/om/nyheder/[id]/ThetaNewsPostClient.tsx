"use client";

import { useRouter } from "next/navigation";
import { isThetaError, type Post } from "@theta/api-client";
import { BackLink } from "@/components/BackLink";
import { PostCard } from "@/components/PostCard";
import { PostPageLoading, SinglePostLayout } from "@/components/PostPageLoading";
import { ScrollToTopOnMount } from "@/components/ScrollToTopOnMount";
import { ThetaNewsManage } from "@/components/thetaNews/ThetaNewsManage";
import { Card } from "@/components/ui/Card";
import { useLoadGate } from "@/components/ui/Loading";
import { useFeedItem } from "@/lib/hooks/useFeedItem";
import { useMarkOpenedRead } from "@/lib/hooks/useNotifications";
import { useSeenOnOpen } from "@/lib/hooks/useThetaNews";
import { useTitle } from "@/lib/hooks/useTitle";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";
import mg from "@/lib/i18n/messages/groups";

/**
 * The post page's own pieces (`SinglePostLayout`, `PostCard`'s detail
 * variant, the live `useFeedItem` read) for a Nyt post (OSO-2326). No group
 * and no group box: the card's "Nyheder fra Theta" tab is the way up, as a
 * group post's group tab is (CONVENTIONS "One back arrow"). Opening it reads
 * its notifications and counts as seeing the feed card (D8).
 */
export function ThetaNewsPostClient({ postId, initialPost }: { postId: number | null; initialPost: Post | null }) {
  const t = useT(m);
  const tg = useT(mg);
  const router = useRouter();
  const { data: post, error, isFetching, isFetchedAfterMount, refetch } = useFeedItem(postId ?? 0, initialPost);
  const gate = useLoadGate(!!post, { once: true });
  useMarkOpenedRead(post ? { postId: post.id } : null);
  useSeenOnOpen(post);
  const gone = (isThetaError(error, "notFound") && !isFetching) || (post != null && !post.thetaNews);
  useTitle(gone ? t.title : post?.thetaNews?.headline);

  if (postId === null || gone) {
    return (
      <SinglePostLayout back={<BackLink href={THETA_NEWS_PATH}>{t.title}</BackLink>}>
        <ScrollToTopOnMount />
        <Card className="p-8 text-center">
          <p className="text-sm text-muted-foreground">{t.notFound}</p>
        </Card>
      </SinglePostLayout>
    );
  }

  // A 5xx or no network is not "findes ikke" (`SinglePostClient` says why).
  if (error && !post) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-subtle-foreground">
        <div>{tg.postLoadFailedHeading}</div>
        <div className="text-sm">{tg.checkConnection}</div>
        <button type="button" onClick={() => refetch()} className="text-primary underline">
          {tg.tryAgain}
        </button>
      </div>
    );
  }

  if (!post || !gate.show) return <PostPageLoading />;

  return (
    <SinglePostLayout className={gate.fade ? "animate-arrive" : undefined}>
      <PostCard
        post={{ ...post, comments: [] }}
        variant="detail"
        showGroup
        highlightOnPage
        freshAfterMount={isFetchedAfterMount && !error}
        allowAnonymousComments={false}
      />
      <ThetaNewsManage post={post} onDeleted={() => router.replace(THETA_NEWS_PATH)} />
    </SinglePostLayout>
  );
}
