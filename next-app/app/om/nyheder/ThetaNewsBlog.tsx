"use client";

import type { Page, PostCard as V1PostCard } from "@theta/api-client";
import { PostCard } from "@/components/PostCard";
import { ThetaNewsComposer } from "@/components/thetaNews/ThetaNewsComposer";
import { ThetaNewsManage } from "@/components/thetaNews/ThetaNewsManage";
import { ThetaNewsSwitches } from "@/components/thetaNews/ThetaNewsSwitches";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useThetaNewsList } from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/**
 * The blog below its heading (OSO-2326): the member's switches when signed in
 * (D12), the composer for a site admin (D13), and the posts, newest first,
 * a site admin's scheduled ones among them, marked, with Ret and Slet.
 */
export function ThetaNewsBlog({ initialPage }: { initialPage: Page<V1PostCard> | null }) {
  const t = useT(m);
  const { data: user } = useCurrentUser();
  const list = useThetaNewsList(initialPage);
  const posts = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      {user && (
        <Card className="px-6 py-2">
          <ThetaNewsSwitches />
        </Card>
      )}
      {user?.admin && <ThetaNewsComposer />}
      {list.isPending ? (
        <Loader />
      ) : posts.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          {list.isError ? t.loadFailed : t.empty}
        </Card>
      ) : (
        <div className="space-y-4">
          {posts.map((post) => (
            <article key={post.id} aria-label={post.thetaNews?.headline}>
              <PostCard post={post} allowAnonymousComments={false} />
              <ThetaNewsManage post={post} />
            </article>
          ))}
        </div>
      )}
      {list.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            {t.showMore}
          </Button>
        </div>
      )}
    </>
  );
}
