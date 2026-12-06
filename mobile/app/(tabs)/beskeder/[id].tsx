import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

import { ThreadScreen } from "../../../src/dm/ThreadScreen";
import { foundWordsFor } from "../../../../next-app/lib/messageSearch";

export default function Thread() {
  const { id, fokus, besked, tilfoej } = useLocalSearchParams<{ id: string; fokus?: string; besked?: string; tilfoej?: string }>();
  const n = Number(id);
  // `?tilfoej=1` (a group conversation just started to be filled by its link, OSO-1713): "Tilføj
  // deltagere" opens over the thread, its link made. Once, when the thread arrives: one navigation
  // brings the thread, and this is the next, so back from there is the thread.
  const router = useRouter();
  useEffect(() => {
    if (tilfoej === "1" && Number.isInteger(n) && n > 0) router.push(`/beskeder/tilfoej?id=${n}&link=1`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Keyed: moving from one thread straight to another starts clean.
  // `?fokus=1` (Ny besked's first send) opens with the keyboard still up.
  // `?besked=` (a search result, OSO-815) opens at that message, its words (kept in memory) marked.
  const found = Number(besked);
  return Number.isInteger(n) && n > 0 ? (
    <ThreadScreen key={`${n}:${besked ?? ""}`} id={n} focusComposer={fokus === "1"} find={Number.isInteger(found) && found > 0 ? { messageId: found, words: foundWordsFor(found) } : undefined} />
  ) : (
    <Redirect href="/beskeder" />
  );
}
