import { defineMessages } from "../core";

type Removal = "hidden" | "deleted" | null;

/** `/afgoerelser/[id]`: why a post or comment of yours was removed (src/notifications/DecisionScreen; the web's next-app/lib/i18n/messages/decisions.tsx). */
export default defineMessages({
  da: {
    title: "Afgørelse",
    /** The same words as the notification's sentence — see the web's `DecisionClient`. */
    heading: (isComment: boolean, removal: Removal) => {
      const subject = isComment ? "Din kommentar" : "Dit opslag";
      return removal === "hidden"
        ? `${subject} er skjult`
        : removal === "deleted"
          ? `${subject} er slettet`
          : `${subject} blev fjernet af en moderator`;
    },
    notFound: "Afgørelsen kunne ikke findes",
    notFoundHint: "Beskeden findes ikke længere, eller den er ikke din.",
    loadFailed: "Afgørelsen kunne ikke indlæses.",
    loadingDecision: "Indlæser afgørelse",
    inGroup: (group: string) => `I ${group}`,
    removedContent: "Det, der blev fjernet",
    reason: "Begrundelse",
    rule: (position: number, title: string) => `Regel ${position} — ${title}`,
    noRule: "Moderatoren henviste ikke til en bestemt regel.",
    moderatorNote: (note: string) => `Moderatorens bemærkning: ${note}`,
    seeRules: "Se gruppens regler",
    rephrase: (isComment: boolean): string =>
      isComment
        ? "Hvis du kan omformulere din kommentar, så den følger gruppens regler, er du velkommen til at skrive den igen."
        : "Hvis du kan omformulere dit opslag, så det følger gruppens regler, er du velkommen til at slå det op igen.",
    seeInThread: (isComment: boolean) => `Se ${isComment ? "kommentaren" : "opslaget"} i tråden`,
    gone: (isComment: boolean, deleted: boolean) =>
      `${isComment ? "Kommentaren" : "Opslaget"} ${deleted ? "er slettet og kan ikke længere ses." : "kan ikke længere åbnes."}`,
    // OSO-1595: removed by Theta's team after a report of illegal content.
    thetaHeading: (isComment: boolean, deleted: boolean) =>
      `Theta har ${deleted ? "slettet" : "skjult"} ${isComment ? "din kommentar" : "dit opslag"}`,
    thetaReason: (category: string) => `Anmeldt til Theta som ulovligt indhold: ${category}`,
    thetaNote: (note: string) => `Note fra Theta: ${note}`,
    thetaWayForward: "Er det en fejl, så svar på mailen, du fik fra Theta. Vi fortæller aldrig, hvem der har anmeldt.",
  },
  en: {
    title: "Decision",
    heading: (isComment, removal) => {
      const subject = isComment ? "Your comment" : "Your post";
      return removal === "hidden"
        ? `${subject} has been hidden`
        : removal === "deleted"
          ? `${subject} has been deleted`
          : `${subject} was removed by a moderator`;
    },
    notFound: "The decision couldn't be found",
    notFoundHint: "The message no longer exists, or it isn't yours.",
    loadFailed: "Couldn't load the decision.",
    loadingDecision: "Loading decision",
    inGroup: (group) => `In ${group}`,
    removedContent: "What was removed",
    reason: "Reason",
    rule: (position, title) => `Rule ${position} — ${title}`,
    noRule: "The moderator didn't refer to a specific rule.",
    moderatorNote: (note) => `The moderator's note: ${note}`,
    seeRules: "See the group rules",
    rephrase: (isComment) =>
      isComment
        ? "If you can rephrase your comment so it follows the group rules, you're welcome to write it again."
        : "If you can rephrase your post so it follows the group rules, you're welcome to post it again.",
    seeInThread: (isComment) => `See the ${isComment ? "comment" : "post"} in the thread`,
    gone: (isComment, deleted) =>
      `The ${isComment ? "comment" : "post"} ${deleted ? "has been deleted and can no longer be seen." : "can no longer be opened."}`,
    thetaHeading: (isComment, deleted) => `Theta has ${deleted ? "deleted" : "hidden"} ${isComment ? "your comment" : "your post"}`,
    thetaReason: (category) => `Reported to Theta as illegal content: ${category}`,
    thetaNote: (note) => `Note from Theta: ${note}`,
    thetaWayForward: "If this is a mistake, reply to the email Theta sent you. We never say who reported it.",
  },
  kl: {
    loadingDecision: "Aalajangiineq aaneqarpoq",
    title: "Aalajangiineq",
    heading: (isComment, removal) => {
      const subject = isComment ? "Oqaaseqaatit" : "Allagarsiussat";
      return removal === "hidden"
        ? `${subject} isertorneqarpoq`
        : removal === "deleted"
          ? `${subject} peerneqarpoq`
          : `${subject} nakkutilliisumit peerneqarpoq`;
    },
    notFound: "Aalajangiineq nassaarineqanngilaq",
    notFoundHint: "Oqariartuut piujunnaarpoq imaluunniit ilinnut tunngasuunngilaq.",
    // Unreviewed Greenlandic (OSO-666): documents.ts's loadFailed, about the decision.
    loadFailed: "Aalajangiineq aaneqarsinnaanngilaq.",
    inGroup: (group) => `Eqimattat: ${group}`,
    removedContent: "Peerneqartoq",
    reason: "Peqqutaa",
    rule: (position, title) => `Malittarisassaq ${position} — ${title}`,
    noRule: "Nakkutilliisoq malittarissassamut aalajangersimasumut innersuussinngilaq.",
    moderatorNote: (note) => `Nakkutilliisup oqaaseqaataa: ${note}`,
    seeRules: "Eqimattap malittarisassai takukkit",
    rephrase: (isComment) =>
      isComment
        ? "Oqaaseqaatit eqimattap malittarisassaanut naapertuuttumik allanngortissinnaagukkit allaqqiinnassaatit."
        : "Allagarsiussat eqimattap malittarisassaanut naapertuuttumik allanngortissinnaagukkit allagarsiusseqqiinnassaatit.",
    seeInThread: (isComment) => `${isComment ? "Oqaaseqaat" : "Allagarsiussaq"} inissisimaffiani takuuk`,
    gone: (isComment, deleted) =>
      `${isComment ? "Oqaaseqaat" : "Allagarsiussaq"} ${deleted ? "peerneqarpoq takuneqarsinnaajunnaarlunilu." : "ammarneqarsinnaajunnaarpoq."}`,
    thetaHeading: (isComment, deleted) => `Theta has ${deleted ? "deleted" : "hidden"} ${isComment ? "your comment" : "your post"}`,
    thetaReason: (category) => `Reported to Theta as illegal content: ${category}`,
    thetaNote: (note) => `Note from Theta: ${note}`,
    thetaWayForward: "If this is a mistake, reply to the email Theta sent you. We never say who reported it.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "inGroup", "loadFailed", "loadingDecision", "rephrase",
    "thetaHeading", "thetaNote", "thetaReason", "thetaWayForward",
  ],
});
