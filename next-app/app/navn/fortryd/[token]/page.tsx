import { NameUndo } from "./NameUndo";

/**
 * WHERE A NAME CHANGE'S MAIL LANDS (backend drizzle/0197). Not under a prefix
 * the app claims, so it opens in the browser; public, since undoing signs
 * every session out and the person pressing may not be signed in.
 */
export default async function NameUndoPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <NameUndo token={token} />;
}
