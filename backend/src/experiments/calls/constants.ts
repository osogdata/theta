/** Calls constants (spec §5.1). Times are seconds. */

/** Ring timeout (1:1 and group); also how long a ring push stays fresh (`expires_at`). */
export const CALL_RING_SECONDS = 60;
/** A group rings only when at most this many live accepted members would be rung. */
export const GROUP_RING_MAX_MEMBERS = 8;
/** LiveKit room `max_participants` for a group call. */
export const CALL_MAX_PARTICIPANTS = 16;
/** Mic starts muted when the call already has at least this many people. */
export const CALL_AUTO_MUTE_AT = 8;
/** Lifetime of a minted LiveKit join token. */
export const CALL_TOKEN_TTL_SECONDS = 600;
/** The sweep ends `ringing` calls older than CALL_RING_SECONDS + this as missed. */
export const CALL_SWEEP_GRACE_SECONDS = 10;
/**
 * The sweep asks LiveKit about `active` calls answered longer ago than this,
 * and ends those whose room is gone (a lost `room_finished`).
 */
export const CALL_ROOM_CHECK_AFTER_SECONDS = 120;
/** LiveKit room `empty_timeout`. */
export const CALL_ROOM_EMPTY_TIMEOUT_SECONDS = 30;
/** Data-message topic for call signals. */
export const CALL_SIGNAL_TOPIC = "theta.call";
