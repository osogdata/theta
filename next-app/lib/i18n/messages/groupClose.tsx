import type { ReactNode } from "react";
import { defineMessages } from "../core";

/** LUK GRUPPEN (OSO-1722): closing and reopening a reported group on `/admin/reports`. Staff only. */
export default defineMessages({
  da: {
    close: "Luk gruppen",
    closeFor: (group: string) => `Luk gruppen ${group}`,
    closeTitle: (group: string) => `Luk ${group}?`,
    closeBody:
      "Gruppen og dens undergrupper forsvinder for alle, også for medlemmerne og gruppens administratorer. Intet bliver slettet, og du kan genåbne den. Alle ventende anmeldelser af gruppen bliver markeret som behandlet.",
    note: "Note til gruppens administratorer",
    noteHint: "De får den i en mail om, at gruppen er lukket, og kan svare på mailen.",
    closeFailed: "Gruppen blev ikke lukket. Prøv igen.",
    closed: (when: ReactNode) => <>Gruppen blev lukket {when}</>,
    reopen: "Genåbn gruppen",
    reopenFor: (group: string) => `Genåbn gruppen ${group}`,
    reopenTitle: (group: string) => `Genåbn ${group}?`,
    reopenBody:
      "Gruppen kommer tilbage for medlemmerne, sammen med de undergrupper og begivenheder, der blev lukket med den. Klokkens gamle beskeder om gruppen kommer ikke igen. Ingen får besked.",
    reopenFailed: "Gruppen blev ikke genåbnet. Prøv igen.",
    closedWithParent: "Lukket sammen med sin overgruppe. Genåbn overgruppen for at få den tilbage.",
  },
  en: {
    close: "Close the group",
    closeFor: (group) => `Close the group ${group}`,
    closeTitle: (group) => `Close ${group}?`,
    closeBody:
      "The group and its sub-groups disappear for everyone, its members and admins included. Nothing is deleted, and you can reopen it. Every pending report of the group is marked as handled.",
    note: "Note to the group's admins",
    noteHint: "They get it in an email saying the group is closed, and can reply to it.",
    closeFailed: "The group wasn't closed. Please try again.",
    closed: (when) => <>The group was closed {when}</>,
    reopen: "Reopen the group",
    reopenFor: (group) => `Reopen the group ${group}`,
    reopenTitle: (group) => `Reopen ${group}?`,
    reopenBody:
      "The group comes back for its members, with the sub-groups and events closed along with it. Old notifications about the group don't come back. Nobody is told.",
    reopenFailed: "The group wasn't reopened. Please try again.",
    closedWithParent: "Closed along with its parent group. Reopen the parent to bring it back.",
  },
  // Not translated yet: klPending sends the Danish.
  kl: {
    close: "Luk gruppen",
    closeFor: (group) => `Luk gruppen ${group}`,
    closeTitle: (group) => `Luk ${group}?`,
    closeBody: "Gruppen og dens undergrupper forsvinder for alle.",
    note: "Note til gruppens administratorer",
    noteHint: "De får den i en mail.",
    closeFailed: "Gruppen blev ikke lukket. Prøv igen.",
    closed: (when) => <>Gruppen blev lukket {when}</>,
    reopen: "Genåbn gruppen",
    reopenFor: (group) => `Genåbn gruppen ${group}`,
    reopenTitle: (group) => `Genåbn ${group}?`,
    reopenBody: "Gruppen kommer tilbage for medlemmerne.",
    reopenFailed: "Gruppen blev ikke genåbnet. Prøv igen.",
    closedWithParent: "Lukket sammen med sin overgruppe.",
  },
  klPending: [
    "close", "closeBody", "closeFailed", "closeFor", "closeTitle", "closed", "closedWithParent", "note",
    "noteHint", "reopen", "reopenBody", "reopenFailed", "reopenFor", "reopenTitle",
  ],
});
