import { defineMessages } from "../lib/i18n.ts";

/** Uploads, the upload checks in modules/uploads, and custom emoji. */
export default defineMessages({
  da: {
    sha1Format: "sha1 skal være 40 hex-tegn",
    videoGoesElsewhere: "Videoer uploades et andet sted. Prøv igen fra editoren.",
    fileTooLarge: (mb: number) => `Filen er for stor. Grænsen er ${mb} MB.`,
    expectedFile: "Forventede en fil (multipart/form-data).",
    noFileSent: "Ingen fil blev sendt.",
    onlyVideos: "Kun videofiler kan uploades her.",
    videoTooLarge: (mb: number) => `Videoen er for stor. Grænsen er ${mb} MB.`,
    videoInFlight: "Videoen er allerede ved at blive oprettet. Prøv igen.",
    noSmallerRendition: "Denne fil har ingen mindre udgave.",
    onlyFullRendition:
      "Kun `full` findes for filer, der ikke er billeder. " +
      "`renditions` på ressourcen er `null` for netop disse.",
    scopeRefused: "Du kan ikke uploade filer til dette sted.",
    scopeMissing: "Feltet `scope` mangler.",
    scopeHint: 'Angiv hvad filen skal bruges til, fx {"type":"group","id":1487}.',
    scopeNotJson: "Feltet `scope` er ikke gyldig JSON.",
    invalidJson: "Ugyldig JSON.",
    scopeInvalid: "Feltet `scope` er ikke gyldigt.",
    squareAtInvalid: "Feltet `squareAt` skal være et helt tal fra 0 til 100.",

    noExtension: "Filen mangler en filtype og kan ikke uploades.",
    extensionNotAllowed: (extension: string) => `Filtypen .${extension} er ikke tilladt.`,
    fileEmpty: "Filen er tom.",
    imageUnreadable: "Billedet kunne ikke læses.",
    imageTooManyPixels: (megapixels: string, max: number) =>
      `Billedet er for stort (${megapixels} megapixels). ` +
      `Grænsen er ${max} megapixels.`,
    imageUnprocessable: "Billedet kunne ikke behandles.",

    notUploadedAsAvatar: "Filen er ikke uploadet som profilbillede.",

    cannotAddEmoji: "Du kan ikke tilføje emoji i denne gruppe.",
    shortcodeReserved: "Denne shortcode er reserveret til en standard-emoji",
    shortcodeFormat:
      "Shortcode må kun indeholde små bogstaver, tal, bindestreg og understreg (2-50 tegn)",
    shortcodeExists: "Denne shortcode findes allerede i gruppen",
    cannotRemoveEmoji:
      "Kun et aktivt medlem der selv tilføjede emojien, eller en gruppeadmin, kan fjerne den.",
    cannotUseFilesInGroup: "Du kan ikke bruge filer i denne gruppe.",
    emojiUploadNotOwned: "uploadId findes ikke, eller filen tilhører en anden bruger.",
    emojiFileNotOwned: "Filen findes ikke, eller den tilhører en anden bruger.",
    notUploadedAsEmoji: "Filen er ikke uploadet som emoji i denne gruppe.",
    emojiSourceNotFound: "Emojien findes ikke, eller den er ikke din.",
    emojiMustBeImage: "En emoji skal være et billede (PNG, JPG, GIF, WebP).",
    emojiTooLarge: "Billedet er for stort til en emoji. Maks 2 MB.",
  },
  en: {
    sha1Format: "sha1 must be 40 hex characters",
    videoGoesElsewhere: "Videos are uploaded somewhere else. Try again from the editor.",
    fileTooLarge: (mb) => `The file is too large. The limit is ${mb} MB.`,
    expectedFile: "Expected a file (multipart/form-data).",
    noFileSent: "No file was sent.",
    onlyVideos: "Only video files can be uploaded here.",
    videoTooLarge: (mb) => `The video is too large. The limit is ${mb} MB.`,
    videoInFlight: "The video is already being created. Try again.",
    noSmallerRendition: "This file has no smaller version.",
    onlyFullRendition:
      "Only `full` exists for files that aren't images. " +
      "`renditions` on the resource is `null` for exactly these.",
    scopeRefused: "You can't upload files here.",
    scopeMissing: "The `scope` field is missing.",
    scopeHint: 'Say what the file is for, e.g. {"type":"group","id":1487}.',
    scopeNotJson: "The `scope` field isn't valid JSON.",
    invalidJson: "Invalid JSON.",
    scopeInvalid: "The `scope` field isn't valid.",
    squareAtInvalid: "The `squareAt` field must be a whole number from 0 to 100.",

    noExtension: "The file has no file extension and can't be uploaded.",
    extensionNotAllowed: (extension) => `The file type .${extension} isn't allowed.`,
    fileEmpty: "The file is empty.",
    imageUnreadable: "The image couldn't be read.",
    imageTooManyPixels: (megapixels, max) =>
      `The image is too large (${megapixels} megapixels). ` +
      `The limit is ${max} megapixels.`,
    imageUnprocessable: "The image couldn't be processed.",

    notUploadedAsAvatar: "The file wasn't uploaded as a profile picture.",

    cannotAddEmoji: "You can't add emoji in this group.",
    shortcodeReserved: "This shortcode is reserved for a standard emoji",
    shortcodeFormat:
      "A shortcode may only contain lowercase letters, numbers, hyphens and underscores (2-50 characters)",
    shortcodeExists: "This shortcode already exists in the group",
    cannotRemoveEmoji:
      "Only an active member who added the emoji themselves, or a group admin, can remove it.",
    cannotUseFilesInGroup: "You can't use files in this group.",
    emojiUploadNotOwned: "uploadId doesn't exist, or the file belongs to another user.",
    emojiFileNotOwned: "The file doesn't exist, or it belongs to another user.",
    notUploadedAsEmoji: "The file wasn't uploaded as an emoji in this group.",
    emojiSourceNotFound: "The emoji doesn't exist, or it isn't yours.",
    emojiMustBeImage: "An emoji must be an image (PNG, JPG, GIF, WebP).",
    emojiTooLarge: "The image is too large for an emoji. Max 2 MB.",
  },
  kl: {
    sha1Format: "sha1 naqinnernik hex-inik 40-nik imaqassaaq",
    videoGoesElsewhere: "Videot allamut ilineqartarput. Editorimit misileeqqigit.",
    fileTooLarge: (mb) => `Fili angivallaarpoq. Killissaa ${mb} MB-uvoq.`,
    expectedFile: "Fili naatsorsuutigineqarpoq (multipart/form-data).",
    noFileSent: "Fili nassiunneqanngilaq.",
    onlyVideos: "Maani videot kisimik ilineqarsinnaapput.",
    videoTooLarge: (mb) => `Video angivallaarpoq. Killissaa ${mb} MB-uvoq.`,
    videoInFlight: "Video pilersinneqalereerpoq. Misileeqqigit.",
    noSmallerRendition: "Filip uuma ilusaa mikinerusoq nassaassaanngilaq.",
    onlyFullRendition:
      "Filinut assiunngitsunut `full` taamaallaat atuuppoq. " +
      "`renditions`-imi nukissaq `null` taakkununnga naatsorsuussaavoq.",
    scopeRefused: "Filinik uunga ilisisinnaanngilatit.",
    scopeMissing: "Immersugassaq `scope` amigaataavoq.",
    scopeHint: 'Fili sumut atorneqassaa nalunaaruk, ass. {"type":"group","id":1487}.',
    scopeNotJson: "Immersugassaq `scope` JSON-itut atorsinnaanngilaq.",
    invalidJson: "JSON atorsinnaanngitsoq.",
    scopeInvalid: "Immersugassaq `scope` atorsinnaanngilaq.",
    // Not yet reviewed in Greenlandic (OSO-1429).
    squareAtInvalid: "Immersugassaq `squareAt` kisitsisaassaaq ilivitsoq 0-imit 100-mut.",

    noExtension: "Fili filip suussusaanik nalunaaquteqanngilaq, ikkunneqarsinnaanngilarlu.",
    extensionNotAllowed: (extension) => `Filip suussusaa .${extension} akuerineqanngilaq.`,
    fileEmpty: "Fili imaqanngilaq.",
    imageUnreadable: "Asseq atuarneqarsinnaanngilaq.",
    imageTooManyPixels: (megapixels, max) =>
      `Asseq angivallaarpoq (megapixelit ${megapixels}). ` +
      `Killissaa megapixelit ${max}.`,
    imageUnprocessable: "Asseq suliarineqarsinnaanngilaq.",

    notUploadedAsAvatar: "Fili profilimi assitut ilineqanngilaq.",

    cannotAddEmoji: "Eqimattami uani emojinik ilanngussisinnaanngilatit.",
    shortcodeReserved: "Shortcode-i una emojimut nalinginnaasumut inniminnerneqarpoq",
    shortcodeFormat:
      "Shortcode-i naqinnernik mikisunik, kisitsisinik, kittoraateeqqanik ataatigullu titarnernik taamaallaat imaqarsinnaavoq (naqinnerit 2-50)",
    shortcodeExists: "Shortcode-i una eqimattami pigineqareerpoq",
    cannotRemoveEmoji:
      "Ilaasortaq akuusoq kisimi emojimik ilanngussisinnaavoq, imaluunniit eqimattap aqutsisuanit peersinnaavoq.",
    cannotUseFilesInGroup: "Eqimattami uani filinik atuisinnaanngilatit.",
    emojiUploadNotOwned: "uploadId nassaassaanngilaq imaluunniit fili atuisup allap pigaa.",
    emojiFileNotOwned: "Fili nassaassaanngilaq imaluunniit atuisup allap pigaa.",
    notUploadedAsEmoji: "Fili eqimattami uani emojitut ilineqanngilaq.",
    emojiSourceNotFound: "Emoji piunngilaq imaluunniit illit piginngilat.",
    emojiMustBeImage: "Emoji assiussaaq (PNG, JPG, GIF, WebP).",
    emojiTooLarge: "Asseq emojimut angivallaarpoq. Annerpaamik 2 MB.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "squareAtInvalid",
  ],
});
