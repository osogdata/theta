import { defineMessages } from "../core";

/**
 * INVITER PERSONER on an event (OSO-2342, Kontakter D10, R14): the row on the
 * event page and its screen (src/events/EventInvitePeople.tsx). Greenlandic is
 * not reviewed: every key is on `klPending`, `kl` is the English text
 * (check-i18n forbids æøå in `kl`) and shows as Danish, as contacts.ts.
 */
const da = {
  /** The row on the event page and the screen's title. */
  title: "Inviter personer",
  /** Under the picker: what an invitation does. */
  help: (inviteOnly: boolean): string =>
    inviteOnly
      ? "De inviterede kan tilmelde sig, selvom begivenheden kun er efter invitation. Hver person får kun én notifikation, også hvis du inviterer dem igen."
      : "Hver person får kun én notifikation, også hvis du inviterer dem igen.",
  invite: "Inviter",
  /** The button's name for a screen reader, with how many are picked. */
  inviteCount: (n: number) => (n === 1 ? "Inviter 1 person" : `Inviter ${n} personer`),
  maxPicked: (max: number) => `Du kan højst invitere ${max} personer ad gangen.`,
  // The answer to Inviter: never who was left out, or why.
  invited: (n: number) => (n === 0 ? "Ingen blev inviteret." : `${n} er inviteret.`),
  notInvited: (n: number) => `${n} kunne ikke inviteres.`,
  autoApproved: (n: number) => (n === 1 ? "1 ventende anmodning er godkendt." : `${n} ventende anmodninger er godkendt.`),
  inviteFailed: "Invitationerne kunne ikke sendes. Prøv igen.",
  // The list.
  listHeading: "Inviteret ved navn",
  loadingList: "Indlæser de inviterede",
  listFailed: "Listen over inviterede kunne ikke hentes.",
  noneYet: "Ingen er inviteret ved navn endnu.",
  remove: "Fjern",
  removeFor: (name: string) => `Fjern invitationen til ${name}`,
  removed: (name: string) => `Invitationen til ${name} er fjernet.`,
  removeFailed: "Invitationen kunne ikke fjernes. Prøv igen.",
};

const en: typeof da = {
  title: "Invite people",
  help: (inviteOnly) =>
    inviteOnly
      ? "The people you invite can sign up even though the event is invite-only. Each person gets only one notification, even if you invite them again."
      : "Each person gets only one notification, even if you invite them again.",
  invite: "Invite",
  inviteCount: (n) => (n === 1 ? "Invite 1 person" : `Invite ${n} people`),
  maxPicked: (max) => `You can invite at most ${max} people at a time.`,
  invited: (n) => (n === 0 ? "Nobody was invited." : `${n} invited.`),
  notInvited: (n) => `${n} could not be invited.`,
  autoApproved: (n) => (n === 1 ? "1 pending request was approved." : `${n} pending requests were approved.`),
  inviteFailed: "The invitations could not be sent. Try again.",
  listHeading: "Invited by name",
  loadingList: "Loading the invited people",
  listFailed: "The list of invited people could not be loaded.",
  noneYet: "Nobody has been invited by name yet.",
  remove: "Remove",
  removeFor: (name) => `Remove the invitation to ${name}`,
  removed: (name) => `The invitation to ${name} has been removed.`,
  removeFailed: "The invitation could not be removed. Try again.",
};

export default defineMessages({
  da,
  // Spelled out as a block, not `en,`: scripts/check-i18n.cjs finds the English by its `  en: {` line.
  en: {
    ...en,
  },
  kl: {
    ...en,
  },
  klPending: Object.keys(da) as (keyof typeof da)[],
});
