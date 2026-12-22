import type { Ionicons } from "../ui/icons";
import type { CardComment } from "../post/types";

export type MenuKey = "bookmark" | "unbookmark" | "edit" | "addToDocuments" | "copy" | "flag" | "delete";
export type MenuItem = { key: MenuKey; icon: keyof typeof Ionicons.glyphMap; destructive?: boolean };

/**
 * Whether the row shows Reagér and Svar: not on a comment still being sent (no `publishedAt`), Reagér not on a deleted
 * one, and Svar only where the caller has a reply to start (`hasReply`).
 */
export function rowCan(c: Pick<CardComment, "can" | "state" | "publishedAt">, hasReply: boolean) {
  const pending = c.publishedAt === null;
  return { react: !pending && c.state !== "removed" && c.can.react, reply: !pending && c.can.reply && hasReply };
}

/**
 * The ⋮ menu: Gem kommentar first (OSO-2354, as a post's Gem opslag), your own
 * comment's Redigér, somebody else's Anmeld, Kopiér for all, each as `can`
 * allows; Slet last (a moderator may Slet too).
 * `filable`: a file on it the group's documents do not hold yet (OSO-1255).
 */
export function commentMenu(
  c: Pick<CardComment, "can"> & { isBookmarked?: boolean },
  filable: boolean,
  /**
   * Anmeld by either route (OSO-1594): the group's own, or Theta's for anybody who reads it.
   * The menu passes what is still open to the reader (src/report/routes.ts): `reportIllegal`
   * stays true on the server, so without that a comment reported both ways would still offer it.
   */
  canReport: boolean = c.can.flag || c.can.reportIllegal === true,
): MenuItem[] {
  return [
    // A saved comment can always be taken off (the server's DELETE is 204 whatever it is now); a save where
    // the server says it takes one. `=== true`: a server from before OSO-2354 sends neither.
    ...(c.isBookmarked === true ? [{ key: "unbookmark", icon: "bookmark" } as const] : []),
    ...(c.isBookmarked === false && c.can.bookmark === true ? [{ key: "bookmark", icon: "bookmark-outline" } as const] : []),
    ...(c.can.edit ? [{ key: "edit", icon: "create-outline" } as const] : []),
    ...(filable ? [{ key: "addToDocuments", icon: "folder-outline" } as const] : []),
    { key: "copy", icon: "copy-outline" },
    ...(canReport ? [{ key: "flag", icon: "flag-outline" } as const] : []),
    ...(c.can.delete ? [{ key: "delete", icon: "trash-outline", destructive: true } as const] : []),
  ];
}
