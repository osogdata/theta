"use client";

import { systemConfirmsCopy } from "@/lib/clipboard";
import { useEffect } from "react";
import { Button, type ButtonProps } from "./ui/Button";
import { useShareLink } from "@/lib/hooks/useShareLink";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cShare";
import { showNotice } from "@/lib/notice";
import { OUTLINE_ICON_BUTTON } from "./GroupNotificationBell";

/**
 * "SEND DET HER TIL NOGEN" — ONE BUTTON, TWO WAYS OF DOING IT
 *
 * The group sidebar has had a share button since the beginning; the event page
 * had none, which is what OSO-394 was reported as ("no share or invite button
 * on the event page"). Rather than write a second one, the sidebar's became
 * this and both surfaces render it.
 *
 * THE NATIVE SHARE SHEET WHERE THERE IS ONE, THE CLIPBOARD WHERE THERE IS NOT
 * — and deliberately not as two components or two branches of markup. On a
 * phone, "share" means the OS sheet with Messages, WhatsApp and Mail in it;
 * on a desktop browser without `navigator.share` it means the link on the
 * clipboard. That is one intent with two implementations, so the BRANCH IS IN
 * THE HANDLER and the button is one button. It also means nothing about the
 * rendered markup depends on a browser API, which is what keeps the server
 * render and the hydrated one identical.
 *
 * A DISMISSED SHARE SHEET IS NOT A FAILURE. `navigator.share` rejects with an
 * `AbortError` when the user backs out of the sheet, and copying the link (or
 * flashing an error) at that point would be doing something they just declined.
 * Any OTHER rejection — a browser that advertises the API and refuses the
 * payload, a non-secure context — falls through to the clipboard, so the
 * gesture still does something.
 *
 * THE LABEL STATES COME FROM `useCopyToClipboard`, verbatim: "Link kopieret!"
 * and "Kunne ikke kopiere linket". A successful native share leaves the button
 * idle, which is right — nothing was copied, and the sheet said its own piece.
 *
 * THE CAVEAT IS THE CALLER'S JOB, because only the caller knows the rule. It
 * is rendered when the link needs a word of context in a stranger's hands: an
 * event that is not publicly visible, or a Skjult group, whose link is the
 * only way anybody finds it (OSO-932). A private group's link deliberately has
 * no caveat — it resolves to a real page with a join wall, which is exactly
 * what sharing it is for.
 */
export interface ShareButtonProps
  extends Pick<ButtonProps, "variant" | "size" | "fullWidth"> {
  /** What the button says when nothing has happened yet. */
  label: string;
  /** The heading the OS share sheet shows — the event title, the group name. */
  title: string;
  /**
   * The path to share, as an ABSOLUTE PATH (`/begivenheder/8`), not a URL.
   *
   * The origin is read from `window` inside the handler, so this component can
   * be rendered on the server; a caller that pasted `window.location.origin`
   * into a prop would crash the SSR pass of every page holding one.
   */
  path?: string;
  /**
   * A whole URL the server minted, shared as it is: a group's open invite
   * link (OSO-1555). Wins over `path`.
   */
  url?: string | null;
  /** Shown under the button when the link will not open for a stranger. */
  caveat?: string | null;
  /** Applied to the wrapper, so the caveat travels with the button's spacing. */
  className?: string;
  /**
   * Just the icon, in a bordered square (the event page's row of buttons);
   * `label` becomes its name and tooltip, and "Link kopieret!" a notice.
   */
  iconOnly?: boolean;
}

export function ShareButton({
  label,
  title,
  path = "",
  url,
  caveat,
  className,
  variant = "outline",
  size = "sm",
  fullWidth,
  iconOnly = false,
}: ShareButtonProps) {
  const { status, share: shareLink } = useShareLink();
  const t = useT(m);

  // The origin is read here, in the handler, so this renders on the server.
  const share = () => shareLink(url ?? `${window.location.origin}${path}`, title);

  // With no label to change, the outcome is said in a notice instead.
  useEffect(() => {
    if (!iconOnly) return;
    // Not where the phone says "Copied" itself (`systemConfirmsCopy`).
    if (status === "copied") void systemConfirmsCopy().then((says) => says || showNotice(t.linkCopied));
    else if (status === "failed") showNotice(t.copyFailed);
  }, [iconOnly, status, t]);

  const icon = <ShareIcon />;

  if (iconOnly) {
    return (
      <button
        type="button"
        onClick={() => void share()}
        aria-label={label}
        title={label}
        className={`${OUTLINE_ICON_BUTTON}${className ? ` ${className}` : ""}`}
      >
        {icon}
      </button>
    );
  }

  return (
    <div className={className}>
      <Button
        variant={variant}
        size={size}
        fullWidth={fullWidth}
        onClick={() => void share()}
      >
        {icon}
        {status === "copied"
          ? t.linkCopied
          : status === "failed"
            ? t.copyFailed
            : label}
      </Button>
      {caveat && (
        <p className="mt-1 text-xs text-subtle-foreground">{caveat}</p>
      )}
    </div>
  );
}

/** The share mark: three dots joined. Also on your own profile's Del din profil (R8). */
export function ShareIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  );
}
