import { BookmarksView } from "./BookmarksView";

/**
 * GEMTE OPSLAG: the posts the viewer saved from a post's ⋮, newest saved
 * first. Signed-in only (`middleware.ts` sends a signed-out visitor to log
 * in, as for /feed). The app shows it as a WebView until it has its own.
 */
export default function BookmarksPage() {
  return <BookmarksView />;
}
