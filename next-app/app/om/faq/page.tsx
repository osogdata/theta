import type { Metadata } from "next";
import m from "@/lib/i18n/messages/feedbackFaq";
import { loadFaq } from "../loadFaq";
import { FeedbackFaqPage } from "./FeedbackFaqPage";

/**
 * OFTE STILLEDE SPØRGSMÅL: the same box as on Om Theta, on a page of its own,
 * which the header's bulb offers beside Giv feedback. Danish metadata for
 * crawlers, as /om; the tab title follows the reader's language
 * (`FeedbackFaqPage`).
 */
export const metadata: Metadata = (() => {
  const t = m.da;
  return {
    title: t.pageTitle,
    description: t.description,
    openGraph: {
      title: t.pageTitle,
      description: t.description,
      siteName: "Theta",
      type: "website",
      images: ["/opengraph-image"],
    },
  };
})();

export default async function Page() {
  return <FeedbackFaqPage initial={await loadFaq()} />;
}
