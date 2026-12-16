import { defineMessages } from "@/lib/i18n/core";
import type { Browser, Os } from "./browser";
import type { Device } from "./media";

/**
 * Calls (OSO-1656): every user-visible string of the experiment.
 * Greenlandic is not reviewed: every key is on `klPending`, `kl` is Danish.
 */

/** "A", "A og B", "A, B og C", "A, B og 2 andre": the first two names, the rest counted (spec §7.1). */
function list(names: string[], and: string, others: (n: number) => string): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} ${and} ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} ${and} ${names[2]}`;
  return `${names[0]}, ${names[1]} ${and} ${others(names.length - 2)}`;
}

export function nameList(names: string[]): string {
  return list(names, "og", (n) => `${n} andre`);
}

const daMedia = (media: "audio" | "video") => (media === "video" ? "videoopkald" : "taleopkald");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const daDevice = (d: Device) => (d === "camera" ? { cap: "Kamera", bare: "kamera", the: "kameraet" } : { cap: "Mikrofon", bare: "mikrofon", the: "mikrofonen" });
const enDevice = (d: Device) => (d === "camera" ? "camera" : "microphone");
const browserName = (b: Browser, unknown = "browseren") =>
  b === "chrome" ? "Chrome" : b === "edge" ? "Edge" : b === "firefox" ? "Firefox" : b === "safari-mac" ? "Safari" : unknown;
/** A terminal command, in backticks (the sheet sets those in `<code>`). */
const snapCommand = (snap: "firefox" | "chromium", d: Device) => `\`snap connect ${snap}:${d === "camera" ? "camera" : "audio-record"}\``;

const da = {
  // Status
  connecting: "Forbinder…",
  ringing: "Ringer…",
  busy: "Optaget",
  noAnswer: "Intet svar",
  ended: "Opkald afsluttet",
  failed: "Opkaldet mislykkedes",
  reconnecting: "Genopretter forbindelse…",
  answeredElsewhere: "Besvaret på en anden enhed",
  declinedElsewhere: "Afvist på en anden enhed",
  voiceCallIncoming: "Taleopkald…",
  videoCallIncoming: "Videoopkald…",
  // Actions
  answer: "Besvar",
  decline: "Afvis",
  answerWithoutVideo: "Besvar uden video",
  hangUp: "Læg på",
  minimise: "Minimer",
  returnToCall: "Tilbage til opkald",
  // Header
  voiceCall: "Taleopkald",
  videoCall: "Videoopkald",
  join: "Deltag",
  back: "Tilbage",
  alreadyInCall: "Du er allerede i et opkald",
  cannotCall: (name: string) => `Du kan ikke ringe til ${name} lige nu`,
  notAccepted: "Opkald kan bruges, når samtalen er accepteret",
  // Toggles
  micOff: "Mikrofon fra",
  micOn: "Mikrofon til",
  cameraOff: "Kamera fra",
  cameraOn: "Kamera til",
  audioOutput: "Lydudgang",
  flipCamera: "Skift kamera",
  enableSound: "Tryk for at slå lyden til",
  // Permissions
  micDeniedTitle: "Theta har ikke adgang til mikrofonen",
  cameraDeniedTitle: "Theta har ikke adgang til kameraet",
  deniedBody: "Giv adgang i browserens indstillinger for siden, og prøv igen.",
  micMissingTitle: "Theta kan ikke finde en mikrofon",
  cameraMissingTitle: "Theta kan ikke finde et kamera",
  micBusyTitle: "Mikrofonen er optaget",
  cameraBusyTitle: "Kameraet er optaget",
  micSystemTitle: "Computeren giver ikke browseren adgang til mikrofonen",
  cameraSystemTitle: "Computeren giver ikke browseren adgang til kameraet",
  dismissedBody: "Du lukkede browserens spørgsmål. Tryk Prøv igen, og vælg Tillad.",
  missingBody: (device: Device): string => (device === "camera" ? "Tilslut et kamera, og prøv igen." : "Tilslut en mikrofon, og prøv igen."),
  busyBody: "Et andet program bruger den. Luk det, og prøv igen.",
  busyLinux: "På Linux kan det også betyde, at lydsystemet ikke kan åbne den.",
  grantedBody: "Nu har Theta adgang.",
  osHint: (device: Device) => `Virker det stadig ikke, så tjek at styresystemet giver browseren adgang til ${daDevice(device).the}.`,
  blockedSteps: (browser: Exclude<Browser, "other">, device: Device, host: string) => {
    const d = daDevice(device);
    switch (browser) {
      case "chrome":
      case "edge":
        return ["Klik på ikonet til venstre for adressen.", `Slå ${d.cap} til.`, "Prøv igen."];
      case "firefox":
        return [`Klik på ikonet med den overstregede ${d.bare} i adresselinjen.`, "Fjern blokeringen.", "Prøv igen."];
      case "safari-mac":
        return [`Vælg Safari > Indstillinger for ${host}.`, `Sæt ${d.cap} til Tillad.`, "Prøv igen."];
      case "safari-ios":
        return ["Tryk på aA i adresselinjen.", "Vælg Webstedsindstillinger.", `Sæt ${d.cap} til Tillad.`, "Prøv igen."];
      case "chrome-android":
        return ["Tryk på ikonet til venstre for adressen.", "Vælg Tilladelser.", `Slå ${d.cap} til.`, "Prøv igen."];
    }
  },
  systemSteps: (os: Os, browser: Browser, device: Device): string[] => {
    const d = daDevice(device);
    const name = browserName(browser);
    if (os === "mac") return [`Åbn Systemindstillinger > Anonymitet og sikkerhed > ${d.cap}.`, `Slå ${name} til.`, `Genstart ${name}, og prøv igen.`];
    if (os === "windows") return [`Åbn Indstillinger > Beskyttelse af personlige oplysninger og sikkerhed > ${d.cap}.`, `Slå adgang til ${d.the} til, og tillad skrivebordsapps.`, "Prøv igen."];
    if (os === "linux" && (browser === "firefox" || browser === "chrome")) {
      const snap = browser === "firefox" ? "firefox" : "chromium";
      const steps = [
        `Er browseren installeret som snap (Ubuntus standard for Firefox og Chromium), så giv den adgang i et terminalvindue: ${snapCommand(snap, device)}`,
        "Genstart browseren, og prøv igen.",
      ];
      // A snap Chromium sends a Chrome user agent: deb Chrome and snap Chromium look alike.
      if (browser === "chrome") steps.push(device === "camera" ? "Hjælper det ikke, så tjek at kameraet er tilsluttet." : "Hjælper det ikke, så tjek at mikrofonen er valgt under Lyd i Indstillinger.");
      return steps;
    }
    if (os === "linux" && browser === "edge") {
      return [device === "camera" ? "Tjek at kameraet er tilsluttet, og prøv igen." : "Tjek at mikrofonen er valgt under Lyd i Indstillinger, og prøv igen."];
    }
    return [`Giv browseren adgang til ${d.bare} i computerens indstillinger, og prøv igen.`];
  },
  noMicrophone: "Ingen mikrofon",
  noMicNotice: "Theta kan ikke finde en mikrofon. Du kan lytte med, men ikke tale.",
  technical: "Teknisk:",
  retry: "Prøv igen",
  close: "Luk",
  // Tab title
  tabRinging: (name: string) => `📞 ${name} ringer`,
  // Lobby
  ringingAll: (names: string[]) => `Theta ringer til ${nameList(names)}`,
  notified: (names: string[]) => `${nameList(names)} får besked`,
  inCall: (names: string[]) => `${nameList(names)} er i opkaldet`,
  startCall: "Start opkald",
  callFull: "Opkaldet er fuldt",
  callFullToast: (n: number) => `Der kan højst være ${n} i opkaldet. Prøv igen senere.`,
  ringOn: "Ringer til alle",
  ringOff: "Ringer ikke",
  groupTooBig: "Gruppen er for stor til at ringe til alle",
  cameraIsOff: "Dit kamera er slukket",
  // Group in-call
  ringingGroup: (names: string[]) => `Ringer til ${nameList(names)}`,
  groupCalling: (name: string) => `${name} ringer til gruppen`,
  joinedBanner: (names: string[]) => `${nameList(names)} deltager nu`,
  leftBanner: (names: string[]) => `${nameList(names)} har forladt opkaldet`,
  participants: "Deltagere",
  inCallCount: (n: number) => `I opkaldet (${n})`,
  done: "Færdig",
  noMedia: (name: string) => `Kan ikke modtage lyd og video fra ${name}`,
  swipeHint: "Stryg op for at skifte visning",
  connectionLost: "Forbindelsen til opkaldet blev afbrudt. Tjek din forbindelse og prøv igen.",
  // Items
  outgoing: (media: "audio" | "video") => `Udgående ${daMedia(media)}`,
  incoming: (media: "audio" | "video") => `Indgående ${daMedia(media)}`,
  unanswered: (media: "audio" | "video") => `Ubesvaret ${daMedia(media)}`,
  missed: (media: "audio" | "video") => `Mistet ${daMedia(media)}`,
  youDeclined: (media: "audio" | "video") => `Du afviste et ${daMedia(media)}`,
  groupEnded: "Gruppeopkaldet er slut",
  youStarted: "Du startede et opkald",
  someoneStarted: (name: string) => `${name} startede et opkald`,
  inCallItem: (names: string[]) => `${nameList(names)} er i opkaldet`,
  callBack: "Ring tilbage",
  callAgain: "Ring igen",
  callBackTitle: "Ring op?",
  callBackBody: (name: string) => `Vil du ringe til ${name}?`,
  call: "Ring",
  cancel: "Annuller",
  missedPreview: "📞 Mistet opkald",
  unansweredPreview: "📞 Ubesvaret opkald",
  // Opt-in card
  cardTitle: "Opkald",
  cardIntro: "Ring op med lyd eller video til dem, du skriver med. Begge skal have eksperimentet slået til.",
};

const enMedia = (media: "audio" | "video") => (media === "video" ? "video call" : "voice call");
const enList = (names: string[]) => list(names, "and", (n) => `${n} others`);

const en: typeof da = {
  connecting: "Connecting…",
  ringing: "Ringing…",
  busy: "Busy",
  noAnswer: "No answer",
  ended: "Call ended",
  failed: "The call failed",
  reconnecting: "Reconnecting…",
  answeredElsewhere: "Answered on another device",
  declinedElsewhere: "Declined on another device",
  voiceCallIncoming: "Voice call…",
  videoCallIncoming: "Video call…",
  answer: "Answer",
  decline: "Decline",
  answerWithoutVideo: "Answer without video",
  hangUp: "Hang up",
  minimise: "Minimise",
  returnToCall: "Back to call",
  voiceCall: "Voice call",
  videoCall: "Video call",
  join: "Join",
  back: "Back",
  alreadyInCall: "You are already in a call",
  cannotCall: (name) => `You can't call ${name} right now`,
  notAccepted: "Calls can be used once the conversation is accepted",
  micOff: "Microphone off",
  micOn: "Microphone on",
  cameraOff: "Camera off",
  cameraOn: "Camera on",
  audioOutput: "Audio output",
  flipCamera: "Flip camera",
  enableSound: "Tap to turn on sound",
  micDeniedTitle: "Theta cannot access the microphone",
  cameraDeniedTitle: "Theta cannot access the camera",
  deniedBody: "Allow access in your browser's settings for this site, and try again.",
  micMissingTitle: "Theta cannot find a microphone",
  cameraMissingTitle: "Theta cannot find a camera",
  micBusyTitle: "The microphone is in use",
  cameraBusyTitle: "The camera is in use",
  micSystemTitle: "Your computer does not give the browser access to the microphone",
  cameraSystemTitle: "Your computer does not give the browser access to the camera",
  dismissedBody: "You closed the browser's question. Press Try again, and choose Allow.",
  missingBody: (device) => (device === "camera" ? "Connect a camera, and try again." : "Connect a microphone, and try again."),
  busyBody: "Another program is using it. Close that program, and try again.",
  busyLinux: "On Linux it can also mean that the sound system cannot open it.",
  grantedBody: "Theta has access now.",
  osHint: (device) => `If it still does not work, check that the operating system gives the browser access to the ${enDevice(device)}.`,
  blockedSteps: (browser, device, host) => {
    const d = enDevice(device);
    const D = cap(d);
    switch (browser) {
      case "chrome":
      case "edge":
        return ["Click the icon to the left of the address.", `Turn ${D} on.`, "Try again."];
      case "firefox":
        return [`Click the icon with the crossed-out ${d} in the address bar.`, "Remove the block.", "Try again."];
      case "safari-mac":
        return [`Choose Safari > Settings for ${host}.`, `Set ${D} to Allow.`, "Try again."];
      case "safari-ios":
        return ["Tap aA in the address bar.", "Choose Website Settings.", `Set ${D} to Allow.`, "Try again."];
      case "chrome-android":
        return ["Tap the icon to the left of the address.", "Choose Permissions.", `Turn ${D} on.`, "Try again."];
    }
  },
  systemSteps: (os, browser, device) => {
    const d = enDevice(device);
    const name = browserName(browser, "the browser");
    if (os === "mac") return [`Open System Settings > Privacy & Security > ${cap(d)}.`, `Turn ${name} on.`, `Restart ${name}, and try again.`];
    if (os === "windows") return [`Open Settings > Privacy & security > ${cap(d)}.`, `Turn on access to the ${d}, and allow desktop apps.`, "Try again."];
    if (os === "linux" && (browser === "firefox" || browser === "chrome")) {
      const snap = browser === "firefox" ? "firefox" : "chromium";
      const steps = [
        `If the browser is installed as a snap (Ubuntu's default for Firefox and Chromium), give it access in a terminal window: ${snapCommand(snap, device)}`,
        "Restart the browser, and try again.",
      ];
      if (browser === "chrome") steps.push(device === "camera" ? "If that does not help, check that the camera is connected." : "If that does not help, check that the microphone is selected under Sound in Settings.");
      return steps;
    }
    if (os === "linux" && browser === "edge") {
      return [device === "camera" ? "Check that the camera is connected, and try again." : "Check that the microphone is selected under Sound in Settings, and try again."];
    }
    return [`Give the browser access to the ${d} in your computer's settings, and try again.`];
  },
  noMicrophone: "No microphone",
  noMicNotice: "Theta cannot find a microphone. You can listen, but not speak.",
  technical: "Technical:",
  retry: "Try again",
  close: "Close",
  tabRinging: (name) => `📞 ${name} is calling`,
  ringingAll: (names) => `Theta is calling ${enList(names)}`,
  notified: (names) => `${enList(names)} will be notified`,
  inCall: (names) => `${enList(names)} in the call`,
  startCall: "Start call",
  callFull: "The call is full",
  callFullToast: (n) => `At most ${n} can be in the call. Try again later.`,
  ringOn: "Ringing everyone",
  ringOff: "Not ringing",
  groupTooBig: "The group is too big to ring everyone",
  cameraIsOff: "Your camera is off",
  ringingGroup: (names) => `Calling ${enList(names)}`,
  groupCalling: (name) => `${name} is calling the group`,
  joinedBanner: (names) => `${enList(names)} joined`,
  leftBanner: (names) => `${enList(names)} left the call`,
  participants: "Participants",
  inCallCount: (n) => `In the call (${n})`,
  done: "Done",
  noMedia: (name) => `Cannot receive audio and video from ${name}`,
  swipeHint: "Swipe up to switch view",
  connectionLost: "The connection to the call was lost. Check your connection and try again.",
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
  missedPreview: "📞 Missed call",
  unansweredPreview: "📞 Unanswered call",
  cardTitle: "Calls",
  cardIntro: "Call the people you write with, by voice or video. Both of you need the experiment switched on.",
};

/** Every `da` key: Greenlandic is unreviewed, so all are pending. Add new keys here. */
export const CALLS_KL_PENDING = [
  "connecting",
  "ringing",
  "busy",
  "noAnswer",
  "ended",
  "failed",
  "reconnecting",
  "answeredElsewhere",
  "declinedElsewhere",
  "voiceCallIncoming",
  "videoCallIncoming",
  "answer",
  "decline",
  "answerWithoutVideo",
  "hangUp",
  "minimise",
  "returnToCall",
  "voiceCall",
  "videoCall",
  "join",
  "back",
  "alreadyInCall",
  "cannotCall",
  "notAccepted",
  "micOff",
  "micOn",
  "cameraOff",
  "cameraOn",
  "audioOutput",
  "flipCamera",
  "enableSound",
  "micDeniedTitle",
  "cameraDeniedTitle",
  "deniedBody",
  "micMissingTitle",
  "cameraMissingTitle",
  "micBusyTitle",
  "cameraBusyTitle",
  "micSystemTitle",
  "cameraSystemTitle",
  "dismissedBody",
  "missingBody",
  "busyBody",
  "busyLinux",
  "grantedBody",
  "osHint",
  "blockedSteps",
  "systemSteps",
  "noMicrophone",
  "noMicNotice",
  "technical",
  "retry",
  "close",
  "tabRinging",
  "ringingAll",
  "notified",
  "inCall",
  "startCall",
  "callFull",
  "callFullToast",
  "ringOn",
  "ringOff",
  "groupTooBig",
  "cameraIsOff",
  "ringingGroup",
  "groupCalling",
  "joinedBanner",
  "leftBanner",
  "participants",
  "inCallCount",
  "done",
  "noMedia",
  "swipeHint",
  "connectionLost",
  "outgoing",
  "incoming",
  "unanswered",
  "missed",
  "youDeclined",
  "groupEnded",
  "youStarted",
  "someoneStarted",
  "inCallItem",
  "callBack",
  "callAgain",
  "callBackTitle",
  "callBackBody",
  "call",
  "cancel",
  "missedPreview",
  "unansweredPreview",
  "cardTitle",
  "cardIntro",
] as const;

export default defineMessages({
  da,
  en,
  kl: da,
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: CALLS_KL_PENDING,
});
