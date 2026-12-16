"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EventComposer, EventComposerPagePlaceholder, groupIdParam, type EventDraft } from "@/components/EventComposer";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { VerificationWall } from "@/components/VerificationSheet";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/events";

/**
 * OPRET BEGIVENHED IS A PAGE, as Opret gruppe is (Thea, 2026-10-06: "a page
 * rather than a modal … everywhere"): the composer in a card here, on the web
 * and in the app (which opens this page). `?gruppe=<id>` ticks a group; a
 * DRAFT ARRIVING BY LINK — the bot's `propose_event` tool hands a member one
 * (backend/src/modules/llm-bot/tools/propose-event.ts) — seeds the fields
 * (`titel`, `beskrivelse`, `sted`, `start`, `slut`), read once: the form is the
 * person's from then on. Sent, it opens the new event in this page's place;
 * cancelled, it goes back where it came from.
 */
export default function OpretBegivenhedPage() {
  return (
    <Suspense fallback={<EventComposerPagePlaceholder />}>
      <OpretBegivenhed />
    </Suspense>
  );
}

function OpretBegivenhed() {
  const t = useT(m);
  useTitle(t.createEvent);
  const router = useRouter();
  const search = useSearchParams();
  // Signed out is `null` (loading and a failed read are `undefined`): the
  // form can only 401 then, so it asks for a login and comes back here with
  // its query, a group or a bot's draft (OSO-1267). Here and not in the
  // middleware, which sees only a full page load and keeps only the path.
  const { data: me } = useMe();
  const signedOut = me === null;
  const query = search.toString();
  useEffect(() => {
    if (signedOut) router.replace(`/login?redirect=${encodeURIComponent(`/begivenheder/opret${query ? `?${query}` : ""}`)}`);
  }, [signedOut, query, router]);
  const [draft] = useState<EventDraft | undefined>(() => {
    const value = (k: string) => search.get(k)?.trim() || undefined;
    const d = { title: value("titel"), description: value("beskrivelse"), location: value("sted"), startsAt: value("start"), endsAt: value("slut") };
    return Object.values(d).some(Boolean) ? d : undefined;
  });
  const [groupId] = useState(() => groupIdParam(search.get("gruppe")));
  const leave = () => {
    if (window.history.length > 1) router.back();
    else router.replace("/begivenheder");
  };
  // OSO-1577: a read-only reader is told before filling the form in, as on
  // Opret gruppe, not by a refusal once every field is written.
  const { readOnly } = useVerificationGate();
  if (!me) return <EventComposerPagePlaceholder />;
  if (readOnly) return <VerificationWall />;
  return (
    // No padding of its own: the layout's 16px, as a group's admin pages.
    <div className="max-w-2xl mx-auto">
      {/* Opened from a group ("+" on its page) it is that group's; from anywhere else, "Personlig" (OSO-1714). */}
      <EventComposer open onClose={leave} draft={draft} defaultGroupId={groupId} defaultGroupless={groupId === undefined} />
    </div>
  );
}
