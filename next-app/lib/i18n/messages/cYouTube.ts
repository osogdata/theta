import { defineMessages } from "../core";

/** `YouTubeEmbed` and `YouTubeList`. */
export default defineMessages({
  da: {
    iframeTitle: "YouTube-video",
    play: "Afspil video fra YouTube",
    brand: "YouTube",
    more: (n: number) => `Vis ${n} mere`,
    /** A row's name: its place too, so rows whose title we could not fetch are told apart. */
    row: (title: string | null, i: number, n: number) => `Afspil video fra YouTube${title ? `: ${title}` : ""}, video ${i} af ${n}`,
  },
  en: {
    iframeTitle: "YouTube video",
    play: "Play video from YouTube",
    brand: "YouTube",
    more: (n) => `Show ${n} more`,
    row: (title, i, n) => `Play video from YouTube${title ? `: ${title}` : ""}, video ${i} of ${n}`,
  },
  kl: {
    iframeTitle: "YouTube-video",
    play: "YouTube-mit video isiginnaaruk",
    brand: "YouTube",
    more: (n) => `Allat ${n} takutikkit`,
    row: (title, i, n) => `YouTube-mit video isiginnaaruk${title ? `: ${title}` : ""}, video ${i}/${n}`,
  },
});
