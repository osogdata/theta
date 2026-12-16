import type { Metadata } from "next";
import m from "@/lib/i18n/messages/feedbackFaq";
import { FeedbackFaqEditPage } from "../FeedbackFaqPage";

/** Redigér: Ofte stillede spørgsmål, a site admin's form on a page of its own. Not for crawlers. */
export const metadata: Metadata = {
  title: `${m.da.edit}: ${m.da.title}`,
  robots: { index: false },
};

export default function Page() {
  return <FeedbackFaqEditPage />;
}
