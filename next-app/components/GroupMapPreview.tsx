"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type L from "leaflet";
import { useV1Groups, flatGroups, type GroupMapPoint } from "@/lib/hooks/useGroups";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { memberCountLabel } from "@/lib/counts";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroup";
import common from "@/lib/i18n/messages/common";
import { Loader } from "@/components/ui/Loading";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { placeListHeight, placePopover, POPOVER_MARGIN, type PopoverPlace } from "@/lib/groupMap";
import { cn } from "@/components/ui/cn";
import { GroupInitial } from "@/components/GroupInitial";
import { ParentGroupChip, ParentGroupSpoken } from "@/components/GroupCard";

/**
 * A GROUP'S PICTURE ON THE MAP: the same grey for every group, pulsing, until
 * the picture is in — then the picture fades in over it (Thea, 2026-10-23,
 * option B). A group with no picture is its initials on its own colour, as
 * everywhere else; a picture that fails to load stays the grey, still. The map's own points draw the same thing in Leaflet's HTML
 * (`pointIcon` in `GroupExploreMapInner`).
 */
function MapPicture({
  group,
  src,
  srcSet,
  cover = false,
  className,
}: {
  group: { id: number; name: string };
  src: string | null;
  srcSet?: string;
  cover?: boolean;
  className?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!src) {
    return <GroupInitial id={group.id} name={group.name} cover={cover} className={cn("font-semibold", className)} />;
  }
  return (
    <span
      aria-hidden
      className={cn(
        // No frame: a transparent one let the grey behind show round a cover (Thea, 2026-10-27).
        "relative block shrink-0 overflow-hidden bg-border",
        !loaded && !failed && "motion-safe:animate-pulse",
        className,
      )}
    >
      {!failed && <img
        src={src}
        srcSet={srcSet}
        alt=""
        loading="lazy"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={cn("absolute inset-0 size-full object-cover transition-opacity duration-200", loaded ? "opacity-100" : "opacity-0")}
      />}
    </span>
  );
}

/**
 * "GO TO THE GROUP": the one way out of a map popup into a group (Thea,
 * 2026-10-26). The card and the rows are not links themselves — a click on
 * them does nothing — so a click meant to close or to scroll never lands on a
 * group page. A link, drawn as a button with a ›; it names the group, since
 * a list holds several.
 */
function GroupOpenLink({ group }: { group: { slug: string; name: string } }) {
  const t = useT(m);
  return (
    <Link
      href={`/grupper/${group.slug}`}
      aria-label={t.openGroup(group.name)}
      title={t.openGroup(group.name)}
      className={`shrink-0 size-9 flex items-center justify-center rounded-control border border-border bg-surface text-foreground no-underline transition-colors hover:bg-surface-2 ${BUTTON_EDGE}`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="m9 6 6 6-6 6" />
      </svg>
    </Link>
  );
}

/**
 * WHAT A GROUP POINT OPENS: the group's card. The picture is the point's own
 * (already loaded, so it is there at once); the member count and privacy come
 * from the group itself, read on the click — the same cache entry its page
 * reads, so following the link costs nothing.
 */
export function GroupMapPointPreview({
  group,
  hideParent = false,
}: {
  group: GroupMapPoint;
  /** The admin's subgroup map, where every point is a child of the group being administered. */
  hideParent?: boolean;
}) {
  const locale = useLocale();
  const t = useT(m);
  const { data } = useV1Group(group.slug);
  const ancestors = hideParent ? [] : (data?.ancestors ?? []);
  return (
    <div className="w-[280px] max-w-[calc(100vw-4rem)]">
      <MapPicture
        group={group}
        src={group.imageUrl2x}
        srcSet={group.imageUrl2x && group.cardImageUrl2x ? `${group.imageUrl2x} 1x, ${group.cardImageUrl2x} 2x` : undefined}
        cover
        className="w-full aspect-[3/1] text-2xl"
      />
      {/* The › in the bottom-right corner, level with the last line. */}
      <div className="flex items-end gap-2 pl-3 pr-2 pt-2.5 pb-2">
        <div className="min-w-0 flex-1">
          {/* OSO-1377, as the grid's card. A map point does not know its parent, so the chip lands with the count. */}
          <ParentGroupChip ancestors={ancestors} className="py-0.5 mb-1" />
          <div className="text-sm font-semibold leading-snug text-foreground">{group.name}</div>
          <ParentGroupSpoken ancestors={ancestors} />
          {/* The line is there before the count is, so nothing moves when it lands. */}
          <div className="h-[1lh] text-xs text-subtle-foreground mt-0.5">
            {data && `${memberCountLabel(data.memberCount, locale)} · ${t.privacy(data.privacyLevel)}`}
          </div>
        </div>
        <GroupOpenLink group={group} />
      </div>
    </div>
  );
}

/** A row of a place's list, and the unit its height is counted in. */
// 64, not 52: a sub-group's row holds the parent's chip, its name and its count
// with room to breathe (OSO-1377), and every row is one height so the list's is
// still known from the count alone. Drawn in REM (64 px = 4rem), because every
// size inside the row is, and Udseende's larger text (OSO-1243) scales them.
const ROW_HEIGHT = 64;
const rem = (px: number) => `${px / 16}rem`;

/** How near its end a list still counts as at it, with the loader just added (the loader's own height and some). */
const LOADER_FOLLOW_PX = 80;

/**
 * WHAT A PLACE WITH SEVERAL GROUPS OPENS. Its groups share one coordinate —
 * a group stores a postnummer or a kommune, not a spot — so no zoom pulls them
 * apart, and drawing them as separate points would claim a precision they do
 * not have. They are a list instead: one request on the click, the next page
 * when the list is scrolled to its end.
 *
 * IT OPENS AT ITS FULL HEIGHT (Thea, 2026-10-26): the count on the point is
 * the length of the list, so the height is known before a group arrives —
 * up to five rows, then five and a half, the half row being the sign there is
 * more. No scrollbar; the loader turns while a page is on its way.
 */
export function GroupMapPlaceList({
  token,
  parentSlug,
  q,
  publicOnly = false,
  placeName,
  groupCount,
}: {
  token: string;
  /** Set on the admin page's subgroup map, whose counts are that group's subgroups. */
  parentSlug?: string;
  /** The page's search: the list holds the groups the place's count counted. */
  q?: string;
  /** Kun offentlige: the list holds the public groups the count counted. */
  publicOnly?: boolean;
  placeName: string;
  /** The number on the place's point. */
  groupCount: number;
}) {
  const locale = useLocale();
  const tc = useT(common);
  const t = useT(m);
  const query = useV1Groups({ location: token, hasPoint: false, ...(parentSlug ? { parent: parentSlug } : {}), ...(q ? { q } : {}), publicOnly });
  const groups = flatGroups(query.data);
  const sentinelRef = useInfiniteScrollRef(query.hasNextPage, query.isFetchingNextPage, query.fetchNextPage);
  // The loader lands below the last row, out of sight of a list scrolled to
  // its end: the list follows it down — only a reader at the end, never one
  // who has scrolled back up.
  const scrollBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = scrollBox.current;
    if (!query.isFetchingNextPage || !box) return;
    if (box.scrollHeight - box.scrollTop - box.clientHeight < LOADER_FOLLOW_PX) box.scrollTop = box.scrollHeight;
  }, [query.isFetchingNextPage]);
  // A longer list's five and a half rows, measured once they are drawn: a
  // reader's own spacing (WCAG 1.4.12) makes rows taller than ROW_HEIGHT, and
  // a box counted from it would then cut a near-whole row, not the half that
  // says there is more. Until then (and with plain 64px rows, the same) the
  // count's height.
  const list = useRef<HTMLUListElement>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  const longList = groupCount > 5 && !query.isLoading;
  // Measured again for each place and for other rows on top: the first six
  // rows' ids, not their number, as another place's list can be as long.
  const firstRows = groups.slice(0, 6).map((g) => g.id).join(" ");
  useLayoutEffect(() => {
    const ul = list.current;
    if (!longList || !ul) return;
    const sixth = ul.children[5] as HTMLElement | undefined;
    const update = () => {
      const row = sixth?.getBoundingClientRect();
      if (!row || row.height === 0) {
        // No sixth row drawn (yet): the count's height, not an old measure.
        setMeasured(null);
        return;
      }
      setMeasured(row.top - ul.getBoundingClientRect().top + row.height / 2);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    // The list and the sixth row, whose middle is the box's edge.
    const observer = new ResizeObserver(update);
    observer.observe(ul);
    if (sixth) observer.observe(sixth);
    return () => observer.disconnect();
  }, [longList, token, firstRows]);

  return (
    <div className="w-[340px] max-w-[calc(100vw-4rem)] text-foreground">
      {/* No ✕: a click anywhere closes it (`MapPopover`). */}
      <div className="px-3 h-10 flex items-center border-b border-border font-semibold text-sm leading-tight truncate">{placeName}</div>
      {/* Never taller than the map leaves room for (`--popover-room`, set by
          `MapPopover`): a short map gets a shorter list, not a cut one. Five
          rows or fewer open at their height and then grow with their rows, so
          a row a reader's own spacing (WCAG 1.4.12) made taller is never hidden
          below an edge with no scrollbar; a longer list keeps its five and a
          half rows, as drawn, and scrolls. */}
      <div
        ref={scrollBox}
        className={cn(
          "overflow-y-auto no-scrollbar overscroll-contain max-h-[calc(var(--popover-room,100vh)-2.5rem-1px)]",
          query.isLoading || groupCount > 5
            ? "h-[var(--list-h)]"
            : "min-h-[min(var(--list-h),calc(var(--popover-room,100vh)-2.5rem-1px))]",
        )}
        style={{ "--list-h": longList && measured != null ? `${measured}px` : rem(placeListHeight(groupCount, ROW_HEIGHT)) } as CSSProperties}
      >
        {query.isLoading ? (
          <Loader fill={false} className="h-full items-center" />
        ) : (
          <ul ref={list} className="px-1.5">
            {groups.map((group) => (
              // The row's height to start from: with a reader's own line and letter
              // spacing (WCAG 1.4.12) its three lines need more, and the row grows (the box scrolls).
              <li key={group.id} className="flex items-center gap-2.5 px-1.5 py-1" style={{ minHeight: rem(ROW_HEIGHT) }}>
                <MapPicture
                  group={group}
                  // The cover's square (OSO-1429); the 3:1 thumb from a server without one.
                  src={group.coverSquareUrl ?? group.coverThumbUrl}
                  srcSet={
                    group.coverSquareUrl && group.coverSquareUrl2x
                      ? `${group.coverSquareUrl} 1x, ${group.coverSquareUrl2x} 2x`
                      : group.coverThumbUrl && group.coverThumbUrl2x
                        ? `${group.coverThumbUrl} 1x, ${group.coverThumbUrl2x} 2x`
                        : undefined
                  }
                  className="size-8 rounded-full text-[0.6875rem]"
                />
                <span className="min-w-0 flex-1">
                  {/* OSO-1377: the parent's chip over the name. Not on the admin's subgroup map, where
                      every row has the same parent. */}
                  {!parentSlug && <ParentGroupChip ancestors={group.ancestors} />}
                  <span className="block text-sm font-medium truncate">{group.name}</span>
                  {!parentSlug && <ParentGroupSpoken ancestors={group.ancestors} />}
                  <span className="block text-xs text-subtle-foreground">{memberCountLabel(group.memberCount, locale)}</span>
                </span>
                <GroupOpenLink group={group} />
              </li>
            ))}
            {query.isError && (
              <li className="px-1.5 py-2 text-xs text-subtle-foreground">
                {/* Keeps the list open: a click anywhere else closes it (`MapPopover`). */}
                <button type="button" data-keeps-popover onClick={() => query.refetch()} className="text-primary underline">
                  {tc.tryAgain}
                </button>
              </li>
            )}
            {/* At the list's end the reader is waiting already: the circle at once, as the grid's (Thea, 2026-10-27). */}
            {query.isFetchingNextPage && (
              <li>
                <Loader late fill={false} label={t.loadingMoreGroups} className="py-2" />
              </li>
            )}
            {/* Only while there is more: its one pixel made a list that
                showed every group scrollable by that pixel. */}
            {query.hasNextPage && <li ref={sentinelRef} aria-hidden className="h-px" />}
          </ul>
        )}
      </div>
    </div>
  );
}

const TIP_CLASS: Record<PopoverPlace["side"], string> = {
  above: "top-full -translate-y-1/2 -translate-x-1/2 forced-colors:border-r forced-colors:border-b",
  below: "bottom-full translate-y-1/2 -translate-x-1/2 forced-colors:border-l forced-colors:border-t",
  right: "right-full translate-x-1/2 -translate-y-1/2 forced-colors:border-l forced-colors:border-b",
  left: "left-full -translate-x-1/2 -translate-y-1/2 forced-colors:border-r forced-colors:border-t",
};

/** `animate-fade-out`'s length (globals.css). */
const FADE_OUT_MS = 200;

/**
 * THE MAP'S POPUP, ours rather than Leaflet's (Thea, 2026-10-26). Leaflet's
 * always opens upward and was cut off by the map's edge; this one opens where
 * it fits (`placePopover`) and follows its point as the map moves.
 *
 * A CLICK ANYWHERE CLOSES IT — in it, on the map, on the page, on another
 * point (which then opens its own) — and so does Escape (Thea, 2026-10-26).
 * Its › still goes to the group: the link's own click goes on. Grabbing the
 * map closes it too, as the drag starts (Thea, 2026-10-27); scrolling a list
 * does not.
 *
 * It lives beside the map, not in it, so a wheel or a finger in a list
 * scrolls the list and never the map.
 */
export function MapPopover({
  map,
  latlng,
  label,
  onClose,
  focusFirst = false,
  children,
}: {
  map: L.Map;
  latlng: L.LatLng;
  label: string;
  onClose: () => void;
  /** Opened from the keyboard: its first link or button takes the focus once it is drawn. */
  focusFirst?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  // Not before it is placed: until then it is `visibility: hidden`, and a hidden element takes no focus.
  const placed = place !== null;
  useEffect(() => {
    if (focusFirst && placed) ref.current?.querySelector<HTMLElement>("a[href], button")?.focus({ preventScroll: true });
  }, [focusFirst, placed]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      // The container as drawn, not Leaflet's remembered size: the frame is
      // sized to the window after the map starts.
      const box = map.getContainer();
      const size = { x: box.clientWidth, y: box.clientHeight };
      el.style.setProperty("--popover-room", `${size.y - 2 * POPOVER_MARGIN}px`);
      const point = map.latLngToContainerPoint(latlng);
      setPlace(placePopover(size, point, { w: el.offsetWidth, h: el.offsetHeight }));
    };
    update();
    map.on("move zoom resize viewreset", update);
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      map.off("move zoom resize viewreset", update);
      observer.disconnect();
    };
  }, [map, latlng]);

  // A TINY FADE in and out (Thea, 2026-10-27): closing, it stays the fade's
  // 0.2s (`animate-fade-out`), then goes; with reduced motion, at once.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onClose, FADE_OUT_MS);
    return () => clearTimeout(timer);
  }, [leaving, onClose]);

  useEffect(() => {
    const close = () => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) onClose();
      else setLeaving(true);
    };
    // Anywhere, but a control that works inside the popup (`data-keeps-popover`:
    // the list's "Prøv igen", which would else close what it reloads).
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.("[data-keeps-popover]")) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    map.on("dragstart", close);
    // Capture: a point's own click handler runs after this one, so a click on
    // another point closes this and opens that, in that order.
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey);
    return () => {
      map.off("dragstart", close);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [map, onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      // NO FRAME (Thea, 2026-10-27): the shadow lifts it off the map. In high
      // contrast, where shadows and fills are dropped, the system's frame.
      className={`absolute z-[1000] rounded-xl forced-colors:border forced-colors:border-[CanvasText] bg-surface text-foreground shadow-lg motion-reduce:animate-none ${leaving ? "animate-fade-out pointer-events-none" : "animate-fade-in"}`}
      // Drawn once placed: never a frame in the wrong spot.
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {place && (
        <span
          aria-hidden
          className={`absolute size-3 rotate-45 bg-surface forced-colors:border-[CanvasText] ${TIP_CLASS[place.side]}`}
          style={place.side === "above" || place.side === "below" ? { left: place.tip } : { top: place.tip }}
        />
      )}
      {/* Above the tip, so the tip's inner half is hidden under the content.
          Its corners are the card's inner curve — 12px less high contrast's
          1px frame — or a sliver of the card shows between them and a picture. */}
      <div className="relative overflow-hidden rounded-[11px]">{children}</div>
    </div>
  );
}
