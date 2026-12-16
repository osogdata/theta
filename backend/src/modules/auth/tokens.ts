import { randomBytes, timingSafeEqual } from "node:crypto";
import { activeKeyId, isKnownKeyId, mac, splitKeyId, type Purpose } from "../../crypto/keys.ts";

/**
 * THE TWO KINDS OF TOKEN THAT TRAVEL BY EMAIL
 *
 * Both follow `src/auth/tokens.ts`'s rule — the raw token never reaches the
 * database, only `hashToken()` of it — but each needs one thing that the shared
 * `mintToken()` does not give.
 *
 * 1. EMAIL TOKENS (activation, password reset) ARE HEX AFTER THE KEY ID.
 * `<kid>.<64 hex>`. The pages that used to reject anything but `[a-zA-Z0-9]`
 * (`next-app/app/u/activate-account/[token]`, `.../password-reset/[token]`)
 * no longer screen the shape — the token travels in the request BODY now
 * (§2.1) — so the `.` after the key id is safe; hex keeps the rest of it plain.
 *
 * 2. INVITE TOKENS MUST BE RE-DERIVABLE FROM THE ROW.
 * The admin screen's "copy link" / "resend" have to produce the link for an
 * invite issued days ago, while `invites.token_hash` is, correctly, one-way.
 * Storing the raw token would answer it, but that is exactly what the token
 * design forbids. So the token is DERIVED instead:
 *
 *     token = <kid> "." hex(HMAC(purposeKey("invite-token", kid), invite_id))
 *
 * - Unguessable: the key is a 256-bit HKDF-derived key (src/crypto/keys.ts),
 *   so knowing an invite id tells an attacker nothing.
 * - Reproducible: "copy link" recomputes it from the row's id and the key id
 *   its `token_hash` was written with (`liveInviteToken`), so a key rotation
 *   does not change a link that is already in somebody's inbox.
 * - Still hashed at rest: `token_hash` is `hashToken(token)`, and is what
 *   lookups match on, so a database leak yields no usable tokens.
 * - Group invite links use their own purpose key, so invite 42 and link 42
 *   can never share a token.
 *
 * Ids are never reused (bigserial identity), so two invites cannot share a
 * token.
 *
 * INTEGRATION: if the schema ever grows an `invites.token` (or an encrypted
 * one) this becomes a plain random token and the derivation goes away. It is
 * the one thing here that exists because of a shared-schema constraint rather
 * than because it is the best design.
 */

/** `<active kid>.<32 random bytes as hex>` — URL-safe, like every token. */
export function mintEmailToken(): string {
  return `${activeKeyId()}.${randomBytes(32).toString("hex")}`;
}

/**
 * The token for an invite, derived from its id under key `kid` (default: the
 * active one). Deterministic, unguessable. "Copy link" passes the kid the
 * row's `token_hash` was written with, so a rotation does not change links
 * already sent — see `liveInviteToken` in src/routes/v1/invites.ts.
 */
export function inviteTokenFor(inviteId: number, kid: string = activeKeyId()): string {
  return `${kid}.${mac("invite-token", kid, String(inviteId)).toString("hex")}`;
}

/**
 * The value `token_hash` is inserted with before the id is known. Random, so
 * two concurrent inserts cannot collide on `invites_token_hash_key`, and
 * overwritten inside the same transaction — it is never a live token.
 */
export function placeholderInviteHash(): string {
  return `pending:${randomBytes(16).toString("hex")}`;
}

/**
 * The token for a group's OPEN invitation link. Its own purpose key, so invite
 * 42 and link 42 can never share a token — the reason the old code carried two
 * domain strings.
 */
export function groupInviteLinkTokenFor(linkId: number, kid: string = activeKeyId()): string {
  return `${kid}.${mac("group-invite-link", kid, String(linkId)).toString("hex")}`;
}

/** The placeholder `token_hash` an invite link is inserted with. See above. */
export function placeholderInviteLinkHash(): string {
  return `pending-link:${randomBytes(16).toString("hex")}`;
}

/**
 * The token for a member's PERSONAL invitation link (OSO-454). Its own purpose
 * key, for the reason the group link has one: link 42 of either kind must
 * never share a token.
 */
export function personalInviteLinkTokenFor(linkId: number, kid: string = activeKeyId()): string {
  return `${kid}.${mac("personal-invite-link", kid, String(linkId)).toString("hex")}`;
}

/**
 * The token for a group conversation's invite link (OSO-1713). Its own
 * purpose key, as above: link 42 of any kind must never share a token.
 */
export function conversationInviteLinkTokenFor(linkId: number, kid: string = activeKeyId()): string {
  return `${kid}.${mac("conversation-invite-link", kid, String(linkId)).toString("hex")}`;
}

/**
 * A Messenger import's claim link for one name (OSO-1021) — derived like the
 * links above so the admin page can show it again, with a purpose key of its
 * own.
 */
export function messengerClaimTokenFor(
  authorId: number,
  nonce: number,
  kid: string = activeKeyId(),
): string {
  return `${kid}.${mac("messenger-claim", kid, `${authorId}.${nonce}`).toString("hex")}`;
}

/**
 * SHORT INVITE LINKS (OSO-1218)
 *
 * The links above put the whole 256-bit HMAC in the URL as hex: 64 characters
 * after `k1.`, which makes a QR code dense and a link ugly in a mail or a text.
 * The short form carries the row's id and the first 16 bytes of the SAME HMAC:
 *
 *     <kid> "." base64url(id as 8 bytes ‖ HMAC[0..16]) "x"      (33 characters)
 *
 * The fixed "x" is there so the link never ENDS in "-" or "_" (base64url's
 * two non-alphanumerics, ~2 in 64 tokens): some linkifiers leave a trailing
 * one out of the link, and the token would 404.
 *
 * A lookup checks those 16 bytes against a freshly computed HMAC (constant
 * time) and, when they match, EXPANDS the token back to the long form, which
 * is hashed and looked up exactly as before. Nothing stored changes, so a long
 * link already in somebody's inbox keeps working, and a rollback is safe for
 * every link handed out before this build. 128 bits of MAC is still far
 * beyond guessing.
 *
 * For email invites, groups' open links and personal links. A Messenger
 * claim link stays long.
 */
type InvitePurpose =
  | "invite-token"
  | "group-invite-link"
  | "personal-invite-link"
  | "conversation-invite-link";

/** The short form of the long invite token for row `id`. */
export function shortInviteToken(id: number, longToken: string): string {
  const split = splitKeyId(longToken);
  if (!split) return longToken;
  const idBytes = Buffer.alloc(8);
  idBytes.writeBigUInt64BE(BigInt(id));
  const tag = Buffer.from(split.rest, "hex").subarray(0, 16);
  return `${split.kid}.${Buffer.concat([idBytes, tag]).toString("base64url")}x`;
}

/**
 * The long token a short one stands for, or the token unchanged: a long one,
 * a malformed one, or a short one whose MAC does not match. Those last two
 * then hash to nothing and get the lookup's ordinary 404.
 *
 * An email invitation's COPIED token (`copiedInviteToken`) stands for the
 * mailed one, so it opens the same invitation on every route.
 */
export function expandInviteToken(purpose: InvitePurpose, token: string): string {
  const short = readShort(token);
  if (!short) return token;
  const matches =
    signedAs(short, purpose) || (purpose === "invite-token" && signedAs(short, "invite-copy"));
  if (!matches) return token;
  return `${short.kid}.${mac(purpose, short.kid, short.id).toString("hex")}`;
}

/**
 * "KOPIÉR LINK" HANDS OUT ITS OWN TOKEN FOR AN EMAIL INVITATION (OSO-2228).
 *
 * The mailed token is what lets `POST /registrations` make the account active
 * at once: it was sent to that address, so whoever holds it reads that inbox.
 * A copied link says nothing of the kind, since the admin who copied it can
 * type any address into the form. So the copy is signed under a purpose of
 * its own over the same row id: it opens the same invitation everywhere
 * (`expandInviteToken`), and `isCopiedInviteToken` tells the signup that the
 * address still has to be confirmed by mail. The mailed token leaves the
 * server only in the mail.
 *
 * `mailed` is the row's live mailed token, for its key id: a key rotation
 * moves both together.
 */
export function copiedInviteToken(inviteId: number, mailed: string): string {
  const kid = splitKeyId(mailed)?.kid ?? activeKeyId();
  return shortInviteToken(inviteId, `${kid}.${mac("invite-copy", kid, String(inviteId)).toString("hex")}`);
}

/** Was this invitation token copied by an admin, rather than mailed to the address? */
export function isCopiedInviteToken(token: string): boolean {
  const short = readShort(token);
  return short != null && signedAs(short, "invite-copy");
}

/** A short token's key id, row id and MAC prefix, or null for anything that is not one. */
function readShort(token: string): { kid: string; id: string; tag: Buffer } | null {
  const split = splitKeyId(token);
  if (!split || !isKnownKeyId(split.kid) || !/^[\w-]{32}x$/.test(split.rest)) return null;
  const raw = Buffer.from(split.rest.slice(0, 32), "base64url");
  return { kid: split.kid, id: raw.readBigUInt64BE(0).toString(), tag: raw.subarray(8) };
}

function signedAs(short: { kid: string; id: string; tag: Buffer }, purpose: Purpose): boolean {
  return timingSafeEqual(short.tag, mac(purpose, short.kid, short.id).subarray(0, 16));
}
