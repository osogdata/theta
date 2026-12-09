import { defineMessages } from "../core";

/**
 * OSO-1105 — a suspended member: `SuspensionBanner`, `PostJoinPrompt`, and the
 * suspended marker in the member lists. The banner's sentence is the API's
 * refusal word for word (`memberSuspended` in backend/src/messages/groups.ts).
 */
export default defineMessages({
  da: {
    /** `until` is "22. oktober kl. 11.26". */
    suspendedUntil: (until: string) => `Du er suspenderet fra at skrive i gruppen indtil ${until}.`,
    canStillRead: "Du kan stadig læse med og tilmelde dig begivenheder.",
    suspendedUntilShort: (until: string) => `Suspenderet til ${until}`,
  },
  en: {
    suspendedUntil: (until) => `You're suspended from posting in the group until ${until}.`,
    canStillRead: "You can still read along and sign up for events.",
    suspendedUntilShort: (until) => `Suspended until ${until}`,
  },
  kl: {
    suspendedUntil: (until) => `${until} tikillugu eqimattami allanissamut tunuartitaavutit.`,
    canStillRead: "Suli atuarsinnaavutit pisussanullu nalunaarsinnaallutit.",
    suspendedUntilShort: (until) => `${until} tikillugu tunuartitaavoq`,
  },
});
