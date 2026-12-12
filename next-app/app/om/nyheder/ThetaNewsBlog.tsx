"use client";

import Link from "next/link";
import type { Page, PostCard } from "@theta/api-client";
import { ThetaNewsByline } from "@/components/thetaNews/ThetaNewsByline";
import { ThetaNewsComposer } from "@/components/thetaNews/ThetaNewsComposer";
import { ThetaNewsManage } from "@/components/thetaNews/ThetaNewsManage";
import { ThetaNewsSwitches } from "@/components/thetaNews/ThetaNewsSwitches";
import { firstPicture } from "@/components/thetaNews/firstPicture";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useThetaNewsList } from "@/lib/hooks/useThetaNews";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/**
 * The page below its heading (OSO-2326 v2): the member's two switches when
 * signed in, the composer for a site admin (D13), then the INDEX: one card
 * per article, newest first, a site admin's scheduled ones among them,
 * marked, with their Ret and Slet under the card.
 */
export function ThetaNewsBlog({ initialPage }: { initialPage: Page<PostCard> | null }) {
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
        <ul className="space-y-4">
          {posts.map((post) => (
            <li key={post.id}>
              <ArticleCard post={post} />
              <ThetaNewsManage post={post} />
            </li>
          ))}
        </ul>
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

/**
 * ONE ARTICLE IN THE INDEX: its first picture, the headline as the card's one
 * link (stretched over the whole card, so a tap anywhere opens it and a
 * screen reader hears one link, the headline), who and when, and the excerpt.
 */
export function ArticleCard({ post }: { post: PostCard }) {
  const news = post.thetaNews;
  if (!news) return null;
  const picture = firstPicture(post.attachments);
  return (
    <Card className="relative overflow-hidden has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-primary">
      {picture && (
        // eslint-disable-next-line @next/next/no-img-element -- a served upload at its grid size, as the feed draws them
        <img src={picture.grid} alt={picture.alt} className="aspect-[2/1] w-full object-cover" />
      )}
      <div className="space-y-2 p-5">
        <h2 className="text-lg font-semibold text-foreground">
          <Link
            href={`${THETA_NEWS_PATH}/${post.id}`}
            className="focus-visible:outline-none after:absolute after:inset-0 after:content-[''] hover:text-primary hover:underline"
          >
            {news.headline}
          </Link>
        </h2>
        <ThetaNewsByline post={post} />
        {post.excerpt && <p className="line-clamp-3 text-content leading-relaxed text-muted-foreground">{post.excerpt}</p>}
      </div>
    </Card>
  );
}
