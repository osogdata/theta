import { defineMessages } from "../core";

/** `VideoPlayer`. */
export default defineMessages({
  da: {
    removeVideo: "Fjern video",
    processing: "Videoen behandles…",
    /** The chip's name when the file has none. */
    video: "Video",
    processingFailed: "Videoen kunne ikke behandles",
    removing: "Fjerner…",
    cantPlay: "Videoen kan ikke afspilles lige nu",
    /** The button on a described video (OSO-1339) and the heading of what it shows. */
    showDescription: "Vis beskrivelsen af videoen",
    hideDescription: "Skjul beskrivelsen af videoen",
    descriptionHeading: "Beskrivelse af videoen",
  },
  en: {
    removeVideo: "Remove video",
    processing: "Processing the video…",
    video: "Video",
    processingFailed: "The video couldn't be processed",
    removing: "Removing…",
    cantPlay: "The video can't be played right now",
    showDescription: "Show the video's description",
    hideDescription: "Hide the video's description",
    descriptionHeading: "Description of the video",
  },
  kl: {
    removeVideo: "Video peeruk",
    processing: "Video suliarineqarpoq…",
    video: "Video",
    processingFailed: "Video suliarineqarsinnaanngilaq",
    removing: "Peerneqarpoq…",
    cantPlay: "Video maanna isiginnaarneqarsinnaanngilaq",
    // Unreviewed Greenlandic (2026-11-18, OSO-1339): "nassuiaat" (description)
    // as in the picture field's *nassuiaruk*; show/hide as *takutiguk/toqqoruk*.
    showDescription: "Videomi nassuiaat takutiguk",
    hideDescription: "Videomi nassuiaat isertuuguk",
    descriptionHeading: "Videomi nassuiaat",
  },
});
