"use client";

import { useRouter } from "next/navigation";
import type { DirectorySort } from "@/lib/grupperUrl";
import { SortMenu } from "./SortMenu";
import { ActionMenu, ActionMenuItem } from "./ui/ActionMenu";
import { Icon } from "./ui/MenuRows";
import { DOT_FILL } from "./ui/forcedColors";
import { useT } from "@/lib/i18n/client";
import { useMediaQuery } from "@/lib/hooks/useIsDesktop";
import m from "@/lib/i18n/messages/cGroup";

/** Where "Sådan virker Anbefalet" goes: under /om, where no group's slug can take it. */
export const RECOMMENDED_EXPLAINER_PATH = "/om/anbefalet";

/**
 * The sorts are the SERVER'S (§1.4) and `GroupListSort` is read out of the
 * generated document, so this list cannot offer one `GET /groups` does not
 * have. "Nærmest" is the one that is not: it is `GET /groups/near`, a list of
 * its own (`DirectorySort`).
 * The old `?sort=` was a free string the backend had to accept permissively
 * (contract bug C1) precisely because this component could send anything.
 */
const SORT_OPTIONS: { value: DirectorySort; label: "sortRecommended" | "sortLargest" | "sortNewest" | "sortNearest" }[] = [
  /**
   * THE DEFAULT IS ANBEFALET, `recommended` (OSO-1430), and it replaced "Mest
   * aktive" (`favourite`, OSO-676's favourites-then-latest-post) outright. The
   * server ranks it: how many people took part lately, how many joined, the
   * group's size, and for a signed-in reader nearness, people they know (in
   * public groups only) and their own groups last; a search puts the best
   * name matches first. Nothing is hidden, only ordered. A lively private
   * group is not ranked down for being private (the OSO-676 rule still
   * holds). The formula and its weights are the server's, published in
   * `/meta` and explained at `RECOMMENDED_EXPLAINER_PATH`.
   *
   * The client must SEND `recommended`: without `sort` the wire default is
   * still `recent_activity`. `favourite` stays in the enum as an alias the
   * server serves as Anbefalet, for installed apps and old links.
   */
  { value: "recommended", label: "sortRecommended" },
  { value: "largest", label: "sortLargest" },
  { value: "newest", label: "sortNewest" },
  { value: "nearest", label: "sortNearest" },
];

const CHECK_ICON = <path d="M20 6 9 17l-5-5" />;
const FILTER_ICON = <path d="M3 5h18l-7 8.5V19l-4 2v-7.5z" />;

/**
 * THE GROUP LIST'S ORDER, in the one sort menu (`SortMenu`).
 *
 * KUN OFFENTLIGE GRUPPER AND THE EXPLAINER (OSO-1430). On a computer
 * (Tailwind's `sm` and up) they stand beside the menu (`GrupperHead`): a box,
 * and an (i) under Anbefalet. On a phone they are rows under the orders, and
 * while Kun offentlige grupper is on, the trigger carries a dot and its name
 * says so in words. The panel is drawn only once opened, so reading the width
 * here cannot flash.
 *
 * ON A PHONE'S MAP (`orders={false}`) there is nothing to order: a filter's
 * button ("Filtrér") with only those two rows, so Kun offentlige grupper can
 * be seen and changed where it also applies. A computer's map has the box
 * beside it instead, and does not draw this.
 */
export function GroupSortMenu({
  sort,
  onChange,
  publicOnly = false,
  onPublicOnlyChange = () => {},
  orders = true,
}: {
  sort: DirectorySort;
  onChange: (sort: DirectorySort) => void;
  publicOnly?: boolean;
  onPublicOnlyChange?: (publicOnly: boolean) => void;
  /** false on a phone's map: no orders, only Kun offentlige grupper and the explainer. */
  orders?: boolean;
}) {
  const t = useT(m);
  const router = useRouter();
  // Tailwind's `sm`: from here on Kun offentlige grupper and the explainer sit beside the menu.
  const extrasInline = useMediaQuery("(min-width: 40rem)");
  const rows = (
    <>
      <ActionMenuItem checked={publicOnly} onSelect={() => onPublicOnlyChange(!publicOnly)}>
        <span className="flex items-center gap-2">
          {/* A box, ticked when on: the state is a shape, not only a colour. */}
          <span
            aria-hidden
            className={`size-4 shrink-0 rounded border flex items-center justify-center ${publicOnly ? "bg-primary border-primary text-primary-foreground" : "border-border-strong"}`}
          >
            {publicOnly && <Icon size={12}>{CHECK_ICON}</Icon>}
          </span>
          <span className="whitespace-nowrap">{t.publicOnly}</span>
        </span>
      </ActionMenuItem>
      <ActionMenuItem onSelect={() => router.push(RECOMMENDED_EXPLAINER_PATH)}>
        <span className="flex items-center gap-2">
          <span className="w-4 shrink-0" />
          <span className="whitespace-nowrap text-primary">{t.howRecommendedWorks}</span>
        </span>
      </ActionMenuItem>
    </>
  );
  // Kun offentlige grupper is on: a dot on the corner, on a phone. The name says it in words.
  const dot = publicOnly && (
    <span aria-hidden data-testid="public-only-dot" className={`sm:hidden absolute -top-1 -right-1 size-2.5 rounded-full bg-primary ring-2 ring-surface ${DOT_FILL} forced-colors:ring-[color:Canvas]`} />
  );

  if (!orders) {
    return (
      <ActionMenu
        label={publicOnly ? t.filterGroupsPublic : t.filterGroups}
        align="left"
        className="w-max"
        panelClassName="top-9 flex w-max min-w-0 flex-col"
        triggerClassName="relative inline-flex items-center gap-1.5 h-9 px-2.5 rounded-control border border-border bg-surface text-sm font-medium text-foreground transition-colors hover:bg-surface-2"
        triggerContent={
          <>
            <Icon size={15}>{FILTER_ICON}</Icon>
            {dot}
          </>
        }
      >
        {rows}
      </ActionMenu>
    );
  }
  return (
    <SortMenu
      sort={sort}
      options={SORT_OPTIONS.map((opt) => ({ value: opt.value, label: t[opt.label] }))}
      onChange={onChange}
      label={(current) => (publicOnly ? t.sortGroupsByPublic(current) : t.sortGroupsBy(current))}
      badge={dot}
    >
      {extrasInline ? undefined : rows}
    </SortMenu>
  );
}
