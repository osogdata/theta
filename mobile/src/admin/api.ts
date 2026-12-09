import { seg, type Call } from "../post/api";
import type { components } from "@theta/api-client";

type S = components["schemas"];
export type Membership = S["Membership"];
export type Flag = S["Flag"];
export type FlagStatus = S["FlagStatus"];
export type HiddenPost = S["HiddenPost"];
export type DmReport = S["DmReport"];
export type Invite = S["Invite"];
export type BannedWord = S["BannedWord"];
export type Role = Membership["role"];

type Cursor = { cursor?: string };

/**
 * The group admin area's calls (spec 2026-09-25 §2.7), spread into `createApi`
 * (src/dm/api.ts). The group document, its rules and the open invitation link
 * are `postCalls`' / `groupCalls`'. Every list is cursor-paged with no total
 * (D4): the counts live on `Group.pendingCounts`.
 */
export function adminCalls(call: Call) {
  const member = (ref: string, userId: number, verb = "") => `/groups/${seg(ref)}/members/${userId}${verb}`;
  return {
    /** `status` other than `active` is moderator-gated: a 404 below that (D7). */
    adminMembers: (ref: string, q: Cursor & { status: Membership["status"] | "all"; q?: string; limit?: number }) =>
      call<Membership[]>({ method: "GET", path: `/groups/${seg(ref)}/members`, query: { limit: 30, bots: "include", ...q, q: q.q || undefined } }),
    member: (ref: string, userId: number) => call<Membership>({ method: "GET", path: member(ref, userId) }),
    approve: (ref: string, userId: number) => call<Membership>({ method: "POST", path: member(ref, userId, "/approve") }),
    reject: (ref: string, userId: number) => call<Membership>({ method: "POST", path: member(ref, userId, "/reject"), body: { reason: null } }),
    /** `untilDays: null` is permanent. The reason is REQUIRED on the wire (§2.4). */
    ban: (ref: string, userId: number, reason: string, untilDays: number | null) =>
      call<Membership>({ method: "POST", path: member(ref, userId, "/ban"), body: { reason, untilDays } }),
    /** OSO-1105: end a suspension early (imposing one is `ban` with days). */
    liftSuspension: (ref: string, userId: number) => call<null>({ method: "DELETE", path: member(ref, userId, "/suspension") }),
    expel: (ref: string, userId: number, reason: string) => call<Membership>({ method: "POST", path: member(ref, userId, "/expel"), body: { reason } }),
    /** The members-only sub-groups an expulsion or a ban also removes the person from (D8, D15), a dry run. */
    removalPreview: (ref: string, userId: number) => call<S["LeavePreview"]>({ method: "GET", path: member(ref, userId, "/removal-preview") }),
    setRole: (ref: string, userId: number, role: Role) => call<Membership>({ method: "PATCH", path: member(ref, userId), body: { role } }),

    flags: (ref: string, q: Cursor & { status: FlagStatus | "all" }) =>
      call<Flag[]>({ method: "GET", path: `/groups/${seg(ref)}/flags`, query: { limit: 20, ...q } }),
    /**
     * The Skjult tab: every post and comment a moderator hid, newest hide first,
     * with who, when and why. "Vis igen" is `unhidePost` (postCalls), on `can.unhide`.
     */
    hiddenPosts: (ref: string, q: Cursor = {}) =>
      call<HiddenPost[]>({ method: "GET", path: `/groups/${seg(ref)}/hidden-posts`, query: { limit: 20, ...q } }),
    /** Behold: the report is closed and the content stands — in approval mode, it is published. Never cites a rule. */
    dismissFlag: (id: number, note: string | null) => call<Flag>({ method: "POST", path: `/flags/${id}/dismiss`, body: { note } }),
    hideFlagged: (id: number, note: string | null, ruleId: number | null) =>
      call<Flag>({ method: "POST", path: `/flags/${id}/hide-post`, body: { note, ruleId } }),
    deleteFlagged: (id: number, note: string | null, ruleId: number | null) =>
      call<Flag>({ method: "POST", path: `/flags/${id}/delete-post`, body: { note, ruleId } }),

    bannedWords: (ref: string, q: Cursor = {}) =>
      call<BannedWord[]>({ method: "GET", path: `/groups/${seg(ref)}/banned-words`, query: { limit: 100, ...q } }),
    addBannedWord: (ref: string, word: string) => call<BannedWord>({ method: "POST", path: `/groups/${seg(ref)}/banned-words`, body: { word } }),
    removeBannedWord: (ref: string, id: number) => call<null>({ method: "DELETE", path: `/groups/${seg(ref)}/banned-words/${id}` }),

    dmReports: (ref: string, q: Cursor & { status: DmReport["status"] | "all" }) =>
      call<DmReport[]>({ method: "GET", path: `/groups/${seg(ref)}/dm-reports`, query: { limit: 20, ...q } }),
    resolveDmReport: (ref: string, id: number, status: "handled" | "dismissed", note: string | null) =>
      call<DmReport>({ method: "PATCH", path: `/groups/${seg(ref)}/dm-reports/${id}`, body: { status, note } }),

    invites: (ref: string, q: Cursor = {}) => call<Invite[]>({ method: "GET", path: `/groups/${seg(ref)}/invites`, query: { limit: 30, ...q } }),
    invite: (ref: string, to: { userId: number } | { email: string }) => call<S["InviteCreated"]>({ method: "POST", path: `/groups/${seg(ref)}/invites`, body: to }),
    /** One invitation's join link, minted when asked (A9: never in a read). */
    inviteUrl: (id: number) => call<{ url: string }>({ method: "POST", path: `/invites/${id}/link` }),
    resendInvite: (id: number) => call<unknown>({ method: "POST", path: `/invites/${id}/resend` }),
    revokeInvite: (id: number) => call<null>({ method: "DELETE", path: `/invites/${id}` }),
    revokeInviteLink: (id: number) => call<null>({ method: "DELETE", path: `/invite-links/${id}` }),

    /** 200 only for a group in the bot experiment; the sidebar's probe (useBotNavAvailable). */
    groupBot: (ref: string) => call<unknown>({ method: "GET", path: `/groups/${seg(ref)}/bot` }),
  };
}
