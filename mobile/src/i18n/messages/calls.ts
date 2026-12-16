import { defineMessages } from "../core";

/**
 * The strings of the call touch points in the app (OSO-1657, src/experiments/calls/): the header
 * buttons, the thread's call items, the inbox line, the Eksperimentelt switch. The Danish and the
 * keys are the web's (next-app/experiments/calls/messages.ts). The native call screens have their
 * own catalog, `callsNative.ts`. Greenlandic is not reviewed: every key is on `klPending`, `kl`
 * is the English text (check-i18n forbids æøå in `kl`) and shows as Danish.
 */

/** "A", "A og B", "A, B og C", "A, B og 2 andre": the first two names, the rest counted (spec §7.1). */
function list(names: string[], and: string, others: (n: number) => string): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} ${and} ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} ${and} ${names[2]}`;
  return `${names[0]}, ${names[1]} ${and} ${others(names.length - 2)}`;
}

type Media = "audio" | "video";
const daMedia = (media: Media) => (media === "video" ? "videoopkald" : "taleopkald");
const enMedia = (media: Media) => (media === "video" ? "video call" : "voice call");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const daList = (names: string[]) => list(names, "og", (n) => `${n} andre`);
const enList = (names: string[]) => list(names, "and", (n) => `${n} others`);

const da = {
  // Header
  voiceCall: "Taleopkald",
  videoCall: "Videoopkald",
  join: "Deltag",
  back: "Tilbage",
  alreadyInCall: "Du er allerede i et opkald",
  cannotCall: (name: string) => `Du kan ikke ringe til ${name} lige nu`,
  notAccepted: "Opkald kan bruges, når samtalen er accepteret",
  // Items
  outgoing: (media: Media) => `Udgående ${daMedia(media)}`,
  incoming: (media: Media) => `Indgående ${daMedia(media)}`,
  unanswered: (media: Media) => `Ubesvaret ${daMedia(media)}`,
  missed: (media: Media) => `Mistet ${daMedia(media)}`,
  youDeclined: (media: Media) => `Du afviste et ${daMedia(media)}`,
  groupEnded: "Gruppeopkaldet er slut",
  youStarted: "Du startede et opkald",
  someoneStarted: (name: string) => `${name} startede et opkald`,
  inCallItem: (names: string[]) => `${daList(names)} er i opkaldet`,
  callBack: "Ring tilbage",
  callAgain: "Ring igen",
  callBackTitle: "Ring op?",
  callBackBody: (name: string) => `Vil du ringe til ${name}?`,
  call: "Ring",
  cancel: "Annuller",
  returnToCall: "Tilbage til opkald",
  // The inbox's line
  missedPreview: "📞 Mistet opkald",
  unansweredPreview: "📞 Ubesvaret opkald",
  // Eksperimentelt
  cardTitle: "Opkald",
  cardIntro: "Ring op med lyd eller video til dem, du skriver med. Begge skal have eksperimentet slået til.",
  // Call health (Android, F13)
  healthFsiTitle: "Slå fuldskærmsnotifikationer til?",
  healthFsiBody: "Så kan Theta vise et opkald på hele skærmen, også når telefonen er låst.",
  healthNotifTitle: "Slå notifikationer for opkald til?",
  healthNotifBody: "Ellers ringer Theta ikke, når nogen ringer til dig.",
  turnOn: "Slå til",
  notNow: "Ikke nu",
  healthLine: "Opkald kan ikke ringe på denne telefon. Tryk for at rette det.",
  // After a call (feedback sheet); "Ikke nu" is `notNow`
  feedbackTitle: "Hvordan var opkaldet?",
  feedbackGood: "Godt",
  feedbackBad: "Dårligt",
  reasonAudio: "Lyden",
  reasonVideo: "Billedet",
  reasonDropped: "Opkaldet blev afbrudt",
  reasonOther: "Andet",
  feedbackComment: "Vil du fortælle mere? (valgfrit)",
  feedbackSend: "Send",
  feedbackThanks: "Tak for din feedback",
};

const en: typeof da = {
  voiceCall: "Voice call",
  videoCall: "Video call",
  join: "Join",
  back: "Back",
  alreadyInCall: "You are already in a call",
  cannotCall: (name) => `You can't call ${name} right now`,
  notAccepted: "Calls can be used once the conversation is accepted",
  outgoing: (media) => cap(`outgoing ${enMedia(media)}`),
  incoming: (media) => cap(`incoming ${enMedia(media)}`),
  unanswered: (media) => cap(`unanswered ${enMedia(media)}`),
  missed: (media) => cap(`missed ${enMedia(media)}`),
  youDeclined: (media) => `You declined a ${enMedia(media)}`,
  groupEnded: "The group call is over",
  youStarted: "You started a call",
  someoneStarted: (name) => `${name} started a call`,
  inCallItem: (names) => `${enList(names)} in the call`,
  callBack: "Call back",
  callAgain: "Call again",
  callBackTitle: "Call?",
  callBackBody: (name) => `Do you want to call ${name}?`,
  call: "Call",
  cancel: "Cancel",
  returnToCall: "Back to call",
  missedPreview: "📞 Missed call",
  unansweredPreview: "📞 Unanswered call",
  cardTitle: "Calls",
  cardIntro: "Call the people you write with, by voice or video. Both of you need the experiment switched on.",
  healthFsiTitle: "Turn on full-screen notifications?",
  healthFsiBody: "Then Theta can show a call on the whole screen, even when the phone is locked.",
  healthNotifTitle: "Turn on notifications for calls?",
  healthNotifBody: "Otherwise Theta will not ring when someone calls you.",
  turnOn: "Turn on",
  notNow: "Not now",
  healthLine: "Calls can't ring on this phone. Tap to fix it.",
  feedbackTitle: "How was the call?",
  feedbackGood: "Good",
  feedbackBad: "Bad",
  reasonAudio: "Audio",
  reasonVideo: "Video",
  reasonDropped: "The call dropped",
  reasonOther: "Something else",
  feedbackComment: "Want to tell us more? (optional)",
  feedbackSend: "Send",
  feedbackThanks: "Thanks for your feedback",
};

/** Every `da` key: Greenlandic is unreviewed, so all are pending. Add new keys here. */
const CALLS_KL_PENDING = [
  "voiceCall", "videoCall", "join", "back", "alreadyInCall", "cannotCall", "notAccepted",
  "outgoing", "incoming", "unanswered", "missed", "youDeclined", "groupEnded", "youStarted",
  "someoneStarted", "inCallItem", "callBack", "callAgain", "callBackTitle", "callBackBody",
  "call", "cancel", "returnToCall", "missedPreview", "unansweredPreview", "cardTitle", "cardIntro",
  "healthFsiTitle", "healthFsiBody", "healthNotifTitle", "healthNotifBody", "turnOn", "notNow", "healthLine",
  "feedbackTitle", "feedbackGood", "feedbackBad", "reasonAudio", "reasonVideo", "reasonDropped", "reasonOther",
  "feedbackComment", "feedbackSend", "feedbackThanks",
] as const;

export default defineMessages({
  da,
  en: {
    ...en,
  },
  kl: {
    ...en,
  },
  klPending: CALLS_KL_PENDING,
});
