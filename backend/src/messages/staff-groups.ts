import { defineMessages } from "../lib/i18n.ts";

/**
 * THETA'S STAFF DELETE A GROUP (drizzle/0220): what the group's admins and
 * moderators are told, in the bell (`thetaMessage`, at most 200 characters)
 * and by email, with the reason the staff gave.
 */
export default defineMessages({
  da: {
    bell: (group: string, reason: string) => `Theta har slettet gruppen ${group}. Årsag: ${reason}`,
    /** To whoever reported the group: their report went with it. Not the reason. */
    reporterBell: (group: string) => `Thetas team har set på din anmeldelse af ${group}. Gruppen er slettet.`,
    mailSubject: (group: string) => `Theta har slettet gruppen ${group}`,
    mailHeading: "Gruppen er slettet",
    mailBody: (group: string) =>
      `Thetas team har slettet gruppen ${group}, som du var administrator eller moderator af. ` +
      "Gruppens opslag, kommentarer, medlemmer og dokumenter er slettet med den.",
    mailReason: (reason: string) => `Årsag: ${reason}`,
    mailReply: "Er det en fejl, så svar på denne mail.",
  },
  en: {
    bell: (group, reason) => `Theta has deleted the group ${group}. Reason: ${reason}`,
    reporterBell: (group) => `Theta's team has looked at your report of ${group}. The group has been deleted.`,
    mailSubject: (group) => `Theta has deleted the group ${group}`,
    mailHeading: "The group has been deleted",
    mailBody: (group) =>
      `Theta's team has deleted the group ${group}, which you were an admin or moderator of. ` +
      "The group's posts, comments, members and documents were deleted with it.",
    mailReason: (reason) => `Reason: ${reason}`,
    mailReply: "If this is a mistake, reply to this email.",
  },
  // English until translated: no guessed Greenlandic (klPending shows the Danish).
  kl: {
    bell: (group, reason) => `Theta has deleted the group ${group}. Reason: ${reason}`,
    reporterBell: (group) => `Theta's team has looked at your report of ${group}. The group has been deleted.`,
    mailSubject: (group) => `Theta has deleted the group ${group}`,
    mailHeading: "The group has been deleted",
    mailBody: (group) =>
      `Theta's team has deleted the group ${group}, which you were an admin or moderator of. ` +
      "The group's posts, comments, members and documents were deleted with it.",
    mailReason: (reason) => `Reason: ${reason}`,
    mailReply: "If this is a mistake, reply to this email.",
  },
  klPending: ["bell", "reporterBell", "mailSubject", "mailHeading", "mailBody", "mailReason", "mailReply"],
});
