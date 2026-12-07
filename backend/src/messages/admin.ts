import { defineMessages } from "../lib/i18n.ts";

/** Feedback and the platform admin's tools. */
export default defineMessages({
  da: {
    siteAdminsOnly: "Kun platformadministratorer har adgang til dette.",
    linearNotConfigured: "Linear er ikke sat op i dette miljø.",
    transcriptionNotConfigured: "Transskribering er ikke sat op i dette miljø.",
    voiceMemoUnreadable: "Stemmebeskeden kunne ikke hentes fra fillageret.",
    voiceMemoTooLong: "Stemmebeskeden er for lang til at blive skrevet ud automatisk.",
    unknownExperiment: (known: string) => `Ukendt eksperiment. Kendte: ${known}.`,
    reviewAccountCannotInvite: "App-review-kontoen kan ikke invitere. Slå App-review-konto fra først.",
    /**
     * The "it's fixed" reply an admin starts from in "Fikset – mangler svar".
     * Only the BODY of the mail: the template already greets the person,
     * names the admin and quotes what they wrote.
     */
    fixReplySubject: "Vi har rettet det, du skrev om",
    fixReplyBody:
      "Tak fordi du sagde til. Det, du skrev om, er nu rettet i Theta.\n\n" +
      "Skriv endelig igen, hvis du støder på noget andet.",
    linearIssueNotFound: "Linear har ingen sag med det nummer.",
    linearIssueAlreadyLinked: "Feedbacken er allerede knyttet til en anden Linear-sag.",
    verificationCprNotConfigured:
      "CPR-verificering er ikke sat op i dette miljø. Giv verificeringen med en note i stedet.",
    verificationCprInvalid: "Det ligner ikke et CPR-nummer. Skriv de ti cifre, med eller uden bindestreg.",
    verificationNoteRequired: "Skriv en note, når der ikke er et CPR-nummer.",
    verificationNoteHasCpr: "Noten må ikke indeholde et CPR-nummer. Skriv nummeret i CPR-feltet, hvor det ikke bliver gemt.",
    verificationAlreadyGranted: "Brugeren er allerede verificeret af Theta.",
    verificationCprTaken: (who: string) => `CPR-nummeret er allerede brugt til at verificere ${who}.`,
    verificationNoDate: "Der er ikke sat en dato for obligatorisk verificering.",
    verificationAlreadyAnnounced: "Varslingsmailen er allerede sendt for denne dato.",
    verificationBanned: "Personen er udelukket fra Theta, så CPR-nummeret kan ikke verificere en konto.",
    suspendSelf: "Du kan ikke suspendere dig selv.",
    suspendAdmin: "En administrator kan ikke suspenderes. Fjern administratorrettighederne først.",
    suspendNothing: "Kontoen er ikke suspenderet.",
  },
  en: {
    siteAdminsOnly: "Only platform admins have access to this.",
    linearNotConfigured: "Linear isn't set up in this environment.",
    transcriptionNotConfigured: "Transcription isn't set up in this environment.",
    voiceMemoUnreadable: "The voice message couldn't be fetched from file storage.",
    voiceMemoTooLong: "The voice message is too long to be transcribed automatically.",
    unknownExperiment: (known) => `Unknown experiment. Known: ${known}.`,
    reviewAccountCannotInvite: "The app review account cannot invite. Turn App review account off first.",
    fixReplySubject: "We've fixed what you wrote to us about",
    fixReplyBody:
      "Thanks for letting us know. What you wrote about is now fixed in Theta.\n\n" +
      "Do write again if you run into anything else.",
    linearIssueNotFound: "Linear has no issue with that number.",
    linearIssueAlreadyLinked: "This feedback is already linked to another Linear issue.",
    verificationCprNotConfigured:
      "CPR verification isn't set up in this environment. Grant the verification with a note instead.",
    verificationCprInvalid: "That doesn't look like a CPR number. Enter the ten digits, with or without the dash.",
    verificationNoteRequired: "Write a note when there is no CPR number.",
    verificationNoteHasCpr: "The note must not contain a CPR number. Enter the number in the CPR field, where it is not stored.",
    verificationAlreadyGranted: "The user is already verified by Theta.",
    verificationCprTaken: (who) => `The CPR number has already been used to verify ${who}.`,
    verificationNoDate: "No date has been set for mandatory verification.",
    verificationAlreadyAnnounced: "The announcement email has already been sent for this date.",
    verificationBanned: "This person is banned from Theta, so the CPR number can't verify an account.",
    suspendSelf: "You can't suspend yourself.",
    suspendAdmin: "An administrator can't be suspended. Remove their administrator rights first.",
    suspendNothing: "The account isn't suspended.",
  },
  kl: {
    siteAdminsOnly: "Theta-p aqutsisui kisimik uunga isersinnaatitaapput.",
    linearNotConfigured: "Linear uani aaqqissuunneqarsimanngilaq.",
    transcriptionNotConfigured: "Allagaanngortitsineq uani aaqqissuunneqarsimanngilaq.",
    voiceMemoUnreadable: "Nipikkut oqariartuut toqqorsivimmit aaneqarsinnaanngilaq.",
    voiceMemoTooLong: "Nipikkut oqariartuut nammineerluni allagaanngortinneqarnissaminut sivisuallaarpoq.",
    unknownExperiment: (known) => `Misiliut ilisimaneqanngitsoq. Ilisimaneqartut: ${known}.`,
    reviewAccountCannotInvite: "App-review-kontoq qaaqqusisinnaanngilaq. App-review-kontoq siullermik qamikkiuk.",
    // Danish ON PURPOSE: a draft the admin edits before sending, and a
    // guessed Greenlandic sentence would be worse than a Danish one.
    fixReplySubject: "Vi har rettet det, du skrev om",
    fixReplyBody:
      "Tak fordi du sagde til. Det, du skrev om, er nu rettet i Theta.\n\n" +
      "Skriv endelig igen, hvis du støder på noget andet.",
    // English until translated: no guessed Greenlandic.
    linearIssueNotFound: "Linear has no issue with that number.",
    linearIssueAlreadyLinked: "This feedback is already linked to another Linear issue.",
    // English until translated: no guessed Greenlandic.
    verificationCprNotConfigured:
      "CPR verification isn't set up in this environment. Grant the verification with a note instead.",
    verificationCprInvalid: "That doesn't look like a CPR number. Enter the ten digits, with or without the dash.",
    verificationNoteRequired: "Write a note when there is no CPR number.",
    verificationNoteHasCpr: "The note must not contain a CPR number. Enter the number in the CPR field, where it is not stored.",
    verificationAlreadyGranted: "The user is already verified by Theta.",
    verificationCprTaken: (who) => `The CPR number has already been used to verify ${who}.`,
    verificationNoDate: "No date has been set for mandatory verification.",
    verificationAlreadyAnnounced: "The announcement email has already been sent for this date.",
    verificationBanned: "This person is banned from Theta, so the CPR number can't verify an account.",
    suspendSelf: "You can't suspend yourself.",
    suspendAdmin: "An administrator can't be suspended. Remove their administrator rights first.",
    suspendNothing: "The account isn't suspended.",
  },
});
