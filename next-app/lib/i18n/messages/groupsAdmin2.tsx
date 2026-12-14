import type { ReactNode } from "react";
import { defineMessages, klCase, klNum } from "../core";

/** Ablative ("from X") on a name: `-mit` after a vowel, `-imit` after a consonant. */
const fromName = (name: string) => klCase(name, "-mit", "-imit");
/** Allative ("to X") on a name or an address. */
const toName = (name: string) => klCase(name, "-mut", "-imut");

/** `/grupper/{slug}/admin/*`: members, invitations, mass posts and the bot. */
export default defineMessages({
  da: {
    loading: "Indlæser...",
    loadingEllipsis: "Indlæser…",
    showMore: "Vis flere",
    delete: "Slet",
    deleting: "Sletter…",
    somethingWentWrong: "Noget gik galt. Prøv igen.",

    // medlemmer
    /** The members page's h1 and tab title, as the admin menu names it (OSO-1339). */
    membersTitle: (group: string) => `Medlemmer & roller · Administration · ${group}`,
    membersAndRoles: "Medlemmer & roller",
    activeMembers: "Aktive medlemmer",
    sectionWaiting: "Inviterede og anmodninger",
    sectionRemoved: "Udelukkede og bortviste",
    statusInvited: "Inviteret",
    statusPending: "Afventer godkendelse",
    statusExpelled: "Bortvist",
    statusSuspended: "Suspenderet",
    statusBanned: "Udelukket",
    roleAdmin: "Admin",
    roleModerator: "Moderator",
    roleMember: "Medlem",
    exportCsv: "Eksporter CSV",
    searchMembers: "Søg efter medlemmer...",
    /** The search field's name: the placeholder's words, which are gone once you type. */
    searchMembersLabel: "Søg efter medlemmer",
    /** A row's role dropdown and ⋮, named by the member (OSO-1339). */
    roleFor: (name: string) => `Rolle for ${name}`,
    actionsFor: (name: string) => `Handlinger for ${name}`,
    showMoreForRest: "Vis flere for at se resten af listen.",
    noMembersYet: "Ingen medlemmer endnu.",
    noMembersMatch: "Ingen medlemmer matcher søgningen.",
    bannedUntil: (date: string) => `Til ${date}`,
    /** OSO-1495: a parent row made by a sub-group's invitation. */
    joinedVia: (group: string, by: string | null) =>
      by ? `Kom ind via ${group} (inviteret af ${by})` : `Kom ind via ${group}`,
    bot: "Bot",
    tempBan: "Suspender midlertidigt",
    expel: "Bortvis",
    banPermanently: "Udeluk permanent",
    expelMember: "Bortvis medlem",
    tempBanDescription: (who: string) =>
      `${who} kan ikke skrive, kommentere eller reagere i gruppen i et antal dage, men er stadig medlem og kan læse med. Suspensionen ophører automatisk.`,
    expelDescription: (who: string) =>
      `${who} fjernes fra gruppen, men kan anmode om at blive optaget igen.`,
    banDescription: (who: string) =>
      `${who} udelukkes permanent fra gruppen og kan ikke genoptages.`,
    suspend: "Suspender",
    liftSuspension: "Ophæv suspension",
    liftSuspensionDescription: (who: string) =>
      `${who} kan skrive i gruppen igen med det samme og får besked om det.`,
    lift: "Ophæv",
    ban: "Udeluk",
    numberOfDays: "Antal dage",
    reason: "Begrundelse",
    reasonPlaceholder: "Skriv en begrundelse...",
    wait: "Vent...",

    // invitationer
    invitationsTitle: (group: string) => `Invitationer · Administration · ${group}`,
    invitations: "Invitationer",
    invitationSentTo: (name: string) =>
      `Invitation sendt til ${name}. Brugeren skal acceptere for at blive medlem.`,
    invitationSent: "Invitation sendt.",
    invitationResent: "Invitation gensendt.",
    invitationNoLongerValid: "Invitationen er ikke længere gyldig.",
    waitBeforeResend: "Vent lidt før du gensender igen.",
    couldNotCopyLink: "Kunne ikke kopiere linket.",
    couldNotFetchLink: "Kunne ikke hente linket.",
    couldNotDeleteInvitation: "Kunne ikke slette invitationen.",
    couldNotCreateLink: "Kunne ikke oprette linket.",
    invitePerson: "Inviter en person",
    namePlaceholder: "Navn eller e-mailadresse…",
    sendInvitationTo: (email: string) => `Send invitation til ${email}`,
    inviteHelp:
      "Søg efter en af dine kontakter eller en, du deler en gruppe med. Eller skriv en e-mailadresse for at invitere nogen udefra.",
    openLink: "Åbent invitationslink",
    openLinkHelp:
      "Alle med et invitationslink kan blive medlem. Del det, hvor folk er — og slet det, når det har gjort sit.",
    fetchingLink: "Henter link…",
    inviteLinkLabel: "Invitationslink",
    copiedBang: "Kopieret!",
    copy: "Kopiér",
    joinCount: (n: number) =>
      n === 0
        ? "Ingen er kommet ind via linket endnu."
        : n === 1
          ? "1 person er kommet ind via linket."
          : `${n} personer er kommet ind via linket.`,
    creating: "Opretter...",
    // Del gruppen's "Inviter til gruppen" and its dialog (2026-12-12), and who may invite (2026-12-03).
    inviteToGroup: "Inviter til gruppen",
    whoCanInvite: "Hvem kan invitere til denne gruppe?",
    whoCanInviteHelp: "Vælg hvilken type medlem der kan invitere til gruppen, uden at det kræver godkendelse.",
    inviteByMembers: "Alle medlemmer af gruppen",
    inviteByMembersHelp: "Medlemmer af gruppen kan invitere andre uden at det kræver godkendelse.",
    inviteByModerators: "Moderator og administrator",
    inviteByModeratorsHelp: "Man skal være moderator eller admin for at kunne invitere nye medlemmer.",
    inviteByAdmins: "Kun administratorer",
    inviteByAdminsHelp: "Det er kun en administrator der kan invitere og godkende nye medlemmer.",
    recommended: "Anbefalet",
    couldNotSaveInvitePolicy: "Kunne ikke gemme, hvem der kan invitere. Prøv igen.",
    createLink: "Opret link",
    pendingInvitations: "Afventende invitationer",
    sentOn: (date: string) => `Sendt ${date}`,
    copyLink: "Kopiér link",
    sending: "Sender...",
    resend: "Gensend",
    theInvitation: "invitationen",
    deleteInvitationTitle: "Slet invitationen?",
    deleteInvitationDescription: (label: string) =>
      `${label} kan ikke længere bruge invitationen. Du kan sende en ny bagefter.`,
    deleteLinkTitle: "Slet invitationslinket?",
    deleteLinkDescription:
      "Linket holder op med at virke med det samme, også for dem, der allerede har fået det. De, der allerede er kommet ind, bliver i gruppen. Du kan lave et nyt bagefter.",
    linkAlreadyDeleted: "Linket er allerede slettet.",
    couldNotDeleteLink: "Kunne ikke slette linket. Prøv igen.",

    // massepost
    broadcastTitle: (group: string) => `Massepost · Administration · ${group}`,
    broadcast: "Massepost",
    broadcastIntro: (group: string) =>
      `Slå ét opslag op i alle undergrupper på én gang. Hvert opslag får sin egen kommentartråd i hver gruppe og markeres som sendt fra ${group}.`,
    titleOptional: "Titel (valgfri)",
    titlePlaceholder: "Kort titel…",
    message: "Besked",
    messagePlaceholder: "Skriv beskeden, der sendes til alle valgte undergrupper…",
    narrowRecipients: "Afgræns modtagere (valgfrit)",
    minMembers: "Mindst antal medlemmer",
    minMembersPlaceholder: "fx 100",
    postcodes: "Postnumre (præfiks, komma-adskilt)",
    postcodesPlaceholder: "fx 26, 40",
    loadingSubGroups: "Indlæser undergrupper…",
    sendingTo: (count: ReactNode, total: number) => (
      <>
        Sendes til {count} af{" "}
        {total} undergrupper
      </>
    ),
    sendingEllipsis: "Sender…",
    sendToGroups: (n: number) => `Send til ${n} grupper`,
    sendFailed: "Kunne ikke sende. Prøv igen.",
    broadcastSent: "Massepost sendt",
    broadcastFailed: "Massepost fejlede",
    sendingBroadcast: "Sender massepost…",
    groupsProgress: (done: number, total: number) => `${done} af ${total} grupper`,
    newBroadcast: "Ny massepost",

    // history
    statusQueued: "Venter",
    statusSending: "Sender…",
    statusSent: "Sendt",
    statusFailed: "Fejlede",
    sentBroadcasts: "Sendte masseopslag",
    historyLoadFailed: "Kunne ikke hente tidligere masseopslag.",
    noBroadcastsYet: "Der er ikke sendt masseopslag endnu.",
    unknownSender: "Ukendt afsender",
    subGroupsProgress: (done: number, total: number) => `${done} af ${total} undergrupper`,
    follow: "Følg",

    // bot
    botTitle: (group: string) => `Bot · Administration · ${group}`,
    // "Bot" is the name for it (Niels): always with a capital B, also as "Botten".
    groupBot: "Gruppens Bot",
    botIntro: "Botten er gruppens AI-assistent. Den svarer, når du @-nævner den i et opslag eller en kommentar, og når du skriver til den i en besked.",
    /** The on/off switch's hidden name; the line above it is its description (OSO-1339). */
    botRepliesSwitch: "Botten svarer",
    botOn: "Botten svarer på @nævn i feedet og på alle beskeder i en DM.",
    botOff: "Botten er slået fra — den svarer ikke, indtil den slås til igen.",
    noBotYet: "Gruppen har endnu ikke en Bot.",
    botName: "Botnavn",
    botNamePlaceholder: "F.eks. Hjælperen",
    persona: "Persona / instruktioner",
    personaPlaceholder:
      "Beskriv hvem Botten er, og hvordan den skal svare. Lagt oven på platformens egne faste regler — de kan ikke overskrives herfra.",
    saving: "Gemmer...",
    saveChanges: "Gem ændringer",
    createBot: "Opret Bot",
    saved: "Gemt",
    couldNotSave: "Kunne ikke gemme",
    tools: "Det kan Botten gøre",
    toolsHelp:
      "Når Botten skriver, kan den bruge disse værktøjer som hjælp. Den vurderer selv, hvilke der er nyttige for det, der skrives om. Teksten ved hvert værktøj er det, Botten får at vide om værktøjet.",
    recentAttempts: "Seneste svar-forsøg",
    recentAttemptsHelp: "Et groft fejlfindingslog — ikke live. Genindlæs for at se noget nyt.",
    noAttemptsYet: "Botten har ikke forsøgt at svare endnu.",
    traceOk: "OK",
    traceFailed: "FEJL",
  },
  en: {
    loading: "Loading...",
    loadingEllipsis: "Loading…",
    showMore: "Show more",
    delete: "Delete",
    deleting: "Deleting…",
    somethingWentWrong: "Something went wrong. Please try again.",

    membersTitle: (group) => `Members & roles · Administration · ${group}`,
    membersAndRoles: "Members & roles",
    activeMembers: "Active members",
    sectionWaiting: "Invitations and requests",
    sectionRemoved: "Banned and expelled",
    statusInvited: "Invited",
    statusPending: "Awaiting approval",
    statusExpelled: "Expelled",
    statusSuspended: "Suspended",
    statusBanned: "Banned",
    roleAdmin: "Admin",
    roleModerator: "Moderator",
    roleMember: "Member",
    exportCsv: "Export CSV",
    searchMembers: "Search members...",
    searchMembersLabel: "Search members",
    roleFor: (name) => `Role for ${name}`,
    actionsFor: (name) => `Actions for ${name}`,
    showMoreForRest: "Show more to see the rest of the list.",
    noMembersYet: "No members yet.",
    noMembersMatch: "No members match your search.",
    bannedUntil: (date) => `Until ${date}`,
    joinedVia: (group, by) => (by ? `Joined through ${group} (invited by ${by})` : `Joined through ${group}`),
    bot: "Bot",
    tempBan: "Suspend temporarily",
    expel: "Expel",
    banPermanently: "Ban permanently",
    expelMember: "Expel member",
    tempBanDescription: (who) =>
      `${who} won't be able to post, comment or react in the group for a number of days, but stays a member and can read along. The suspension ends automatically.`,
    expelDescription: (who) =>
      `${who} will be removed from the group, but can ask to join again.`,
    banDescription: (who) =>
      `${who} will be banned from the group permanently and can't rejoin.`,
    suspend: "Suspend",
    liftSuspension: "Lift suspension",
    liftSuspensionDescription: (who) => `${who} can post in the group again right away, and is told so.`,
    lift: "Lift",
    ban: "Ban",
    numberOfDays: "Number of days",
    reason: "Reason",
    reasonPlaceholder: "Write a reason...",
    wait: "Please wait...",

    invitationsTitle: (group) => `Invitations · Administration · ${group}`,
    invitations: "Invitations",
    invitationSentTo: (name) =>
      `Invitation sent to ${name}. They need to accept it to become a member.`,
    invitationSent: "Invitation sent.",
    invitationResent: "Invitation sent again.",
    invitationNoLongerValid: "The invitation is no longer valid.",
    waitBeforeResend: "Wait a little before sending it again.",
    couldNotCopyLink: "Couldn't copy the link.",
    couldNotFetchLink: "Couldn't get the link.",
    couldNotDeleteInvitation: "Couldn't delete the invitation.",
    couldNotCreateLink: "Couldn't create the link.",
    invitePerson: "Invite someone",
    namePlaceholder: "Name or email address…",
    sendInvitationTo: (email) => `Send an invitation to ${email}`,
    inviteHelp:
      "Search for one of your contacts or someone you share a group with, or type an email address to invite someone from outside.",
    openLink: "Open invitation link",
    openLinkHelp:
      "Anyone with an invitation link can join. Share it where people are, and delete it once it has done its job.",
    fetchingLink: "Getting link…",
    inviteLinkLabel: "Invitation link",
    copiedBang: "Copied!",
    copy: "Copy",
    joinCount: (n) =>
      n === 0
        ? "Nobody has joined through the link yet."
        : n === 1
          ? "1 person has joined through the link."
          : `${n} people have joined through the link.`,
    creating: "Creating...",
    inviteToGroup: "Invite to the group",
    whoCanInvite: "Who can invite people to this group?",
    whoCanInviteHelp: "Choose which members can invite people, who then join without needing approval.",
    inviteByMembers: "All members of the group",
    inviteByMembersHelp: "Members of the group can invite others without needing approval.",
    inviteByModerators: "Moderators and admins",
    inviteByModeratorsHelp: "You have to be a moderator or an admin to invite new members.",
    inviteByAdmins: "Admins only",
    inviteByAdminsHelp: "Only an admin can invite and approve new members.",
    recommended: "Recommended",
    couldNotSaveInvitePolicy: "Couldn't save who can invite. Please try again.",
    createLink: "Create link",
    pendingInvitations: "Pending invitations",
    sentOn: (date) => `Sent ${date}`,
    copyLink: "Copy link",
    sending: "Sending...",
    resend: "Resend",
    theInvitation: "the invitation",
    deleteInvitationTitle: "Delete the invitation?",
    deleteInvitationDescription: (label) =>
      `${label} will no longer be able to use the invitation. You can send a new one afterwards.`,
    deleteLinkTitle: "Delete the invitation link?",
    deleteLinkDescription:
      "The link stops working straight away, even for people who already have it. Those who have already joined stay in the group. You can make a new one afterwards.",
    linkAlreadyDeleted: "The link has already been deleted.",
    couldNotDeleteLink: "Couldn't delete the link. Please try again.",

    broadcastTitle: (group) => `Broadcast · Administration · ${group}`,
    broadcast: "Broadcast",
    broadcastIntro: (group) =>
      `Publish one post in every subgroup at once. Each post gets its own comment thread in each group and is marked as sent from ${group}.`,
    titleOptional: "Title (optional)",
    titlePlaceholder: "Short title…",
    message: "Message",
    messagePlaceholder: "Write the message to send to all the chosen subgroups…",
    narrowRecipients: "Narrow down recipients (optional)",
    minMembers: "Minimum number of members",
    minMembersPlaceholder: "e.g. 100",
    postcodes: "Postcodes (prefix, comma-separated)",
    postcodesPlaceholder: "e.g. 26, 40",
    loadingSubGroups: "Loading subgroups…",
    sendingTo: (count, total) => (
      <>
        Sending to {count} of{" "}
        {total} {total === 1 ? "subgroup" : "subgroups"}
      </>
    ),
    sendingEllipsis: "Sending…",
    sendToGroups: (n) => (n === 1 ? "Send to 1 group" : `Send to ${n} groups`),
    sendFailed: "Couldn't send. Please try again.",
    broadcastSent: "Broadcast sent",
    broadcastFailed: "Broadcast failed",
    sendingBroadcast: "Sending broadcast…",
    groupsProgress: (done, total) => `${done} of ${total} ${total === 1 ? "group" : "groups"}`,
    newBroadcast: "New broadcast",

    statusQueued: "Queued",
    statusSending: "Sending…",
    statusSent: "Sent",
    statusFailed: "Failed",
    sentBroadcasts: "Sent broadcasts",
    historyLoadFailed: "Couldn't load earlier broadcasts.",
    noBroadcastsYet: "No broadcasts have been sent yet.",
    unknownSender: "Unknown sender",
    subGroupsProgress: (done, total) =>
      `${done} of ${total} ${total === 1 ? "subgroup" : "subgroups"}`,
    follow: "Follow",

    botTitle: (group) => `Bot · Administration · ${group}`,
    groupBot: "The group's Bot",
    botIntro: "The Bot is the group's AI assistant. It answers when you @mention it in a post or a comment, and when you write to it in a message.",
    botRepliesSwitch: "The Bot replies",
    botOn: "The Bot replies to @mentions in the feed and to every message in a DM.",
    botOff: "The Bot is switched off. It won't reply until it's switched on again.",
    noBotYet: "The group doesn't have a Bot yet.",
    botName: "Bot name",
    botNamePlaceholder: "E.g. Assistant",
    persona: "Persona / instructions",
    personaPlaceholder:
      "Describe who the Bot is and how it should reply. This is added on top of the platform's own fixed rules, which can't be overridden from here.",
    saving: "Saving...",
    saveChanges: "Save changes",
    createBot: "Create Bot",
    saved: "Saved",
    couldNotSave: "Couldn't save",
    tools: "What the Bot can do",
    toolsHelp:
      "When the Bot writes, it can use these tools to help. It decides for itself which are useful for what is being discussed. The text by each tool is what the Bot is told about the tool.",
    recentAttempts: "Recent reply attempts",
    recentAttemptsHelp: "A rough debugging log, not live. Reload to see anything new.",
    noAttemptsYet: "The Bot hasn't tried to reply yet.",
    traceOk: "OK",
    traceFailed: "FAILED",
  },
  kl: {
    loading: "Utaqqilaarit...",
    loadingEllipsis: "Utaqqilaarit…",
    showMore: "Arlaqarnerusut takutikkit",
    delete: "Peeruk",
    deleting: "Peerneqarpoq…",
    somethingWentWrong: "Ajutoorpoq. Misileeqqigit.",

    // medlemmer
    membersTitle: (group) => `Ilaasortat & atuuffiit · Aqutsineq · ${group}`,
    membersAndRoles: "Ilaasortat & atuuffiit",
    activeMembers: "Ilaasortat peqataasut",
    sectionWaiting: "Qaaqquneqartut qinnuteqartullu",
    sectionRemoved: "Mattussaasut peersinneqartullu",
    statusInvited: "Qaaqquneqarpoq",
    statusPending: "Akuerineqarnissaa utaqqineqarpoq",
    statusExpelled: "Peersinneqarpoq",
    statusSuspended: "Tunuartinneqarpoq",
    statusBanned: "Mattussaavoq",
    roleAdmin: "Aqutsisoq",
    roleModerator: "Nakkutilliisoq",
    roleMember: "Ilaasortaq",
    exportCsv: "CSV aajuk",
    searchMembers: "Ilaasortanik ujaasigit...",
    searchMembersLabel: "Ilaasortanik ujaasigit",
    // Unreviewed Greenlandic (OSO-1339): *inissisimaffik* (role), *iliuutsit* (actions), then the name.
    roleFor: (name) => `Inissisimaffik: ${name}`,
    actionsFor: (name) => `Iliuutsit: ${name}`,
    showMoreForRest: "Allattorsimaffiup sinneraniittut takuniarlugit arlaqarnerusut takukkit.",
    noMembersYet: "Ilaasortaqanngilaq suli.",
    noMembersMatch: "Ujaasinermi suli ilaasortanik tulluuttunik nassaartoqanngilaq.",
    bannedUntil: (date) => `${date} tikillugu`,
    // OSO-1495, drafted 2026-11-12 (nutserut.gl); owed a review round.
    joinedVia: (group, by) => (by ? `${group} aqqutigalugu iserpoq (qaaqqusisoq: ${by})` : `${group} aqqutigalugu iserpoq`),
    bot: "Botti",
    tempBan: "Utaqqiisaagallartumik tunuartiguk",
    expel: "Peersiguk",
    banPermanently: "Atuuttuartussamik mattuguk",
    expelMember: "Ilaasortaq peersiguk",
    tempBanDescription: (who) =>
      `${who} ulluni aalajangersimasuni eqimattami allasinnaanngilaq, oqaaseqarsinnaanngilaq qisuariarsinnaanngilarlu, ilaasortaagaluarpoq atuarsinnaallunilu. Tunuartitaanera nammineq atorunnaassaaq.`,
    expelDescription: (who) =>
      `${who} eqimattanit peerneqassaaq, ilanngunneqaqqinnissamulli qinnuteqarsinnaavoq.`,
    banDescription: (who) =>
      `${who} eqimattamit peerneqassaaq atuuttuartussamik ilannguteqqissinnaanaviarnanilu.`,
    suspend: "Tunuartiguk",
    liftSuspension: "Tunuartitaanera atorunnaarsiguk",
    liftSuspensionDescription: (who) =>
      `${who} eqimattami erniinnaq allaqqissinnaalissaaq, tamannalu ilisimatitsissutigineqassaaq.`,
    lift: "Atorunnaarsiguk",
    ban: "Mattuguk",
    numberOfDays: "Ullut amerlassusii",
    reason: "Peqqutaa",
    reasonPlaceholder: "Peqqutaa allaguk...",
    wait: "Utaqqilaarit...",

    // invitationer
    invitationsTitle: (group) => `Qaaqqusissutit · Aqutsineq · ${group}`,
    invitations: "Qaaqqusissutit",
    invitationSentTo: (name) =>
      `${toName(name)} qaaqqusissut nassiunneqarpoq. Ilaasortanngorniarluni akuersissaaq.`,
    invitationSent: "Qaaqqusissut nassiunneqarpoq.",
    invitationResent: "Qaqqusissut nassiuteqqinneqarpoq.",
    invitationNoLongerValid: "Qaaqqusissut atorsinnaajunnaarpoq.",
    waitBeforeResend: "Nassiuteqqitsinnagu utaqqilaarit.",
    couldNotCopyLink: "Linki assilineqarsinnaanngilaq.",
    couldNotFetchLink: "Linki aaneqarsinnaanngilaq.",
    couldNotDeleteInvitation: "Qaaqqusissut peerneqarsinnaanngilaq.",
    couldNotCreateLink: "Linkimik pilersitsisoqarsinnaanngilaq",
    invitePerson: "Inummik qaaqqusigit",
    namePlaceholder: "Ateq imaluunniit e-mail…",
    sendInvitationTo: (email) => `${toName(email)} qaaqqusissut nassiuguk`,
    inviteHelp:
      "Attavigisatit eqimattamiluunniit peqatigisat ujaruk. Imaluunniit avataaniittoq qaaqquniarlugu e-mailia allaguk.",
    openLink: "Qaaqqusissummut linki ammavoq",
    openLinkHelp:
      "Linki kikkut tamarmik kontomik pilersitsinissamut ilaasortanngornissamullu atorsinnaasaat, Inui sumiiffiinut siammaruk - suliassani naammassereerpagu peeruk.",
    fetchingLink: "Linki aaneqarpoq...",
    inviteLinkLabel: "Qaaqqusissummut linki",
    copiedBang: "Assilineqarpoq!",
    copy: "assiliuk",
    joinCount: (n) =>
      n === 0
        ? "Linki atorlugu suli isertoqarsimanngilaq."
        : n === 1
          ? "Linki atorlugu inuk ataaseq isersimavoq."
          : `${klNum(n, "-t", "-it")} linki atorlugu isersimapput.`,
    creating: "Pilersinneqarpoq...",
    // Not yet through a kl review round (2026-12-03): shown in Danish.
    inviteToGroup: "Inviter til gruppen",
    whoCanInvite: "Hvem kan invitere til denne gruppe?",
    whoCanInviteHelp: "Vælg hvilken type medlem der kan invitere til gruppen, uden at det kræver godkendelse.",
    inviteByMembers: "Alle medlemmer af gruppen",
    inviteByMembersHelp: "Medlemmer af gruppen kan invitere andre uden at det kræver godkendelse.",
    inviteByModerators: "Moderator og administrator",
    inviteByModeratorsHelp: "Man skal være moderator eller admin for at kunne invitere nye medlemmer.",
    inviteByAdmins: "Kun administratorer",
    inviteByAdminsHelp: "Det er kun en administrator der kan invitere og godkende nye medlemmer.",
    recommended: "Anbefalet",
    couldNotSaveInvitePolicy: "Kunne ikke gemme, hvem der kan invitere. Prøv igen.",
    createLink: "Linkimik pilersitsigit",
    pendingInvitations: "Qaaqqusissutit utaqqisut",
    sentOn: (date) => `Nassiunneqarpoq ${date}`,
    copyLink: "Linki assiliuk",
    sending: "Nassiunneqarpoq...",
    resend: "Nassiuteqqiguk",
    theInvitation: "qaaqqusissut",
    deleteInvitationTitle: "Qaaqqusissut peerniarpiuk?",
    deleteInvitationDescription: (label) =>
      `${label} qaaqqusissut atorsinnaajunnaassaaq. Kingorna nutaamik nassiussisinnaavutit.`,
    deleteLinkTitle: "Qaaqqusissummut linki peerniarpiuk?",
    deleteLinkDescription:
      "Linki erniinnaq atorunnaassaaq, aamma pigereersunut. Isereersut eqimattani uninngassapput. Kingorna nutaamik pilersitsisinnaavutit.",
    linkAlreadyDeleted: "Linki peerneqareerpoq.",
    couldNotDeleteLink: "Linki peerneqarsinnaanngilaq. Misileeqqigit.",

    // massepost
    broadcastTitle: (group) => `Ataatsikkut nassiussaq · Aqutsineq · ${group}`,
    broadcast: "Ataatsikkut nassiussaq",
    broadcastIntro: (group) =>
      `Allagarsiussaq ataaseq eqimattanut ataaniittunut tamanut ataatsikkut allagarsiuguk. Allagarsiussaq eqimattani tamani immikkut oqaaseqarfeqassaaq, ${fromName(group)} nassiunneqartutullu nalunaaqutserneqassaaq.`,
    titleOptional: "Taaguut (piumagaanni)",
    titlePlaceholder: "Taaguut naatsoq…",
    message: "Oqariartuut",
    messagePlaceholder: "Oqariartuut eqimattanut ataaniittunut toqqakkanut tamanut nassiunneqartussaq allaguk...",
    narrowRecipients: "Tigusisussanik killiliineq (piumagaanni)",
    minMembers: "Ilaasortat minnerpaamik qassit",
    minMembersPlaceholder: "ass. 100",
    postcodes: "Allakkeriviup normui",
    postcodesPlaceholder: "ass. 26, 40",
    loadingSubGroups: "Eqimattat ataaniittut aaneqarput…",
    sendingTo: (count, total) => (
      <>
        Eqimattat ataaniittut {total}-t ilaannut{" "}
        {count}-nut nassiunneqassaaq
      </>
    ),
    sendingEllipsis: "Nassiunneqarpoq…",
    sendToGroups: (n) => `Eqimattanut ${n}-nut nassiuguk`,
    sendFailed: "Nassiunneqarsinnaanngilaq. Misileeqqigit.",
    broadcastSent: "Ataatsikkut nassiussaq nassiunneqarpoq",
    broadcastFailed: "Ataatsikkut nassiussaq ajutoorpoq",
    sendingBroadcast: "Ataatsikkut nassiussaq nassiunneqarpoq…",
    groupsProgress: (done, total) => `eqimattat ${total}-t ilaat ${done}`,
    newBroadcast: "Ataatsikkut nassiussaq nutaaq",

    // history
    statusQueued: "Utaqqivoq",
    statusSending: "Nassiunneqarpoq…",
    statusSent: "Nassiunneqareerpoq",
    statusFailed: "Ajutoorpoq",
    sentBroadcasts: "Ataatsikkut nassiussat nassiunneqareersut",
    historyLoadFailed: "Siusinnerusukkut ataatsikkut nassiussat aaneqarsinnaanngillat.",
    noBroadcastsYet: "Ataatsikkut nassiussamik suli nassiussisoqanngilaq.",
    unknownSender: "Nassitsisoq ilisimaneqanngitsoq",
    subGroupsProgress: (done, total) => `eqimattat ataaniittut ${total}-t ilaat ${done}`,
    follow: "Malinnaagit",

    // bot
    botTitle: (group) => `Botti · Aqutsineq · ${group}`,
    groupBot: "Eqimattat Bottiat",
    botIntro: "Bot eqimattap AI-ikiortaraa. Allagarsiussami oqaaseqaammiluunniit @-imik taaguussigit, oqariartuutikkulluunniit allaffigigukku, akissuteqartarpoq.", // Unreviewed Greenlandic
    botRepliesSwitch: "Botti akisarpoq",
    botOn: "Botti allagarsiussani @-mik taaneqaraangami aamma DM-ikkut oqariartuutinut tamanut akisarpoq.",
    botOff: "Botti qamippoq — ikinneqaqqinnissami tungaanut akissanngilaq.",
    noBotYet: "Eqimattat suli botteqanngillat.",
    botName: "Bottip atia",
    botNamePlaceholder: "Ass. Ikiorti",
    persona: "Kinaassuseq / ilitsersuutit",
    personaPlaceholder:
      "Botti kinaanersoq qanorlu akisassaanersoq nassuiaruk. Theta-p nammineq malittarisassaanut aalajangersimasunut ilanngunneqarpoq - taakku maanngaanit allanngortinneqarsinnaanngillat.",
    saving: "Toqqorneqarpoq...",
    saveChanges: "Allannguutit toqqukkit",
    createBot: "Bottimik pilersitsigit",
    saved: "Toqqorneqareerpoq",
    couldNotSave: "Toqqorneqarsinnaanngilaq",
    tools: "Bottip sannatai",
    toolsHelp:
      "Botti allakkaangat sannatinik makkuninnga ikiorsiissutigalugit atuisinnaavoq. Allaaserineqartumut sorliit iluaqutaanersut nammineq aalajangertarpaa. Sannatip eqqaani allagaq tassaavoq Botti sannat pillugu ilisimatinneqartoq.",
    recentAttempts: "Akiniarnerit kingulliit",
    recentAttemptsHelp: "Kukkunernut angisuunut nalunaarsuiffik - live-unngitsut. Nutaamik noqqaagit nutaat takuniarlugit.",
    noAttemptsYet: "Botti suli akisimanngilaq.",
    traceOk: "OK",
    traceFailed: "KUKKUNEQ",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "actionsFor", "activeMembers", "botIntro", "botRepliesSwitch", "botTitle", "broadcastTitle",
    "createBot", "expelMember", "groupBot", "invitationsTitle", "joinedVia", "lift",
    "liftSuspension", "liftSuspensionDescription", "membersTitle", "noBotYet",
    "personaPlaceholder", "roleFor", "searchMembersLabel", "tempBanDescription", "tools",
    "toolsHelp",
    "couldNotSaveInvitePolicy", "inviteByAdmins", "inviteByAdminsHelp",
    "inviteByMembers", "inviteByMembersHelp", "inviteByModerators", "inviteByModeratorsHelp",
    "inviteToGroup", "recommended", "whoCanInvite", "whoCanInviteHelp",
    // Kontakter (OSO-2340): reworded to name contacts.
    "inviteHelp",
  ],
});
