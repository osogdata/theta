import type { Metadata } from "next";
import { thetaServerApi } from "@/lib/api/theta-server";
import { getT } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/dmInvite";
import ConversationInviteClient from "./ConversationInviteClient";

/**
 * A GROUP CONVERSATION'S INVITATION LINK — OSO-1713. The page is
 * `ConversationInviteClient`; this file is the card the link makes when it is
 * pasted somewhere, by the rules of `../../link/[token]/page.tsx`:
 *
 *  · it names only what the public read names, and of that only the chat's
 *    name and who invited (D9): never a message or anybody in the chat. A
 *    dead link falls back to the generic card;
 *  · it points at the root image explicitly, or declaring `openGraph` drops it;
 *  · it is NOINDEX, because the URL is a live credential into the chat.
 */
const NOINDEX = { index: false, follow: false } as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  try {
    const { token } = await params;
    const api = await thetaServerApi();
    const { data, error } = await api.http.GET("/conversation-invite-links/token/{token}", {
      params: { path: { token } },
    });
    if (error || !data?.data) return { robots: NOINDEX };

    const t = await getT(m);
    const inviter = data.data.inviter?.name ?? null;
    const chat = data.data.conversationName;
    return {
      robots: NOINDEX,
      title: { absolute: t.invitedToChat(inviter, chat) },
      openGraph: {
        // The card is Danish whoever asks (docs/i18n/README.md, link previews).
        title: m.da.invitedToChat(inviter, chat),
        description: m.da.ogDescription,
        siteName: "Theta",
        type: "website",
        images: ["/opengraph-image"],
      },
      twitter: { card: "summary_large_image" },
    };
  } catch {
    return { robots: NOINDEX };
  }
}

export default function ConversationInvitePage() {
  return <ConversationInviteClient />;
}
