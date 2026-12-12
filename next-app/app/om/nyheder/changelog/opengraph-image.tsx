import m from "@/lib/i18n/messages/about";
import mn from "@/lib/i18n/messages/thetaNews";
import { NEWS_CARD_SIZE, newsCardImage } from "../newsCardImage";

export const size = NEWS_CARD_SIZE;
export const contentType = "image/png";
export const alt = m.da.news;

/** "Alle ændringer"'s link preview: the blog's card with the page's own title (OSO-2326 v2). */
export default function Image() {
  return newsCardImage({ label: mn.da.slimLabel.replace(/:$/, ""), title: m.da.news, footer: m.da.newsDescription, picture: null });
}
