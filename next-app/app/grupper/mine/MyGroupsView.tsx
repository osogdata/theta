"use client";

import Link from "next/link";
import { useState } from "react";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { memberCountLabel } from "@/lib/counts";
import { useTitle } from "@/lib/hooks/useTitle";
import { Input } from "@/components/ui/Input";
import { MyGroupsSearchField } from "@/components/PageLoading";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";
import { GroupInitial } from "@/components/GroupInitial";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { SECTION_PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * MINE GRUPPER. Before it arrives, `MyGroupsLoading` stands in for it: its
 * head, then the loader where the list lands.
 */
export function MyGroupsView() {
  const locale = useLocale();
  const t = useT(m);
  useTitle(t.myGroups);
  const { data: groups, isLoading } = useMyGroups();
  const gate = useLoadGate(!isLoading, { once: true });
  const waiting = !gate.show;
  const [search, setSearch] = useState("");

  /**
   * FILTERED HERE, NOT BY THE SERVER, AND SO NOT DEBOUNCED EITHER.
   *
   * `useMyGroups` has already walked every page of the viewer's memberships
   * into one array — that is its whole shape — so this is a substring test over
   * a list bounded by how many groups one person joined. `?q=` would be a
   * request per keystroke for an answer already in memory, and the debounce the
   * other search screens carry exists to pay for that request.
   *
   * Case-blind and a substring, not a prefix — "klub" has to find
   * "Bogklubben", which is the search a member of fourteen groups is actually
   * typing. `toLocaleLowerCase("da")` rather than `toLowerCase()` because the
   * names being matched are Danish; it is the same call `lib/botAddress.ts`
   * makes for the same reason.
   */
  const query = search.trim().toLocaleLowerCase("da");
  const all = groups ?? [];

  // In the viewer's own order — the one they set in the side menu.
  const matches = query
    ? all.filter((group) => group.name.toLocaleLowerCase("da").includes(query))
    : all;

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <MyGroupsHead />

      {/* Under the title nothing for a second, then the loader; then the
          search and the list, fading in together (2026-10-23). */}
      {waiting ? (
        <Loader />
      ) : (
        <div className={cn("space-y-4", gate.fade && "animate-arrive")}>
          {/* Kept simple: this was gated on a `SEARCH_THRESHOLD` of five that
              nobody asked for, which then needed a second clause to stop the
              field vanishing with a query still in it. "Is there a list" is
              the whole question — and it makes that bug unreachable rather
              than patched. */}
          {all.length > 0 && (
            <MyGroupsSearchField>
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.searchMyGroupsPlaceholder}
                aria-label={t.searchMyGroups}
                className="pl-9"
              />
            </MyGroupsSearchField>
          )}

          {matches.length > 0 && (
            <Card className="overflow-hidden">
              {matches.map((group) => (
                <Link
                  key={group.id}
                  href={`/grupper/${group.slug}`}
                  className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2 transition-colors border-b border-border last:border-b-0"
                >
                  {group.coverImageUrl ? (
                    <img
                      src={group.coverSquareUrl2x ?? group.coverImageUrl}
                      alt=""
                      className="w-12 h-12 rounded-xl object-cover"
                    />
                  ) : (
                    <GroupInitial id={group.id} name={group.name} className="w-12 h-12 rounded-xl font-bold text-lg" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">
                      {group.name}
                    </p>
                    <p className="text-xs text-subtle-foreground">
                      {memberCountLabel(group.memberCount, locale)}
                    </p>
                  </div>
                </Link>
              ))}
            </Card>
          )}

          {all.length > 0 && matches.length === 0 && (
            <Card className="p-6 text-center">
              <p className="text-sm text-muted-foreground">{t.noGroupNamed(search.trim())}</p>
            </Card>
          )}

          {all.length === 0 && (
            <Card className="p-6 text-center">
              <p className="text-sm text-muted-foreground mb-3">{t.noGroupsYet}</p>
              <Link
                href="/grupper"
                className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover transition-colors`}
              >
                {t.exploreGroups}
              </Link>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * MINE GRUPPER BEFORE IT ARRIVES (`NavigationPending`, `grupper/loading.tsx`):
 * the page's own head, there at once, and under it nothing for a second, then
 * the loader (2026-10-23). No data asked for — the page does that, once.
 */
export function MyGroupsLoading() {
  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <MyGroupsHead />
      <Loader />
    </div>
  );
}

function MyGroupsHead() {
  const t = useT(m);
  return (
    <div className="flex items-center justify-between">
      <h1 className={SECTION_PAGE_TITLE}>{t.myGroups}</h1>
      <Link
        href="/grupper"
        className="text-sm font-medium text-primary hover:text-primary-muted-foreground hover:underline transition-colors"
      >
        {t.exploreGroups}
      </Link>
    </div>
  );
}
