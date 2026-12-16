export type GetUserMedia = (constraints?: MediaStreamConstraints) => Promise<MediaStream>;

const browserGetUserMedia: GetUserMedia = (c) => navigator.mediaDevices.getUserMedia(c);

export type Device = "microphone" | "camera";
/**
 * Why a device is unusable: `blocked` (site setting), `dismissed` (the prompt was closed), `system`
 * (the OS has not given the browser access), `missing` (no such device), `busy` (another program has it).
 */
export type DeniedReason = "blocked" | "dismissed" | "system" | "missing" | "busy";
/** The raw error rides along: while this is an experiment, testers can tell us what happened. */
export interface Denied {
  device: Device;
  reason: DeniedReason;
  errorName?: string;
  errorMessage?: string;
}

// Duck-typed: a DOMException is not always an `Error` (other realms, jsdom).
const errorName = (err: unknown) => (typeof (err as Error | null)?.name === "string" ? (err as Error).name : "");
const errorMessage = (err: unknown) => (typeof (err as Error | null)?.message === "string" ? (err as Error).message : "");

/** "Permission denied by system": the OS, not the site, said no. */
function isSystem(err: unknown): boolean {
  const name = errorName(err);
  return (
    (name === "NotAllowedError" || name === "SecurityError" || name === "NotReadableError") &&
    /system/i.test(errorMessage(err))
  );
}

/** The browser (or the user, or the system) refused, as opposed to there being no such device. */
export function isBlocked(err: unknown): boolean {
  const name = errorName(err);
  return name === "NotAllowedError" || name === "SecurityError" || isSystem(err);
}

/** Says why `err` stopped `device`. */
export async function diagnose(err: unknown, device: Device): Promise<Denied> {
  const name = errorName(err);
  const raw = { errorName: name || undefined, errorMessage: errorMessage(err) || undefined };
  const make = (reason: DeniedReason): Denied => ({ device, reason, ...raw });
  if (isSystem(err)) return make("system");
  if (name === "NotAllowedError" || name === "SecurityError") {
    try {
      const status = await navigator.permissions.query({ name: device } as unknown as PermissionDescriptor);
      return make(status.state === "prompt" ? "dismissed" : "blocked");
    } catch {
      return make("blocked");
    }
  }
  return make(name === "NotFoundError" || name === "OverconstrainedError" ? "missing" : "busy");
}

/**
 * The permission check before a call is made (F13): asks for the mic, plus
 * the camera for video, in one prompt, and stops the probe tracks. Says which
 * device was refused and why, so no call row and no ring exist for a call that
 * cannot start. A video call on a machine with no camera still goes ahead, and
 * so does a call on a machine with no microphone: "noMic" joins listen-only.
 */
export async function preflight(
  media: "audio" | "video",
  getUserMedia: GetUserMedia = browserGetUserMedia,
): Promise<"ok" | "noMic" | Denied> {
  const probe = async (c: MediaStreamConstraints) => {
    const stream = await getUserMedia(c);
    for (const t of stream.getTracks()) t.stop();
  };
  try {
    await probe(media === "video" ? { audio: true, video: true } : { audio: true });
    return "ok";
  } catch (err) {
    if (media === "audio") return missingMic(err) ? "noMic" : diagnose(err, "microphone");
    let noMic = false;
    try {
      await probe({ audio: true });
    } catch (micErr) {
      if (!missingMic(micErr)) return diagnose(micErr, "microphone");
      noMic = true;
    }
    if (noMic) {
      // The camera is still asked for, with or without a microphone.
      try {
        await probe({ video: true });
      } catch (camErr) {
        if (isBlocked(camErr)) return diagnose(camErr, "camera");
      }
      return "noMic";
    }
    return isBlocked(err) ? diagnose(err, "camera") : "ok";
  }
}

const missingMic = (err: unknown) => errorName(err) === "NotFoundError" || errorName(err) === "OverconstrainedError";
