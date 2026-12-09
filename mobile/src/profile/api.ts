import type { components } from "@theta/api-client";

import type { Call } from "../post/api";

type S = components["schemas"];
export type UserProfile = S["UserProfile"];
export type UpdateMe = S["UpdateMeBodyInput"];

/** The profile's calls, spread into `createApi` (src/dm/api.ts). */
export function profileCalls(call: Call) {
  return {
    /** A whole profile: cover, bio, shared groups, `can` (the DM screens' `user` reads the same address as a summary). */
    profile: (id: number) => call<UserProfile>({ method: "GET", path: `/users/${id}` }),
    /** The signed-in user as the server has it now (AuthProvider keeps its own copy from the last launch). */
    me: () => call<S["Me"]>({ method: "GET", path: "/me" }),
    /** A partial update of the signed-in user: an absent key is untouched, `null` clears. */
    updateMe: (body: UpdateMe) => call<S["Me"]>({ method: "PATCH", path: "/me", body }),
    /** Idempotent both ways — blocking twice is one block. */
    block: (userId: number) => call<S["Block"]>({ method: "PUT", path: `/me/blocks/${userId}` }),
    unblock: (userId: number) => call<null>({ method: "DELETE", path: `/me/blocks/${userId}` }),
    /** Anmeld profil: to Theta's own team only. A second while the first is open is a 409. */
    reportUser: (userId: number, body: S["CreateUserReportInput"]) =>
      call<S["UserReportReceipt"]>({ method: "POST", path: `/users/${userId}/reports`, body }),
    /** Giv feedback (app/feedback.tsx), whose door is on the profile: images as `feedback`-scoped upload ids. */
    sendFeedback: (body: S["CreateFeedbackInput"]) => call<S["FeedbackReceipt"]>({ method: "POST", path: "/feedback", body }),
  };
}
