import { defineMessages } from "@/lib/i18n/core";

/**
 * `/admin/opkald`: the newest calls with what each client reported. Greenlandic
 * is not reviewed: every key is on `klPending`, `kl` is Danish.
 */

const da = {
  pageTitle: "Opkald – Admin",
  intro:
    "De nyeste opkald med målinger, hændelseslog og feedback fra hver deltager. Deltagerne har et nummer i hvert opkald, ikke et navn. Deltager 1 ringede op; mangler deltager 1, har den, der ringede op, slettet sin konto.",
  seat: (n: number) => `Deltager ${n}`,
  noAccess: "Ingen adgang",
  loadFailed: "Opkaldene kunne ikke hentes.",
  empty: "Ingen opkald endnu.",
  more: "Vis flere",
  colTime: "Tidspunkt",
  colKind: "Type",
  colMedia: "Medie",
  colState: "Status",
  colDuration: "Varighed",
  direct: "1:1",
  group: "Gruppe",
  audio: "Tale",
  video: "Video",
  showSeats: "Vis deltagere",
  hideSeats: "Skjul deltagere",
  joined: "Ind",
  left: "Ud",
  stats: "Målinger",
  noStats: "Ingen målinger sendt.",
  rtt: "RTT p50 / p95",
  jitter: "Jitter p95",
  loss: "Tab ind / ud",
  candidate: "Forbindelse",
  app: "App",
  endCause: "Slutårsag",
  feedback: "Feedback",
  noFeedback: "Ingen feedback.",
  good: "Godt",
  bad: "Dårligt",
  log: (n: number) => `Hændelseslog (${n})`,
  noLog: "Ingen hændelseslog (ældre app).",
};

const en: typeof da = {
  pageTitle: "Calls – Admin",
  intro:
    "The newest calls with measurements, event log and feedback from each participant. Participants have a number in each call, not a name. Participant 1 made the call; if participant 1 is missing, the caller has deleted their account.",
  seat: (n) => `Participant ${n}`,
  noAccess: "No access",
  loadFailed: "The calls could not be loaded.",
  empty: "No calls yet.",
  more: "Show more",
  colTime: "Time",
  colKind: "Kind",
  colMedia: "Media",
  colState: "State",
  colDuration: "Duration",
  direct: "1:1",
  group: "Group",
  audio: "Voice",
  video: "Video",
  showSeats: "Show participants",
  hideSeats: "Hide participants",
  joined: "In",
  left: "Out",
  stats: "Measurements",
  noStats: "No measurements sent.",
  rtt: "RTT p50 / p95",
  jitter: "Jitter p95",
  loss: "Loss in / out",
  candidate: "Connection",
  app: "App",
  endCause: "End cause",
  feedback: "Feedback",
  noFeedback: "No feedback.",
  good: "Good",
  bad: "Bad",
  log: (n) => `Event log (${n})`,
  noLog: "No event log (older app).",
};

export default defineMessages({
  da,
  en,
  kl: da,
  // Greenlandic not yet reviewed: shown in Danish.
  klPending: Object.keys(da) as (keyof typeof da)[],
});
