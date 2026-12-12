"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMitid";
import { cn } from "./ui/cn";

/**
 * MitID's mark as the feed's MitID card draws it (`WelcomePosts` `MitidAsk`):
 * the logo in MitID's own blue on a small white chip, in dark too. The blue is
 * the brand's, not a token. The file is a MASK over a fill rather than an
 * <img>: Windows high contrast leaves images alone, but recolours a fill.
 * Sized to the file's own 606×159, so it holds its room before the file loads.
 */
export function MitidMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "flex h-7 shrink-0 items-center justify-center rounded-md bg-white px-2.5 forced-colors:bg-[Canvas]",
        className,
      )}
    >
      <span
        role="img"
        aria-label="MitID" // i18n-ignore: a name
        className="block h-3 aspect-[606/159] bg-[#0060e6] [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:ButtonText]"
      />
    </span>
  );
}

interface MitidButtonProps {
  returnTo?: string;
  /**
   * "Verificér med navn" (true) or "uden navn" (false): the button says which,
   * and `/verificer` asks MitID's name for the pick only with it. Left out, it
   * is the plain "Verificér".
   */
  withName?: boolean;
  className?: string;
}

/**
 * Starts MitID, as Figma's "MitID/Knap web" (PR #203): MitID's own blue with
 * its logo in white, and what happens. The blue is the brand's, not a token.
 */
export function MitidButton({ returnTo, withName, className }: MitidButtonProps) {
  const pathname = usePathname();
  const t = useT(m);
  const href =
    `/verificer?return=${encodeURIComponent(returnTo ?? pathname)}` +
    (withName === undefined ? "" : `&navn=${withName ? "ja" : "nej"}`);
  const label = withName === undefined ? t.verify : withName ? t.verifyWithName : t.verifyWithoutName;

  return (
    <Link
      href={href}
      className={cn(
        "flex h-12 w-full items-center justify-center gap-2.5 rounded px-6 text-sm font-medium text-white no-underline bg-[#0060e6]",
        "transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        "forced-colors:border forced-colors:border-[color:ButtonText] forced-colors:text-[color:ButtonText]",
        className,
      )}
    >
      <span
        role="img"
        aria-label="MitID" // i18n-ignore: a name
        className="block h-3 aspect-[606/159] shrink-0 bg-white [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:ButtonText]"
      />
      {/* A space, so the name reads "MitID Verificér …", not "MitIDVerificér …". */}
      {" "}
      {label}
    </Link>
  );
}
