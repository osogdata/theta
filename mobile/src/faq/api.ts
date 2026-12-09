import type { components } from "@theta/api-client";

import type { Call } from "../post/api";

type S = components["schemas"];
export type FeedbackFaq = S["FeedbackFaq"];
export type FeedbackFaqTopic = S["FeedbackFaqTopic"];

/** Ofte stillede spørgsmål (`/feedback-faq`), spread into `createApi` (src/dm/api.ts): read by anybody, saved whole by a site admin. */
export function feedbackFaqCalls(call: Call) {
  return {
    feedbackFaq: () => call<FeedbackFaq>({ method: "GET", path: "/feedback-faq" }),
    saveFeedbackFaq: (topics: FeedbackFaqTopic[]) => call<FeedbackFaq>({ method: "PUT", path: "/feedback-faq", body: { topics } }),
  };
}
