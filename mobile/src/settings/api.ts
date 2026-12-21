import type { components } from "@theta/api-client";

import type { TwoStep, TwoStepFactor } from "../auth/twoStep";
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
      call<{ verifiedAt: string; completed?: S["VerificationCompleted"]; nameOffer?: S["VerifiedNameOffer"] | null; nameProtected?: true }>({
        method: "POST",
        path: "/me/identity-verification/app-flow/complete",
        body: { code, state, ...(withName && { withName: true }) },
      }),
    /**
     * "Navn bekræftet": the name purpose's end of the same MitID app flow (`startMitidAppFlow` starts it).
     * The words of MitID's name and a sealed ten-minute token; nothing is stored yet. 422: refused, in the server's words.
     */
    completeVerifiedNameAppFlow: (code: string, state: string) =>
      call<S["VerifiedNameOffer"]>({ method: "POST", path: "/me/verified-name/app-flow/complete", body: { code, state } }),
    /**
     * Save a pick: `keep` indexes the legal name's words to show, at least two, strictly increasing; the last
     * kept word is the last name, the others the first name. With `token` it turns the
     * confirmed name on (or puts a new legal name under it, free); without, or with a token whose
     * name is the same (`sameLegalName`), it re-picks words of the stored name, which spends the one
     * free name change (422 with none left, in the server's words).
     */
    putVerifiedName: (body: { token?: string; keep: number[] }) =>
      call<unknown>({ method: "PUT", path: "/me/verified-name", body }),
    /** 204: off. Free: no name change is spent. */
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

    /*
     * TOTRINSBEKRÆFTELSE (OSO-2226, backend OSO-2223/2224). A refused step-up
     * (`403 twoStepStepUpRequired`) never reaches these: the transport asks
     * for the factor and sends the call once more (src/auth/twoStep.ts).
     */
    twoStep: () => call<TwoStep>({ method: "GET", path: "/me/two-step" }),
    /** A fresh secret, its `otpauth://` URI and the setup token for `confirmTotp`, valid 15 minutes. */
    startTotp: () => call<S["TotpEnrolment"]>({ method: "POST", path: "/me/two-step/totp" }),
    /**
     * The FIRST factor needs the account's proof when `setupProofRequired` (else `{}`), and answers the ten
     * recovery codes, once. It is kept but not on until `activateTwoStep` (decision 4); a later one is on at once.
     */
    confirmTotp: (enrolment: string, code: string, proof?: AccountProof) =>
      call<FactorAdded>({ method: "POST", path: "/me/two-step/totp/confirm", body: { enrolment, code, ...proof } }),
    /** WebAuthn creation options for the native module (typed here until OSO-2224 is in the generated client). */
    // The FIRST passkey's proof goes with the options (OSO-2224 r1): checked before the phone makes anything.
    // A missing or wrong one is a field-level 422, and no options are issued. `{}` while two-step is on (step-up).
    passkeyOptions: (proof?: AccountProof) => call<unknown>({ method: "POST", path: "/me/two-step/passkeys/options", body: { ...proof } }),
    /** 201 `{ factor, recoveryCodes }`; 409 when this passkey is already on the account. */
    addPasskey: (credential: Record<string, unknown>, name?: string) =>
      call<FactorAdded>({ method: "POST", path: "/me/two-step/passkeys", body: { credential, ...(name ? { name } : {}) } }),
    /** Turns two-step on after the first method and the saved codes (decision 4); this session counts as passed. */
    // 409 when this session has no method waiting ("Opsætningen er udløbet. Start forfra.").
    activateTwoStep: () => call<TwoStep>({ method: "POST", path: "/me/two-step/activate" }),
    /** "Ikke nu" / "Spring over" on the offer (204): asked again in 30 days, once. */
    dismissTwoStepOffer: () => call<null>({ method: "POST", path: "/me/two-step/offer/dismiss" }),
    /** The last one turns two-step off. */
    removeTwoStepFactor: (id: number) => call<null>({ method: "DELETE", path: `/me/two-step/factors/${id}` }),
    turnOffTwoStep: () => call<null>({ method: "DELETE", path: "/me/two-step" }),
    newRecoveryCodes: () => call<S["RecoveryCodes"]>({ method: "POST", path: "/me/two-step/recovery-codes" }),
    /** Aktive sessioner (D11): newest first. */
    sessions: () => call<S["Session"][]>({ method: "GET", path: "/sessions", query: { limit: 50 } }),
    revokeSession: (id: number) => call<null>({ method: "DELETE", path: `/sessions/${id}` }),
    revokeOtherSessions: () => call<null>({ method: "DELETE", path: "/sessions", query: { scope: "others" } }),
  };
}

/** A factor was added; the ten recovery codes when it is the first (shown once), else null. */
export type FactorAdded = { factor: TwoStepFactor; recoveryCodes: string[] | null };
