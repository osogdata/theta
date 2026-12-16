import { defineMessages } from "../core";

/** `RichContent`: a post or comment body with its media. */
export default defineMessages({
  da: {
    showLess: "Vis mindre",
    showMore: "Vis mere",
    showImage: (n: number) => `Vis billede ${n}`,
    playVideo: (n: number) => `Afspil video ${n}`,
  },
  en: {
    showLess: "Show less",
    showMore: "Show more",
    showImage: (n) => `Show image ${n}`,
    playVideo: (n) => `Play video ${n}`,
  },
  kl: {
    showLess: "Naalisiguk",
    showMore: "Takusassat ilakkit",
    showImage: (n) => `Asseq ${n} takutiguk`,
    playVideo: (n) => `Video ${n} isiginnaaruk`,
  },
});
