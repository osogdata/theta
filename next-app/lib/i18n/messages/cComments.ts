import { defineMessages } from "../core";

/**
 * `CommentComposer`, `CommentEditor`, `CommentItem`, `CommentThread` and
 * `CommentLightboxSidebar`.
 */
export default defineMessages({
  da: {
    /** The gap buttons of the comment view (CommentGapButton, OSO-646). */
    gapComments: (n: number) => `${n} kommentar${n === 1 ? "" : "er"}`,
    gapReplies: (n: number) => `Vis svar (${n})`,
    /** A feed card with new comments (OSO-1411): what came before them, folded, and the line over them. */
    gapEarlier: (n: number) => `Vis ${n} tidligere kommentar${n === 1 ? "" : "er"}`,
    newSince: (n: number) => `${n} ${n === 1 ? "ny" : "nye"}`,
    /** Said to a screen reader on the post page when others' comments land (OSO-642). */
    newCommentsArrived: (n: number) => (n === 1 ? "1 ny kommentar" : `${n} nye kommentarer`),
    loadingComments: "Indlæser kommentarer",
    /** The hidden heading over a post's comments (OSO-1339). */
    commentsHeading: (n: number) => `Kommentarer (${n})`,
    anonymous: "Anonym",
    /** On a new comment's name, under high contrast only (OSO-1263). */
    newComment: "Ny",

    // CommentComposer
    writeReply: "Skriv et svar",
    writeReplyPlaceholder: "Skriv et svar...",
    sendReply: "Send svar",
    replyNotSent: "Svaret kunne ikke sendes. Prøv igen.",
    addImageToReply: "Tilføj billede til svar",

    // CommentEditor
    commentNotSaved: "Kommentaren kunne ikke gemmes. Prøv igen.",
    /** An edit the group's flagged words hold (OSO-1535): said once it is saved. */
    heldAfterEdit: "Din kommentar er skjult, indtil en moderator har set på ændringen.",
    editComment: "Redigér kommentaren",
    saveChanges: "Gem ændringer",
    savingDots: "Gemmer...",
    uploadingDots: "Uploader...",
    addPhotoOrVideo: "Tilføj foto eller video",

    // CommentItem
    onlyVisibleToYou: "Kun synlig for dig",
    commentDeleted: "Denne kommentar er blevet slettet",
    deleteComment: "Slet kommentaren",
    removeVideo: "Fjern video",
    actionsFor: (name: string) => `Handlinger for kommentar fra ${name}`,
    showAgain: "Vis igen",
    publishedWhenVideoReady: "Udgives, når videoen er klar",
    videoFailedOnly: "Videoen kunne ikke behandles, og kommentaren er kun den.",
    videoFailedRemove: "Videoen kunne ikke behandles. Fjern den, så bliver kommentaren slået op.",
    react: "Reagér",
    reply: "Svar",
    report: "Anmeld",
    reported: "Anmeldt ✓",
    replies: (n: number) => `${n} svar`,
  },
  en: {
    gapComments: (n) => `${n} ${n === 1 ? "comment" : "comments"}`,
    gapReplies: (n) => `Show replies (${n})`,
    gapEarlier: (n) => `Show ${n} earlier ${n === 1 ? "comment" : "comments"}`,
    newSince: (n) => `${n} new`,
    newCommentsArrived: (n) => (n === 1 ? "1 new comment" : `${n} new comments`),
    loadingComments: "Loading comments",
    commentsHeading: (n) => `Comments (${n})`,
    anonymous: "Anonymous",
    newComment: "New",

    writeReply: "Write a reply",
    writeReplyPlaceholder: "Write a reply...",
    sendReply: "Send reply",
    replyNotSent: "Couldn't send your reply. Please try again.",
    addImageToReply: "Add image to reply",

    commentNotSaved: "Couldn't save the comment. Please try again.",
    heldAfterEdit: "Your comment is hidden until a moderator has looked at the change.",
    editComment: "Edit the comment",
    saveChanges: "Save changes",
    savingDots: "Saving...",
    uploadingDots: "Uploading...",
    addPhotoOrVideo: "Add photo or video",

    onlyVisibleToYou: "Only visible to you",
    commentDeleted: "This comment has been deleted",
    deleteComment: "Delete the comment",
    removeVideo: "Remove video",
    actionsFor: (name) => `Actions for comment by ${name}`,
    showAgain: "Show again",
    publishedWhenVideoReady: "Will be published when the video is ready",
    videoFailedOnly: "The video couldn't be processed, and it's all the comment contains.",
    videoFailedRemove: "The video couldn't be processed. Remove it and the comment will be posted.",
    react: "React",
    reply: "Reply",
    report: "Report",
    reported: "Reported ✓",
    replies: (n) => (n === 1 ? "1 reply" : `${n} replies`),
  },
  kl: {
    gapComments: (n) => (n === 1 ? "oqaaseqaat 1" : `oqaaseqaatit ${n}`),
    gapReplies: (n) => `Akissutit takukkit (${n})`,
    gapEarlier: (n) => (n === 1 ? "Takutiguk siuliani oqaaseqaat 1" : `Takutikkit siuliani oqaaseqaatit ${n}`),
    newSince: (n) => (n === 1 ? "nutaaq 1" : `nutaat ${n}`),
    newCommentsArrived: (n) => (n === 1 ? "Oqaaseqaat nutaaq 1" : `Oqaaseqaatit nutaat ${n}`),
    loadingComments: "Oqaaseqaatit aaneqarput",
    commentsHeading: (n) => `Oqaaseqaatit (${n})`,
    anonymous: "Ateqanngitsoq",
    newComment: "Nutaaq",

    writeReply: "Akissummik allagit",
    writeReplyPlaceholder: "Akissummik allagit...",
    sendReply: "Akissut nassiuguk",
    replyNotSent: "Akissut nassiunneqarsinnaanngilaq. Misileeqqigit.",
    addImageToReply: "Akissummut asseq ilanngukkiuk",

    commentNotSaved: "Oqaaseqaat toqqorneqarsinnaanngilaq. Misileeqqigit.",
    heldAfterEdit: "Oqaaseqaatit allanit takuneqarsinnaanngikkallarpoq allannguut nakkutilliisumit takuneqareernissaata tungaanut.",
    editComment: "Oqaaseqaat aaqqissoruk",
    saveChanges: "Allannguutit toqqukkit",
    savingDots: "Toqqorneqarpoq...",
    uploadingDots: "Ilineqarpoq...",
    addPhotoOrVideo: "Asseq imaluunniit video ilanngukkiuk",

    onlyVisibleToYou: "Illit kisivit takusinnaasat",
    commentDeleted: "Oqaaseqaat una peerneqarpoq",
    deleteComment: "Oqaaseqaat peeruk",
    removeVideo: "Video peeruk",
    actionsFor: (name) => `${name}: oqaaseqaammut iliuutsit`,
    showAgain: "Takuteqqiguk",
    publishedWhenVideoReady: "Video piareerpat saqqummiunneqassaaq",
    videoFailedOnly: "Video suliarineqarsinnaanngilaq, oqaaseqaallu taannaannarmik imaqarpoq.",
    videoFailedRemove: "Video suliarineqarsinnaanngilaq. Peeruk, taava oqaaseqaat saqqummiunneqassaaq.",
    react: "Qisuariarit",
    reply: "Akiguk",
    report: "Nalunaarutigiuk",
    reported: "Nalunaarutigineqarpoq ✓",
    replies: (n) => (n === 1 ? "akissut 1" : `akissutit ${n}`),
  },
});
