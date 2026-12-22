import type { discoveryRepo } from "../../data/index.ts";

type Page = discoveryRepo.SearchPage;
const identities = (page: Page) => page.rows.map((r) => `${r.rootPostId == null ? r.resultType : 'comment'}:${r.id}`);

export function comparePages(legacy: Page, corpus: Page) {
  const a = identities(legacy), b = identities(corpus);
  const left = new Set(a), right = new Set(b);
  const common = a.filter((v) => right.has(v));
  const orderChanged = b.filter((v) => left.has(v)).some((v, i) => common[i] !== v);
  const hasMoreChanged = legacy.hasMore !== corpus.hasMore;
  return {
    legacyCount: a.length, corpusCount: b.length, overlap: common.length,
    legacyOnly: a.length - common.length, corpusOnly: b.length - common.length,
    orderChanged, hasMoreChanged,
    outcome: orderChanged || hasMoreChanged || common.length !== a.length || common.length !== b.length ? "different" : "match",
  };
}

// A slow shadow must not consume the pool or break the serving transaction.
let busy = false;
export async function shadowSearch(run: () => Promise<Page>, legacy: Page,
  log: (fields: object) => void, timedOut: (err: unknown) => boolean) {
  if (busy) return;
  busy = true;
  const start = performance.now();
  let fields: object;
  try {
    fields = comparePages(legacy, await run());
  } catch (error) {
    fields = { outcome: timedOut(error) ? "timeout" : "error", legacyCount: legacy.rows.length };
  } finally {
    busy = false;
  }
  log({ event: "search_shadow_compare", corpusMs: Math.round(performance.now() - start), ...fields });
}
