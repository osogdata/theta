import { z } from "zod";
import { entityId, timestamp } from "./common.ts";

/**
 * TOTRINSBEKRÆFTELSE (OSO-2223). The words are the spec's (D1):
 * Totrinsbekræftelse, Adgangsnøgle (`passkey`), Godkendelsesapp (`totp`),
 * Reservekoder (`recoveryCode`).
 */

export const TwoStepFactorSchema = z
  .object({
    id: entityId("twoStepFactor"),
    kind: z.enum(["passkey", "totp"]),
    /** "iPhone", "YubiKey"; an authenticator app is "Godkendelsesapp" unless renamed. */
    name: z.string(),
    createdAt: timestamp(),
    lastUsedAt: timestamp().nullable(),
  })
  .meta({ id: "TwoStepFactor" });

export const TwoStepSchema = z
  .object({
    /** Two-step is on: the account has an active passkey or authenticator app. */
    enabled: z.boolean(),
    /**
     * This session has not passed it yet (D4): only the two-step routes
     * answer. `factors` is empty and `recoveryCodesLeft` null until it has.
     */
    pending: z.boolean(),
    /** What the two-step screen may offer. */
    methods: z.object({
      totp: z.boolean(),
      passkey: z.boolean(),
      recoveryCode: z.boolean(),
      /**
       * The account is verified with MitID, so a lost factor can be reset
       * with it (`POST /two-step/mitid-reset`, D7). False: "Kontakt os".
       */
      mitid: z.boolean(),
    }),
    factors: z.array(TwoStepFactorSchema),
    recoveryCodesLeft: z.number().int().nullable(),
    /** When this session last passed it; a step-up is fresh for 15 minutes. */
    verifiedAt: timestamp().nullable(),
    /**
     * May this person turn it on (or add a factor)? Staff only until
     * `THETA_TWO_STEP_FROM`, everyone from it.
     */
    mayEnrol: z.boolean(),
    /**
     * Two-step is open to every member: `THETA_TWO_STEP_FROM` has passed.
     * Before it `mayEnrol` is true for staff only, so this, not `mayEnrol`,
     * says whether to offer it to members.
     */
    live: z.boolean(),
    /**
     * Turning it on asks the account's proof first ("Er det dig?":
     * `currentPassword`, or `emailCode` for an account with no password):
     * this session signed in, and last gave that proof to a setup route,
     * more than 15 minutes ago. False, the first factor's setup takes `{}`:
     * one accepted proof covers the wizard's calls for 15 minutes. Always
     * false while `enabled` (adding a factor then asks a step-up).
     */
    setupProofRequired: z.boolean(),
  })
  .meta({ id: "TwoStep" });

export const TotpEnrolmentSchema = z
  .object({
    /** The secret, base32, for typing into the app by hand. */
    secret: z.string(),
    /** `otpauth://totp/…`, for the QR code. */
    otpauthUri: z.string(),
    /** Send back with the first code to `POST /me/two-step/totp/confirm`. Valid 15 minutes. */
    enrolment: z.string(),
  })
  .meta({ id: "TotpEnrolment" });

export const TotpConfirmBodySchema = z
  .strictObject({
    enrolment: z.string().min(1).max(4096),
    /** The six digits the app shows now. */
    code: z.string().min(1).max(32),
    name: z.string().trim().min(1).max(64).optional(),
    /**
     * Turning two-step ON proves the account first when
     * `TwoStep.setupProofRequired`, as a password change does
     * (`requireAccountProof`): the password, or for an account with none the
     * code `POST /me/account-code` mailed. Otherwise, and while it is on (a
     * step-up instead), these are ignored.
     */
    currentPassword: z.string().max(200).optional(),
    emailCode: z.string().max(32).optional(),
  })
  .meta({ id: "TotpConfirmBody" });

export const TotpConfirmedSchema = z
  .object({
    factor: TwoStepFactorSchema,
    /**
     * The ten recovery codes, `xxxxx-xxxxx`, when this was the FIRST factor
     * (stored waiting for `POST /me/two-step/activate`). Shown ONCE: they are
     * stored hashed. `null` when a factor was added while two-step is on.
     */
    recoveryCodes: z.array(z.string()).nullable(),
  })
  .meta({ id: "TotpConfirmed" });

export const RecoveryCodesSchema = z
  .object({ recoveryCodes: z.array(z.string()) })
  .meta({ id: "RecoveryCodes" });

export const RenameFactorBodySchema = z
  .strictObject({ name: z.string().trim().min(1).max(64) })
  .meta({ id: "RenameTwoStepFactorBody" });

/*
 * ADGANGSNØGLER (OSO-2224). The WebAuthn JSON forms (Level 3): an options
 * object goes straight to `PublicKeyCredential.parseCreationOptionsFromJSON`
 * / `parseRequestOptionsFromJSON` (or the native module), and the
 * credential's `toJSON()` comes straight back. The fields a client reads are
 * typed; whatever else the standard adds passes through.
 */

const CredentialDescriptorSchema = z.looseObject({
  /** base64url. */
  id: z.string(),
  type: z.literal("public-key"),
  transports: z.array(z.string()).optional(),
});

export const PasskeyCreationOptionsSchema = z
  .looseObject({
    rp: z.looseObject({ id: z.string().optional(), name: z.string() }),
    /** `id` is the account's user handle, base64url. */
    user: z.looseObject({ id: z.string(), name: z.string(), displayName: z.string() }),
    challenge: z.string(),
    pubKeyCredParams: z.array(z.looseObject({ alg: z.number(), type: z.literal("public-key") })),
    timeout: z.number().optional(),
    excludeCredentials: z.array(CredentialDescriptorSchema).optional(),
    authenticatorSelection: z.looseObject({}).optional(),
    attestation: z.string().optional(),
    extensions: z.looseObject({}).optional(),
  })
  .meta({ id: "PasskeyCreationOptions" });

export const PasskeyRequestOptionsSchema = z
  .looseObject({
    challenge: z.string(),
    rpId: z.string().optional(),
    timeout: z.number().optional(),
    /** Absent for the sign-in from the email field: any passkey for this site. */
    allowCredentials: z.array(CredentialDescriptorSchema).optional(),
    userVerification: z.string().optional(),
    extensions: z.looseObject({}).optional(),
  })
  .meta({ id: "PasskeyRequestOptions" });

const encoded = z.string().max(16_384);

/** `navigator.credentials.create()`'s credential, `toJSON()`ed. */
export const PasskeyRegistrationSchema = z
  .looseObject({
    id: z.string().max(1024),
    rawId: z.string().max(1024),
    type: z.literal("public-key"),
    response: z.looseObject({
      clientDataJSON: encoded,
      attestationObject: encoded,
      transports: z.array(z.string().max(32)).max(16).optional(),
    }),
    authenticatorAttachment: z.string().max(32).optional(),
    clientExtensionResults: z.looseObject({}),
  })
  .meta({ id: "PasskeyRegistration" });

/** `navigator.credentials.get()`'s credential, `toJSON()`ed. */
export const PasskeyAssertionSchema = z
  .looseObject({
    id: z.string().max(1024),
    rawId: z.string().max(1024),
    type: z.literal("public-key"),
    response: z.looseObject({
      clientDataJSON: encoded,
      authenticatorData: encoded,
      signature: encoded,
      userHandle: z.string().max(1024).optional(),
    }),
    authenticatorAttachment: z.string().max(32).optional(),
    clientExtensionResults: z.looseObject({}),
  })
  .meta({ id: "PasskeyAssertion" });

/**
 * Asking for creation options. Turning two-step ON proves the account HERE
 * when `TwoStep.setupProofRequired`, before the device makes a passkey (as
 * `TotpConfirmBody` does at its end): the password, or for an account with
 * none the code `POST /me/account-code` mailed. Otherwise, and while two-step
 * is on (a step-up instead), these are ignored and the body is `{}`.
 */
export const PasskeyOptionsBodySchema = z
  .strictObject({
    currentPassword: z.string().max(200).optional(),
    emailCode: z.string().max(32).optional(),
  })
  .meta({ id: "PasskeyOptionsBody" });

export const PasskeyRegisterBodySchema = z
  .strictObject({
    credential: PasskeyRegistrationSchema,
    /** "iPhone", "YubiKey". "Adgangsnøgle" when left out. */
    name: z.string().trim().min(1).max(64).optional(),
  })
  .meta({ id: "PasskeyRegisterBody" });

/** A factor was added; the ten recovery codes when it was the first (waiting for activation), else `null` (shown once). */
export const TwoStepFactorAddedSchema = z
  .object({
    factor: TwoStepFactorSchema,
    recoveryCodes: z.array(z.string()).nullable(),
  })
  .meta({ id: "TwoStepFactorAdded" });

/** `POST /two-step/mitid-reset/start`: the nonce the website passes to Idura (Criipto SDK `nonce`). */
export const MitidResetStartSchema = z.object({ nonce: z.string() }).meta({ id: "MitidResetStart" });

export const PasskeySignInBodySchema = z
  .strictObject({ credential: PasskeyAssertionSchema })
  .meta({ id: "PasskeySignInBody" });

export const TwoStepVerifyBodySchema = z
  .strictObject({
    method: z.enum(["totp", "recoveryCode", "passkey"]),
    /** The six digits, or a recovery code (`xxxxx-xxxxx`, hyphen and case optional). */
    code: z.string().max(64).optional(),
    /** `passkey`: the credential answering `POST /two-step/passkey-options`' challenge. */
    credential: PasskeyAssertionSchema.optional(),
  })
  .meta({ id: "TwoStepVerifyBody" });

export const SecurityEventSchema = z
  .object({
    id: entityId("securityEvent"),
    /** `two_step_enabled`, `factor_removed`, `user_suspended`, … (D10). */
    kind: z.string(),
    /** Who did it: the person, or a staff member. `null` once that account is deleted. */
    actorId: entityId("user").nullable(),
    detail: z.record(z.string(), z.unknown()),
    createdAt: timestamp(),
  })
  .meta({ id: "SecurityEvent" });
