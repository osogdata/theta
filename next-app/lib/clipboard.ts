/** State of a "copy this link" button: nothing clicked yet, copied, or the write was refused. */
export type CopyStatus = "idle" | "copied" | "failed";

/**
 * Copy `text` to the clipboard, resolving to whether it actually landed there.
 *
 * `navigator.clipboard.writeText` rejects on a denied permission, a blocking
 * extension, or a document that lost focus mid-write, and the whole API is
 * absent outside a secure context. Callers that flip a "Kopieret!" label
 * without checking end up claiming a success that never happened (and leaking
 * an unhandled rejection), so this narrows all of that to a single boolean.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * COPY TEXT THAT IS NOT HERE YET — a link the click is about to make.
 *
 * A browser lets a page write to the clipboard only while the click is fresh,
 * and Safari counts a network round trip as stale: `writeText` after `await`
 * is refused there. A `ClipboardItem` holding a PROMISE is written at once,
 * inside the click, and filled when the text arrives. Where that is not
 * supported, the text is awaited and written the ordinary way. Resolves to
 * whether it landed, like `copyToClipboard`; a rejected `text` is `false`.
 */
export async function copyToClipboardWhenReady(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function") {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    }
  } catch {
    // Fall through: a browser that refuses the promise form may take the text.
  }
  try {
    return await copyToClipboard(await text);
  } catch {
    return false;
  }
}

/**
 * DOES THE PHONE ITSELF SAY "COPIED"? From Android 13 on the system shows its
 * own confirmation whenever something lands on the clipboard, and Android's
 * guidance is that an app then shows none of its own — two popups say one
 * thing twice (Thea, 2026-11-24). Only when we KNOW: the real version comes
 * from the browser's client hints (Chromium; its user-agent string says
 * "Android 10" for every phone), else from a user-agent string that carries
 * it (Firefox). Anything unknown — and every iPhone and computer — keeps our
 * own notice.
 */
let systemConfirms: Promise<boolean> | null = null;
export function systemConfirmsCopy(): Promise<boolean> {
  return (systemConfirms ??= readSystemConfirms());
}

const FIRST_CONFIRMING_ANDROID = 13;

async function readSystemConfirms(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const hints = (navigator as Navigator & {
    userAgentData?: { platform?: string; getHighEntropyValues?: (h: string[]) => Promise<{ platformVersion?: string }> };
  }).userAgentData;
  try {
    if (hints?.platform === "Android" && hints.getHighEntropyValues) {
      const { platformVersion } = await hints.getHighEntropyValues(["platformVersion"]);
      const major = Number.parseInt(platformVersion ?? "", 10);
      return Number.isFinite(major) && major >= FIRST_CONFIRMING_ANDROID;
    }
  } catch {
    return false;
  }
  // Chromium's reduced string ("Android 10; K") says nothing about the phone.
  const ua = navigator.userAgent;
  if (/Android 10; K\b/.test(ua)) return false;
  const major = Number.parseInt(ua.match(/Android (\d+)/)?.[1] ?? "", 10);
  return Number.isFinite(major) && major >= FIRST_CONFIRMING_ANDROID;
}

/** Test seam: forget the answer, so a test can stub another phone. */
export function forgetSystemConfirmsCopy() {
  systemConfirms = null;
}
