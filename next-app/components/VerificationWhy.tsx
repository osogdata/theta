"use client";

import { useT } from "@/lib/i18n/client";
import explained from "@/lib/i18n/messages/verificationExplained";

/**
 * WHY THETA VERIFIES: the intro and the four reasons, without a heading, so
 * the settings page's box, the welcome page's dialog and the user guide
 * (`/om/brugervejledning`) say it from one place.
 */
export function VerificationWhy() {
  const te = useT(explained);
  const points = [
    [te.why1Title, te.why1Body],
    [te.why2Title, te.why2Body],
    [te.why3Title, te.why3Body],
    [te.why4Title, te.why4Body],
  ];
  return (
    <>
      <p className="text-sm text-muted-foreground">{te.whyIntro}</p>
      <dl className="mt-4 space-y-3">
        {points.map(([title, body]) => (
          <div key={title}>
            <dt className="text-sm font-medium text-foreground">{title}</dt>
            <dd className="text-sm text-muted-foreground">{body}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/**
 * WHAT THETA DOES WITH YOUR INFORMATION: the six answers, without a heading,
 * for the settings page and the user guide. Every sentence is a promise about
 * the code (see the messages file).
 */
export function VerificationData() {
  const te = useT(explained);
  const parts = [
    [te.data1Title, te.data1Body],
    [te.data2Title, te.data2Body],
    [te.data3Title, te.data3Body],
    [te.data4Title, te.data4Body],
    [te.data5Title, te.data5Body],
    [te.data6Title, te.data6Body],
  ];
  return (
    <dl className="space-y-3">
      {parts.map(([title, body]) => (
        <div key={title}>
          <dt className="text-sm font-medium text-foreground">{title}</dt>
          <dd className="text-sm text-muted-foreground break-words">{body}</dd>
        </div>
      ))}
    </dl>
  );
}
