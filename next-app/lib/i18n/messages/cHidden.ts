import { defineMessages } from "../core";

/**
 * `HiddenChip`: the mark on a post or comment a moderator hid or the group's
 * Godkendelse is holding, and what it says when pressed (OSO-1389); and the
 * line on a group's Om that says it approves posts first. The app draws the
 * same words (mobile/src/post/Author.tsx, mobile/src/group/GroupAbout.tsx).
 * The reasons match the admin's own words for the modes (groupsAdmin's
 * `approvalModeHelp`, OSO-1419).
 */
export default defineMessages({
  da: {
    hidden: "Skjult",
    whyTitle: "Hvorfor er det skjult?",
    whoSees: "Kun forfatteren og gruppens admins og moderatorer kan se det.",
    why: "Enten venter det på at blive godkendt, fordi gruppen godkender medlemmernes opslag og kommentarer, før de vises, eller også har en admin eller moderator skjult det.",
    approvalGroup: "Opslag godkendes, før de vises",
    approvalGroupHelp: "Medlemmernes opslag og kommentarer er skjult for de andre, indtil en admin eller moderator har godkendt dem.",
  },
  en: {
    hidden: "Hidden",
    whyTitle: "Why is this hidden?",
    whoSees: "Only the author and the group's admins and moderators can see it.",
    why: "Either it is waiting to be approved, because the group approves members' posts and comments before they appear, or an admin or moderator has hidden it.",
    approvalGroup: "Posts are approved before they appear",
    approvalGroupHelp: "Members' posts and comments are hidden from the others until an admin or moderator approves them.",
  },
  kl: {
    hidden: "Isertorneqarpoq",
    whyTitle: "Sooq isertuunneqarpa?",
    whoSees: "Allattup eqimattallu aqutsisuisa nakkutilliisuisalu kisimik takusinnaavaat.",
    why: "Akuerineqarnissamik utaqqivoq, eqimattami ilaasortat allagarsiussat oqaaseqaatillu saqqummertinnagit akuereqqaartarmatigit imaluunniit aqutsisumit nakkutilliisumilluunniit isertuunneqarallarpoq.",
    approvalGroup: "Allagarsiussat saqqummertinnagit akuerineqartarput",
    approvalGroupHelp: "Ilaasortat allagarsiussaat oqaaseqaataallu aqutsisumit nakkutilliisumilluunniit akuerineqarnissaasa tungaanut allanit takuneqarsinnaanngillat.",
  },
});
