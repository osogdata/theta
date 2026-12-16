import { defineMessages, klCase } from "../core";

/** `/grupper`, `/grupper/mine` and the member-facing screens of one group. */
export default defineMessages({
  da: {
    loading: "Indlæser...",
    loadingMore: "Indlæser…",
    showMore: "Vis flere",
    tryAgain: "Prøv igen",
    checkConnection: "Tjek din internetforbindelse og prøv igen.",
    backToGroup: "Tilbage til gruppen",
    showWhichEvents: "Vis begivenheder",
    backToNamed: (name: string) => name,
    anonymous: "Anonym",
    findYourCommunity: "Find dit fællesskab",

    // /grupper
    groupsTitle: "Grupper",
    toTop: "Til toppen",
    exploreGroups: "Udforsk grupper",
    exploreIntro: "Find et fællesskab der passer til dig",
    map: "Kort",
    grid: "Gitter",
    view: "Visning",
    clearSearch: "Ryd søgning",
    createGroup: "Opret gruppe",
    create: "Opret",

    // /grupper/mine
    myGroups: "Mine grupper",
    searchMyGroupsPlaceholder: "Søg i dine grupper…",
    searchMyGroups: "Søg i dine grupper",
    noGroupNamed: (query: string) => `Ingen af dine grupper hedder “${query}”.`,
    noGroupsYet: "Du er ikke medlem af nogen grupper endnu.",

    // the group gate
    groupNotFound: "Gruppen findes ikke",
    linkOutdated: "Linket er måske forældet.",
    groupLoadFailed: "Gruppen kunne ikke indlæses",
    loadingGroup: "Indlæser gruppe...",
    loadingPost: "Indlæser opslag...",

    // the feed
    privateGroup: "Privat gruppe",
    requestPending: "Din anmodning er modtaget og afventer godkendelse fra en administrator.",
    requestToSee: "Anmod om adgang for at se opslag og deltage i diskussioner.",
    sortPostsBy: (order: string) => `Sortér opslag: ${order}`,
    sortNewest: "Seneste opslag",
    sortRecentComments: "Seneste kommentarer",
    sortPopular: "Populært",
    loadingMorePosts: "Indlæser flere opslag...",

    // og image
    privacyPublic: "Offentlig",
    privacyPrivate: "Privat",
    privacySecret: "Skjult",

    // tabs
    membersTitle: (group: string) => `Medlemmer — ${group}`,
    /** The group's Chat tab (group chat opt-in). */
    groupChatTitle: (group: string) => `Chat — ${group}`,
    groupChatNone: "Gruppen har ingen chat.",
    groupChatTurnOn: "Slå gruppechatten til",
    groupChatMembersOnly: "Gruppens chat er kun for medlemmer.",
    groupChatFailed: "Chatten kunne ikke hentes.",
    eventsTitle: (group: string) => `Begivenheder — ${group}`,
    galleryTitle: (group: string) => `Galleri — ${group}`,
    aboutTitle: (group: string) => `Om — ${group}`,
    subGroupsTitle: (group: string) => `Undergrupper — ${group}`,

    // events
    upcoming: "Kommende",
    past: "Tidligere",
    showMoreEvents: "Vis flere begivenheder",
    noPastEvents: "Ingen tidligere begivenheder",
    noUpcomingEvents: "Ingen kommende begivenheder",
    noPastEventsBody: "Der er ingen tidligere begivenheder i denne gruppe.",
    firstEventBody: "Opret den første begivenhed i denne gruppe!",

    // gallery
    goToPost: "Gå til opslag",
    playVideo: (filename: string) => `Afspil video: ${filename}`,
    galleryIntro: "Her finder du billeder og videoer, der er delt i diskussionerne.",
    noMediaYet: "Ingen billeder eller videoer delt endnu",

    // about
    listLoadFailed: "Listen kunne ikke indlæses.",
    restOfListFailed: "Resten af listen kunne ikke indlæses.",
    admins: "Administratorer",
    moderators: "Moderatorer",

    // subgroups
    noSubGroupsYet: "Ingen undergrupper endnu",
    searchSubGroups: "Søg efter undergruppe…",
    matchCount: (n: number, more: boolean) => `${n}${more ? "+" : ""} match`,
    subGroupCount: (n: number) => (n === 1 ? "1 undergruppe" : `${n} undergrupper`),
    noSubGroupsMatch: (query: string) => `Ingen undergrupper matcher “${query}”.`,

    // write / edit / one post
    writePostTitle: "Opret opslag",
    onlyMembersCanPost: "Kun medlemmer af gruppen kan skrive opslag her.",
    editPostTitle: "Redigér opslag",
    signedOut: "Du er ikke logget ind længere.",
    signInAgain: "Log ind igen",
    signIn: "Log ind",
    postNotFound: "Opslaget findes ikke — eller du har ikke adgang til det.",
    postLoadFailed: "Opslaget kunne ikke indlæses.",
    postLoadFailedHeading: "Opslaget kunne ikke indlæses",
    cannotEditPost: "Du kan ikke redigere dette opslag.",
    backToDiscussion: "Diskussionen",
  },
  en: {
    loading: "Loading...",
    loadingMore: "Loading…",
    showMore: "Show more",
    tryAgain: "Try again",
    checkConnection: "Check your internet connection and try again.",
    backToGroup: "Back to the group",
    showWhichEvents: "Show events",
    backToNamed: (name) => name,
    anonymous: "Anonymous",
    findYourCommunity: "Find your community",

    groupsTitle: "Groups",
    toTop: "Back to top",
    exploreGroups: "Explore groups",
    exploreIntro: "Find a community that suits you",
    map: "Map",
    grid: "Grid",
    view: "View",
    clearSearch: "Clear search",
    createGroup: "Create group",
    create: "Create",

    myGroups: "My groups",
    searchMyGroupsPlaceholder: "Search your groups…",
    searchMyGroups: "Search your groups",
    noGroupNamed: (query) => `None of your groups is called “${query}”.`,
    noGroupsYet: "You're not a member of any groups yet.",

    groupNotFound: "This group doesn't exist",
    linkOutdated: "The link may be out of date.",
    groupLoadFailed: "Couldn't load the group",
    loadingGroup: "Loading group...",
    loadingPost: "Loading post...",

    privateGroup: "Private group",
    requestPending: "Your request has been received and is waiting for an admin to approve it.",
    requestToSee: "Request to join to see posts and take part in discussions.",
    sortPostsBy: (order: string) => `Sort posts: ${order}`,
    sortNewest: "Latest posts",
    sortRecentComments: "Latest comments",
    sortPopular: "Popular",
    loadingMorePosts: "Loading more posts...",

    privacyPublic: "Public",
    privacyPrivate: "Private",
    privacySecret: "Hidden",

    membersTitle: (group) => `Members — ${group}`,
    groupChatTitle: (group) => `Chat — ${group}`,
    groupChatNone: "The group has no chat.",
    groupChatTurnOn: "Turn on the group chat",
    groupChatMembersOnly: "The group's chat is for members only.",
    groupChatFailed: "Couldn't load the chat.",
    eventsTitle: (group) => `Events — ${group}`,
    galleryTitle: (group) => `Gallery — ${group}`,
    aboutTitle: (group) => `About — ${group}`,
    subGroupsTitle: (group) => `Subgroups — ${group}`,

    upcoming: "Upcoming",
    past: "Past",
    showMoreEvents: "Show more events",
    noPastEvents: "No past events",
    noUpcomingEvents: "No upcoming events",
    noPastEventsBody: "This group has no past events.",
    firstEventBody: "Create the first event in this group!",

    goToPost: "Go to post",
    playVideo: (filename) => `Play video: ${filename}`,
    galleryIntro: "Here you'll find the photos and videos shared in the discussions.",
    noMediaYet: "No photos or videos shared yet",

    listLoadFailed: "Couldn't load the list.",
    restOfListFailed: "Couldn't load the rest of the list.",
    admins: "Admins",
    moderators: "Moderators",

    noSubGroupsYet: "No subgroups yet",
    searchSubGroups: "Search subgroups…",
    matchCount: (n, more) => `${n}${more ? "+" : ""} ${n === 1 && !more ? "match" : "matches"}`,
    subGroupCount: (n) => (n === 1 ? "1 subgroup" : `${n} subgroups`),
    noSubGroupsMatch: (query) => `No subgroups match “${query}”.`,

    writePostTitle: "Create post",
    onlyMembersCanPost: "Only members of the group can post here.",
    editPostTitle: "Edit post",
    signedOut: "You're no longer signed in.",
    signInAgain: "Sign in again",
    signIn: "Sign in",
    postNotFound: "This post doesn't exist, or you don't have access to it.",
    postLoadFailed: "Couldn't load the post.",
    postLoadFailedHeading: "Couldn't load the post",
    cannotEditPost: "You can't edit this post.",
    backToDiscussion: "The discussion",
  },
  kl: {
    loadingPost: "Allagarsiussaq aaneqarpoq...",
    loading: "Utaqqilaarit...",
    loadingMore: "Utaqqilaarit…",
    showMore: "Arlaqarnerusut takukkit",
    tryAgain: "Misileeqqigit",
    checkConnection: "Internettimut attavitit misissukkit misileeqqillutillu",
    backToGroup: "Eqimattanut uterit",
    showWhichEvents: "Pisussat takutikkit",
    backToNamed: (name) => name,
    anonymous: "Ateqanngitsoq",
    findYourCommunity: "Peqatigerusutatit nassaarikkit",

    // /grupper
    groupsTitle: "Eqimattat",
    toTop: "Qummut",
    exploreGroups: "Eqimattat misissukkit",
    exploreIntro: "Peqatigiinneq ilinnut naleqquttoq nassaariuk",
    map: "Nunap assinga",
    // Unreviewed Greenlandic (2026-10-23): "grid" as a layout of cards, "view" as a way of showing.
    grid: "Allattorsimaffik",
    view: "Takutitsineq",
    clearSearch: "Ujaasineq peeruk",
    createGroup: "Eqimattamik pilersitsigit",
    create: "Pilersiguk",

    // /grupper/mine
    myGroups: "Eqimattat peqataaffigisakka",
    searchMyGroupsPlaceholder: "Eqimattat peqataaffigisatit ujaasiffigikkit",
    searchMyGroups: "Eqimattatinni ujaasigit",
    noGroupNamed: (query) => `Eqimattatit “${query}”-mik ateqanngillat.`,
    noGroupsYet: "Suli eqimattani ilaasortaanngilatit.",

    // the group gate
    groupNotFound: "Eqimattaqanngilaq",
    linkOutdated: "Linki pisoqalisimavoq",
    groupLoadFailed: "Eqimattat aaneqarsinnaanngillat",
    loadingGroup: "Eqimattat aaneqarput...",

    // the feed
    privateGroup: "Eqimattat matoqqasut",
    requestPending: "Qinnuteqaatit tiguneqarpoq, aqutsisumit akuerineqarnissaa utaqqineqarpoq.",
    requestToSee: "Allagarsiussat takuniarlugit oqallinnernilu peqataaniarlutit ilanngunnissamut qinnuteqarit.",
    sortPostsBy: (order: string) => `Allagarsiussat tulleriiaakkit: ${order}`,
    sortNewest: "Allagarsiussat kingulliit",
    sortRecentComments: "Oqaaseqaatit kingulliit",
    sortPopular: "Nuannarineqarnerpaat",
    loadingMorePosts: "Allagarsiussat allat aaneqarput...",

    // og image
    privacyPublic: "Tamanut ammasoq",
    privacyPrivate: "Matoqqasoq",
    privacySecret: "Toqqortaq",

    // tabs
    membersTitle: (group) => `Ilaasortat — ${group}`,
    groupChatTitle: (group) => `Oqaloqatigiinneq — ${group}`,
    groupChatNone: "Eqimattami oqaloqatigiinneqanngilaq.",
    groupChatTurnOn: "Eqimattami oqaloqatigiinneq ikiguk",
    groupChatMembersOnly: "Eqimattami oqaloqatigiinneq ilaasortanut kisimi.",
    groupChatFailed: "Oqaloqatigiinneq aaneqarsinnaanngilaq.",
    eventsTitle: (group) => `Pisussat — ${group}`,
    galleryTitle: (group) => `Assit — ${group}`,
    aboutTitle: (group) => `Pillugu — ${group}`,
    subGroupsTitle: (group) => `Eqimattat ataaniittut — ${group}`,

    // events
    upcoming: "Pisussat",
    past: "Siusinnerusut",
    showMoreEvents: "Pisussat allat takukkit",
    noPastEvents: "Pisunik qaangiuttunik soqanngilaq",
    noUpcomingEvents: "Pisussaqanngilaq",
    noPastEventsBody: "Eqimattami pereersunik peqanngilaq.",
    firstEventBody: "Eqimattami uani pisussaq siulleq pilersiguk!",

    // gallery
    goToPost: "Allagarsiussamukarit",
    playVideo: (filename) => `Video isiginnaaruk: ${filename}`,
    galleryIntro: "Maani assit videollu oqallinnerni siammarneqarsimasut nassaassaapput.",
    noMediaYet: "Assit videolluunniit suli siammarneqanngillat",

    // about
    listLoadFailed: "Allattorsimaffik aaneqarsinnaanngilaq.",
    restOfListFailed: "Allattorsimaffiup sinnera aaneqarsinnaanngilaq.",
    admins: "Aqutsisut",
    moderators: "Nakkutilliisut",

    // subgroups
    noSubGroupsYet: "Suli eqimattat ataaniittunik pilersitsisoqanngilaq",
    searchSubGroups: "Eqimattanik ataaniittunik ujaasigit…",
    matchCount: (n, more) => `Naapertuuttut ${n}${more ? "+" : ""}`,
    subGroupCount: (n) => (n === 1 ? "eqimattat ataaniittut 1" : `eqimattat ataaniittut ${n}`),
    noSubGroupsMatch: (query) => `“${klCase(query, "-mi", "-imi")}” eqimattat ataaniittunik tulluartoqanngilaq.`,

    // write / edit / one post
    writePostTitle: "Nalunaarummik pilersitsigit",
    onlyMembersCanPost: "Eqimattat ilaasortat kisimik uani allagarsiussisinnaapput.",
    editPostTitle: "Allagarsiussaq aaqqissoruk",
    signedOut: "Isersimajunnaarputit.",
    signInAgain: "Iseqqigit",
    signIn: "Iserit",
    postNotFound: "Allagarsiussaq nassaassaanngilaq - imaluunniit isersinnaatitaanngilat.",
    postLoadFailed: "Allagarsiussaq aaneqarsinnaanngilaq.",
    postLoadFailedHeading: "Allagarsiussaq aaneqarsinnaanngilaq",
    cannotEditPost: "Allagarsiussaq una aaqqissorsinnaanngilat.",
    backToDiscussion: "Oqallinneq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "groupChatFailed", "groupChatMembersOnly", "groupChatNone", "groupChatTitle", "groupChatTurnOn", "grid",
  ],
});
