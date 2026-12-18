import { thetaServerApi } from "@/lib/api/theta-server";
import type { FeedbackFaq } from "@/lib/api/feedbackFaq";

/**
 * The FAQ, read on the server for `/om` and `/om/faq`, so its questions are in
 * the first HTML (for a search engine, and with no wait for the reader). The
 * reader's cookie goes along, so a site admin's `can.edit` is theirs. A
 * FAILURE IS `null`, not a throw, as `/om`'s versions: the box then reads it
 * in the browser (`FaqCard`).
 */
export async function loadFaq(): Promise<FeedbackFaq | null> {
  try {
    const api = await thetaServerApi();
    const { data } = await api.http.GET("/feedback-faq", {});
    return data?.data ?? null;
  } catch {
    return null;
  }
}
