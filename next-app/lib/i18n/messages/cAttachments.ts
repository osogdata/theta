import { defineMessages } from "../core";

/** `AttachmentTray` and `AddAttachmentButton`: files on their way into a post. */
export default defineMessages({
  da: {
    uploading: "Uploader…",
    uploadingPercent: (pct: number) => `Uploader… ${pct} %`,
    failed: "Mislykkedes",
    processing: "Behandles",
    removeMedia: (kind: "video" | "image", n: number) => `Fjern ${kind === "video" ? "video" : "billede"} ${n}`,
    removeFile: (name: string) => `Fjern ${name}`,
    moveLeft: (n: number) => `Flyt ${n} til venstre`,
    moveLeftTitle: "Flyt til venstre",
    moveRight: (n: number) => `Flyt ${n} til højre`,
    moveRightTitle: "Flyt til højre",
    addImage: "Tilføj billede",
    /**
     * The button that folds the description fields out (OSO-1339; Thea's
     * words, 2026-11-19): what is in the tray, pictures and/or videos.
     */
    describeMedia: (images: number, videos: number) =>
      `Beskriv ${
        images > 1 && videos > 1
          ? "dine billeder og videoer"
          : [images > 1 ? "dine billeder" : images ? "dit billede" : "", videos > 1 ? "dine videoer" : videos ? "din video" : ""]
              .filter(Boolean)
              .join(" og ")
      }`,
    /** After the button's words, for a screen reader: the dot and the ✓ say it by sight. */
    describeMissing: (n: number) => `${n} mangler`,
    describeDone: "alle beskrevet",
    /** Over the fields, once: who the words are for. Person first ("personer med"), not "synshandicappede". */
    describeWhoImages: "Tilføj en beskrivelse til personer med synshandicap og alle med dårlig internetforbindelse.",
    /** The same, when there is a video among them: those who can't hear, too. */
    describeWhoVideos: "Tilføj en beskrivelse til personer med synshandicap eller høretab, døve og alle med dårlig internetforbindelse.",
    /** A field's name when the tray holds several: which tile it describes. */
    imageNumber: (n: number) => `Billede ${n}`,
    videoNumber: (n: number) => `Video ${n}`,
  },
  en: {
    uploading: "Uploading…",
    uploadingPercent: (pct) => `Uploading… ${pct}%`,
    failed: "Failed",
    processing: "Processing",
    removeMedia: (kind, n) => `Remove ${kind === "video" ? "video" : "image"} ${n}`,
    removeFile: (name) => `Remove ${name}`,
    moveLeft: (n) => `Move ${n} left`,
    moveLeftTitle: "Move left",
    moveRight: (n) => `Move ${n} right`,
    moveRightTitle: "Move right",
    addImage: "Add image",
    describeMedia: (images, videos) =>
      `Describe your ${[images > 1 ? "images" : images ? "image" : "", videos > 1 ? "videos" : videos ? "video" : ""]
        .filter(Boolean)
        .join(" and ")}`,
    describeMissing: (n) => `${n} missing`,
    describeDone: "all described",
    describeWhoImages: "Add a description for visually impaired people and anyone with a bad internet connection.",
    describeWhoVideos: "Add a description for visually impaired people, deaf and hard of hearing people, and anyone with a bad internet connection.",
    imageNumber: (n) => `Picture ${n}`,
    videoNumber: (n) => `Video ${n}`,
  },
  kl: {
    uploading: "Ilineqarpoq…",
    uploadingPercent: (pct) => `Ilineqarpoq… ${pct} %`,
    failed: "Ajutoorpoq",
    processing: "Suliarineqarpoq",
    removeMedia: (kind, n) => `${kind === "video" ? "Video" : "Asseq"} ${n} peeruk`,
    removeFile: (name) => `${name} peeruk`,
    moveLeft: (n) => `${n} saamimmut nuuguk`,
    moveLeftTitle: "Saamimmut nuuguk",
    moveRight: (n) => `${n} talerpimmut nuuguk`,
    moveRightTitle: "Talerpimmut nuuguk",
    addImage: "Asseq ilanngukkiuk",
    // Unreviewed Greenlandic (2026-11-19, OSO-1339; round 4): *asseq nassuiaruk* /
    // *assit nassuiakkit* ("describe the picture" / "the pictures"), with this
    // file's own *Asseq* and *Video*; no "your", which Greenlandic leaves out here.
    describeMedia: (images, videos) =>
      images && videos
        ? `${images > 1 ? "Assit" : "Asseq"} ${videos > 1 ? "videollu" : "videolu"} nassuiakkit`
        : videos
          ? videos > 1 ? "Videot nassuiakkit" : "Video nassuiaruk"
          : images > 1 ? "Assit nassuiakkit" : "Asseq nassuiaruk",
    describeMissing: (n) => `${n} amigaatigineqarput`,
    describeDone: "tamarmik nassuiarneqarput",
    // The earlier sentences' readers, unreviewed: those who can't see, and with a poor connection.
    describeWhoImages: "Isigiarsuttunut internettimullu attaviluttunut tamanut nassuiaammik ilanngussigit.",
    describeWhoVideos: "Isigiarsuttunut imaluunniit tutsarluttunut, tusilartunut internettimullu attaviluttunut tamanut nassuiaammik ilanngussigit.",
    imageNumber: (n) => `Asseq ${n}`,
    videoNumber: (n) => `Video ${n}`,
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "describeMedia",
  ],
});
