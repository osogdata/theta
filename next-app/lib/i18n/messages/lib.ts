import { defineMessages } from "../core";

/** What `useContentModeration` moderates, as its error messages name it. */
type Kind = "post" | "comment";
const SUBJECT_DA: Record<Kind, string> = { post: "Opslaget", comment: "Kommentaren" };
const SUBJECT_KL: Record<Kind, string> = { post: "Allagarsiussaq", comment: "Oqaaseqaat" };

/**
 * Texts that `lib/` helpers and hooks show: upload and moderation fallbacks,
 * the DM button's refusals, the emoji upload checks, the calendar file.
 */
export default defineMessages({
  da: {
    uploadFileFailed: "Filen kunne ikke uploades. Prøv igen.",
    uploadImageFailed: "Billedet kunne ikke uploades. Prøv igen.",
    uploadVideoFailed: "Videoen kunne ikke uploades. Prøv igen.",
    videoProcessingFailed: "Videoen kunne ikke behandles og kan ikke vedhæftes.",
    removeVideoFailed: "Videoen kunne ikke fjernes. Prøv igen.",

    editLoadFailed: (kind: Kind) => `${SUBJECT_DA[kind]} kunne ikke hentes til redigering. Prøv igen.`,
    deleteFailed: (kind: Kind) => `${SUBJECT_DA[kind]} kunne ikke slettes. Prøv igen.`,
    hideFailed: (kind: Kind) => `${SUBJECT_DA[kind]} kunne ikke skjules. Prøv igen.`,
    unhideFailed: (kind: Kind) => `${SUBJECT_DA[kind]} kunne ikke vises igen. Prøv igen.`,
    reportFailed: "Anmeldelsen kunne ikke sendes. Prøv igen.",

    dmSharedGroupOnly: "Du kan kun sende beskeder til personer, du deler en gruppe med",
    openConversationFailed: "Samtalen kunne ikke åbnes. Prøv igen.",

    emojiNotImage: "Kun billedfiler er tilladt (PNG, JPG, GIF, WebP).",
    emojiTooLarge: "Billedet er for stort. Maks 2 MB.",

    /** The last line of a downloaded event's description. */
    icsSeeEvent: (url: string) => `Se begivenheden: ${url}`,
    /** The .ics filename when the title has no letters to make one from. */
    icsFallbackName: "begivenhed",
  },
  en: {
    uploadFileFailed: "Couldn't upload the file. Please try again.",
    uploadImageFailed: "Couldn't upload the image. Please try again.",
    uploadVideoFailed: "Couldn't upload the video. Please try again.",
    videoProcessingFailed: "The video couldn't be processed and can't be attached.",
    removeVideoFailed: "Couldn't remove the video. Please try again.",

    editLoadFailed: (kind) => `Couldn't load the ${kind} for editing. Please try again.`,
    deleteFailed: (kind) => `Couldn't delete the ${kind}. Please try again.`,
    hideFailed: (kind) => `Couldn't hide the ${kind}. Please try again.`,
    unhideFailed: (kind) => `Couldn't show the ${kind} again. Please try again.`,
    reportFailed: "Couldn't send the report. Please try again.",

    dmSharedGroupOnly: "You can only message people you share a group with",
    openConversationFailed: "Couldn't open the conversation. Please try again.",

    emojiNotImage: "Only image files are allowed (PNG, JPG, GIF, WebP).",
    emojiTooLarge: "The image is too large. Max 2 MB.",

    icsSeeEvent: (url) => `See the event: ${url}`,
    icsFallbackName: "event",
  },
  kl: {
    uploadFileFailed: "Fili ikkunneqarsinnaanngilaq. Misileeqqigit.",
    uploadImageFailed: "Asseq ikkunneqarsinnaanngilaq. Misileeqqigit.",
    uploadVideoFailed: "Video ikkunneqarsinnaanngilaq. Misileeqqigit.",
    videoProcessingFailed: "Video suliarineqarsinnaanngilaq ilanngunneqarsinnaanngilarlu.",
    removeVideoFailed: "Video peerneqarsinnaanngilaq. Misileeqqigit.",

    editLoadFailed: (kind) => `${SUBJECT_KL[kind]} aaqqissorniarlugu aaneqarsinnaanngilaq. Misileeqqigit.`,
    deleteFailed: (kind) => `${SUBJECT_KL[kind]} peerneqarsinnaanngilaq. Misileeqqigit.`,
    hideFailed: (kind) => `${SUBJECT_KL[kind]} isertorneqarsinnaanngilaq. Misileeqqigit.`,
    unhideFailed: (kind) => `${SUBJECT_KL[kind]} takutiqqinneqarsinnaanngilaq. Misileeqqigit.`,
    reportFailed: "Nalunaarutiginninneq nassiunneqarsinnaanngilaq. Misileeqqigit.",

    dmSharedGroupOnly: "Inuit eqimattameeqatigisatit taamaallaat oqariartuummik nassissinnaavatit.",
    openConversationFailed: "Oqaloqatigiinneq ammarneqarsinnaanngilaq. Misileeqqigit.",

    emojiNotImage: "Assit filii kisimik akuerineqarput (PNG,JPG, IF, WebP).",
    emojiTooLarge: "Asseq angivallaarpoq. Killissaa 2 MB.",

    icsSeeEvent: (url) => `Pisussaq takuuk: ${url}`,
    icsFallbackName: "pisussaq",
  },
});
