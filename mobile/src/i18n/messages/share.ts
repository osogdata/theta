import { defineMessages, klCase } from "../core";

/** "Del i Theta" (OSO-1585, src/share): pictures and videos shared to Theta from another app. */
export default defineMessages({
  da: {
    title: "Del i Theta",
    /** Under the shared pictures: what the page asks. */
    where: "Hvor vil du dele?",
    conversations: "Samtaler",
    groups: "Grupper",
    /** The tray on top, to a screen reader. */
    sharedCount: (pictures: number, videos: number) =>
      [pictures ? (pictures === 1 ? "1 billede" : `${pictures} billeder`) : "", videos ? (videos === 1 ? "1 video" : `${videos} videoer`) : ""].filter(Boolean).join(" og "),
    video: "Video",
    nowhere: "Du har ingen samtaler eller grupper at dele i endnu.",
    loading: "Henter dine samtaler og grupper",
    loadFailed: "Dine samtaler og grupper kunne ikke hentes.",
    /** A row, to a screen reader: where a tap sends the files. */
    toConversation: (name: string) => `Send i samtalen med ${name}`,
    toGroup: (name: string) => `Lav et opslag i ${name}`,
  },
  en: {
    title: "Share in Theta",
    where: "Where do you want to share?",
    conversations: "Conversations",
    groups: "Groups",
    sharedCount: (pictures, videos) =>
      [pictures ? (pictures === 1 ? "1 picture" : `${pictures} pictures`) : "", videos ? (videos === 1 ? "1 video" : `${videos} videos`) : ""].filter(Boolean).join(" and "),
    video: "Video",
    nowhere: "You have no conversations or groups to share in yet.",
    loading: "Loading your conversations and groups",
    loadFailed: "Couldn't load your conversations and groups.",
    toConversation: (name) => `Send in the conversation with ${name}`,
    toGroup: (name) => `Write a post in ${name}`,
  },
  kl: {
    title: "Theta-mi siammaruk",
    where: "Sumi siammarniarpiuk?",
    conversations: "Oqaloqatigiinnerit",
    groups: "Eqimattat",
    sharedCount: (pictures, videos) => [pictures ? (pictures === 1 ? "asseq 1" : `assit ${pictures}`) : "", videos ? (videos === 1 ? "video 1" : `videot ${videos}`) : ""].filter(Boolean).join(" aamma "),
    video: "Video",
    nowhere: "Oqaloqateqarnernik eqimattanillu peqataaffigisannik siammartersinnaasannik suli peqanngilatit.",
    loading: "Oqaloqateqarnitit eqimattallu peqataaffigisatit aaneqarput",
    loadFailed: "Oqaloqateqarnitit eqimattallu peqataaffigisatit aaneqarsinnaanngillat.",
    toConversation: (name) => `${klCase(name, "-mi", "-imi")} oqaloqatigiinneq nassiuguk`,
    toGroup: (name) => `${klCase(name, "-mi", "-imi")} allagarsiussamik allagit`,
  },
});
