/**
 * NYHEDER FRA THETA (OSO-2326). The name the system group every Nyt post is
 * filed under goes by on the wire (`PostCard.group.name`). The group is never
 * read (`groups_select` hides it), so this is not looked up: clients show the
 * blog's own tab instead whenever `PostCard.thetaNews` is set.
 */
export const THETA_NEWS_GROUP_NAME = "Nyheder fra Theta";

/** D3: the headline's longest. `theta_news_posts_headline_length` agrees. */
export const THETA_NEWS_HEADLINE_MAX = 80;

/** D8: the feed card stops showing this long after a post is published. */
export const THETA_NEWS_CARD_DAYS = 7;

/** D1: a Nyt post's own page. */
export function thetaNewsPath(postId: number): string {
  return `/om/nyheder/${postId}`;
}
