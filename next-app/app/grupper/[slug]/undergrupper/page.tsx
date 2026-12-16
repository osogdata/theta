"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useV1Groups, flatGroups } from "@/lib/hooks/useGroups";
import { memberCountLabel } from "@/lib/counts";
import { useTitle } from "@/lib/hooks/useTitle";
import { useDebounced } from "@/lib/hooks/useDebounced";
import type { Group } from "@theta/api-client";
import { Input } from "@/components/ui/Input";
import { LoadGate, Loader, useLoadGate } from "@/components/ui/Loading";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import { cookedToPlainText } from "@/lib/processCooked";
import tree from "@/lib/i18n/messages/cSubGroupTree";
import subGroupMessages from "@/lib/i18n/messages/cSubGroups";
import { CreateSubGroupForm } from "@/components/SubGroups";
import { GroupTabHeading } from "@/components/GroupTabHeading";

/**
 * `/theta/groups/:id/sub-groups` was a route; it is `?parent=` on the groups
 * collection now (§2.14), so both lists below are the same hook with a
 * different `limit` — and the offset pager, its `meta.total` and its
 * `meta.has_more` are gone with it (D4). The "N undergrupper" headline is the
 * PARENT'S OWN `subGroupCount`, which is on the group document, so it no
 * longer needs a COUNT(*) riding alongside the page.
 */
// Above this many sub-groups the page switches to a searchable, paginated grid;
// at or below it the simple full list is fine.
const ADVANCED_THRESHOLD = 4;
const PAGE_SIZE = 24;
/** A sub-group's own sub-groups shown under its card (OSO-1509). */
const NESTED_LIMIT = 10;

function SubGroupCard({ group, parentName }: { group: Group; parentName: string }) {
  const locale = useLocale();
  const tt = useT(tree);
  return (
    <Link
      href={`/grupper/${group.slug}`}
      className="flex items-center gap-3 p-3 rounded-lg border border-border hover:bg-surface-2 transition-colors"
    >
      {group.coverImageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={group.coverSquareUrl2x ?? group.coverImageUrl} alt="" className="w-12 h-12 rounded-lg object-cover shrink-0" />
      ) : (
        <div className="w-12 h-12 rounded-lg bg-violet-400 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        <h3 className="font-medium text-foreground text-sm truncate">{group.name}</h3>
        {group.descriptionHtml && (
          <p className="text-xs text-muted-foreground line-clamp-1">{cookedToPlainText(group.descriptionHtml)}</p>
        )}
        <p className="text-xs text-subtle-foreground mt-0.5">{memberCountLabel(group.memberCount, locale)}</p>
        {/* D11: a members-only sub-group says so, in its parent's list. */}
        {group.audience === "members_only" && (
          <p className="text-xs text-subtle-foreground">{tt.membersOnlyMarker(parentName)}</p>
        )}
      </div>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-subtle-foreground shrink-0">
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </Link>
  );
}

/**
 * A sub-group's own sub-groups, as smaller rows under its card (OSO-1509).
 * Groups nest three levels (`MAX_GROUP_DEPTH`), so this is the one level left,
 * and it asks only for a card whose group has some. What the server lists to
 * the viewer, nothing more; past one page, a link to that group's own tab.
 */
function NestedSubGroups({ group }: { group: Group }) {
  const locale = useLocale();
  const t = useT(m);
  const query = useV1Groups({ parent: group.slug, sort: "newest", limit: NESTED_LIMIT });
  const children = flatGroups(query.data).slice(0, NESTED_LIMIT);
  if (children.length === 0) return null;
  return (
    <ul className="ml-6 mt-1 space-y-0.5 border-l border-border pl-2">
      {children.map((child) => (
        <li key={child.id}>
          <Link
            href={`/grupper/${child.slug}`}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2 transition-colors"
          >
            <span className="min-w-0 flex-1 truncate text-foreground">{child.name}</span>
            <span className="shrink-0 text-xs text-subtle-foreground">{memberCountLabel(child.memberCount, locale)}</span>
          </Link>
        </li>
      ))}
      {query.hasNextPage && (
        <li>
          <Link href={`/grupper/${group.slug}/undergrupper`} className="block px-2 py-1.5 text-xs text-primary hover:underline">
            {t.showMore}
          </Link>
        </li>
      )}
    </ul>
  );
}

function CardGrid({ groups, parentName }: { groups: Group[]; parentName: string }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {groups.map((sg) => (
        <div key={sg.id}>
          <SubGroupCard group={sg} parentName={parentName} />
          {sg.subGroupCount > 0 && <NestedSubGroups group={sg} />}
        </div>
      ))}
    </div>
  );
}

// Simple full list for parent groups with only a handful of sub-groups.
function SimpleList({ parent, parentName, canCreate }: { parent: string; parentName: string; canCreate: boolean }) {
  const t = useT(m);
  const ts = useT(subGroupMessages);
  const query = useV1Groups({ parent, sort: "newest" });
  const subGroups = flatGroups(query.data);
  const arrival = useLoadGate(!query.isLoading);
  if (!arrival.show) return <Loader />;
  return (
    <div className={arrival.fade ? "animate-arrive" : undefined}>
      {subGroups.length === 0 ? (
        // OSO-1506: an admin is told what the button above is for.
        <div className="text-center text-subtle-foreground py-12">{canCreate ? ts.noneYet : t.noSubGroupsYet}</div>
      ) : (
        <CardGrid groups={subGroups} parentName={parentName} />
      )}
    </div>
  );
}

// Searchable, paginated grid for parent groups with many sub-groups.
function AdvancedList({ parent, parentName, total }: { parent: string; parentName: string; total: number }) {
  const t = useT(m);
  const [searchInput, setSearchInput] = useState("");
  const search = useDebounced(searchInput, 250).trim();

  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useV1Groups({
    parent,
    q: search || undefined,
    sort: "newest",
    limit: PAGE_SIZE,
  });

  const groups = flatGroups(data);
  // The search field comes with the first list; a search reloads only the list.
  const arrival = useLoadGate(!isLoading, { once: true });
  if (!arrival.show) return <Loader />;

  return (
    <div className={`space-y-3${arrival.fade ? " animate-arrive" : ""}`}>
      <div className="relative">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle-foreground">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <Input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={t.searchSubGroups}
          className="w-full rounded-lg border border-border bg-surface pl-9 pr-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        />
      </div>

      {/* NO `meta.total` UNDER A SEARCH (D4). A filtered collection has no
          count to report without a second query, so the headline states what
          is actually known: how many sub-groups the parent has, and — while
          searching — how many of them are on screen. */}
      <p className="text-xs text-subtle-foreground">
        {search
          ? t.matchCount(groups.length, !!hasNextPage)
          : t.subGroupCount(total)}
      </p>

      <LoadGate ready={!isLoading}>
        {() => groups.length === 0 ? (
        <div className="text-center text-subtle-foreground py-12">{t.noSubGroupsMatch(search)}</div>
      ) : (
        <>
          <CardGrid groups={groups} parentName={parentName} />
          {hasNextPage && (
            <div className="flex justify-center pt-2">
              <button
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                className="rounded-lg border border-border-strong px-4 py-2 text-sm font-medium text-foreground hover:bg-surface-2 transition-colors disabled:opacity-50"
              >
                {isFetchingNextPage ? t.loadingMore : t.showMore}
              </button>
            </div>
          )}
        </>
      )}
      </LoadGate>
    </div>
  );
}

export default function SubGroupsPage({ params }: { params: Promise<{ slug: string }> }) {
  const t = useT(m);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.subGroupsTitle(group.name) : undefined);

  // Never a blank between the route's loader and the page's.
  if (!group) return <Loader />;

  const count = group.subGroupCount;

  return (
    <div className="max-w-3xl mx-auto">
      <GroupTabHeading tab="tabSubgroups" />
      {group.can.createSubGroup && <CreateSubGroup group={group} />}
      {count > ADVANCED_THRESHOLD ? (
        <AdvancedList parent={slug} parentName={group.name} total={count} />
      ) : (
        <SimpleList parent={slug} parentName={group.name} canCreate={group.can.createSubGroup} />
      )}
    </div>
  );
}

/**
 * "+ Opret undergruppe" on the tab itself (OSO-1506), for whoever may hang a
 * sub-group here (`can.createSubGroup`, what `POST /groups` checks): the admin
 * page's form, opened in place. Made, the lists refetch (`useCreateGroup`).
 */
function CreateSubGroup({ group }: { group: Group }) {
  const t = useT(subGroupMessages);
  const [open, setOpen] = useState(false);
  // Closed (Annullér, or made): the caret goes back to the button, which had it.
  const [returnFocus, setReturnFocus] = useState(false);
  if (open) {
    return (
      <div className="mb-4">
        <CreateSubGroupForm
          parentId={group.id}
          parentName={group.name}
          onClose={() => {
            setReturnFocus(true);
            setOpen(false);
          }}
        />
      </div>
    );
  }
  return (
    <div className="mb-3 flex justify-end">
      <button
        type="button"
        autoFocus={returnFocus}
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline transition-colors"
      >
        {t.addSubGroup}
      </button>
    </div>
  );
}
