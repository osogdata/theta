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
    /** The account has a passkey or an authenticator app. */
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
     * Turning two-step ON proves the account first, as a password change
     * does (`requireAccountProof`): the password, or for an account with none
     * the code `POST /me/account-code` mailed. Adding a factor while it is on
     * needs a step-up instead, and these are ignored.
     */
    currentPassword: z.string().max(200).optional(),
    emailCode: z.string().max(32).optional(),
  })
  .meta({ id: "TotpConfirmBody" });

export const TotpConfirmedSchema = z
  .object({
    factor: TwoStepFactorSchema,
    /**
     * The ten recovery codes, `xxxxx-xxxxx`, when this turned two-step on.
     * Shown ONCE: they are stored hashed. `null` when a factor was added.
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

export const TwoStepVerifyBodySchema = z
  .strictObject({
    method: z.enum(["totp", "recoveryCode", "passkey"]),
    /** The six digits, or a recovery code (`xxxxx-xxxxx`, hyphen and case optional). */
    code: z.string().max(64).optional(),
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
