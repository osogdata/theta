import type { ReactNode } from "react";
import { defineMessages, klCase } from "../core";

/**
 * `/invitationer/*`: a personal invitation and an open invitation link. The
 * signup words they share with `/login/opret-konto` are in `auth`.
 */
export default defineMessages({
  da: {
    // /invitationer/[token]
    title: "Invitation",
    inviteUsedHeading: "Invitationen er brugt",
    invalidInviteHeading: "Ugyldig invitation",
    inviteUsed: "Denne invitation er allerede brugt.",
    inviteInvalid: "Denne invitation er ugyldig.",
    welcome: "Velkommen!",
    nowMember: (group: ReactNode): ReactNode => <>Du er nu medlem af {group}.</>,
    declinedHeading: "Invitation afvist",
    declined: (group: string) => `Du har afvist invitationen til ${group}.`,
    invitedHeading: "Du er inviteret!",
    invitedToGroup: (group: ReactNode): ReactNode => (
      <>
        Du er blevet inviteret til gruppen {group}.
        Vil du acceptere invitationen?
      </>
    ),
    accept: "Accepter",
    decline: "Afvis",
    // The invitation pages with the site's top bar (2026-12-02): both kinds of group invitation.
    youAreInvitedTo: "Du er blevet inviteret til",
    invitedBy: "Inviteret af",
    signInToTheta: "Log ind på Theta",
    newToTheta: "Ny på Theta? Opret konto",
    acceptInvitation: "Accepter invitation",
    noThanks: "Nej tak",
    mitidRequiredTitle: "Gruppen kræver du er verificeret",
    mitidRequiredBody: "Bekræft, at du er dig, med MitID",

    // /invitationer/link/[token]
    invitedTo: (group: string) => `Du er inviteret til ${group}`,
    ogDescription: "Følg linket for at blive medlem.",
    // OSO-1556: the link preview's title, and the line beside the inviter's face.
    joinTitle: (group: string) => `Bliv en del af ${group}`,
    invitingYou: (name: string) => `${name} inviterer dig`,
    invalidLinkHeading: "Ugyldigt link",
    invalidLink: "Linket virker ikke længere. Spørg den, der sendte det til dig, om et nyt.",
    linkGone: "Linket virker ikke længere.",
    emailSent: (email: ReactNode, group: string): ReactNode => (
      <>
        Vi har sendt en e-mail til {email}.
        Følg linket i den for at vælge en adgangskode og komme ind i {group}.
      </>
    ),
    hadAccount: "Havde du allerede en konto, står der i stedet, hvordan du bliver medlem med den.",
    alreadyMember: (group: string) => `Du er allerede medlem af ${group}`,
    nothingMore: "Du behøver ikke gøre mere.",
    goToGroup: "Gå til gruppen",
    /** An open link to a public group (2026-12-12): look around before joining. */
    visitGroupFirst: "Besøg gruppen først",
    joinGroup: (group: string) => `Bliv medlem af ${group}`,
    signedInAs: (name: ReactNode): ReactNode => <>Du er logget ind som {name}.</>,
    noAccess: "Du har ikke adgang til denne gruppe.",
    createAccountToJoin: "Opret en konto for at blive medlem.",
    checkFields: "Tjek felterne og prøv igen.",
    passwordByEmail: "Vi sender dig en e-mail, hvor du vælger en adgangskode.",
    // /invitationer/personlig/[token] — a member's own link onto Theta (OSO-454)
    invitedToTheta: (name: string) => `${name} har inviteret dig til Theta`,
    personalOgDescription: "Følg linket for at komme med på Theta.",
    recommends: (name: string) => `${name} anbefaler disse grupper`,
    alreadyOnTheta: "Du er allerede med på Theta.",
    goToFeed: "Gå til forsiden",
    getTheApp: "Hent appen",
    getTheAppIntro: "Theta findes også som app til iPhone og Android.",
    appStore: "App Store",
    googlePlay: "Google Play",
    // One recommended group's button and state (RecommendedGroups)
    join: "Bliv medlem",
    apply: "Ansøg",
    applyTo: (group: string) => `Ansøg om at blive medlem af ${group}`,
    member: "Medlem",
    requestSent: "Anmodning sendt",
    joinedGroup: (group: string) => `Du er nu medlem af ${group}`,
    requestSentTo: (group: string) => `Din anmodning til ${group} er sendt`,
    actionFailed: "Det lykkedes ikke. Prøv igen.",
  },
  en: {
    title: "Invitation",
    inviteUsedHeading: "Invitation already used",
    invalidInviteHeading: "Invalid invitation",
    inviteUsed: "This invitation has already been used.",
    inviteInvalid: "This invitation is invalid.",
    welcome: "Welcome!",
    nowMember: (group) => <>You&apos;re now a member of {group}.</>,
    declinedHeading: "Invitation declined",
    declined: (group) => `You've declined the invitation to ${group}.`,
    invitedHeading: "You're invited!",
    invitedToGroup: (group) => (
      <>
        You&apos;ve been invited to the group {group}.
        Would you like to accept the invitation?
      </>
    ),
    accept: "Accept",
    decline: "Decline",
    youAreInvitedTo: "You've been invited to",
    invitedBy: "Invited by",
    signInToTheta: "Sign in to Theta",
    newToTheta: "New to Theta? Create an account",
    acceptInvitation: "Accept invitation",
    noThanks: "No thanks",
    mitidRequiredTitle: "The group requires you to be verified",
    mitidRequiredBody: "Confirm it's really you with MitID",

    invitedTo: (group) => `You're invited to ${group}`,
    ogDescription: "Follow the link to join.",
    joinTitle: (group) => `Join ${group}`,
    invitingYou: (name) => `${name} is inviting you`,
    invalidLinkHeading: "Invalid link",
    invalidLink: "This link no longer works. Ask the person who sent it to you for a new one.",
    linkGone: "This link no longer works.",
    emailSent: (email, group) => (
      <>
        We&apos;ve sent an email to {email}.
        Follow the link in it to choose a password and get into {group}.
      </>
    ),
    hadAccount: "If you already had an account, it tells you how to join with that instead.",
    alreadyMember: (group) => `You're already a member of ${group}`,
    nothingMore: "There's nothing more you need to do.",
    goToGroup: "Go to the group",
    visitGroupFirst: "Visit the group first",
    joinGroup: (group) => `Join ${group}`,
    signedInAs: (name) => <>You&apos;re signed in as {name}.</>,
    noAccess: "You don't have access to this group.",
    createAccountToJoin: "Create an account to join.",
    checkFields: "Check the fields and try again.",
    passwordByEmail: "We'll send you an email where you choose a password.",
    invitedToTheta: (name) => `${name} has invited you to Theta`,
    personalOgDescription: "Follow the link to join Theta.",
    recommends: (name) => `${name} recommends these groups`,
    alreadyOnTheta: "You're already on Theta.",
    goToFeed: "Go to the front page",
    getTheApp: "Get the app",
    getTheAppIntro: "Theta is also an app for iPhone and Android.",
    appStore: "App Store",
    googlePlay: "Google Play",
    join: "Join",
    apply: "Apply",
    applyTo: (group) => `Apply to join ${group}`,
    member: "Member",
    requestSent: "Request sent",
    joinedGroup: (group) => `You're now a member of ${group}`,
    requestSentTo: (group) => `Your request to ${group} has been sent`,
    actionFailed: "That didn't work. Try again.",
  },
  kl: {
    title: "Qaaqqusissut",
    inviteUsedHeading: "Qaaqqusissut atorneqareerpoq",
    invalidInviteHeading: "Qaaqqusissut atorsinnaanngitsoq",
    inviteUsed: "Qaaqqusissut una atorneqareerpoq.",
    inviteInvalid: "Qaaqqusissut una atorsinnaanngilaq.",
    welcome: "Tikilluarit!",
    nowMember: (group) => <>Maanna ilaasortaavutit: {group}.</>,
    declinedHeading: "Qaaqqusissut itigartinneqarpoq",
    declined: (group) => `Uunga qaaqqusissut itigartippat: ${group}.`,
    invitedHeading: "Qaaqqusaavutit!",
    invitedToGroup: (group) => (
      <>
        Eqimattanut ukununnga qaaqqusaavutit: {group}.
        Qaaqqusissut akuerissaviuk?
      </>
    ),
    accept: "Akueriuk",
    decline: "Itigartiguk",
    // Unreviewed Greenlandic: built from this file's invitedTo, accept and auth's signIn/createAccount.
    youAreInvitedTo: "Uunga qaaqqusaavutit:",
    invitedBy: "Qaaqqusisoq:",
    signInToTheta: "Theta-mut iserit",
    newToTheta: "Theta-mi nutaajuvit? Kontomik pilersitsigit",
    acceptInvitation: "Qaaqqusissut akueriuk",
    noThanks: "Naamik, qujanaq",
    // Unreviewed Greenlandic: *uppernarsaruk* as in the MitID texts.
    mitidRequiredTitle: "Eqimattap uppernarsarneqarsimanissat piumasaraa",
    mitidRequiredBody: "Illiunerit MitID atorlugu uppernarsaruk",

    invitedTo: (group) => `Uunga qaaqqusaavutit: ${group}`,
    ogDescription: "Ilaasortanngorniarlutit linki tooruk.",
    joinTitle: (group) => `${klCase(group, "-mut", "-imut")} ilanngugit`,
    invitingYou: (name) => `${klCase(name, "-p", "-ip")} qaaqquvaatit`,
    invalidLinkHeading: "Linki atorsinnaanngitsoq",
    invalidLink: "Linki atorsinnaajunnaarpoq. Nassiussisoq nutaamik aperiuk.",
    linkGone: "Linki atorsinnaajunnaarpoq.",
    emailSent: (email, group) => (
      <>
        Uunga e-mail nassiupparput: {email}.
        Linkia toorlugu isissutissamik toqqaagit, taava eqimattanut isissaatit: {group}.
      </>
    ),
    hadAccount: "Kontoqareersimaguit, taakkunani allassimavoq taanna atorlugu qanoq ilaasortanngussanersutit.",
    alreadyMember: (group) => `Uani ilaasortaareerputit: ${group}`,
    nothingMore: "Allatut iliortariaqanngilatit.",
    goToGroup: "Eqimattamukarit",
    visitGroupFirst: "Siullermik eqimattamut takunniaagit",
    joinGroup: (group) => `${klCase(group, "-mut", "-imut")} ilaasortanngorit`,
    signedInAs: (name) => <>Isersimavutit: {name}.</>,
    noAccess: "Eqimattamut uunga isersinnaatitaanngilatit.",
    createAccountToJoin: "Ilaasortanngorniarlutit kontomik pilersitsigit.",
    checkFields: "Immersugassat misissorlugit misileeqqigit.",
    passwordByEmail: "E-mailikkut nassiussissaagut, tassani isissutissamik toqqaassaatit.",
    invitedToTheta: (name) => `${klCase(name, "-p", "-ip")} Theta-mut qaaqquvaatit`,
    personalOgDescription: "Theta-mut ilanngunniarlutit linki tooruk.",
    recommends: (name) => `${klCase(name, "-p", "-ip")} eqimattat makku inassutigai`,
    alreadyOnTheta: "Theta-mut ilaareerputit.",
    goToFeed: "Saqqaanukarit",
    getTheApp: "App aajuk",
    getTheAppIntro: "Theta iPhonemi Android-imilu app-itut aamma pissarsiassaavoq.",
    appStore: "App Store",
    googlePlay: "Google Play",
    join: "Ilaasortanngorit",
    apply: "Qinnuteqarit",
    applyTo: (group) => `${klCase(group, "-mut", "-imut")} ilaasortanngornissamut qinnuteqarit`,
    member: "Ilaasortaq",
    requestSent: "Qinnuteqaat nassiunneqarpoq",
    joinedGroup: (group) => `Maanna ${klCase(group, "-mut", "-imut")} ilaasortanngorputit`,
    requestSentTo: (group) => `Qinnuteqaatit ${klCase(group, "-mut", "-imut")} nassiunneqarpoq`,
    actionFailed: "Iluatsinngilaq. Misileeqqigit.",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "invitingYou", "youAreInvitedTo", "invitedBy", "signInToTheta", "newToTheta",
    "acceptInvitation", "noThanks", "mitidRequiredTitle", "mitidRequiredBody",
    "visitGroupFirst",
  ],
});
