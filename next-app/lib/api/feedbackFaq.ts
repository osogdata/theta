import type { components } from "@theta/api-client";
import { thetaApi, dataOf } from "./theta";

/** Ofte stillede spørgsmål (`/feedback-faq`): read by anybody, saved whole by a site admin. */
export type FeedbackFaq = components["schemas"]["FeedbackFaq"];
export type FeedbackFaqTopic = components["schemas"]["FeedbackFaqTopic"];

export function getFeedbackFaq(): Promise<FeedbackFaq> {
  return thetaApi.http.GET("/feedback-faq").then((r) => dataOf<FeedbackFaq>(r));
}

export function saveFeedbackFaq(topics: FeedbackFaqTopic[]): Promise<FeedbackFaq> {
  return thetaApi.http
    .PUT("/feedback-faq", { body: { topics } })
    .then((r) => dataOf<FeedbackFaq>(r));
}
