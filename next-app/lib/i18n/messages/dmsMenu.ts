import { defineMessages, klCase } from "../core";
import { joinList } from "../../joinList";

/** The ⋮ menu on a conversation (`app/beskeder/ConversationMenu.tsx`). */
export default defineMessages({
  da: {
    menuLabel: "Samtaleindstillinger",
    aboutConversation: "Om samtalen",
    muteFailed: "Indstillingen kunne ikke gemmes. Prøv igen.",
    unblockFailed: "Blokeringen kunne ikke fjernes. Prøv igen.",
    leaveFailed: "Samtalen kunne ikke forlades. Prøv igen.",
    blockFailed: "Personen kunne ikke blokeres. Prøv igen.",
    renameFailed: "Navnet kunne ikke gemmes. Prøv igen.",
    addFailed: "Deltagerne kunne ikke tilføjes. Prøv igen.",

    whomToReport: "Hvem vil du anmelde?",
    /** OSO-1640: "Slå lyd fra" leads to the four `MUTE_CHOICES`, in every menu that has it. */
    unmute: "Slå lyd til",
    mute: "Slå lyd fra",
    /** A timed mute: its end, with the weekday when it is not today. */
    unmuteUntil: (time: string, weekday: string | null) =>
      `Slå lyd til (slået fra til ${weekday ? `${weekday} ` : ""}${time})`,
    /** One of `MUTE_CHOICES`: hours, or `null` for until turned back on. */
    muteFor: (hours: number | null) =>
      hours === null ? "Indtil jeg slår den til" : hours === 1 ? "I 1 time" : `I ${hours} timer`,
    /** An inbox row's ⋯ (OSO-1640), named by the conversation. */
    rowActions: (title: string) => `Handlinger for samtalen: ${title}`,
    /**
     * A group's own chat: the mute as a switch, on = not muted. Off is "until
     * I turn it back on"; a timed mute shows off, with `chatMutedUntil` under it.
     */
    chatNotifications: "Notifikationer fra chatten",
    chatMutedUntil: (time: string, weekday: string | null) =>
      `Lyd slået fra til ${weekday ? `${weekday} ` : ""}${time}`,
    /** OSO-1612: only the push of a post's card; "Notifikationer fra chatten" is the chat's own. */
    postCardPush: "Notifikationer om opslag delt i chatten",
    /** Under the post-card switch while the chat is muted: a muted seat gets no card pushes, whatever the switch says. */
    postCardPushNotInEffect: "Gælder, når notifikationer fra chatten er slået til.",
    rename: "Ret samtalens navn",
    giveName: "Giv samtalen et navn",
    addParticipants: "Tilføj deltagere",
    /** A 1:1's "Tilføj deltagere": a 1:1 never grows, so it starts a new group conversation. */
    startGroup: "Start en gruppe",
    /** Under the title of a 1:1's "Start en gruppe": what the people picked are for. */
    startGroupIntro: (name: string) => `Vælg, hvem der skal med i en ny gruppesamtale med dig og ${name}.`,
    unblock: "Fjern blokering",
    blockUser: "Bloker bruger",
    reportParticipant: "Anmeld en deltager",
    reportSpam: "Anmeld for spam",
    leaveConversation: "Forlad samtalen",
    /** A group's own chat (group chat opt-in): left in one press, joined again from the group's Chat tab. */
    leaveGroupChat: "Forlad chatten",

    nameDialog: "Navngiv samtalen",
    nameIntro: "Alle i samtalen ser navnet. Lad feltet stå tomt for at bruge deltagernes navne igen.",
    nameField: "Samtalens navn",
    adding: "Tilføjer…",
    selectAllFrom: (group: string) => `Vælg alle fra ${group}`,
    nobodyNewIn: (group: string) => `Der er ingen nye at tilføje fra ${group}`,
    /** OSO-1563: asked after "Tilføj", naming who is about to be added. */
    addSeesHistory: (names: string[]) => `${joinList(names, "og")} kan se alle tidligere beskeder i samtalen.`,
    addAnyway: "Tilføj alligevel",
    newGroupChatInstead: "Opret ny gruppechat i stedet",
    /** OSO-1576: after the history sentence, naming the newcomers who get it as a request. */
    addAsRequest: (names: string[]) =>
      `${joinList(names, "og")} får samtalen som en anmodning, fordi I ikke har skrevet sammen før.`,

    /** `name` is null when there is nobody to name. */
    blockTitle: (name: string | null) => `Bloker ${name ?? "personen"}?`,
    blockBody: (name: string | null) =>
      `${name ?? "personen"} kan ikke længere sende dig beskeder, og samtalen forsvinder fra din indbakke. Er I kontakter, bliver I fjernet fra hinandens kontakter. Du kan fjerne blokeringen igen fra denne menu.`,
    leaveTitle: "Forlad samtalen?",
    leaveBody:
      "Samtalen forsvinder fra dine beskeder, og du får ingen notifikationer fra den. Vil du skrive til de samme personer på ny, vender du tilbage til samtalen.",
    /** A 1:1: "Ny besked" to the same person offers it back. */
    leaveBodyDirect:
      "Samtalen forsvinder fra dine beskeder, og du får ingen notifikationer fra den. Vil du skrive til personen på ny, vender du tilbage til samtalen.",
    block: "Bloker",
    leave: "Forlad",
    blocking: "Blokerer…",
    leaving: "Forlader…",
  },
  en: {
    menuLabel: "Conversation settings",
    aboutConversation: "About the conversation",
    muteFailed: "Couldn't save the setting. Please try again.",
    unblockFailed: "Couldn't unblock. Please try again.",
    leaveFailed: "Couldn't leave the conversation. Please try again.",
    blockFailed: "Couldn't block this person. Please try again.",
    renameFailed: "Couldn't save the name. Please try again.",
    addFailed: "Couldn't add the participants. Please try again.",

    whomToReport: "Who do you want to report?",
    unmute: "Unmute",
    mute: "Mute",
    unmuteUntil: (time, weekday) => `Unmute (muted until ${weekday ? `${weekday} ` : ""}${time})`,
    muteFor: (hours) =>
      hours === null ? "Until I turn it back on" : hours === 1 ? "For 1 hour" : `For ${hours} hours`,
    rowActions: (title) => `Actions for the conversation: ${title}`,
    chatNotifications: "Notifications from the chat",
    chatMutedUntil: (time, weekday) => `Muted until ${weekday ? `${weekday} ` : ""}${time}`,
    postCardPush: "Notifications about posts shared in the chat",
    postCardPushNotInEffect: "Applies when notifications from the chat are on.",
    rename: "Rename the conversation",
    giveName: "Name the conversation",
    addParticipants: "Add participants",
    startGroup: "Start a group",
    startGroupIntro: (name) => `Pick who joins you and ${name} in a new group conversation.`,
    unblock: "Unblock",
    blockUser: "Block user",
    reportParticipant: "Report a participant",
    reportSpam: "Report as spam",
    leaveConversation: "Leave the conversation",
    leaveGroupChat: "Leave the chat",

    nameDialog: "Name the conversation",
    nameIntro: "Everyone in the conversation sees the name. Leave it empty to use the participants' names again.",
    nameField: "Conversation name",
    adding: "Adding…",
    selectAllFrom: (group) => `Select everyone from ${group}`,
    nobodyNewIn: (group) => `There is nobody new to add from ${group}`,
    addSeesHistory: (names) => `${joinList(names, "and")} can see every earlier message in the conversation.`,
    addAnyway: "Add anyway",
    newGroupChatInstead: "Start a new group chat instead",
    addAsRequest: (names) =>
      `${joinList(names, "and")} ${names.length === 1 ? "gets" : "get"} the conversation as a request, because you haven't written together before.`,

    blockTitle: (name) => `Block ${name ?? "this person"}?`,
    blockBody: (name) =>
      `${name ?? "This person"} can no longer send you messages, and the conversation disappears from your inbox. If you are contacts, you are removed from each other's contacts. You can unblock them again from this menu.`,
    leaveTitle: "Leave the conversation?",
    leaveBody:
      "The conversation disappears from your messages, and you get no notifications from it. If you want to write to the same people again, you return to the conversation.",
    leaveBodyDirect:
      "The conversation disappears from your messages, and you get no notifications from it. If you want to write to this person again, you return to the conversation.",
    block: "Block",
    leave: "Leave",
    blocking: "Blocking…",
    leaving: "Leaving…",
  },
  kl: {
    menuLabel: "Oqaloqatigiinnernut inissiiffiit",
    aboutConversation: "Oqaloqatigiinneq pillugu",
    muteFailed: "Inissiiffik toqqorneqarsinnaanngilaq. Misileeqqigit.",
    unblockFailed: "Assersuineq peerneqarsinnaanngilaq. Misileeqqigit.",
    leaveFailed: "Oqaloqatigiinneq qimanneqarsinnaanngilaq. Misileeqqigit.",
    blockFailed: "Inuk mattusimaneqarsinnaanngilaq. Misileeqqigit.",
    renameFailed: "Ateq toqqorneqarsinnaanngilaq. Misileeqqigit.",
    addFailed: "Peqataasut ilanngunneqarsinnaanngillat. Misileeqqigit.",

    whomToReport: "Kina nalunaarutiginiarpiuk?",
    unmute: "Nipaa ikiguk",
    mute: "Nipaa qamiguk",
    unmuteUntil: (time, weekday) => `Nipaa ikiguk (${weekday ? `${weekday} ` : ""}${time} tikillugu qaminngavoq)`,
    muteFor: (hours) =>
      hours === null
        ? "Nammineq ikinnissaata tungaanut"
        : hours === 1
          ? "Nalunaaquttap akunnerani ataatsimi"
          : `Nalunaaquttap akunnerini ${hours}-ni`,
    rowActions: (title) => `Oqaloqatigiinnermut iliuutsit: ${title}`,
    // Unreviewed drafts (klPending).
    chatNotifications: "Oqaloqatigiinnermit nalunaarutit",
    chatMutedUntil: (time, weekday) => `Nipaa ${weekday ? `${weekday} ` : ""}${time} tikillugu qaminngavoq`,
    postCardPush: "Oqaloqatigiinnermi allagarsiussat siammarterneqartut pillugit nalunaarutit",
    postCardPushNotInEffect: "Oqaloqatigiinnermit nalunaarutit ikkunneqarsimappata atuuppoq.",
    rename: "Oqaloqatigiinnerup aqqa allanngortiguk",
    giveName: "Oqaloqatigiinneq atseruk",
    addParticipants: "Peqataasunik ilanngussigit",
    // Unreviewed drafts (Start en gruppe); klPending.
    startGroup: "Eqimattamik aallartitsigit",
    startGroupIntro: (name) => `Kikkut ${name} peqatigalugu eqimattami oqaloqatigiinnermi nutaami peqataassanersut toqqakkit.`,
    unblock: "Assersimajunnaarsiguk",
    blockUser: "Atuisoq assersoruk",
    reportParticipant: "Peqataasoq nalunaarutigiuk",
    reportSpam: "Spam pillugu nalunaarutigiuk",
    leaveConversation: "Oqaloqatigiinneq qimaguk",
    leaveGroupChat: "Oqaloqatigiinneq qimaguk",

    nameDialog: "Oqaloqatigiinneq atseruk",
    nameIntro: "Oqaloqatigiinnermi tamarmik ateq takusinnaavaat. Peqataasut atii atoqqinniarlugit immikkoortoq imaqartinnagu qimaguk.",
    nameField: "Oqaloqatigiinnerup aqqa",
    adding: "Ilanngunneqarpoq…",
    selectAllFrom: (group) => `${group}: ilaasortat tamaasa toqqakkit`,
    // Unreviewed draft (klPending).
    nobodyNewIn: (group) => `Der er ingen nye at tilføje fra ${group}`,
    addSeesHistory: (names) =>
      `${klCase(joinList(names, "aamma"), "-mi", "-imi")} siornatigut oqariartuutit oqaloqatigiinnermiittut tamarmik takuneqarsinnaapput.`,
    addAnyway: "Taamaattoq ilannguguk",
    newGroupChatInstead: "Taarsiullugu eqimattami oqaloqatigiinnermik nutaamik pilersitsigit",
    addAsRequest: (names) =>
      `${klCase(joinList(names, "aamma"), "-p", "-ip")} oqaloqatigiinnersi qinnuteqaatitut paasissavaa, siornatigut allaffigeqatigiissimannginnassi.`,

    blockTitle: (name) => `${name ?? "Inuk"} assersorniarpiuk?`,
    blockBody: (name) =>
      `${name ? klCase(name, "-p", "-ip") : "Inuup"} oqariartuutinik nassissinnaajunnaarpaatit oqaloqatigiinnerlu oqariartuutinit peerneqassaaq. Attavigisariissuuguussi, attavigisaminit peerneqassaasi. Mattusimaneqarneq ugguuna iluarsisinnaavat.`,
    leaveTitle: "Oqaloqatigiinneq qimanniarpiuk?",
    leaveBody:
      "Oqaloqatigiinneq oqariartuutinnit peerneqassaaq nalunaarutinillu tassanngaanit pissarsissanngilatit. Inuit taakku allaffigeqqikkukkit oqaloqatigiinneq uterfigeqqissavat.",
    leaveBodyDirect:
      "Oqaloqatigiinneq oqariartuutinnit peerneqassaaq nalunaarutinillu pissarsisarunnaassaatit. Inuk taanna allaffigeqqinniarukku oqaloqatigiinnermut uteqqissaatit.",
    block: "Assersoruk",
    leave: "Qimaguk",
    blocking: "Assersorneqarpoq…",
    leaving: "Qimanneqarpoq…",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: ["nobodyNewIn", "blockBody", "leaveGroupChat", "chatNotifications", "chatMutedUntil", "postCardPush", "postCardPushNotInEffect", "startGroup", "startGroupIntro"],
});
