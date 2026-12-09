import { defineMessages } from "../core";

/**
 * The two welcome posts at a new member's sign-up in the feed (`WelcomePosts`):
 * "Kom godt i gang" from Theta Teamet, and "Anbefalede grupper". Danish from
 * the Figma frames "Post card" and "Recommended groups" (2026-11-30).
 */
export default defineMessages({
  da: {
    team: "Theta Teamet",
    welcomeTitle: "Kom godt i gang",
    welcomeHello: (firstName: string | null) =>
      firstName
        ? `Hej ${firstName} - velkommen til Theta. Vi anbefaler at du udfylder din profil, så andre medlemmer nemmere kan genkende dig.`
        : "Hej og velkommen til Theta. Vi anbefaler at du udfylder din profil, så andre medlemmer nemmere kan genkende dig.",
    welcomeMitid:
      "For at deltage i grupperne, skal du bekræftes med MitID. Det giver færre falske profiler, én konto per person og tryghed uden at vi får at vide, hvem du er.",
    /** The profile card's ask, for what is still missing: both, the picture, or the bio. */
    profileAddBoth: "Tilføj et billede og fortæl lidt om dig selv",
    profileAddPhoto: "Tilføj et billede",
    profileAddBio: "Fortæl lidt om dig selv",
    editProfile: "Rediger profil",
    mitidTitle: "Bekræft, at du er dig, med MitID",
    mitidBody: "Det tager under et minut.",
    recommendedGroups: "Anbefalede grupper",
    /** The header's link, read out: where it goes. */
    allRecommended: "Se alle anbefalede grupper",
    /** Before a list's last name (`joinList`): the app has no `Intl.ListFormat`. */
    and: "og",
  },
  en: {
    team: "The Theta Team",
    welcomeTitle: "Get started",
    welcomeHello: (firstName) =>
      firstName
        ? `Hi ${firstName} - welcome to Theta. We recommend filling in your profile, so other members can recognise you more easily.`
        : "Hi and welcome to Theta. We recommend filling in your profile, so other members can recognise you more easily.",
    welcomeMitid:
      "To take part in the groups, you need to confirm who you are with MitID. It means fewer fake profiles, one account per person, and peace of mind, without us learning who you are.",
    profileAddBoth: "Add a photo and tell people a little about yourself",
    profileAddPhoto: "Add a photo",
    profileAddBio: "Tell people a little about yourself",
    editProfile: "Edit profile",
    mitidTitle: "Confirm it's really you with MitID",
    mitidBody: "It takes less than a minute.",
    recommendedGroups: "Recommended groups",
    allRecommended: "See all recommended groups",
    and: "and",
  },
  kl: {
    // Unreviewed Greenlandic: *Theta-mi sulisut* (Theta's staff).
    team: "Theta-p sulisui",
    // Unreviewed Greenlandic: *aallartigit* as in feed's noGroupsIntro.
    welcomeTitle: "Ajunngitsumik aallartigit",
    // Unreviewed Greenlandic: *tikilluarit* (welcome); the profile line is feed's editProfileHint's words.
    welcomeHello: (firstName) =>
      firstName
        ? `Aluu ${firstName} - Theta-mut tikilluarit. Profilit immersussagit kaammattorpatsigit, ilaasortanit allanit ajornannginnerusumik ilisarineqarsinnaaqqullutit.`
        : "Aluu, Theta-mut tikilluarit. Profilit immersussagit kaammattorpatsigit, ilaasortanit allanit ajornannginnerusumik ilisarineqarsinnaaqqullutit.",
    // Unreviewed Greenlandic: *uppernarsaruk* as in the old MitID banner's title.
    welcomeMitid:
      "Eqimattani peqataaniaruit MitID atorlugu uppernarsarneqartariaqarputit. Taamaaliornikkut profilit salloqittaatit ikinnerulissapput, konto ataaseq inummut ataatsimut, toqqissisimasinnaalissaatillu kinaanerit paasinngikkaluaripput.",
    // feed's editProfileHint, already in use, and its two halves (unreviewed as halves).
    profileAddBoth: "Asseq ilannguguk ilinnullu oqaluttuarilaarlutit",
    profileAddPhoto: "Asseq ilannguguk",
    profileAddBio: "Ilinnut oqaluttuarilaarit",
    // feed's editProfile, without "your".
    editProfile: "Profili aaqqissoruk",
    // the old MitID banner's title and body, as they were in use.
    mitidTitle: "Illiunerit MitID atorlugu uppernarsaruk",
    mitidBody: "Minutsi ataaseq inorlugu sivisussuseqarpoq.",
    // Unreviewed Greenlandic: *innersuussutigineqartut* (recommended).
    recommendedGroups: "Eqimattat inassutigisat",
    allRecommended: "Eqimattat inassutigisat tamaasa takukkit",
    and: "aamma",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "team", "welcomeTitle", "welcomeHello", "welcomeMitid", "profileAddBoth", "profileAddPhoto", "profileAddBio", "editProfile", "mitidTitle", "mitidBody", "recommendedGroups", "allRecommended", "and",
  ],
});
