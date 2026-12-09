import { defineMessages } from "../core";
import type { CoverFillKey } from "../../coverFill";

const FILL_DA: Record<CoverFillKey, string> = { white: "Hvid", black: "Sort", indigo: "Lilla", lightIndigo: "Lyselilla" };
const FILL_EN: Record<CoverFillKey, string> = { white: "White", black: "Black", indigo: "Violet", lightIndigo: "Light violet" };
// The krea karton's colour words (cKrea's KARTON_KL), unreviewed like them.
const FILL_KL: Record<CoverFillKey, string> = { white: "Qaqortoq", black: "Qernertoq", indigo: "Tungujortaarnartoq", lightIndigo: "Tungujortaarnartoq qaamasoq" };

/** `ImageCropper` and `ImageLightbox`. */
export default defineMessages({
  da: {
    // ImageCropper
    adjustAvatar: "Tilpas profilbillede",
    adjustCover: "Tilpas coverbillede",
    cropHint: "Træk for at flytte. Scroll eller brug slideren for at zoome.",
    lowRes: "Billedet er i lav opløsning og kan blive utydeligt. Vælg evt. et større billede.",
    loadFailed: "Billedet kan ikke åbnes. Prøv et andet billede, fx et JPG.",
    loadingImage: "Indlæser billede…",
    /** OSO-1429: the square over a group's or an event's cover, and the list row it makes. */
    squareHint: "Træk firkanten hen over det, der skal vises som lille billede.",
    squareLabel: "Det lille billede",
    /** The picture itself, a Tab stop: the arrow keys move it, as a drag does. */
    panLabel: "Billedet. Flyt det med piletasterne",
    zoom: "Zoom",
    /** The cropper's buttons (OSO-1339, WCAG 2.5.7): what a drag does, a click each. */
    zoomIn: "Zoom ind",
    zoomOut: "Zoom ud",
    moveUp: "Flyt billedet op",
    moveDown: "Flyt billedet ned",
    moveLeft: "Flyt billedet til venstre",
    moveRight: "Flyt billedet til højre",
    squareLeft: "Flyt firkanten til venstre",
    squareRight: "Flyt firkanten til højre",
    squareUp: "Flyt firkanten op",
    squareDown: "Flyt firkanten ned",
    /** A GIF's own button (OSO-1339, WCAG 2.2.2): what pressing does. */
    pauseGif: "Sæt GIF på pause",
    playGif: "Afspil GIF",
    squarePreview: "Sådan ser det ud i listen",
    /** The row's name before one is written. */
    untitled: "Uden navn",
    /** OSO-1589: a cover zoomed out past the picture's edge, and the colour that fills the rest (web and app). */
    fill: "Baggrundsfarve",
    fillName: (key: CoverFillKey) => FILL_DA[key],
    /** OSO-1571: a group's or an event's cover in two steps, the cover and then the square (web and app). */
    stepCover: "Trin 1 af 2: Coverbillede",
    stepSquare: "Trin 2 af 2: Billede i listen",
    nextStep: "Næste",

    // ImageLightbox
    viewer: "Billedvisning",
    closeViewer: "Luk billedvisning",
    previous: "Forrige billede",
    next: "Næste billede",
    showImage: (n: number, total: number) => `Vis billede ${n} af ${total}`,
    playVideo: (n: number, total: number) => `Afspil video ${n} af ${total}`,
    /** Read out where the "3 / 7" is left off (a conversation's lightbox, OSO-1445). */
    position: (n: number, total: number) => `Billede ${n} af ${total}`,
    anonymous: "Anonym",
    comments: (n: number) => `${n} kommentar${n !== 1 ? "er" : ""}`,
  },
  en: {
    adjustAvatar: "Adjust profile picture",
    adjustCover: "Adjust cover photo",
    cropHint: "Drag to move. Scroll or use the slider to zoom.",
    lowRes: "The image is low resolution and may look blurry. Consider choosing a larger image.",
    loadFailed: "This picture can't be opened. Try another one, for example a JPG.",
    loadingImage: "Loading picture…",
    squareHint: "Drag the square over the part to show as the small picture.",
    squareLabel: "The small picture",
    panLabel: "The picture. Move it with the arrow keys",
    zoom: "Zoom",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    moveUp: "Move the picture up",
    moveDown: "Move the picture down",
    moveLeft: "Move the picture left",
    moveRight: "Move the picture right",
    squareLeft: "Move the square left",
    squareRight: "Move the square right",
    squareUp: "Move the square up",
    squareDown: "Move the square down",
    pauseGif: "Pause GIF",
    playGif: "Play GIF",
    squarePreview: "How it looks in a list",
    untitled: "Untitled",
    fill: "Background colour",
    fillName: (key) => FILL_EN[key],
    stepCover: "Step 1 of 2: Cover photo",
    stepSquare: "Step 2 of 2: Picture in the list",
    nextStep: "Next",

    viewer: "Image viewer",
    closeViewer: "Close image viewer",
    previous: "Previous image",
    next: "Next image",
    showImage: (n, total) => `Show image ${n} of ${total}`,
    playVideo: (n, total) => `Play video ${n} of ${total}`,
    position: (n, total) => `Image ${n} of ${total}`,
    anonymous: "Anonymous",
    comments: (n) => `${n} comment${n !== 1 ? "s" : ""}`,
  },
  kl: {
    adjustAvatar: "Profilimi asseq naleqqussaruk",
    adjustCover: "Saqqaani asseq naleqqussaruk",
    cropHint: "Nuunniarlugu nusuguk. Angissusaa allanngortinniarlugu scrollerit imaluunniit slideri atoruk.",
    lowRes: "Asseq takujuminaappoq ersernerluttunngorsinnaallunilu. Assimik anginerusumik toqqaasinnaasuuguit.",
    loadFailed: "Asseq ammarneqarsinnaanngilaq. Assimik allamik misiliigit, soorlu JPG.",
    loadingImage: "Asseq ammarneqarpoq…",
    // Not yet reviewed in Greenlandic (OSO-1429).
    squareHint: "Sisamanik teqeqqulik assitut mikisutut takutinneqartussap qulaanut nusuguk.",
    squareLabel: "Asseq mikisoq",
    // Unreviewed Greenlandic (2026-11-16, OSO-1339): glossary *asseq* and
    // *Nuuguk*; "the arrow keys" as *tasterit pilit* (keys, arrows) is a guess.
    panLabel: "Asseq. Tuugassat qarsuusallit atorlugit nuuguk",
    zoom: "Zoom",
    zoomIn: "Allisiguk",
    zoomOut: "Millisiguk",
    moveUp: "Asseq qummut nuuguk",
    moveDown: "Asseq ammut nuuguk",
    moveLeft: "Asseq saamimmut nuuguk",
    moveRight: "Asseq talerpimmut nuuguk",
    squareLeft: "Sisamanik teqeqqulik saamimmut nuuguk",
    squareRight: "Sisamanik teqeqqulik talerpimmut nuuguk",
    squareUp: "Sisamanik teqeqqulik qummut nuuguk",
    squareDown: "Sisamanik teqeqqulik ammut nuuguk",
    // Unreviewed Greenlandic (2026-11-16, OSO-1339): glossary pause (video)
    // *Unikkallartiguk* and play *isiginnaaruk* (watch it), for a GIF.
    pauseGif: "GIF unikkallartiguk",
    playGif: "GIF isiginnaaruk",
    squarePreview: "Allattorsimaffimmi ima isikkoqassaaq",
    untitled: "Ateqanngitsoq",
    fill: "Tunuliaqutip qalipaataa",
    fillName: (key) => FILL_KL[key],
    // Unreviewed Greenlandic (2026-11-24, OSO-1571): groupCreate's wizardStepOf and wizardNext,
    // glossary *saqqaani asseq* (cover) and squarePreview's *allattorsimaffimmi* (in the list).
    stepCover: "Alloriarneq 1, 2-ni: Saqqaani asseq",
    stepSquare: "Alloriarneq 2, 2-ni: Allattorsimaffimmi asseq",
    nextStep: "Tullianut",

    viewer: "Assinik takutitsineq",
    closeViewer: "Assinik takutitsineq matujuk",
    previous: "Asseq siulianiittoq",
    next: "Assip tullia",
    showImage: (n, total) => `Asseq ${n}/${total} takutiguk`,
    playVideo: (n, total) => `Video ${n}/${total} isiginnaaruk`,
    position: (n, total) => `Asseq ${n}/${total}`,
    anonymous: "Ateqanngitsoq",
    comments: (n) => (n === 1 ? "oqaaseqaat 1" : `oqaaseqaatit ${n}`),
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "fillName", "loadFailed", "loadingImage",
  ],
});
