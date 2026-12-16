import type { Metadata } from "next";
import m from "@/lib/i18n/messages/userGuide";
import { UserGuide } from "./UserGuide";

/** Danish, always: a crawler sends no language cookie (the same choice as /om). */
export const metadata: Metadata = {
  title: m.da.title,
  description: m.da.description,
};

/**
 * "BRUGERVEJLEDNING: SÅDAN KOMMER DU I GANG" (OSO-1719), linked from /om's
 * Theta-platformen box and its help box. Public, like the rest of /om. The
 * app shows it as a web page (it is not in `mobile/src/shell/routes.ts`).
 */
export default function UserGuidePage() {
  return <UserGuide />;
}
