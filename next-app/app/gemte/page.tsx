import { BookmarksView } from "./BookmarksView";

/**
 * GEMTE: the posts and comments the viewer saved from their ⋮, newest saved
 * first (OSO-2354). Signed-in only (`middleware.ts` sends a signed-out visitor to log
 * in, as for /feed). The app shows it as a WebView until it has its own.
 */
export default function BookmarksPage() {
  return <BookmarksView />;
}
