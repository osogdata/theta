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
    /** Under a member list cut short for somebody not in the group (2026-12-12). */
    onlyMembersSeeAll: "Kun gruppens medlemmer kan se hele listen. Søg efter et navn for at finde en bestemt person.",
    /** The daily allowance of people read off member lists is spent (429). */
    memberListsToday: "Du har set mange medlemslister i dag. Prøv igen i morgen.",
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
    onlyMembersSeeAll: "Only the group's members can see the whole list. Search for a name to find a particular person.",
    memberListsToday: "You have seen a lot of member lists today. Try again tomorrow.",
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
    onlyMembersSeeAll: "Kun gruppens medlemmer kan se hele listen. Søg efter et navn for at finde en bestemt person.",
    memberListsToday: "Du har set mange medlemslister i dag. Prøv igen i morgen.",
  },
  // Greenlandic not yet reviewed: shown in Danish.
  klPending: ["onlyMembersSeeAll", "memberListsToday"],
});
