import m from "@/lib/i18n/messages/thetaNews";
import { NEWS_CARD_SIZE, newsCardImage } from "./newsCardImage";

export const size = NEWS_CARD_SIZE;
export const contentType = "image/png";
export const alt = m.da.title;

/** The blog's own link preview (OSO-2326 v2). */
export default function Image() {
  const t = m.da;
  return newsCardImage({ label: t.slimLabel.replace(/:$/, ""), title: t.title, footer: t.description, picture: null });
}
