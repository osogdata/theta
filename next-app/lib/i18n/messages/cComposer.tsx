import type { ReactNode } from "react";
import { defineMessages, klCase } from "../core";

/**
 * Writing and editing a post: `PostComposer`, `PostEditor`, `RichTextInput`'s
 * formatting row and `SubmitShortcut`'s hint and tooltip.
 */
export default defineMessages({
  da: {
    discardPostTitle: "Kassér opslag?",
    discardPostBody: "Dit opslag er ikke blevet delt endnu. Hvis du forlader nu, mister du det.",
    discardPostWithPollBody:
      "Dit opslag og den afstemning, du er i gang med, er ikke blevet delt endnu. Hvis du forlader nu, mister du det hele.",
    discard: "Kassér",
    discardPollTitle: "Kassér afstemning?",
    discardPollBody: "Du har ikke tilføjet afstemningen til opslaget endnu. Hvis du lukker den nu, mister du den.",
    discardPoll: "Kassér afstemning",
    unsavedPollTitle: "Ugemt afstemning",
    unsavedPollBody:
      "Du har startet en afstemning, men ikke tilføjet den til opslaget endnu. Hvis du fortsætter nu, mister du afstemningen.",
    submitWithoutPoll: "Opret uden afstemning",
    keepEditing: "Fortsæt redigering",

    createPost: "Opret opslag",
    /** The composer's wide button, as the app's (Thea, 2026-10-13). */
    publish: "Slå op",
    anonymous: "Anonym",
    titlePlaceholder: "Titel på dit opslag...",
    /** The title field's name: the placeholder's words, which are gone once you type. */
    titleLabel: "Titel på dit opslag",
    writePost: "Skriv et opslag",
    /** The closed box on the group page that opens the composer (OSO-1229, Niels). */
    newPostInGroup: "Lav et nyt opslag i gruppen",
    /** The write field's placeholder once the composer is open. */
    whatToShare: "Hvad vil du dele med gruppen?",
    // An event's discussion: an attendee need not be in "the group" (OSO-785).
    eventPrompt: "Opret et opslag",
    multipleChoice: "Flere valg",
    addToPost: "Tilføj til dit opslag",
    photoVideo: "Foto/video",
    attachFile: "Vedhæft fil",
    formatting: "Formatering",
    mentionTrimmed: (name: string) => `Omtale forkortet til ${name}`,
    addTitle: "Tilføj titel",
    title: "Titel",
    poll: "Afstemning",
    postAnonymously: "Opslå anonymt",
    createFailed: "Opslaget kunne ikke oprettes. Prøv igen.",
    creating: "Opretter...",
    uploading: "Uploader…",

    editPost: "Redigér opslag",
    editThePost: "Redigér opslaget",
    writeYourPost: "Skriv dit opslag...",
    editAttachments: "Redigér vedhæftninger",
    addPhotoOrVideo: "Tilføj foto eller video",
    saveFailed: "Opslaget kunne ikke gemmes. Prøv igen.",
    /** An edit the group's flagged words hold (OSO-1535): said once it is saved. */
    heldAfterEdit: "Dit opslag er skjult, indtil en moderator har set på ændringen.",
    savingDots: "Gemmer...",
    uploadingDots: "Uploader...",

    textFormatting: "Tekstformatering (fed, kursiv, lister m.m.)",
    bold: "Fed",
    boldShortcut: "Fed (Ctrl+B)",
    italic: "Kursiv",
    italicShortcut: "Kursiv (Ctrl+I)",
    underline: "Understreget",
    underlineShortcut: "Understreget (Ctrl+U)",
    heading: "Overskrift",
    bulletList: "Punktopstilling",
    numberedList: "Nummereret liste",
    link: "Link",
    linkShortcut: "Link (Ctrl+K)",
    linkText: "Tekst",
    linkUrl: "Adresse",
    insertLink: "Indsæt link",
    linkInvalid: "Adressen ser ikke ud til at være et link.",

    /** `kbd` draws a key cap; `mod` is "Ctrl" or "⌘". */
    submitHint: (kbd: (key: string) => ReactNode, mod: string): ReactNode => (
      <>
        {kbd(mod)} + {kbd("Enter")} sender · {kbd("Enter")} laver linjeskift
      </>
    ),
  },
  en: {
    discardPostTitle: "Discard post?",
    discardPostBody: "Your post hasn't been shared yet. If you leave now, you'll lose it.",
    discardPostWithPollBody:
      "Your post and the poll you're working on haven't been shared yet. If you leave now, you'll lose all of it.",
    discard: "Discard",
    discardPollTitle: "Discard poll?",
    discardPollBody: "You haven't added the poll to the post yet. If you close it now, you'll lose it.",
    discardPoll: "Discard poll",
    unsavedPollTitle: "Unsaved poll",
    unsavedPollBody:
      "You've started a poll but haven't added it to the post yet. If you continue now, you'll lose the poll.",
    submitWithoutPoll: "Post without poll",
    keepEditing: "Keep editing",

    createPost: "Create post",
    publish: "Post",
    anonymous: "Anonymous",
    titlePlaceholder: "Title of your post...",
    titleLabel: "Title of your post",
    writePost: "Write a post",
    newPostInGroup: "Create a new post in the group",
    whatToShare: "What would you like to share with the group?",
    eventPrompt: "Create a post",
    multipleChoice: "Multiple choice",
    addToPost: "Add to your post",
    photoVideo: "Photo/video",
    attachFile: "Attach file",
    formatting: "Formatting",
    mentionTrimmed: (name: string) => `Mention shortened to ${name}`,
    addTitle: "Add title",
    title: "Title",
    poll: "Poll",
    postAnonymously: "Post anonymously",
    createFailed: "Couldn't create the post. Please try again.",
    creating: "Creating...",
    uploading: "Uploading…",

    editPost: "Edit post",
    editThePost: "Edit the post",
    writeYourPost: "Write your post...",
    editAttachments: "Edit attachments",
    addPhotoOrVideo: "Add photo or video",
    saveFailed: "Couldn't save the post. Please try again.",
    heldAfterEdit: "Your post is hidden until a moderator has looked at the change.",
    savingDots: "Saving...",
    uploadingDots: "Uploading...",

    textFormatting: "Text formatting (bold, italic, lists, etc.)",
    bold: "Bold",
    boldShortcut: "Bold (Ctrl+B)",
    italic: "Italic",
    italicShortcut: "Italic (Ctrl+I)",
    underline: "Underline",
    underlineShortcut: "Underline (Ctrl+U)",
    heading: "Heading",
    bulletList: "Bulleted list",
    numberedList: "Numbered list",
    link: "Link",
    linkShortcut: "Link (Ctrl+K)",
    linkText: "Text",
    linkUrl: "Address",
    insertLink: "Insert link",
    linkInvalid: "That address doesn't look like a link.",

    submitHint: (kbd, mod) => (
      <>
        {kbd(mod)} + {kbd("Enter")} to send · {kbd("Enter")} for a new line
      </>
    ),
  },
  kl: {
    discardPostTitle: "Allagarsiussaq iginiarpiuk?",
    discardPostBody: "Allagarsiussat suli siammarneqanngilaq. Maanna qimassagukku, annaassavat.",
    discardPostWithPollBody:
      "Allagarsiussat taasinerlu aallartitatit suli siammarneqanngillat. Maanna qimakkukkit tamaassa annaassavatit.",
    discard: "Igiguk",
    discardPollTitle: "Taasineq iginiarpiuk?",
    discardPollBody: "Taasineq suli allagarsiussamut ilanngutinngilat. Maanna matugukku annaassavat.",
    discardPoll: "Taasineq igiguk",
    unsavedPollTitle: "Taasineq toqqorneqanngitsoq",
    unsavedPollBody:
      "Taasinermik aallartitsisimavutit allagarsiussamulli suli ilanngutinngilat. Nangissagakku taasineq annaassavat.",
    submitWithoutPoll: "Taasinertaqanngitsumik saqqummiuguk",
    keepEditing: "Allatat nangiguk",

    createPost: "Nalunaarummik pilersitsigit",
    publish: "Saqqummiuguk",
    anonymous: "Ateqanngitsoq",
    titlePlaceholder: "Allagarsiussavit taaguutaa...",
    titleLabel: "Allagarsiussavit taaguutaa",
    writePost: "Nalunaarummik ilanngussigit",
    newPostInGroup: "Eqimattami allagarsiussamik nutaamik pilersitsigit",
    whatToShare: "Eqimattanut suna siammarniarpiuk?",
    eventPrompt: "Allagarsiussamik pilersitsigit",
    multipleChoice: "Toqqagassat arlaqarnerusut",
    addToPost: "Nalunaarutinut ilannguguk",
    photoVideo: "Asseq/video",
    attachFile: "Fili kakkiuguk",
    formatting: "Ilusilersuineq",
    mentionTrimmed: (name: string) => `Taaneqartoq naalisinneqarpoq ${klCase(name, "-mut", "-imut")}`,
    addTitle: "Taaguuseruk",
    title: "Taaguut",
    poll: "Taasineq",
    postAnonymously: "Ateqanngitsutut saqqummiuguk",
    createFailed: "Allagarsiussaq pilersinneqarsinnaanngilaq. Misileeqqigit.",
    creating: "Pilersinneqarpoq...",
    uploading: "Ilineqarpoq…",

    editPost: "Allagarsiussaq aaqqissoruk",
    editThePost: "Allagarsiussaq aaqqissoruk",
    writeYourPost: "Allagarsiussat allaguk...",
    editAttachments: "Kakkiussat aaqqissukkit",
    addPhotoOrVideo: "Asseq imaluunniit video ilanngukkiuk",
    saveFailed: "Allagarsiussaq toqqorneqarsinnaanngilaq. Misileeqqigit.",
    heldAfterEdit: "Allagarsiussat nakkutilliisumit allannguutip misissorneqarnissaata tungaanut isertorneqarpoq.",
    savingDots: "Toqqorneqarpoq...",
    uploadingDots: "Ilineqarpoq...",

    textFormatting: "Allakkat ilusilersorneri (erseqqissakkat, uingasut, allattorsimaffiit il.il.)",
    bold: "Erseqqissagaq",
    boldShortcut: "Erseqqissagaq (Ctrl+B)",
    italic: "Uingasoq",
    italicShortcut: "Uingasoq (Ctrl+I)",
    underline: "Ataatigut titarneqartoq",
    underlineShortcut: "Ataatigut titarneqartoq (Ctrl+U)",
    heading: "Qulequtaq",
    bulletList: "Allattorsimaffik",
    numberedList: "Allattorsimaffik normulersugaq",
    link: "Linki",
    linkShortcut: "Linki (Ctrl+K)",
    linkText: "Allagaq",
    linkUrl: "Linkip allassimanera",
    insertLink: "Linkimik ilanngussigit",
    linkInvalid: "Allatat linkitut isikkoqanngilaq.",

    submitHint: (kbd, mod) => (
      <>
        {kbd(mod)} + {kbd("Enter")} nassiussivoq · {kbd("Enter")} titarnertaap tullianut nuuppoq
      </>
    ),
  },
});
