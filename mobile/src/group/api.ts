import { seg, type Call } from "../post/api";
import type { components } from "@theta/api-client";

type S = components["schemas"];
type Group = S["Group"];
export type Membership = S["Membership"];
export type GroupListItem = S["Group"];
export type GroupInviteLink = S["GroupInviteLink"];
export type ThetaEvent = S["Event"];
export type NotificationPreferences = S["NotificationPreferences"];
export type GroupOverride = S["GroupNotificationOverride"];
export type GroupAttachment = S["GroupAttachment"];
export type CustomEmoji = S["CustomEmoji"];
export type ShortcodeAvailability = S["ShortcodeAvailability"];
export type OwnEmoji = S["OwnEmoji"];

/**
 * The group page's and the event discussion's calls, spread into `createApi`
 * (src/dm/api.ts) beside the post calls. The group's document, posts and rules
 * are `postCalls`' (src/post/api.ts).
 */
export function groupCalls(call: Call) {
  return {
    /** Signed-in only; a non-member of a private group gets a 404 (D7). */
    activeMembers: (ref: string, q: { role?: "admin" | "moderator"; includeInherited?: "true"; limit?: number; sort?: "avatarFirst" } = {}) =>
      call<Membership[]>({ method: "GET", path: `/groups/${seg(ref)}/members`, query: { status: "active", limit: 8, ...q } }),
    /** Join, apply (the answers) or accept an invitation — a PUT on the viewer's own membership (D10b). */
    joinGroup: (ref: string, applicationAnswers?: Record<string, string>) =>
      call<unknown>({ method: "PUT", path: `/groups/${seg(ref)}/membership`, body: applicationAnswers ? { applicationAnswers } : {} }),
    /** The members-only sub-groups leaving also leaves (D8, OSO-1452), parent before child. */
    leavePreview: (ref: string) => call<S["LeavePreview"]>({ method: "GET", path: `/groups/${seg(ref)}/membership/leave-preview` }),
    /**
     * Anmeld gruppe (OSO-1527): to Theta's own team, never to the group's
     * admins. A second while the first is open is a 409.
     */
    reportGroup: (ref: string, body: S["CreateGroupReportInput"]) =>
      call<S["GroupReportReceipt"]>({ method: "POST", path: `/groups/${seg(ref)}/reports`, body }),
    /** Følg (OSO-1524): a public group's posts in the home feed, nothing else. */
    followGroup: (ref: string) => call<null>({ method: "PUT", path: `/groups/${seg(ref)}/follow` }),
    unfollowGroup: (ref: string) => call<null>({ method: "DELETE", path: `/groups/${seg(ref)}/follow` }),
    /** The follower opened it: their own count under Følger starts again. */
    followVisited: (ref: string) => call<null>({ method: "PATCH", path: `/groups/${seg(ref)}/follow`, body: { hasVisited: true } }),
    /** Leave, or withdraw an application: the same address. */
    leaveGroup: (ref: string) => call<null>({ method: "DELETE", path: `/groups/${seg(ref)}/membership` }),
    updateMembership: (ref: string, body: S["UpdateMembershipBodyInput"]) =>
      call<unknown>({ method: "PATCH", path: `/groups/${seg(ref)}/membership`, body }),

    /**
     * The group's own chat (OSO-1016): `conversationId` once an admin has
     * turned it on, and whether this viewer may. A backend from before it
     * 404s; the caller treats that as "none".
     */
    groupChat: (ref: string, count = false) =>
      call<S["GroupChat"]>({ method: "GET", path: `/groups/${seg(ref)}/chat`, query: count ? { count: "true" } : undefined }),
    /** Turn it on. Idempotent. */
    createGroupChat: (ref: string) => call<S["GroupChat"]>({ method: "PUT", path: `/groups/${seg(ref)}/chat` }),
    /** Delete it, every message for every member (OSO-1693); `409` while a report from it waits. */
    deleteGroupChat: (ref: string) => call<S["GroupChat"]>({ method: "DELETE", path: `/groups/${seg(ref)}/chat` }),

    /** Admins only (404 below that); `null` = no live link yet. */
    inviteLink: (ref: string) => call<GroupInviteLink | null>({ method: "GET", path: `/groups/${seg(ref)}/invite-link` }),
    createInviteLink: (ref: string) => call<GroupInviteLink>({ method: "POST", path: `/groups/${seg(ref)}/invite-link` }),
    /** An open link's public card, by its token (2026-12-12: is `?invitation=` this group's?). */
    publicInviteLink: (token: string) =>
      call<S["PublicGroupInviteLink"]>({ method: "GET", path: `/invite-links/token/${encodeURIComponent(token)}` }),
    /** The URL is never in a read (A9): it is asked for, one link at a time. */
    inviteLinkUrl: (id: number) => call<{ url: string }>({ method: "POST", path: `/invite-links/${id}/link` }),

    notificationPreferences: () => call<NotificationPreferences>({ method: "GET", path: "/me/notification-preferences" }),
    /** A WHOLE-ROW upsert: an absent field is cleared (what "Lydløs" relies on). */
    setGroupNotifications: (ref: string, body: S["SetGroupOverrideBodyInput"]) =>
      call<GroupOverride>({ method: "PUT", path: `/me/notification-preferences/groups/${seg(ref)}`, body }),
    clearGroupNotifications: (ref: string) => call<null>({ method: "DELETE", path: `/me/notification-preferences/groups/${seg(ref)}` }),

    /** The welcome screen (OSO-974): who invited the reader and what their link recommends; then "shown". */
    welcome: () => call<S["Welcome"]>({ method: "GET", path: "/me/welcome" }),
    welcomeSeen: () => call<null>({ method: "POST", path: "/me/welcome/seen" }),

    /** One of the reader's own groups, if they have any: the feed's welcome card asks only that. */
    anyOfMyGroups: () => call<GroupListItem[]>({ method: "GET", path: "/groups", query: { member: "me", limit: 1 } }),

    event: (id: number) => call<ThetaEvent>({ method: "GET", path: `/events/${id}` }),

    // The group tabs (spec 2026-09-25 §2.5).
    /** Medlemmer: a parent's admins too (`includeInherited`), as the web's MemberGrid. */
    members: (ref: string, q: { q?: string; cursor?: string }) =>
      call<Membership[]>({
        method: "GET",
        path: `/groups/${seg(ref)}/members`,
        query: { includeInherited: "true", ...(q.q ? { q: q.q } : {}), ...(q.cursor ? { cursor: q.cursor } : {}) },
      }),
    /**
     * The group's bot, alone: the Medlemmer tab's own spot for it, since the
     * list and `memberCount` count people (drizzle/0104).
     */
    groupBotMember: (ref: string) =>
      call<Membership[]>({ method: "GET", path: `/groups/${seg(ref)}/members`, query: { bots: "only", limit: 1 } }),
    /** Galleri: images and video, newest first; `postId` is the ROOT post. */
    attachments: (ref: string, cursor?: string) =>
      call<GroupAttachment[]>({ method: "GET", path: `/groups/${seg(ref)}/attachments`, query: cursor ? { cursor } : {} }),
    /** Undergrupper: `?parent=` on the groups collection. */
    subGroups: (parent: string, q: { q?: string; cursor?: string }) =>
      call<Group[]>({ method: "GET", path: "/groups", query: { parent, sort: "newest", limit: 24, ...(q.q ? { q: q.q } : {}), ...(q.cursor ? { cursor: q.cursor } : {}) } }),
    emojis: (ref: string) => call<CustomEmoji[]>({ method: "GET", path: `/groups/${seg(ref)}/emojis`, query: { limit: 100 } }),
    /** "Dine emojis" (OSO-1530): your own from other groups, one per picture, minus what `exceptGroup` has. */
    ownEmojis: (exceptGroup: number) => call<OwnEmoji[]>({ method: "GET", path: "/me/emojis", query: { exceptGroup, limit: 100 } }),
    /** Never a 404: `available` + `conflict` (standard / group / invalid). */
    shortcode: (ref: string, shortcode: string) =>
      call<ShortcodeAvailability>({ method: "GET", path: `/groups/${seg(ref)}/emojis/${seg(shortcode)}` }),
    /** `fromEmojiId`: one of your own emoji from another group, copied by the server (OSO-1530). */
    createEmoji: (ref: string, body: { shortcode: string } & ({ uploadId: number } | { fromEmojiId: number })) =>
      call<CustomEmoji>({ method: "POST", path: `/groups/${seg(ref)}/emojis`, body }),
    deleteEmoji: (ref: string, shortcode: string) => call<null>({ method: "DELETE", path: `/groups/${seg(ref)}/emojis/${seg(shortcode)}` }),
    /** A group setting (here: the emoji policy). Answers the whole group document. */
    updateGroup: (ref: string, body: S["UpdateGroupBodyInput"]) => call<Group>({ method: "PATCH", path: `/groups/${seg(ref)}`, body }),
  };
}
