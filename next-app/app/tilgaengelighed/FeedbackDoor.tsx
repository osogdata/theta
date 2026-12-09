"use client";

import { useEffect, useRef } from "react";
import { useFeedback } from "@/components/FeedbackButton";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { Button } from "@/components/ui";
import { SUPPORT_EMAIL } from "@/lib/support";

/**
 * The two ways to say something does not work, side by side: "Giv feedback"
 * (the dialog the menu opens, not a form of its own) or a mail. Where
 * feedback is hidden (signed out) only the mail is left, and the sentence
 * says only that.
 *
 * `signedIn` is the server's word (the session cookie): until the browser
 * knows who is signed in, a signed-in reader sees the button already, rather
 * than the signed-out sentence first and the button popping in after it.
 */
/** The door's words; `lang` is the page's, so the English statement's door is English. */
const TEXT = {
  da: {
    mailOnly:
      "Oplever du problemer med tilgængeligheden på Theta, vil vi rigtig gerne høre om det. Send os en email på",
    mailOnlyEnd: ", så fikser vi det.",
    both: "Oplever du problemer med tilgængeligheden på Theta, vil vi rigtig gerne høre om det. Brug feedback-knappen, eller send os en email, så fikser vi det.",
    button: "Giv feedback",
  },
  en: {
    mailOnly:
      "If you run into accessibility problems on Theta, we would really like to hear about it. Send us an email at",
    mailOnlyEnd: ", and we will fix it.",
    both: "If you run into accessibility problems on Theta, we would really like to hear about it. Use the feedback button, or send us an email, and we will fix it.",
    button: "Give feedback",
  },
};

export function FeedbackDoor({
  signedIn,
  lang = "da",
}: {
  signedIn: boolean;
  lang?: "da" | "en";
}) {
  const t = TEXT[lang];
  const { openFeedback, feedbackAvailable } = useFeedback();
  const { isPending } = useCurrentUser();
  // A press before the browser knows who is signed in opens the dialog once it does.
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    if (feedbackAvailable) {
      asked.current = false;
      openFeedback();
    } else if (!isPending) {
      // Not signed in after all (a cookie left from an ended session): the press is dropped.
      asked.current = false;
    }
  }, [feedbackAvailable, isPending, openFeedback]);
  const mail = (
    <a
      href={`mailto:${SUPPORT_EMAIL}`}
      className="text-primary underline"
    >
      {SUPPORT_EMAIL}
    </a>
  );
  if (!feedbackAvailable && !(signedIn && isPending)) {
    return (
      <p>
        {t.mailOnly} {mail}
        {t.mailOnlyEnd}
      </p>
    );
  }
  return (
    <>
      <p>{t.both}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="button"
          onClick={() =>
            feedbackAvailable ? openFeedback() : (asked.current = true)
          }
        >
          {t.button}
        </Button>
        {mail}
      </div>
    </>
  );
}
