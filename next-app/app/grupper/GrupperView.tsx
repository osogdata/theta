"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useTitle } from "@/lib/hooks/useTitle";
import { GroupDiscovery } from "@/components/GroupDiscovery";
import { GroupExploreMap } from "@/components/GroupExploreMap";
import { GroupSortMenu, RECOMMENDED_EXPLAINER_PATH } from "@/components/GroupSortMenu";
import { GRUPPER_PUBLIC_EVENT, GRUPPER_PUBLIC_GLOBAL, GRUPPER_SEARCH_EVENT, GRUPPER_SEARCH_GLOBAL } from "@/lib/grupperSearchEvent";
import { NearestList } from "./NearestList";
import { DEFAULT_SORT, noteGrupperUrlWritten, writeGrupperUrl, type DirectorySort, type GrupperUrlState, type GrupperView as View, type MapAt, type MapOpen } from "@/lib/grupperUrl";
import { GroupCount } from "@/components/GroupCount";
import { NOT_READY_CLASS, READY_TRANSITION_CLASS } from "@/components/ui/notReady";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Loader } from "@/components/ui/Loading";
import { Segmented } from "@/components/ui/Segmented";
import { Checkbox } from "@/components/ui/Checkbox";
import { Tooltip } from "@/components/ui/Tooltip";
import { Icon } from "@/components/ui/MenuRows";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import cm from "@/lib/i18n/messages/cGroup";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { scrollBehavior } from "@/lib/scrollBehavior";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { SECTION_PAGE_TITLE } from "@/components/ui/PageHeader";

const DEFAULT_STATE: GrupperUrlState = { view: "grid", q: "", sort: DEFAULT_SORT, publicOnly: false, at: null, open: null };

/**
 * UDFORSK GRUPPER. Before it arrives, `GrupperLoading` stands in for it: its
 * head, then the loader where the groups land.
 */
export function GrupperView({ initial = DEFAULT_STATE }: { initial?: GrupperUrlState }) {
  const t = useT(m);
  useTitle(t.groupsTitle);
  const { data: currentUser, isLoading: userLoading } = useCurrentUser();
  const [view, setView] = useState<View>(initial.view);
  const [search, setSearch] = useState(initial.q);
  const q = useDebounced(search.trim(), 250);
  const [sort, setSort] = useState<DirectorySort>(initial.sort);
  // Kun offentlige (OSO-1430): the grid's and the map's alike, set in the order's menu.
  const [publicOnly, setPublicOnly] = useState(initial.publicOnly);
  const [mapAt, setMapAt] = useState<MapAt | null>(initial.at);
  const [mapOpen, setMapOpen] = useState<MapOpen>(initial.open);
  const head = useRef<HTMLDivElement>(null);

  // THE ADDRESS FOLLOWS THE PAGE, so the link can be sent. `replaceState`, not
  // a push: the back button leaves the page rather than stepping back through
  // every filter. Next keeps `useSearchParams` in step with it.
  // INSIDE THE NATIVE APP the page is the map alone (`native-embedded`): the
  // app draws the head, and its search box reaches the map as an event —
  // no reload per search. Its Kun offentlige too (OSO-1430).
  useEffect(() => {
    const sent = (window as unknown as Record<string, unknown>)[GRUPPER_SEARCH_GLOBAL];
    const sentPublic = (window as unknown as Record<string, unknown>)[GRUPPER_PUBLIC_GLOBAL];
    // After hydration, not in the first render: the server drew the search
    // its address named, and the field must hydrate on that.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (typeof sent === "string") setSearch(sent);
    if (typeof sentPublic === "boolean") setPublicOnly(sentPublic);
    const onSearch = (e: Event) => setSearch(String((e as CustomEvent<string>).detail ?? ""));
    const onPublic = (e: Event) => setPublicOnly((e as CustomEvent<unknown>).detail === true);
    window.addEventListener(GRUPPER_SEARCH_EVENT, onSearch);
    window.addEventListener(GRUPPER_PUBLIC_EVENT, onPublic);
    return () => {
      window.removeEventListener(GRUPPER_SEARCH_EVENT, onSearch);
      window.removeEventListener(GRUPPER_PUBLIC_EVENT, onPublic);
    };
  }, []);

  useEffect(() => {
    // The app keeps its own state; an address it did not navigate to would
    // only confuse its back button.
    if (document.documentElement.hasAttribute("data-native-embedded")) return;
    const next = writeGrupperUrl({ view, q, sort, publicOnly, at: mapAt, open: mapOpen });
    noteGrupperUrlWritten(next);
    if (next !== window.location.search) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${next}`);
    }
  }, [view, q, sort, publicOnly, mapAt, mapOpen]);

  return (
    <>
      <HeadCard ref={head}>
        <GrupperHead
          view={view}
          search={search}
          sort={sort}
          publicOnly={publicOnly}
          count={view === "grid" && sort === "nearest" ? null : <GroupCount q={q} publicOnly={publicOnly} unplaced={view === "map"} fluid />}
          live={{ onView: setView, onSearch: setSearch, onSort: setSort, onPublicOnly: setPublicOnly }}
          signedIn={currentUser ? true : userLoading ? undefined : false}
        />
      </HeadCard>
      {view === "grid" ? (
        sort === "nearest" ? (
          <NearestList q={q} publicOnly={publicOnly} />
        ) : (
          <GroupDiscovery q={q} sort={sort} publicOnly={publicOnly} atEnd={<ToTop head={head} />} />
        )
      ) : (
        <MapFrame>
          <GroupExploreMap q={q} publicOnly={publicOnly} at={mapAt} open={mapOpen} onMove={setMapAt} onOpen={setMapOpen} />
        </MapFrame>
      )}
    </>
  );
}

/**
 * UDFORSK GRUPPER BEFORE IT ARRIVES (`NavigationPending`, `grupper/loading.tsx`,
 * the page's Suspense fallback): its head as the frame, there at once — the
 * very head the page draws, its search, switch and order not live yet — and
 * under it nothing for a second, then the loader (2026-10-23). No data asked
 * for, nothing to type into: the page is the one that does that, once.
 */
export function GrupperLoading({ view = "grid" }: { view?: View }) {
  return (
    <>
      <HeadCard>
        <GrupperHead view={view} search="" sort={DEFAULT_SORT} />
      </HeadCard>
      {view === "grid" ? (
        <Loader />
      ) : (
        <MapFrame>
          <Loader />
        </MapFrame>
      )}
    </>
  );
}

/**
 * THE HEAD SCROLLS AWAY WITH THE RESULTS (Thea, 2026-10-27 — it stuck under
 * the site header for a day); `ToTop` brings it back.
 */
function HeadCard({ ref, children }: { ref?: React.Ref<HTMLDivElement>; children: React.ReactNode }) {
  return (
    <div ref={ref} className="native-embedded:hidden mb-4">
      {/* A phone's padding shrinks with its width, so the line of controls
          keeps to one line (see GrupperHead). */}
      <Card className="p-[clamp(12px,calc(12px_+_4_*_(100vw_-_320px)_/_70),16px)] sm:p-6">{children}</Card>
    </div>
  );
}

/**
 * BACK TO THE HEAD (Thea, 2026-10-27): once the head card is out of sight, an
 * arrow at the bottom of the window, centred over the results, scrolls to the
 * top. It sticks within the results, so it never sits over the site's footer;
 * at their end it has a row of its own, above the loader of more groups.
 * Pressed from the keyboard, the focus goes on to the search field — the
 * button itself is gone once the head is back.
 */
function ToTop({ head }: { head: React.RefObject<HTMLDivElement | null> }) {
  const t = useT(m);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const el = head.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setAway(!entry!.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [head]);
  const toTop = (e: React.MouseEvent) => {
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
    // `detail` 0: Enter or Space, not a pointer.
    if (e.detail === 0) head.current?.querySelector("input")?.focus({ preventScroll: true });
  };
  return (
    <div className="pointer-events-none sticky bottom-6 native:bottom-[calc(var(--native-dock-space)+1rem)] z-20 flex justify-center">
      <button
        type="button"
        onClick={toTop}
        aria-label={t.toTop}
        aria-hidden={!away}
        tabIndex={away ? 0 : -1}
        className={`${BUTTON_EDGE} flex size-11 items-center justify-center rounded-full border border-border bg-surface text-foreground shadow-md transition-opacity duration-200 motion-reduce:transition-none hover:bg-surface-2 ${away ? "pointer-events-auto opacity-100" : "opacity-0"}`}
      >
        {/* An arrow up to a line: to the top (Thea, 2026-10-27). */}
        <Icon size={20}>
          <path d="M5 4h14" />
          <path d="M12 20V4" />
          <path d="m6 10 6-6 6 6" />
        </Icon>
      </button>
    </div>
  );
}

/**
 * THE MAP FILLS THE WINDOW BELOW THE HEAD, so the map view needs no page
 * scroll (Thea, 2026-10-26): its height is what is left of the window under
 * its top, less the page's bottom padding. Measured, because what is above it
 * — the site header, a banner that can be closed, the head card — has no one
 * height to subtract.
 */
function MapFrame({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Inside the native app the map is the whole page: no padding below it.
    const below = document.documentElement.hasAttribute("data-native-embedded") ? 0 : 16;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      const height = `${Math.max(320, Math.floor(window.innerHeight - top - below))}px`;
      if (el.style.height !== height) el.style.height = height;
    };
    fit();
    window.addEventListener("resize", fit);
    // A banner closing above moves the map up: the page's size changes.
    const observer = new ResizeObserver(fit);
    observer.observe(document.body);
    return () => {
      window.removeEventListener("resize", fit);
      observer.disconnect();
    };
  }, []);
  return (
    // In the native app, edge to edge: the app's screen draws the frame.
    <div
      ref={ref}
      className="h-[min(600px,70vh)] rounded-card overflow-hidden border border-border native-embedded:-mx-4 native-embedded:-my-4 native-embedded:rounded-none native-embedded:border-0"
    >
      {children}
    </div>
  );
}

/**
 * The page's title, its line, "Opret gruppe", and under them the search and the
 * Gitter / Kort switch — which sit above BOTH views, so changing view leaves
 * them where they are. Without `live` the search and switch are drawn but not
 * live (`inert`); `signedIn` undefined is the session still loading, when
 * "Opret gruppe" is drawn dimmed.
 */
function GrupperHead({
  view,
  search,
  sort,
  publicOnly = false,
  count,
  live,
  signedIn,
}: {
  view: View;
  search: string;
  sort: DirectorySort;
  publicOnly?: boolean;
  /** How many groups the search finds, under the switch. */
  count?: ReactNode;
  live?: {
    onView: (view: View) => void;
    onSearch: (value: string) => void;
    onSort: (sort: DirectorySort) => void;
    onPublicOnly: (publicOnly: boolean) => void;
  };
  signedIn?: boolean;
}) {
  const t = useT(m);
  const { intercept } = useVerificationGate();
  const tc = useT(cm);
  return (
    <>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h1 className={SECTION_PAGE_TITLE}>{t.exploreGroups}</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t.exploreIntro}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0" inert={!live || undefined}>
          {/* Drawn, not pressable, while the session loads — see
              `NOT_READY_CLASS`. The same element either way, so it fades up. */}
          {signedIn !== false && (
            <Link
              href="/grupper/opret"
              // OSO-1577: read-only until verified. The sheet here, not a page they cannot use.
              onClick={(e) => {
                if (intercept()) e.preventDefault();
              }}
              aria-disabled={!signedIn || undefined}
              tabIndex={signedIn ? undefined : -1}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg ${READY_TRANSITION_CLASS} ${signedIn ? "hover:bg-primary-solid-hover" : `pointer-events-none ${NOT_READY_CLASS}`}`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              <span className="hidden sm:inline">{t.createGroup}</span>
              <span className="sm:hidden">{t.create}</span>
            </Link>
          )}
        </div>
      </div>
      {/* TWO LAYOUTS, ONE SET OF CONTROLS, put in place by `order`.
          A computer: the search and the switch, then the order and the count
          under the switch.
          A phone (Thea, 2026-10-26): the search alone — beside anything it had
          no room to type in — then ONE line: the switch, the order as its
          icon, the count. The order is the grid's; on the map there is
          nothing to order, so there the menu holds only Kun offentlige
          (OSO-1430), which applies to both, and the explainer's link.
          ON A PHONE'S MAP that button sits at the end of the search's line,
          not on the switch's: there the count has its second line ("12.345
          har ingen placering", 126px at 10px), and the switch (107px), the
          button (38px), two gaps and that would need 283px of the 262px a
          320px phone has (344 of 324 at 390px). Without the button the line
          needs 239px at 320px and 294px at 390px. The search's basis leaves
          room for the button (38px) and the widest gap (12px) only, so the
          switch cannot climb onto that line too and squeeze the field. */}
      {/* ONE LINE ON EVERY PHONE (Thea, 2026-10-26): the gaps, the switch's
          padding, the card's padding and the count's type grow straight from
          their least at 320px wide to their full size at 390px — measured to
          hold the longest count, "47.101 grupper", on one line at 320px
          (84px; with the order's button the grid's line needs 241px). */}
      <div className="flex flex-wrap items-center gap-x-[clamp(6px,calc(6px_+_6_*_(100vw_-_320px)_/_70),12px)] sm:gap-x-3 gap-y-3 sm:gap-y-1.5">
        <div className={`order-1 ${view === "map" ? "grow basis-[calc(100%_-_50px)]" : "basis-full"} sm:basis-0 sm:flex-1 min-w-0 flex`} inert={!live || undefined}>
          <SearchField value={search} onChange={live?.onSearch ?? (() => {})} />
        </div>
        <div className="order-2" inert={!live || undefined}>
          <Segmented
            label={t.view}
            options={[
              { value: "grid", label: t.grid },
              { value: "map", label: t.map },
            ]}
            value={view}
            onChange={live?.onView ?? (() => {})}
            className="shrink-0"
            optionClassName="px-[clamp(8px,calc(8px_+_6_*_(100vw_-_320px)_/_70),14px)] sm:px-3.5"
          />
        </div>
        {/* On a computer, the line break before the order and the count. */}
        <div aria-hidden className="hidden sm:block sm:order-3 sm:basis-full sm:h-0" />
        {/* On the map the same menu without the orders: Kun offentlige applies there too.
            On a phone's map it follows the search (order-1, after it in the page).
            On a computer's map it has nothing left in it (Kun offentlige stands
            beside it there), so it is not drawn. */}
        <div className={`${view === "map" ? "order-1 sm:hidden" : "order-3"} sm:order-4`} inert={!live || undefined}>
          <GroupSortMenu
            sort={sort}
            onChange={live?.onSort ?? (() => {})}
            publicOnly={publicOnly}
            onPublicOnlyChange={live?.onPublicOnly ?? (() => {})}
            orders={view === "grid"}
          />
        </div>
        {/* ON A COMPUTER, BESIDE THE MENU (Niels, 2026-11-06): the explainer
            behind an (i) while the order is Anbefalet, and Kun offentlige
            grupper as a box under every order and on the map, in the order's
            small grey type (`SortMenu`). On a phone both stay in the menu. */}
        <div className="hidden sm:flex sm:order-5 items-center gap-3" inert={!live || undefined}>
          {view === "grid" && sort === "recommended" && (
            <Tooltip label={tc.howRecommendedWorks}>
              <Link
                href={RECOMMENDED_EXPLAINER_PATH}
                aria-label={tc.howRecommendedWorks}
                className="inline-flex items-center h-9 rounded-control text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon size={15}>{INFO_ICON}</Icon>
              </Link>
            </Tooltip>
          )}
          <Checkbox
            label={tc.publicOnly}
            checked={publicOnly}
            onChange={(e) => live?.onPublicOnly(e.target.checked)}
            className="items-center text-[0.8125rem] text-muted-foreground [&_input]:mt-0"
          />
        </div>
        <div className="order-4 sm:order-6 ml-auto min-h-9 flex items-center">{count}</div>
      </div>
    </>
  );
}

const INFO_ICON = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5" />
    <path d="M12 8h.01" />
  </>
);

const SEARCH_ICON = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle-foreground pointer-events-none"
  >
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

/** The group search, with a ✕ that empties it once there is something to empty. */
function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT(m);
  const tc = useT(cm);
  return (
    <div className="relative flex-1 min-w-0">
      {SEARCH_ICON}
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // Escape empties it, as the ✕ does.
        onKeyDown={(e) => {
          if (e.key === "Escape" && value !== "") onChange("");
        }}
        placeholder={tc.searchGroups}
        aria-label={tc.searchGroups}
        // The server's own limit on a search (`q`, 100): a longer paste would
        // be refused, and read as "no groups found".
        maxLength={100}
        className="w-full border border-border bg-surface text-foreground rounded-lg pl-9 pr-10 py-2.5 h-auto text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
      />
      {value !== "" && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={t.clearSearch}
          title={t.clearSearch}
          className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-subtle-foreground hover:text-foreground hover:bg-surface-2"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      )}
    </div>
  );
}
