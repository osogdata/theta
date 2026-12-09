import type { Metadata } from "next";
import m from "@/lib/i18n/messages/feedbackFaq";
import { FeedbackFaqPage } from "./FeedbackFaqPage";

/**
 * OFTE STILLEDE SPØRGSMÅL: the feedback members write most often, answered, in the
 * shape of Om Theta's questions. The header's bulb offers it beside Giv
 * feedback. Danish metadata for crawlers, as /om; the tab title follows the
 * reader's language (`FeedbackFaqPage`).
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

export default function Page() {
  return <FeedbackFaqPage />;
}
