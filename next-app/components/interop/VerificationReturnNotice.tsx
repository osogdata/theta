"use client";

import { useEffect, useState } from "react";
import { CloseButton } from "@/components/ui/CloseButton";
import { useMyVerifications } from "@/lib/hooks/useVerifications";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verification";

type Arrival =
  | { kind: "verified"; slug: string; joined: number[] }
  | { kind: "failed"; reason: string };

/**
 * Read once, from the address the provider sent the browser back to, and
 * then taken OUT of the address — so a reload or a shared link does not
 * announce it again. `window.location` rather than `useSearchParams`: this is
 * a one-shot read on arrival, and it keeps the component out of the
 * Suspense boundary `useSearchParams` asks for.
 */
function takeArrival(): Arrival | null {
  const url = new URL(window.location.href);
  const slug = url.searchParams.get("verificeret");
  const reason = url.searchParams.get("verificeringsfejl");
  if (!slug && !reason) return null;
  const joined = (url.searchParams.get("meldtInd") ?? "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  for (const k of ["verificeret", "verificeringsfejl", "meldtInd"]) url.searchParams.delete(k);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  return slug ? { kind: "verified", slug, joined } : { kind: "failed", reason: reason! };
}

/**
 * BACK FROM THE PROVIDER (contracts §6): "Du er nu verificeret som DN-medlem og
 * meldt ind i DN Hjørring og Danmarks Naturfredningsforening". The names come
 * from `GET /me/verifications` — the server's word — and the ids in the
 * address only choose which of them to name.
 */
export function VerificationReturnNotice() {
  const [arrival, setArrival] = useState<Arrival | null>(null);
  // Arriving IS the event: read the address once, after hydration.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setArrival(takeArrival()), []);
  // Nothing — not even a query hook — on the ordinary visit to a group page.
  if (!arrival) return null;
  return <Notice arrival={arrival} onDismiss={() => setArrival(null)} />;
}

function Notice({ arrival, onDismiss }: { arrival: Arrival; onDismiss: () => void }) {
  const t = useT(m);
  const verifications = useMyVerifications({ enabled: arrival.kind === "verified" });

  const dismiss = (
    <CloseButton aria-label={t.dismiss} titleType="text-sm leading-normal" onClick={onDismiss} />
  );

  if (arrival.kind === "failed") {
    const text =
      arrival.reason === "afbrudt"
        ? t.failedCancelled
        : arrival.reason === "optaget"
          ? t.failedTaken
          : t.failedOther;
    return (
      <div role="alert" className="flex items-start gap-3 rounded-card border border-destructive/30 bg-destructive-muted px-4 py-3 text-sm text-destructive-muted-foreground">
        <p className="flex-1">{text}</p>
        {dismiss}
      </div>
    );
  }

  const mine = verifications.data?.find((v) => v.provider.slug === arrival.slug);
  if (!mine) return null;
  // In the order the address names them: the group being looked at first.
  const groups = arrival.joined
    .map((id) => mine.groups.find((g) => g.id === id)?.name)
    .filter((name): name is string => !!name);
  const list =
    groups.length <= 1
      ? groups.join("")
      : `${groups.slice(0, -1).join(", ")} ${t.and} ${groups[groups.length - 1]}`;

  return (
    <div role="status" className="flex items-start gap-3 rounded-card border border-success-border/30 bg-success-muted px-4 py-3 text-sm text-success-muted-foreground">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      <p className="flex-1 font-medium">
        {t.verifiedAs(mine.provider.shortName)}
        {groups.length > 0 && t.andJoined(list)}.
      </p>
      {dismiss}
    </div>
  );
}
