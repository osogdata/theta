"use client";

import { use, useState } from "react";
import Link from "next/link";
import { mediaAttachments, readyAttachments } from "@/lib/attachments";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useV1GroupAttachments, type GroupAttachment } from "@/lib/hooks/useGroups";
import { useTitle } from "@/lib/hooks/useTitle";
import { Avatar } from "@/components/ui/Avatar";
import { TimeAgo } from "@/components/TimeAgo";
import { ImageLightbox } from "@/components/ImageLightbox";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import mi from "@/lib/i18n/messages/cImage";
import { GifCell, isGif } from "@/components/ui/Gif";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { withAltText } from "@/lib/altText";
import { GroupTabHeading } from "@/components/GroupTabHeading";

/**
 * THE GALLERY IS ATTACHMENTS NOW, NOT POSTS-WITH-IMAGES
 *
 * `GET /theta/groups/:id/media` answered a list of POSTS, each carrying an
 * `images[]` array, so this page drew one square tile per post with a 1/2/4-up
 * mosaic inside it and a "+N" overlay. `GET /groups/{ref}/attachments` answers
 * the attachments themselves — cursor-paged, one row per image — because a
 * gallery is a grid of pictures and the post grouping was an artefact of how
 * the legacy query was written.
 *
 * WHAT THAT BUYS, beyond the shape: every row carries REAL `renditions`, so
 * the grid stops downloading full-size originals to draw thumbnails. The old
 * `thumbnail_url` was the same file at a different query string on the ones
 * that had no rendition at all.
 *
 * `postId` is the ROOT post (quirk G6), so an image attached to a comment
 * still links to the thread it is in.
 *
 * THE URLS MAY BE SIGNED and are therefore never persisted — they live in the
 * in-memory query cache for this page's life and nowhere else.
 *
 * VIDEO IS IN THE GALLERY, AND IT IS NOT A LIGHTBOX SLIDE (OSO-477)
 *
 * `GET /groups/{ref}/attachments` has always answered images AND video; this
 * page asked for `kind=image` and so hid every clip in the group, including
 * the ones that play perfectly well inside the post.
 *
 * A VIDEO TILE LINKS TO THE POST instead of opening the lightbox. The lightbox
 * is a strip of `string[]` image URLs shared with `PostCard`, `CommentItem`
 * and the DM thread; teaching it to hold a `<video>` — its own play state, its
 * own undecodable dead end, arrow keys that skip past a playing clip — is a
 * change to a shared primitive that four other surfaces would carry, for a
 * player `VideoPlayer` already implements on the post page the tile links to.
 * So the tile is a link, and the clip plays where it lives. If the gallery
 * later wants inline playback, that is a deliberate change to `ImageLightbox`,
 * not a fork of it here.
 *
 * THE LIGHTBOX INDEX IS THE POSITION AMONG IMAGES, not among tiles. Videos are
 * interleaved by date, so passing the tile's own index would open the wrong
 * picture the moment a clip sorts before it.
 */
function GallerySidebar({
  attachment,
  groupSlug,
}: {
  attachment: GroupAttachment;
  groupSlug: string;
}) {
  const t = useT(m);
  return (
    <div className="px-4 pt-4 pb-3 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
      <div className="flex items-center gap-2.5">
        <Avatar
          url={attachment.author?.avatar.medium ?? null}
          name={attachment.author?.name ?? t.anonymous}
          size="sm"
        />
        <div>
          <p className="font-semibold text-sm text-foreground">
            {attachment.author?.name ?? t.anonymous}
          </p>
          <TimeAgo date={attachment.createdAt} />
        </div>
      </div>

      {attachment.postTitle && (
        <div className="mt-3">
          <h3 className="font-semibold text-foreground mb-1">{attachment.postTitle}</h3>
        </div>
      )}

      {/* `Link`, not a raw `<a>`: this is an internal route, and a bare anchor
          tears the whole app down and rebuilds it — losing the React Query
          cache, the scroll position and roughly a second. The video tile a few
          lines up already navigated to THIS EXACT URL through `next/link`, so
          the two halves of one screen behaved differently depending on which
          you clicked. */}
      <Link
        href={`/grupper/${groupSlug}/opslag/${attachment.postId}`}
        className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline transition-colors"
      >
        {t.goToPost}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="9 18 15 12 9 6" />
        </svg>
      </Link>
    </div>
  );
}

/**
 * A clip in the grid: the transcode job's poster still, with a play badge.
 *
 * THE POSTER IS ALLOWED TO BE MISSING, and that is not an edge case — the
 * backfill of videos uploaded before the transcoder landed was deliberately
 * dropped (OSO-426, slice 8), so `posterUrl` for those rows is a URL that
 * 404s rather than a `null` we could branch on before rendering. Both cases
 * land on the same tile: a plain ground with the badge on it. A video with no
 * still is still unmistakably a video, and that beats a broken-image glyph or
 * hiding the clip a second time.
 */
function VideoTile({
  attachment,
  onOpen,
}: {
  attachment: GroupAttachment;
  onOpen: () => void;
}) {
  const t = useT(m);
  const [posterFailed, setPosterFailed] = useState(false);
  const poster = posterFailed ? null : attachment.posterUrl;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="block w-full h-full relative bg-surface-2 hover:opacity-90 transition-opacity"
    >
      {poster && (
        <img
          src={poster}
          alt=""
          className="w-full h-full object-cover"
          onError={() => setPosterFailed(true)}
        />
      )}
      {/* The badge sits on the poster when there is one and on the bare ground
          when there is not, so both read as "this is a clip, it plays". */}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="w-11 h-11 rounded-full bg-black/55 text-white flex items-center justify-center">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        </span>
      </span>
      <span className="sr-only">{t.playVideo(attachment.filename)}</span>
    </button>
  );
}

export default function GalleryPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const t = useT(m);
  const ti = useT(mi);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.galleryTitle(group.name) : undefined);

  // No `kind`: the endpoint answers images AND video, which is what a gallery is.
  const query = useV1GroupAttachments(slug);
  // READY ONES ONLY (OSO-490). A tile is a picture of a file, and a video the
  // worker is still encoding has none — the server hands one to nobody but its
  // author, and a grid cell over a null url is a broken-image glyph. Slice 4
  // gives the author a real "behandles" tile; this keeps them out until then.
  const attachments = readyAttachments(
    query.data?.pages.flatMap((page) => page.items) ?? [],
  );
  // ONE LIST FOR TILES AND LIGHTBOX. These used to be two — the grid drew every
  // attachment while the lightbox took images only — so a clip between two
  // photos put the two indices out of step and opened the wrong picture
  // (OSO-477). Now the lightbox plays video too (OSO-493), so tile order IS
  // lightbox order and the second list is gone.
  const media = mediaAttachments(attachments);
  const mediaIndex = new Map(media.map((a, i) => [a.id, i]));
  // The uploader's description after the place, when there is one (OSO-1339).
  const imageLabel = (a: GroupAttachment) =>
    withAltText(ti.showImage((mediaIndex.get(a.id) ?? 0) + 1, mediaIndex.size), a.altText);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const arrival = useLoadGate(!query.isLoading, { once: true });

  // Never a blank between the route's loader and the page's.
  if (!group) return <Loader />;
  if (!arrival.show) return <Loader />;

  return (
    <div className={`space-y-4${arrival.fade ? " animate-arrive" : ""}`}>
      <GroupTabHeading tab="tabGallery" />
      <p className="text-sm text-subtle-foreground px-1">
        {t.galleryIntro}
      </p>

      {!query.isLoading && attachments.length === 0 && (
        <div className="text-center text-subtle-foreground py-12">
          {t.noMediaYet}
        </div>
      )}

      {attachments.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {attachments.map((attachment) => (
            <div key={attachment.id}>
              <div className="aspect-square rounded-lg bg-muted overflow-hidden">
                {attachment.kind === "video" ? (
                  <VideoTile
                    attachment={attachment}
                    onOpen={() => setLightbox(mediaIndex.get(attachment.id) ?? 0)}
                  />
                ) : isGif(attachment) ? (
                  // Its own pause button beside the one that opens it (WCAG 2.2.2).
                  <GifCell
                    src={attachment.renditions?.grid ?? attachment.url}
                    className="relative w-full h-full"
                    imgClassName="w-full h-full object-cover"
                    label={imageLabel(attachment)}
                    onOpen={() => setLightbox(mediaIndex.get(attachment.id) ?? 0)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setLightbox(mediaIndex.get(attachment.id) ?? 0)}
                    aria-label={imageLabel(attachment)}
                    className="block w-full h-full hover:opacity-90 transition-opacity"
                  >
                    {/* The GRID rendition, not the original. */}
                    <img
                      src={attachment.renditions?.grid ?? attachment.url}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-1.5 px-0.5">
                <Avatar
                  url={attachment.author?.avatar.small ?? null}
                  name={attachment.author?.name ?? t.anonymous}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground truncate">
                    {attachment.author?.name ?? t.anonymous}
                  </p>
                  <TimeAgo date={attachment.createdAt} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {query.hasNextPage && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            className="rounded-lg border border-border-strong px-4 py-2 text-sm font-medium text-foreground hover:bg-surface-2 transition-colors disabled:opacity-50"
          >
            {query.isFetchingNextPage ? t.loadingMore : t.showMore}
          </button>
        </div>
      )}

      {lightbox !== null && media[lightbox] && (
        <ImageLightbox
          items={media}
          initialIndex={lightbox}
          onClose={() => setLightbox(null)}
          sidebar={<GallerySidebar attachment={media[lightbox]} groupSlug={slug} />}
        />
      )}
    </div>
  );
}
