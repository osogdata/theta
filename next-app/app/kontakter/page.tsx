import { redirect, unstable_rethrow } from "next/navigation";
import { thetaServerApi } from "@/lib/api/theta-server";
import { KontakterRedirect } from "./KontakterRedirect";

/**
 * `/kontakter` IS YOUR OWN PROFILE'S KONTAKTER SECTION (R7): the address the
 * contact notifications, the bell and old links carry. Signed in, a server
 * redirect to `/profil/<you>#kontakter`. Signed out, or the read failed: the
 * client below, which says "Log ind" (back here, so on to the profile after)
 * or redirects once its own `/me` has the answer.
 */
export default async function KontakterPage() {
  let me: { id: number } | null = null;
  try {
    const answer = await (await thetaServerApi()).me();
    me = answer.unchanged ? null : answer.data;
  } catch (error) {
    unstable_rethrow(error);
  }
  if (me) redirect(`/profil/${me.id}#kontakter`);
  return <KontakterRedirect />;
}
