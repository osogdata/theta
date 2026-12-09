import { defineMessages, klCase, klNum } from "../lib/i18n.ts";

/** Greenlandic writes a date on its own exactly as Danish does, "2. okt." (Naja, 2026-10-08). */
const DA_MONTHS = [
  "jan.", "feb.", "mar.", "apr.", "maj", "jun.",
  "jul.", "aug.", "sep.", "okt.", "nov.", "dec.",
];
const EN_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "Ada", "Ada og Bo", "Ada, Bo og Cille", "Ada, Bo og 2 andre": a mail's list of who wrote. */
function nameList(names: string[], and: string, others: (n: number) => string): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} ${and} ${others(names.length - 2)}`;
}

/** The bundled notification mail and the daily digest (modules/notifications). */
export default defineMessages({
  da: {
    seeInTheta: "Se i Theta",
    bundleSubject: (n: number) => `Du har ${n} nye notifikationer`,
    bundleIntro: "Her er, hvad du er gået glip af.",
    seeAllNotifications: "Se alle notifikationer",
    openTheta: "Åbn Theta",
    openConversation: "Åbn samtalen",
    /** Who wrote in a conversation and how many, never what (OSO-1365). */
    newMessagesFrom: (names: string[], n: number) =>
      `${nameList(names, "og", (k) => `${k} andre`)} har skrevet ${n === 1 ? "1 ny besked" : `${n} nye beskeder`}.`,
    moreComments: (n: number) => `+ ${n} ${n === 1 ? "kommentar" : "kommentarer"} mere`,
    newEvents: (n: number) => `${n} ${n === 1 ? "ny begivenhed" : "nye begivenheder"}`,
    newPosts: (n: number) => `${n} ${n === 1 ? "nyt opslag" : "nye opslag"}`,
    newComments: (n: number) => `${n} ${n === 1 ? "ny kommentar" : "nye kommentarer"}`,
    replyTo: (name: string, snippet: string) => `Svar på: ${name} · ${snippet}`,
    digestSubject: (n: number) =>
      n === 1 ? "Der er sket én ting i dine grupper" : `Der er sket ${n} ting i dine grupper`,
    digestNewEvents: "Nye begivenheder",
    digestUpcomingEvents: "Kommende begivenheder",
    digestSomebody: "Nogen",
    digestCommented: (author: string) => `${author} kommenterede`,
    digestWrote: (author: string) => `${author} skrev`,
    digestPostOf: (name: string) => `${name}s opslag`,
    digestToday: (clock: string) => `i dag ${clock}`,
    digestYesterday: (clock: string) => `i går ${clock}`,
    digestTomorrow: (clock: string) => `i morgen ${clock}`,
    digestClock: (hh: string, mm: string) => `kl. ${hh}.${mm}`,
    digestDate: (day: number, month: number, clock: string) =>
      `${day}. ${DA_MONTHS[month - 1]} ${clock}`,
    /** The digest's per-post link (OSO-1130). */
    openInTheta: "Åbn i Theta",
    /** A post's pictures, when none of them is shown (a private group's). */
    images: (n: number) => (n === 1 ? "1 billede" : `${n} billeder`),
    /** The pictures after the first, which is shown. */
    moreImages: (n: number) => (n === 1 ? "+1 billede mere" : `+${n} billeder mere`),
    comments: (n: number) => (n === 1 ? "1 kommentar" : `${n} kommentarer`),
    /** When every reaction is a custom emoji, which the mail cannot draw. */
    reactions: (n: number) => (n === 1 ? "1 reaktion" : `${n} reaktioner`),
    videos: (n: number) => (n === 1 ? "1 video" : `${n} videoer`),
    audio: (n: number) => (n === 1 ? "1 lydfil" : `${n} lydfiler`),
    /** Over the quoted older post whose new comments the card shows. */
    newCommentsOn: (name: string) => `Nye kommentarer til ${name}s opslag`,
    imageAlt: "Billede fra opslaget",
  },
  en: {
    seeInTheta: "See in Theta",
    bundleSubject: (n) => `You have ${n} new notifications`,
    bundleIntro: "Here's what you've missed.",
    seeAllNotifications: "See all notifications",
    openTheta: "Open Theta",
    openConversation: "Open the conversation",
    newMessagesFrom: (names, n) =>
      `${nameList(names, "and", (k) => `${k} others`)} wrote ${n === 1 ? "1 new message" : `${n} new messages`}.`,
    moreComments: (n) => `+ ${n} more ${n === 1 ? "comment" : "comments"}`,
    newEvents: (n) => `${n} ${n === 1 ? "new event" : "new events"}`,
    newPosts: (n) => `${n} ${n === 1 ? "new post" : "new posts"}`,
    newComments: (n) => `${n} ${n === 1 ? "new comment" : "new comments"}`,
    replyTo: (name, snippet) => `Reply to: ${name} · ${snippet}`,
    digestSubject: (n) =>
      n === 1 ? "One thing happened in your groups" : `${n} things happened in your groups`,
    digestNewEvents: "New events",
    digestUpcomingEvents: "Upcoming events",
    digestSomebody: "Someone",
    digestCommented: (author) => `${author} commented`,
    digestWrote: (author) => `${author} posted`,
    digestPostOf: (name) => `${name}'s post`,
    digestToday: (clock) => `today ${clock}`,
    digestYesterday: (clock) => `yesterday ${clock}`,
    digestTomorrow: (clock) => `tomorrow ${clock}`,
    digestClock: (hh, mm) => `${hh}:${mm}`,
    digestDate: (day, month, clock) => `${day} ${EN_MONTHS[month - 1]} ${clock}`,
    openInTheta: "Open in Theta",
    images: (n) => (n === 1 ? "1 picture" : `${n} pictures`),
    moreImages: (n) => (n === 1 ? "+1 more picture" : `+${n} more pictures`),
    comments: (n) => (n === 1 ? "1 comment" : `${n} comments`),
    reactions: (n) => (n === 1 ? "1 reaction" : `${n} reactions`),
    videos: (n) => (n === 1 ? "1 video" : `${n} videos`),
    audio: (n) => (n === 1 ? "1 audio file" : `${n} audio files`),
    newCommentsOn: (name) => `New comments on ${name}'s post`,
    imageAlt: "Picture from the post",
  },
  kl: {
    seeInTheta: "Theta-mi takuuk",
    bundleSubject: (n) => (n === 1 ? "Nalunaarut 1 nutaaq pigaat" : `Nalunaarutit ${klNum(n, "-t", "-it")} nutaat pigaatit`),
    bundleIntro: "Aaku arajutsisatit.",
    seeAllNotifications: "Nalunaarutit tamaasa takukkit",
    openTheta: "Theta ammaruk",
    openConversation: "Oqaloqatigiinneq ammaruk",
    newMessagesFrom: (names, n) =>
      `${nameList(names, "aamma", (k) => `allat ${k}`)}: ${n === 1 ? "oqariartuut 1 nutaaq" : `oqariartuutit ${n} nutaat`}`,
    moreComments: (n) => (n === 1 ? "+ aamma una 1" : `+ aamma ukua ${n}`),
    newEvents: (n) => (n === 1 ? "pisussaq 1 nutaaq" : `pisussat ${n} nutaat`),
    newPosts: (n) => (n === 1 ? "allagarsiussaq 1 nutaaq" : `allagarsiussat ${n} nutaat`),
    newComments: (n) => (n === 1 ? "oqaaseqaat 1 nutaaq" : `oqaaseqaatit ${n} nutaat`),
    replyTo: (name, snippet) => `Akiuk: ${name} · ${snippet}`,
    digestSubject: (n) =>
      n === 1
        ? "Eqimattani peqataaffigisanni imatut pisoqarpoq"
        : `Eqimattani peqataaffigisanni makkuninnga ${klNum(n, "-nik", "-inik")} pisoqarpoq`,
    digestNewEvents: "Pisussat",
    digestUpcomingEvents: "Pisussatut pilersaarutit",
    digestSomebody: "Arlaat",
    digestCommented: (author) => `${author} oqaaseqarpoq`,
    digestWrote: (author) => `${author} allappoq`,
    digestPostOf: (name) => `${klCase(name, "-p", "-ip")} allagarsiussaa`,
    digestToday: (clock) => `ullumi ${clock}`,
    digestYesterday: (clock) => `ippassaq ${clock}`,
    digestTomorrow: (clock) => `aqagu ${clock}`,
    digestClock: (hh, mm) => `nal. ${hh}.${mm}`,
    digestDate: (day, month, clock) => `${day}. ${DA_MONTHS[month - 1]} ${clock}`,
    openInTheta: "Theta-mi ammaruk",
    images: (n) => (n === 1 ? "asseq 1" : `assit ${n}`),
    moreImages: (n) => (n === 1 ? "+ aamma asseq 1" : `+ aamma assit ${n}`),
    comments: (n) => (n === 1 ? "oqaaseqaat 1" : `oqaaseqaatit ${n}`),
    reactions: (n) => (n === 1 ? "qisuariarneq 1" : `qisuariarnerit ${n}`),
    videos: (n) => (n === 1 ? "video 1" : `videot ${n}`),
    audio: (n) => (n === 1 ? "nipip filia 1" : `nipip filii ${n}`),
    newCommentsOn: (name) => `${klCase(name, "-p", "-ip")} allagarsiussaanut oqaaseqaatit nutaat`,
    imageAlt: "Allagarsiussami asseq",
  },
});
