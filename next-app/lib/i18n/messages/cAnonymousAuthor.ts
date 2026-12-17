import { defineMessages } from "../core";

/**
 * OSO-1663: the author of an anonymous post in their own thread — the chip on
 * their anonymous comments, the line under a composer that starts anonymous,
 * and the two questions before their name shows (a named comment, a
 * reaction). The app draws the same words (mobile/src/comments/CommentBox.tsx,
 * mobile/src/post/Author.tsx, mobile/src/post/hooks.ts).
 */
export default defineMessages({
  da: {
    postAuthor: "Forfatter til opslaget",
    writingAnonymously: "Du skriver anonymt, fordi opslaget er anonymt.",
    nameTitle: "Kommentér med dit navn?",
    nameBody: "Så kan andre se, at du skrev opslaget.",
    nameConfirm: "Brug mit navn",
    reactTitle: "Reagér med dit navn?",
    reactBody: "Reaktioner er ikke anonyme. Andre kan se, at du har reageret.",
    reactConfirm: "Reagér",
    anonymousRefused: "Gruppen tillader ikke længere anonyme kommentarer. Din kommentar vises med dit navn.",
  },
  en: {
    postAuthor: "Author of the post",
    writingAnonymously: "You are writing anonymously because the post is anonymous.",
    nameTitle: "Comment with your name?",
    nameBody: "Then others can see that you wrote the post.",
    nameConfirm: "Use my name",
    reactTitle: "React with your name?",
    reactBody: "Reactions are not anonymous. Others can see that you reacted.",
    reactConfirm: "React",
    anonymousRefused: "The group no longer allows anonymous comments. Your comment will show your name.",
  },
  kl: {
    postAuthor: "Allagarsiussap allattua",
    writingAnonymously: "Kinaassutsit nalunaarnagu allapputit allagarsiussat kinaassutsinnik takussutissiinngimmat.",
    nameTitle: "Atit atorlugu oqaaseqassavit?",
    nameBody: "Taava allat takusinnaalissavaat allagarsiussaq ilinnit allagaasoq.",
    nameConfirm: "Atera atoruk",
    reactTitle: "Atit atorlugu qisuariassavit?",
    reactBody: "Qisuariaatit kinaassutsimik nalunaarsimassapput. Allat takusinnaassavaat qanoq qisuariarsimanerit.",
    reactConfirm: "Qisuariarit",
    anonymousRefused: "Eqimattami akuerisaajunnaarput oqaaseqaatit kinaassutsimik nalunaanngitsut. Oqaaseqaatinni kinaassutsit takutinneqassaaq.",
  },
});
