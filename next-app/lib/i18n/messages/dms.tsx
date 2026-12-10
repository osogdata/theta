import type { ReactNode } from "react";
import { defineMessages, klCase, klNum } from "../core";

/**
 * `/beskeder`: the inbox, the open conversation around its messages, and the
 * details pane. The bubble itself is `dmsBubble`, the ⋮ menu `dmsMenu`.
 */
export default defineMessages({
  da: {
    inboxTitle: "Beskeder",
    conversationTitle: "Samtale",
    /** A conversation's browser tab, named as the inbox names it (OSO-1339). */
    conversationWith: (names: string) => `Beskeder — ${names}`,

    // participants.ts
    unknownPerson: "Ukendt",
    noParticipants: "Ingen deltagere",
    /** Who a 1:1 is with once the other person has deleted their account. */
    deletedPerson: "Slettet bruger",
    newGroupChat: "Ny gruppesamtale",
    /** You, as a note-to-self conversation and the picker's row for it. */
    yourself: (name: string) => `${name} (dig)`,

    // The inbox.
    heading: "Beskeder",
    newMessage: "Ny besked",
    inboxFailed: "Beskederne kunne ikke hentes. Prøv igen.",
    noMessagesYet: "Ingen beskeder endnu",
    /** Read out when somebody else writes in the open conversation (OSO-1339). */
    newMessagesArrived: (n: number) => (n === 1 ? "1 ny besked" : `${n} nye beskeder`),
    /** The inbox's search: names (OSO-1280) and the messages' own text (OSO-815). */
    searchLabel: "Søg i beskeder",
    /** The header panel's search (OSO-1448): names only. */
    searchNamesLabel: "Søg efter person eller samtale",
    /** OSO-815: the search's two lists, under the field. */
    searchPeople: "Personer",
    searchMessages: "Beskeder",
    searchFurther: "Søg længere tilbage",
    searchingMessages: "Søger i beskederne…",
    searchFailed: "Kunne ikke søge i beskederne",
    messageHits: (n: number, more: boolean) => (more ? `Over ${n} beskeder` : n === 1 ? "1 besked" : `${n} beskeder`),
    messageGone: "Beskeden findes ikke længere",
    /** The switch under the search (OSO-1339): every conversation, or the unread ones. */
    showLabel: "Vis samtaler",
    noMatches: "Ingen samtaler matcher",
    noUnread: "Ingen ulæste beskeder",
    /** Read out when a search or "Ulæste" changes the list; `more`: a further page waits. */
    conversationCount: (n: number, more: boolean) =>
      more ? `Over ${n} samtaler` : n === 1 ? "1 samtale" : `${n} samtaler`,
    loading: "Indlæser…",
    pickConversation: "Vælg en samtale for at læse den",
    aboutConversation: "Om samtalen",
    /** The unfolded details' "»", on a wide screen: what it closes. */
    closeAboutConversation: "Luk Om samtalen",
    requestExcerpt: "Ny besked · åbn for at acceptere",
    mineExcerpt: (excerpt: ReactNode): ReactNode => <>Du: {excerpt}</>,
    /** What an attachment-only last message shows in the inbox (OSO-708). */
    attachmentKind: (kind: "image" | "video" | "audio" | "file") =>
      ({ image: "Billede", video: "Video", audio: "Lyd", file: "Fil" })[kind],
    noMessages: "Ingen beskeder",
    muted: "Notifikationer slået fra",

    // Blocked people, under the inbox.
    blockedPeople: (listed: number, more: boolean) =>
      `Blokerede personer (${listed}${more ? "+" : ""})`,
    unblock: "Fjern blokering",
    unblockFailed: "Blokeringen kunne ikke fjernes. Prøv igen.",
    fetching: "Henter…",

    // The conversation header.
    backToInbox: "Tilbage til beskeder",
    loadingConversation: "Indlæser samtale...",
    participantCount: (n: number) => (n === 1 ? "1 deltager" : `${n} deltagere`),
    // A group's own chat (OSO-1016): who is in it is "the group".
    // `name` is the group's plain name, for the Greenlandic case ending after the link.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    groupChatFor: (group: ReactNode, _name: string): ReactNode => <>Gruppechat for medlemmerne af {group}</>,
    youParticipant: "Dig",
    andMoreMembers: (n: number) => `og ${n} ${n === 1 ? "medlem" : "medlemmer"} mere — se alle`,
    participantsAndYou: (names: string) => `Deltagere: ${names} og dig`,
    /** Under the title, when everybody else has left (it names them). */
    allLeft: "Har forladt samtalen",

    // The details pane.
    tenureMember: "Medlem",
    tenureToday: "Medlem i dag",
    tenureDays: (n: number) => `Medlem i ${n} ${n === 1 ? "dag" : "dage"}`,
    tenureWeeks: (n: number) => `Medlem i ${n} ${n === 1 ? "uge" : "uger"}`,
    tenureMonths: (n: number) => `Medlem i ${n} måneder`,
    tenureYears: (years: number, months: number) =>
      months === 0
        ? `Medlem i ${years} år`
        : `Medlem i ${years} år og ${months} ${months === 1 ? "måned" : "måneder"}`,
    /** Followed by the list of groups. */
    bothMembersOf: "I er begge medlemmer af ",
    allMembersOf: "I er alle medlemmer af ",
    /** Before the `i`th of `n` items in a list: "A, B og C". */
    listSeparator: (i: number, n: number) => (i === 0 ? "" : i === n - 1 ? " og " : ", "),
    participantsHeading: "Deltagere",
    noSharedGroupsWithYou: "Ingen fælles grupper med dig",

    // Shared-group chips.
    bothMembersOfGroup: (group: string) => `I er begge medlemmer af ${group}`,
    noSharedGroups: "Ingen fælles grupper",

    // The accept gate.
    requestFrom: (name: ReactNode, isGroup: boolean): ReactNode => (
      <>
        {name} {isGroup ? "vil starte en gruppesamtale med dig" : "har sendt dig en besked"}
      </>
    ),
    moreWaiting: (n: number) => `+${n} ${n === 1 ? "besked mere" : "beskeder mere"} venter`,
    requestNotTold: (firstName: string) =>
      `Hverken en accept eller et afvis giver ${firstName} besked om, hvad du valgte. Afviser du, forsvinder samtalen for altid.`,
    accept: "Acceptér",
    accepting: "Accepterer…",
    acceptFailed: "Anmodningen kunne ikke accepteres. Prøv igen.",
    decline: "Afvis",
    declining: "Afviser…",
    declineConfirm: "Afvis anmodningen? Du kan ikke se den igen.",
    declineFailed: "Anmodningen kunne ikke afvises. Prøv igen.",
    report: "Anmeld",

    // The thread.
    olderFailed: "Ældre beskeder kunne ikke hentes. Prøv igen.",
    notFound: "Samtalen findes ikke",
    threadFailed: "Samtalen kunne ikke hentes. Prøv igen.",
    /** A group chat's preview (group chat opt-in): where the composer would be. */
    joinGroupChat: "Deltag i chatten",
    joinGroupChatIntro: "Du kan læse med. Deltag for at skrive med og få besked, når der kommer nyt.",
    /** An empty group chat's preview, where "Ingen beskeder endnu" would be. */
    previewEmpty: "Ingen har skrevet endnu. Deltag og skriv den første besked.",
    joinGroupChatFailed: "Du kunne ikke komme med i chatten. Prøv igen.",
    /** Read out once the seat has moved: joined, or left. */
    joinedGroupChat: "Du er med i chatten",
    leftGroupChat: "Du har forladt chatten",
    loadOlder: "Hent ældre beskeder",
    loadNewer: "Hent nyere beskeder",

    // Replying.
    replyingTo: (name: string) => `Svarer ${name}`,
    replyingToSelf: "Svarer dig selv",
    cancelReply: "Annullér svar",
    quoteGone: "Beskeden er slettet",
    // A quoted message with no words whose kind is not known (an upload still
    // being processed): a neutral word, never an empty quote.
    quoteNoWords: "Vedhæftning",
    // The line over a reply's quote: who answered whom, by first name.
    repliedYouTo: (to: string) => `Du svarede ${to}`,
    repliedToYou: (from: string) => `${from} svarede dig`,
    repliedTo: (from: string, to: string) => `${from} svarede ${to}`,
    repliedYouSelf: "Du svarede dig selv",
    repliedSelf: (from: string) => `${from} svarede sig selv`,
    // …and over a quote whose message is gone.
    repliedGoneYou: "Du svarede på en besked",
    repliedGone: (from: string) => `${from} svarede på en besked`,
    // The quote, for a screen reader.
    quoteLabel: (to: string, text: string) => `Svar til ${to}: ${text}`,
    quoteLabelYou: (text: string) => `Svar til dig: ${text}`,

    // The composer.
    composerPlaceholder: "Skriv en besked…",
    composerLabel: "Skriv en besked",
    sendFailed: "Beskeden kunne ikke sendes. Prøv igen.",
    attachFile: "Vedhæft fil",
    sendMessage: "Send besked",
  },
  en: {
    inboxTitle: "Messages",
    conversationTitle: "Conversation",
    conversationWith: (names) => `Messages — ${names}`,

    unknownPerson: "Unknown",
    noParticipants: "No participants",
    deletedPerson: "Deleted user",
    newGroupChat: "New group chat",
    yourself: (name) => `${name} (you)`,

    heading: "Messages",
    newMessage: "New message",
    inboxFailed: "Couldn't load your messages. Please try again.",
    noMessagesYet: "No messages yet",
    newMessagesArrived: (n) => (n === 1 ? "1 new message" : `${n} new messages`),
    searchLabel: "Search messages",
    searchNamesLabel: "Search for a person or conversation",
    searchPeople: "People",
    searchMessages: "Messages",
    searchFurther: "Search further back",
    searchingMessages: "Searching the messages…",
    searchFailed: "Couldn't search the messages",
    messageHits: (n, more) => (more ? `More than ${n} messages` : n === 1 ? "1 message" : `${n} messages`),
    messageGone: "The message is no longer there",
    showLabel: "Show conversations",
    noMatches: "No conversations match",
    noUnread: "No unread messages",
    conversationCount: (n, more) =>
      more ? `More than ${n} conversations` : n === 1 ? "1 conversation" : `${n} conversations`,
    loading: "Loading…",
    pickConversation: "Choose a conversation to read it",
    aboutConversation: "About the conversation",
    closeAboutConversation: "Close About the conversation",
    requestExcerpt: "New message · open to accept",
    mineExcerpt: (excerpt) => <>You: {excerpt}</>,
    attachmentKind: (kind) => ({ image: "Image", video: "Video", audio: "Audio", file: "File" })[kind],
    noMessages: "No messages",
    muted: "Notifications off",

    blockedPeople: (listed, more) => `Blocked people (${listed}${more ? "+" : ""})`,
    unblock: "Unblock",
    unblockFailed: "Couldn't unblock. Please try again.",
    fetching: "Loading…",

    backToInbox: "Back to messages",
    loadingConversation: "Loading conversation...",
    participantCount: (n) => (n === 1 ? "1 participant" : `${n} participants`),
    groupChatFor: (group) => <>Group chat for the members of {group}</>,
    youParticipant: "You",
    andMoreMembers: (n) => `and ${n} more ${n === 1 ? "member" : "members"} — see all`,
    participantsAndYou: (names) => `Participants: ${names} and you`,
    allLeft: "Left the conversation",

    tenureMember: "Member",
    tenureToday: "Joined today",
    tenureDays: (n) => `Member for ${n} ${n === 1 ? "day" : "days"}`,
    tenureWeeks: (n) => `Member for ${n} ${n === 1 ? "week" : "weeks"}`,
    tenureMonths: (n) => `Member for ${n} months`,
    tenureYears: (years, months) => {
      const y = `${years} ${years === 1 ? "year" : "years"}`;
      return months === 0
        ? `Member for ${y}`
        : `Member for ${y} and ${months} ${months === 1 ? "month" : "months"}`;
    },
    bothMembersOf: "You're both members of ",
    allMembersOf: "You're all members of ",
    listSeparator: (i, n) => (i === 0 ? "" : i === n - 1 ? " and " : ", "),
    participantsHeading: "Participants",
    noSharedGroupsWithYou: "No groups in common with you",

    bothMembersOfGroup: (group) => `You're both members of ${group}`,
    noSharedGroups: "No groups in common",

    requestFrom: (name, isGroup) => (
      <>
        {name} {isGroup ? "wants to start a group conversation with you" : "has sent you a message"}
      </>
    ),
    moreWaiting: (n) => `+${n} more ${n === 1 ? "message" : "messages"} waiting`,
    requestNotTold: (firstName) =>
      `${firstName} won't be told whether you accept or decline. If you decline, the conversation is gone for good.`,
    accept: "Accept",
    accepting: "Accepting…",
    acceptFailed: "Couldn't accept the request. Please try again.",
    decline: "Decline",
    declining: "Declining…",
    declineConfirm: "Decline the request? You won't be able to see it again.",
    declineFailed: "Couldn't decline the request. Please try again.",
    report: "Report",

    olderFailed: "Couldn't load older messages. Please try again.",
    notFound: "This conversation doesn't exist",
    threadFailed: "Couldn't load the conversation. Please try again.",
    joinGroupChat: "Join the chat",
    joinGroupChatIntro: "You can read along. Join to write too and to hear when there is something new.",
    previewEmpty: "Nobody has written yet. Join and write the first message.",
    joinGroupChatFailed: "Couldn't join the chat. Please try again.",
    joinedGroupChat: "You're in the chat",
    leftGroupChat: "You left the chat",
    loadOlder: "Load older messages",
    loadNewer: "Load newer messages",

    replyingTo: (name) => `Replying to ${name}`,
    replyingToSelf: "Replying to yourself",
    cancelReply: "Cancel reply",
    quoteGone: "This message was deleted",
    quoteNoWords: "Attachment",
    repliedYouTo: (to) => `You replied to ${to}`,
    repliedToYou: (from) => `${from} replied to you`,
    repliedTo: (from, to) => `${from} replied to ${to}`,
    repliedYouSelf: "You replied to yourself",
    repliedSelf: (from) => `${from} replied to themselves`,
    repliedGoneYou: "You replied to a message",
    repliedGone: (from) => `${from} replied to a message`,
    quoteLabel: (to, text) => `Reply to ${to}: ${text}`,
    quoteLabelYou: (text) => `Reply to you: ${text}`,

    composerPlaceholder: "Write a message…",
    composerLabel: "Write a message",
    sendFailed: "Couldn't send the message. Please try again.",
    attachFile: "Attach file",
    sendMessage: "Send message",
  },
  kl: {
    loadingConversation: "Oqaloqatigiinneq aaneqarpoq...",
    inboxTitle: "Oqariartuutit",
    conversationTitle: "Oqaloqatigiinneq",
    conversationWith: (names) => `Oqariartuutit — ${names}`,

    unknownPerson: "Ilisimaneqanngitsoq",
    noParticipants: "Peqataasoqanngilaq",
    deletedPerson: "Atuisoq peerneqarsimasoq",
    newGroupChat: "Eqimattatut oqaloqatigiinneq nutaaq",
    yourself: (name) => `${name} (illit)`,

    heading: "Oqariartuutit",
    newMessage: "Oqariartuut nutaaq",
    inboxFailed: "Oqariartuutit aaneqarsinnaanngillat. Misileeqqigit.",
    noMessagesYet: "Oqariartuuteqanngilaq suli",
    newMessagesArrived: (n) => (n === 1 ? "Oqariartuut nutaaq 1" : `Oqariartuutit nutaat ${n}`),
    searchLabel: "Oqariartuutini ujarlerit",
    searchNamesLabel: "Inummik imaluunniit oqaloqatigiinnermik ujarlerit",
    searchPeople: "Inuit",
    searchMessages: "Oqariartuutit",
    searchFurther: "Siusinnerusuni ujarlerit",
    searchingMessages: "Oqariartuutini ujaasisoqarpoq…",
    searchFailed: "Oqariartuutini ujaasisoqarsinnaanngilaq",
    messageHits: (n, more) => (more ? `Oqariartuutit ${n} sinnerlugit` : n === 1 ? "Oqariartuut 1" : `Oqariartuutit ${n}`),
    messageGone: "Oqariartuut piujunnaarpoq",
    showLabel: "Oqaloqatigiinnerit takutikkit",
    noMatches: "Oqaloqatigiinnernik naapertuuttoqanngilaq",
    noUnread: "Oqariartuutinik atuarneqanngitsunik peqanngilaq",
    conversationCount: (n, more) =>
      more ? `Oqaloqatigiinnerit ${n} sinnerlugit` : n === 1 ? "Oqaloqatigiinneq 1" : `Oqaloqatigiinnerit ${n}`,
    loading: "Utaqqilaarit…",
    pickConversation: "Oqaloqatigiinneq atuarniarlugu toqqaruk",
    aboutConversation: "Oqaloqatigiinneq pillugu",
    closeAboutConversation: "»Oqaloqatigiinneq pillugu« matujuk",
    requestExcerpt: "Oqariartuut nutaaq - akueriniarlugu ammaruk",
    mineExcerpt: (excerpt) => <>Illit: {excerpt}</>,
    attachmentKind: (kind) => ({ image: "Asseq", video: "Video", audio: "Nipi", file: "Fili" })[kind],
    noMessages: "Oqariartuuteqanngilaq",
    muted: "Nalunaarutit qaminngapput",

    blockedPeople: (listed, more) => `Inuit assersorneqarsimasut (${listed}${more ? "+" : ""})`,
    unblock: "Assersimajunnaarsiguk",
    unblockFailed: "Assersuineq peerneqarsinnaanngilaq. Misileeqqigit.",
    fetching: "Utaqqilaarit…",

    backToInbox: "Oqariartuutinut uterit",
    participantCount: (n) => (n === 1 ? "Peqataasoq 1" : `Peqataasut ${n}`),
    // Not yet translated (OSO-1016 experiment; review: OSO-1031) — English until it is.
    // The name is a link, so its case ending follows it outside the link.
    groupChatFor: (group, name) => <>Eqimattatut oqaloqatigiinneq {group}{klCase(name, "-p", "-ip").slice(name.length)} ilaasortaanut</>,
    youParticipant: "Illit",
    // Not yet translated (review: OSO-1031) — English until it is.
    andMoreMembers: (n) => `aammalu ${n === 1 ? "ilaasortaq alla" : `ilaasortat ${n} allat`} — tamaasa takukkit`,
    participantsAndYou: (names) => `Peqataasut: ${names} aamma illit`,
    allLeft: "Oqaloqatigiinneq qimanneqarpoq",

    tenureMember: "Ilaasortaq",
    tenureToday: "Ullumi ilaasortanngorpoq",
    tenureDays: (n) => (n === 1 ? "Ullormi ataatsimi ilaasortaavoq" : `Ulluni ${n}-ni ilaasortaavoq`),
    tenureWeeks: (n) => (n === 1 ? "Sapaatip akunnerani ataatsimi ilaasortaavoq" : `Sapaatip akunnerini ${n}-ni ilaasortaavoq`),
    tenureMonths: (n) => `Qaammatini ${n}-ni ilaasortaavoq`,
    tenureYears: (years, months) => {
      const y = years === 1 ? "Ukioq ataaseq" : `Ukiut ${klNum(years, "-t", "-it")}`;
      return months === 0
        ? `${y} ilaasortaavoq`
        : `${y} ${months === 1 ? "qaammallu ataaseq" : `qaammatillu ${klNum(months, "-t", "-it")}`} ilaasortaavoq`;
    },
    bothMembersOf: "Marluullusi ilaasortaaffigaarsi",
    allMembersOf: "Tamassi ilaasortaaffigaasi: ",
    listSeparator: (i, n) => (i === 0 ? "" : i === n - 1 ? " aamma " : ", "),
    participantsHeading: "Peqataasut",
    noSharedGroupsWithYou: "Ilinnut eqimattanik ataatsimoorfiusunik peqanngilaq.",

    bothMembersOfGroup: (group) => `${group}: marluullusi ilaasortaavusi`,
    noSharedGroups: "Eqimattanik ataatsimoorfiusunik peqanngilasi",

    requestFrom: (name, isGroup) => (
      <>
        {name}{" "}
        {isGroup
          ? "eqimattami oqaloqatiginiarpaatit"
          : "oqariartuummik nassissimavaatit"}
      </>
    ),
    moreWaiting: (n) => (n === 1 ? "+1 oqariartuut utaqqivoq" : `+${n} oqariartuutit utaqqipput`),
    requestNotTold: (firstName) =>
      `Akuerigukku itigartikkukkuluunniit ${firstName} sumik toqqaasimanerit nalunaarfigineqassanngilaq. Itigartikkukku oqaloqatigiinneq peerluinnassaaq.`,
    accept: "Akueriuk",
    accepting: "Akuerineqarpoq…",
    acceptFailed: "Qinnuteqaat akuerineqarsinnaanngilaq. Misileeqqigit.",
    decline: "Itigartiguk",
    declining: "Itigartinneqarpoq…",
    declineConfirm: "Qinnuteqaat itigartinniarpiuk? Takoqqissinnaanngilat.",
    declineFailed: "Qinnuteqaat itigartinneqarsinnaanngilaq. Misileeqqigit.",
    report: "Nalunaarutigiuk",

    olderFailed: "Oqariartuutit pisoqaanerusut aaneqarsinnaanngillat. Misileeqqigit.",
    notFound: "Oqaloqatigiinneq pinngilaq",
    threadFailed: "Oqaloqatigiinneq aaneqarsinnaanngilaq. Misileeqqigit.",
    joinGroupChat: "Oqaloqatigiinnermut peqataagit",
    joinGroupChatIntro: "Atuarsinnaavutit. Allassaguit oqariartuutinillu nutaanik ilisimatinneqassaguit peqataagit.",
    previewEmpty: "Suli kianaluunniit allanngilaq. Peqataagit oqariartuullu siulleq allassallugu.",
    joinGroupChatFailed: "Oqaloqatigiinnermut peqataasinnaanngilatit. Misileeqqigit.",
    joinedGroupChat: "Oqaloqatigiinnermut peqataavutit",
    leftGroupChat: "Oqaloqatigiinneq qimavat",
    loadOlder: "Oqariartuutit pisoqaanerusut aakkit",
    loadNewer: "Oqariartuutit nutaanerusut aakkit",

    replyingTo: (name) => `Akineqartoq: ${name}`,
    // Unreviewed Greenlandic (OSO-1698).
    replyingToSelf: "Akineqartoq: illit nammineq",
    cancelReply: "Akissut unitsiguk",
    // Unreviewed Greenlandic (OSO-1698).
    quoteGone: "Oqariartuut peerneqarpoq",
    quoteNoWords: "Kakkiussaq",
    // Unreviewed Greenlandic (OSO-1698).
    repliedYouTo: (to) => `${to} akivat`,
    repliedToYou: (from) => `${klCase(from, "-p", "-ip")} akivaatit`,
    repliedTo: (from, to) => `${klCase(from, "-p", "-ip")} ${to} akivaa`,
    repliedYouSelf: "Imminut akivutit",
    repliedSelf: (from) => `${from} imminut akivoq`,
    repliedGoneYou: "Oqariartuut akivat",
    repliedGone: (from) => `${klCase(from, "-p", "-ip")} oqariartuut akivaa`,
    quoteLabel: (to, text) => `${klCase(to, "-mut", "-imut")} akissut: ${text}`,
    quoteLabelYou: (text) => `Ilinnut akissut: ${text}`,

    composerPlaceholder: "Oqariartuummik allagit",
    composerLabel: "Oqariartuummik allagit",
    sendFailed: "Oqariartuut nassiunneqarsinnaanngilaq. Misileeqqigit.",
    attachFile: "Fili ilanngukkiuk",
    sendMessage: "Oqariartuut nassiuguk",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "groupChatFor", "searchNamesLabel", "newGroupChat", "searchLabel", "messageGone", "messageHits", "loadNewer",
    "searchPeople", "searchFailed", "searchFurther", "searchingMessages", "searchMessages",
    "replyingTo", "replyingToSelf", "quoteGone", "quoteNoWords", "repliedYouTo", "repliedToYou",
    "repliedTo", "repliedYouSelf", "repliedSelf", "repliedGoneYou", "repliedGone", "quoteLabel",
    "quoteLabelYou",
    "joinGroupChat", "joinGroupChatFailed", "joinGroupChatIntro", "previewEmpty",
    "joinedGroupChat", "leftGroupChat",
  ],
});
