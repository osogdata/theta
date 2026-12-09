import type { components } from "@theta/api-client";

import { type Call } from "../post/api";
import type { DataExport, NotificationPreferences } from "./logic";

type S = components["schemas"];
/** The owner's proof (OSO-1081): the password, or for an account with none a code to its own address. */
export type AccountProof = { currentPassword: string } | { emailCode: string };
export type DataExportInclude = Required<NonNullable<S["CreateDataExportBodyInput"]["include"]>>;

/**
 * Personal settings' calls (spec 2026-09-25 §2.4), spread into `createApi`
 * (src/dm/api.ts). The group override's PUT/DELETE are `groupCalls`'.
 */
export function settingsCalls(call: Call) {
  return {
    /** Partial: only the fields sent change; the answer is the whole document. */
    updateNotificationPreferences: (body: S["UpdateNotificationPreferencesBodyInput"]) =>
      call<NotificationPreferences>({ method: "PATCH", path: "/me/notification-preferences", body }),
    /**
     * 204; every OTHER session is revoked, the caller's survives. A wrong proof is a field-level 422.
     * An account with no password (`Me.hasPassword` false, OSO-1081) chooses its first with a code.
     */
    changePassword: (proof: AccountProof, newPassword: string) =>
      call<null>({ method: "POST", path: "/me/password", body: { ...proof, newPassword } }),
    /** 202; the code goes to the NEW address and nothing changes until it is confirmed (OSO-902). */
    requestEmailChange: (email: string, proof: AccountProof) =>
      call<null>({ method: "POST", path: "/me/email-change", body: { email, ...proof } }),
    /** The updated Me. A wrong code is a field-level 422; a taken address a 409. */
    confirmEmailChange: (code: string) => call<S["Me"]>({ method: "POST", path: "/me/email-change/confirm", body: { code } }),
    deletionPreview: () => call<S["AccountDeletionPreview"]>({ method: "GET", path: "/me/deletion-preview" }),
    /**
     * The password, or for an account with none the code `requestAccountCode` mailed (OSO-1081).
     * `deleteGroupIds` confirms the groups the member is the only admin of go too; a 409 names one it left out.
     */
    deleteAccount: (proof: AccountProof, deleteGroupIds?: number[]) =>
      call<null>({ method: "DELETE", path: "/me", body: { ...proof, ...(deleteGroupIds && { deleteGroupIds }) } }),
    /** 202; mails the owner's proof code to the account's own address. 409 for an account with a password. */
    requestAccountCode: () => call<null>({ method: "POST", path: "/me/account-code" }),
    /** Newest first, at most five. */
    dataExports: () => call<DataExport[]>({ method: "GET", path: "/me/data-exports" }),
    requestDataExport: (include: DataExportInclude) => call<DataExport>({ method: "POST", path: "/me/data-exports", body: { include } }),
    removeIdentityVerification: () => call<null>({ method: "DELETE", path: "/me/identity-verification" }),
    /**
     * MitID in a native auth session (OSO-846, src/settings/mitid.ts). Typed
     * here until the endpoints are in the generated client. `state` comes back
     * on the redirect and goes to complete with the code.
     */
    startMitidAppFlow: () =>
      call<{ authorizeUrl: string; state: string }>({ method: "POST", path: "/me/identity-verification/app-flow", body: {} }),
    /**
     * `withName`: "Verificér med navn"; the answer's `nameOffer` then carries MitID's name for the picker
     * (null when MitID gave no name of two words or more). A server from before it answers none at all.
     */
    completeMitidAppFlow: (code: string, state: string, withName?: boolean) =>
      call<{ verifiedAt: string; completed?: S["VerificationCompleted"]; nameOffer?: S["VerifiedNameOffer"] | null }>({
        method: "POST",
        path: "/me/identity-verification/app-flow/complete",
        body: { code, state, ...(withName && { withName: true }) },
      }),
    /**
     * OSO-1606: move the MitID verification here from the account that has it; `token` came on the `409 cprAlreadyBound`.
     * `nameOffer` as `completeMitidAppFlow`'s, when the attempt that met the 409 asked for the name.
     */
    takeOverMitid: (token: string) =>
      call<{ verifiedAt: string; completed?: S["VerificationCompleted"]; nameOffer?: S["VerifiedNameOffer"] | null }>({ method: "POST", path: "/me/identity-verification/takeover", body: { token } }),
    /**
     * "Navn bekræftet": the name purpose's end of the same MitID app flow (`startMitidAppFlow` starts it).
     * The words of MitID's name and a sealed ten-minute token; nothing is stored yet. 422: refused, in the server's words.
     */
    completeVerifiedNameAppFlow: (code: string, state: string) =>
      call<S["VerifiedNameOffer"]>({ method: "POST", path: "/me/verified-name/app-flow/complete", body: { code, state } }),
    /**
     * Save a pick: `keep` indexes the legal name's words to show, at least two, strictly increasing; the last
     * kept word is the last name, the others the first name. With `token` it turns the
     * confirmed name on; without, it re-picks words of the stored name (409 inside the 30-day name wait, dated).
     */
    putVerifiedName: (body: { token?: string; keep: number[] }) =>
      call<unknown>({ method: "PUT", path: "/me/verified-name", body }),
    /** 204: off, and the 30-day name wait starts. */
    deleteVerifiedName: () => call<null>({ method: "DELETE", path: "/me/verified-name" }),
    /** OSO-1577: how the caller is verified, their request for the meeting, and what is kept until they are verified. */
    myVerification: () => call<S["MyIdentityVerification"]>({ method: "GET", path: "/me/verification" }),
    /** Ask for the meeting ("Verificeret af Theta"). 409: one is already open, or the caller is verified. */
    requestVerificationMeeting: (reason: string) =>
      call<S["VerificationRequest"]>({ method: "POST", path: "/me/verification-request", body: { reason, consent: true } }),
    /** Drop a group asked for on the launch page and kept until verified (204). A kept JOIN is dropped by `leaveGroup`. */
    dropHeldGroupCreation: (id: number) => call<null>({ method: "DELETE", path: `/me/held-group-creations/${id}` }),
    /** Drop a group conversation's join kept until verified (OSO-1713; 204, 404 when there is none). */
    dropHeldConversationJoin: (conversationId: number) => call<null>({ method: "DELETE", path: `/me/verification/held-conversation-joins/${conversationId}` }),
    /** Verified, with something still kept (the first run was interrupted): run it now. */
    completeHeld: () => call<S["VerificationCompleted"]>({ method: "POST", path: "/me/verification/complete-held" }),
  };
}
