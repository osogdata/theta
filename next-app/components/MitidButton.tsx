"use client";

// MitID UX requirements: https://www.mitid.dk/en-gb/about-mitid/for-developers/
// Button: background #0060e6, white text, border-radius 4px, height 48px
// Font: IBM Plex Sans

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMitid";

interface MitidButtonProps {
  returnTo?: string;
  /**
   * "Verificér med navn" (true) or "uden navn" (false): the button says which,
   * and `/verificer` asks MitID's name for the pick only with it. Left out, it
   * is the plain "Verificér".
   */
  withName?: boolean;
  /** The id of the text explaining this choice. */
  describedBy?: string;
}

export function MitidButton({ returnTo, withName, describedBy }: MitidButtonProps) {
  const pathname = usePathname();
  const t = useT(m);
  const href =
    `/verificer?return=${encodeURIComponent(returnTo ?? pathname)}` +
    (withName === undefined ? "" : `&navn=${withName ? "ja" : "nej"}`);
  const label = withName === undefined ? t.verify : withName ? t.verifyWithName : t.verifyWithoutName;

  return (
    <Link
      href={href}
      aria-describedby={describedBy}
      // Windows high contrast drops the blue: a ButtonText edge and text keep
      // it a button rather than a stray link. The white is a class, not in
      // `style`, or it would outrank the high-contrast one.
      className="text-white forced-colors:border forced-colors:border-[color:ButtonText] forced-colors:text-[color:ButtonText]"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "10px",
        background: "#0060e6",
        borderRadius: "4px",
        height: "48px",
        padding: "0 24px",
        fontSize: "15px",
        fontWeight: 500,
        fontFamily: "'IBM Plex Sans', sans-serif",
        textDecoration: "none",
        width: "100%",
        boxSizing: "border-box",
      }}
    >
      {/* The logo file as a MASK over a fill, rather than an <img> whitened by
          a filter: Windows high contrast leaves images alone, so a white logo
          vanished on its light Canvas; a fill it can recolour to the button's
          text. Sized to the file's own 606×159, so it takes its room before
          the file arrives instead of jumping in from zero width. */}
      <span
        role="img"
        aria-label="MitID" // i18n-ignore: a name
        className="block h-6 aspect-[606/159] shrink-0 bg-white [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:ButtonText]"
      />
      {label}
    </Link>
  );
}
