import { defineMessages } from "../core";

/** `AudioClip`: the web's `AudioPlayer` words (next-app/lib/i18n/messages/cAudio.ts). */
export default defineMessages({
  da: {
    play: "Afspil",
    pause: "Pause",
    position: "Afspillet",
    positionOf: (at: string, of: string) => `${at} af ${of}`,
    speed: (x: string) => `Hastighed ${x}`,
    // A clip that cannot be played (Thea, 2026-12-01, A of "Ødelagt lydklip"): on its flat line.
    unplayable: "Kan ikke afspilles",
  },
  en: {
    play: "Play",
    pause: "Pause",
    position: "Played",
    positionOf: (at: string, of: string) => `${at} of ${of}`,
    speed: (x: string) => `Speed ${x}`,
    unplayable: "Cannot be played",
  },
  kl: {
    play: "Tusarnaaruk",
    pause: "Unikkallarneq",
    // Unreviewed Greenlandic (2026-11-16, OSO-1339), as the web's cAudio: the
    // glossary's play (audio) *tusarnaaruk*, as a noun; *sukkassusia*, its speed.
    position: "Tusarnaarneqartoq",
    positionOf: (at: string, of: string) => `${at} / ${of}`,
    speed: (x: string) => `Sukkassuseq ${x}`,
    // Unreviewed Greenlandic (OSO-1339). New wording.
    unplayable: "Tusarnaarneqarsinnaanngilaq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "position", "positionOf", "speed", "unplayable",
  ],
});
