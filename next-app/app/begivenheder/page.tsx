"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EventsLoading, EventsView } from "./EventsView";
import {
  FIRST_VISIT_STATE,
  begivenhederUrlWasWritten,
  hasFilterParams,
  noteBegivenhederUrlWritten,
  readBegivenhederUrl,
  storedFilters,
  useStoredFilters,
  type BegivenhederState,
} from "@/lib/begivenhederUrl";

/**
 * `useSearchParams()` opts a page out of static prerendering unless it sits
 * inside a Suspense boundary — `next build` refuses the page outright
 * otherwise, which is how this was found (the typecheck and the unit tests
 * cannot see it; only a production build can). Same shape as `login/page.tsx`,
 * which reads the query string for the same reason.
 */
export default function EventsPage() {
  return (
    <Suspense fallback={<EventsLoading />}>
      <EventsPageInner />
    </Suspense>
  );
}

/**
 * Where the page starts (OSO-2357): the filters in the address, else the ones
 * this browser remembered, else a first visit's (a member's own area, which
 * the server ignores for a visitor and for a profile without one). Read as
 * the page's starting state: from then on the page writes the address, never
 * the other way round, unless the address changes to one it did not write (a
 * link to `/begivenheder` followed while on it), which starts it over, as
 * `/grupper` does.
 */
function start(qs: string, stored: string): { initial: BegivenhederState; firstVisit: boolean } {
  const params = new URLSearchParams(qs);
  if (hasFilterParams(params)) return { initial: readBegivenhederUrl(params), firstVisit: false };
  const remembered = storedFilters(stored);
  return remembered ? { initial: remembered, firstVisit: false } : { initial: FIRST_VISIT_STATE, firstVisit: true };
}

/**
 * The old way to the composer, `?opret=1` (with a bot's draft or `?gruppe=`),
 * now leads to its page — links already handed out keep working.
 */
function EventsPageInner() {
  const search = useSearchParams();
  const router = useRouter();
  const opening = search.get("opret") === "1";
  useEffect(() => {
    if (!opening) return;
    const rest = new URLSearchParams(search);
    rest.delete("opret");
    const query = rest.toString();
    router.replace(`/begivenheder/opret${query ? `?${query}` : ""}`);
  }, [opening, search, router]);
  // The browser's memory, read once hydrated (the server has none).
  const stored = useStoredFilters();
  if (stored === undefined) return <EventsLoading />;
  return <EventsStart qs={search.toString() ? `?${search.toString()}` : ""} stored={stored} />;
}

function EventsStart({ qs, stored }: { qs: string; stored: string }) {
  const [begun, setBegun] = useState(() => ({ qs, n: 0, ...start(qs, stored) }));
  if (qs !== begun.qs) {
    if (begivenhederUrlWasWritten(qs)) setBegun({ ...begun, qs });
    else {
      // Started over from this address: it is the page's now, and an older
      // write must not pass for it if a link leads back there.
      noteBegivenhederUrlWritten(qs);
      setBegun({ qs, n: begun.n + 1, ...start(qs, stored) });
    }
  }
  return <EventsView key={begun.n} initial={begun.initial} firstVisit={begun.firstVisit} />;
}
