import { defineMessages } from "../core";

/** `MemberGrid`: a group's member list. */
export default defineMessages({
  da: {
    roleAdmin: "Admin",
    roleModerator: "Moderator",
    roleMember: "Medlem",
    /** Completes `SignInToSee`'s "Log ind for at se …". */
    theGroupsMembers: "gruppens medlemmer",
    /** `count` is already "12 medlemmer". */
    inTotal: (count: string) => `${count} i alt`,
    searchMembers: "Søg efter medlemmer...",
    /** Over the group's bot, which has a spot of its own above the members. */
    theGroupsBot: "Gruppens AI-bot",
    loadingDots: "Indlæser...",
  },
  en: {
    roleAdmin: "Admin",
    roleModerator: "Moderator",
    roleMember: "Member",
    theGroupsMembers: "the group's members",
    inTotal: (count) => `${count} in total`,
    searchMembers: "Search members...",
    theGroupsBot: "The group's AI bot",
    loadingDots: "Loading...",
  },
  kl: {
    roleAdmin: "Aqutsisoq",
    roleModerator: "Nakkutilliisoq",
    roleMember: "Ilaasortaq",
    theGroupsMembers: "Eqimattap ilaasortai",
    inTotal: (count) => `${count} katillutik`,
    searchMembers: "Ilaasortanik ujarlerit...",
    theGroupsBot: "Eqimattap AI-bottia",
    loadingDots: "Utaqqilaarit...",
  },
});
