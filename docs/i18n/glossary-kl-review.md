# Greenlandic UI: open questions for a reviewer

> **Answered (2026-10-08).** A professional translator reviewed every string
> in the review app
> ([theta-translation-review](https://github.com/osogdata/theta-translation-review), private),
> where each question below was pinned on the strings it is about; her answers are in the code and in
> [glossary-kl.md](glossary-kl.md). This file is kept as the record of what the
> first draft doubted.

**For a Greenlandic speaker.** The Greenlandic UI (`kl`) was produced
machine-assisted on 2026-09-29 — see [glossary-kl.md](glossary-kl.md) for the
terms and how each was verified — and nobody who speaks the language has read
it yet. Every string was checked against Oqaasileriffik's dictionaries and
back-translated with their machine translator, but that catches a wrong word,
not an unidiomatic sentence.

The lists below are what the translators themselves were least sure of, in
their own words, grouped by the area of the app. `file:key` names the string
in the messages module (`next-app/lib/i18n/messages/`, `backend/src/messages/`,
`mobile/src/i18n/messages/`). A fix is a one-line edit to the `kl` side of
that key; if it is a glossary term, change the glossary and grep for the word.

## Read these first (the decisions that touch the most screens)

1. **gruppe = *eqimattat*** — formally plural, used for one group and many;
   the alternative *peqatigiiffik* (association) was rejected as too formal.
   Every group screen depends on this.
2. **indstillinger = *inissiffissat*** (MediaWiki's word for Preferences) —
   nothing in the dictionary covers the software sense.
3. **feed = *Saqqaa*** ("the front page") for the tab, *allagarsiussat*
   (posts) for the stream.
4. **Buttons**: *Toqqoruk* (Save), *Unitsiguk* (Cancel), *Peeruk* (Delete),
   *Piiaruk* (Remove), *Nanginna* (Continue), *Siammaruk* (Share),
   *Utaqqilaarit…* (Loading…), *Ajutoorpoq* (Something went wrong).
5. **Numbers after the noun** (*ilaasortat 12*), **year-first dates** in the
   hand-written formats (*2026 septembarip 12*), clock as *nal. 14.05*.
   Numbers and machine-formatted dates use the Danish conventions (browsers
   have no Greenlandic ICU data), so a few screens show a Danish month name
   (*september*) where the hand-written ones say *septembari* — a known gap.
6. **Names in case**: hyphenated, with `-p/-mut/-mit` after a vowel and
   `-ip/-imut/-imit` after a consonant (y, æ, ø, å count as vowels). One
   helper decides this everywhere — `klCase` in `next-app/lib/i18n/core.ts`,
   copied in `mobile/src/i18n/core.ts` and `backend/src/lib/i18n.ts` — so a
   better rule (names ending in q/k take *-up*; a silent Danish final vowel)
   is a change in one place.
7. **Anonym = *Ateqanngitsoq*** ("nameless") on every chip and badge.

## backend: API errors, notification lines, emails, uploads (lane B)

1. **notifications.ts, the whole design.** Verbs agree in number, and the actor list is
   one name or "A, B aamma C". `klVerb` picks `-poq`/`-put` by looking for ` aamma ` in
   the string; a name containing " aamma " would trip it (unlikely). Also, to keep the
   actor uninflected I used intransitive verbs with the object in the allative:
   *Aviaaja illit allagarsiussannut oqaaseqarpoq* — "illit" is there because
   *allagarsiussannut* alone is "to my/your post" (1sg and 2sg coincide in the oblique
   cases; nutserut read it as "mit opslag").
2. **notifications.ts `groupMention` / `eventMention`: "ilinnik oqaatiginnippoq"** for
   "nævnte dig" (nutserut: "omtalte dig"). The direct word *taasivoq* also means "votes",
   which cPolls uses for *Stem*. A speaker may prefer *aqqit taavaa* with the name in
   `-p`.
3. **`somebody` / `digestSomebody` = "Arlaat"** ("one of them"). dmsReport used *inuk*
   for "personen". These render as the actor in "Arlaat illit allagarsiussannut
   oqaaseqarpoq".
4. **`eventFull` / `eventAtCapacity` = "inissaaruppoq"** — taken from W3's cEvents for
   consistency, but nutserut reads it as "has no place to live / is on the street".
   *Inissat tamarmik atorneqareerput* (all places are taken) may be safer — change it
   in both places at once.
5. **Case endings on group names** (`klIn`/`klTo`/`klOf`, and the web lanes' same
   regex): a name ending in *q*/*k* really takes *-up*/*-mi* rather than *-ip*/*-imi*.
   Mail bodies get the name HTML-wrapped, so there I used the colon pattern instead
   (*Uunga qaaqqusaavutit: {group}*), as invitations.tsx did.
6. **auth.ts `passwordTooShort` "naqinnernik ${min}-inik"** and http.ts
   `idempotencyKeyLength` — the *-inik* after a digit copies auth.tsx's "10-inik"; the
   right consonant/vowel choice depends on how the number is read aloud.
7. **users.ts `exportAlreadyOrdered` "Zip-filimik piniareerputit"** copies cDataExport,
   but *piniarpoq* is "hunts"; nutserut back-translates it as "you have been out
   hunting". *Qinnutigereerpat* (you have already requested it) might be better; change
   the web at the same time.
8. **mail.ts `replyIntro` "Aluu {name}, …" and `replyNoName` = "ikinngut"** — "Aluu
   ikinngut" for "Hej der". Is *Aluu* acceptable in a system mail, or should it be
   *Inuugujoq*?
9. **mail.ts `linkActivationFine`/`resetBody` "nalunaaquttap akunneri ${hours}"** for
   "N timer" — long; W3 used *tiimi* in the compact time units. One or the other.
10. **shared.ts `emojiNoColons`** "kolonit ilanngunnagit" — *koloni* for the colon
    character is a guess (it also reads as *colony*).
11. **events.ts `notIsoDate`** "ulloq ISO 8601 malillugu allanneqassaaq" and the
    `folderIdFormat`/`locationFormat`/`sha1Format` API-shape strings are developer-facing
    and half loanwords by nature.
12. **notification-email.ts `digestSubject`** is a noun phrase, "Eqimattatinni pisut
    nutaat 3" (3 new happenings in your groups), not a sentence like the Danish.
13. **`ilisivoq` for upload** (glossary's MediaWiki choice) — nutserut reads
    *ilisiniarlutit* as "to bury"; kept for consistency with the glossary.

## native app: groups, admin, documents, events, MitID, feed (lane M1)

- **group.ts `manage` "Administrer" → "Aqutsineq".** A noun (the admin area's
  name on the web header), not an imperative; MT's *Aqukkiuk* would be the
  verb. A speaker should say which reads right on a button.
- **group.ts `partOf` "Del af X" → "Uunga ilaasut: X".** Built to keep the
  group name uninflected; "belonging to this: X" may read oddly. Alternative
  is `${name}-p ilaat` with the -p/-ip branch.
- **adminModeration.ts `switchToTitle` "Skift til X?" → "Uunga
  allanngortinniarpiuk: X?"** The label is Greenlandic (Nalunaaqutsiineq /
  Akuersineq) and would properly take *-mut* (Akuersinermut); the colon form
  avoids inflecting inside the string but leaves a "?" after the label.
- **adminMembers.ts `tempBan` / `sanction.suspender.title` "Suspender
  midlertidigt" → "Utaqqisaannaagallartumik tunuartiguk"** is the web's
  choice, copied for agreement; it is long and I am not sure
  *utaqqisaannaagallartumik* ("for a while, only waiting") is idiomatic.
  *Sivikitsumik tunuartiguk* would be plainer. Change both sides together.
- **events.ts `monthShort`** copies the web's `["JAN", …, "MAJ", …, "AGG", …]`.
  May in Kalaallisut is *maaji*, so "MAA" would be more consistent with
  "AGG" (aggusti); kept "MAJ" to agree with the web. Change both together.
- **admin.ts `ago` hour/week nouns**: *nalunaaquttap akunnera* and *sapaatip
  akunnera* are two-word nouns, so "nalunaaquttap akunneri 3 matuma siorna"
  is long for VoiceOver; a speaker may prefer *akunnerit 3*.
- **admin.ts `citeRuleOptional` "(valgfrit)"**: the brief says
  *(piumagaanni)*; the web's cModeration.tsx uses *(pisariaqanngitsoq)* for
  the same Danish. I followed the brief, so web and app differ here.
- **events.ts `noPastInGroup`**: the web says "siusinnerusut" in groups.ts and
  "qaangiuttut" in events.ts for "tidligere"; I used *qaangiuttut* throughout
  this file for internal consistency.
- **feed.ts / feedPrompts.ts "Udforsk grupper"**: the web has both
  "Eqimattanik misissuigit" (groups.ts) and "Eqimattat misissukkit"
  (feed.tsx). groups.ts here uses the former, feed.ts/feedPrompts.ts the
  latter, each matching its web counterpart.
- **adminSettings.ts `done` "Færdig" → "Naammassiuk"** (same word as
  "Afslut"); Ordbogen's *inerpaa* is the other candidate.
- **admin.ts `pendingInvitationsHelp` "Stryg" → "sanimut tagiaruk"**:
  Ordbogen's *tagiarpaa* is "strokes/touches it"; I have not seen a
  Greenlandic UI word for swipe.
- **group.ts `postsLoadFailed` "Træk ned" → "ammut nusugit"**: from MT
  morphology; not verified against a real UI.

## native app: DMs, composer, posts, comments, profile, settings, time (lane M2)

- `common.ts:pause` — *Unillatsiartiguk* is a coinage (make it pause briefly). The dictionary only gives the noun *unillatsiarneq*; a speaker may prefer *Unitsiguk* (stop it) even though that doubles as Annuller.
- `common.ts:mute/unmute/muted` — the same three keys labelled a conversation's notification mute AND the video player's sound. I chose the sound wording (*Nipi ikiguk / Nipi qamiguk / Nipaatsoq*) because the Danish says *lyd*; the DM menu on the web says *Nalunaarutit ikikkit/qamikkit*. Since OSO-1155 the video uses the system's own controls, so only the notification meaning is left, and the web's wording may now fit better.
- `dm.ts:bothInGroups` — `Eqimattat ${n} marluullusi ataatsimoorutigaasi` ("you two share n groups"); MT could not parse it back. Word order chosen to keep the number uninflected.
- `dm.ts:reportIntro` — a long two-sentence explanation; the back-translation kept the meaning but the participle *ilaasortaaffigisassi* ("that you both are members of") is my construction.
- `dm.ts:closeAttach` — *Ilanngussivik* (the attach panel) is coined.
- `dm.ts:messageRequests` — *Oqariartuutinut qinnuteqaatit*; the web never says "Beskedanmodninger".
- `dm.ts:requestPrivacy` — *Akitinnak* (before you reply it) came from MT; back-translation is "inden du svarede", so the tense is right, but the whole sentence reads stiffly.
- `comments.ts:mentionEveryone` / `compose.ts:mentionSomeone` — *taakkit* / *Kinaluunniit taajuk*; MT read *taakkit* as a different verb.
- `post.ts:parentGroupAdmin` — `Eqimattat pingaarnerit ${group}: aqutsisoq`, colon form to keep the group name uninflected; reads like a label, not a sentence.
- `settings.ts:update` — *nutarterineq* for "opdatering" (an OTA update id) is not in the dictionary.
- `settingsNotifications.ts:preset` — *Naleqqussagaq* for "Tilpasset" and *Nipaatsoq* for "Lydløs" (the preset, where W2's DM wording is *qamisimasoq*).
- `time.ts:date` — full month name + `-p` (`septembarip 3`) where the Danish abbreviates (`3. sep.`); an abbreviation cannot carry the case ending. The DM list column gets wider.
- `ui.ts:cropLabel` — *Qiorneq* (a cropping) from Ordbogen's *qiorpaa* for cropping a picture; never seen it in a UI.
- kl-check exits 1 on the three loanword keys (Konto, Tema, Push) although it prints `ok`.

## web: groups, group admin, subgroups, documents, emojis, rules (lane W1)

1. **`cGroupAdmin.navTabs`, `groupsAdmin.tabs*`: "faner" = *immikkoortut*.** The dictionary's *fane* is a flag. "Sections" seemed the closest to what group tabs are; a speaker may prefer *quppernerit* (pages) or a loan.
2. **`cGroupAdmin.navStats`, `groupsAdmin.stats*`: "statistik" = *kisitsisit* ("the figures").** Ordbogen offers *statistiki*; Grønlands Statistik itself is *Naatsorsueqqissaartarfik*. Chose the plain word; confirm.
3. **`groupsAdmin2.sendingTo` / `groupsProgress` / `subGroupsProgress`: "3 af 10 grupper" = `eqimattat 10-t ilaat 3`.** Follows the MT form *eqimattat 10-t ilaat pingasut* but the digit-with-suffix (*10-t*) is a guess; the JSX version inflects a ReactNode (`{count}-nut`) which a speaker should sanity-check.
4. **`groupsAdmin2.ban*` / `statusBanned`: "udeluk / udelukket" = *Asseruk / asserneqarpoq*** (MediaWiki's *block*), with *atajuartumik* for "permanent". Ordbogen's *ilaaqqunngilaa* is a negative and has no clean imperative. Also *suspender* = *Tunuartiguk* (from *tunuartippaa*, "removes him temporarily from his job").
5. **`cGroupHeader.changeCover`, `groupCreate.coverImage`: "cover" = *qulaani asseq*** ("the picture at the top"). No dictionary word; a speaker may prefer a loan (*coveri*).
6. **`groupsAdmin.notifyOnFlagsNoMembership`**: a long, admin-only sentence with a subordinate clause (*nakkutilligakkit* "because you supervise them" and *ikissallugu allakkerivissaqanngilaq* "there is no mailbox to switch on"). MT back-translation was garbled; needs a human read.
7. **`groupsAdmin2.botOn`**: "@nævn" rendered as *@-mik taaneqaraangami* ("when it is mentioned with @"). Also *botti* as the loan for "bot".
8. **`cGroup.welcomeTo` and `groupsAdmin2.invitationSentTo`/`sendInvitationTo`/`broadcastIntro`** use the hyphenated case helpers on names and e-mail addresses (`Niels-imut`, `niels@x.dk-imut`). An address ending on a vowel gets `-mut`. Ugly but per the brief.
9. **`groupCreate.privacy`: "Privatliv" = *Namminermut paasissutissat*** (glossary) as the heading of the step that chooses public/private/secret; a speaker may find *Takussaassuseq* (visibility) truer to what the step does.
10. **`cGroupNotifications.advanced`: "Avanceret" = *Sukumiinerusumik*** ("in more detail"). Ordbogen's *avanceret* (*siuarsagaq*) is about technology being advanced, not a settings section.
11. **`groups.anonymous`** translated as *Kinaassutsiminik isertuisoq* (Ordbogen's *anonym*), because `en` translated it and the key carries no keep-Danish comment. The brief's "Anonym stays" rule may apply here too; easy to revert to "Anonym".
12. Word-order in the `${name}: …` pattern (e.g. `withdrawBody`, `documentActions`, `folderActions`) is a UI convention, not idiomatic prose.

Not a translation issue, noted for the `da`/`en` owners: `cGroupAdmin.navSpam`/`groupsAdmin.spamReports` and `groupsAdmin.privacySecret` ("Skjult") use a different Danish word than the rest of the app ("Hemmelig") for the same level; `kl` says *Isertugaq* for both.

## web: direct messages, bot, notifications, settings, MitID, export/deletion, push, install (lane W2)

Most in need of a Greenlandic speaker, first:

1. **dms.tsx:bothMembersOf / allMembersOf** — `"Marluullusi ilaasortaaffigaasi: "` is followed by the list of group names, so the verb can't come last. I added a colon to make the list read as an apposition. A speaker may want to restructure the component instead.
2. **dms.tsx:noSharedGroups / noSharedGroupsWithYou, dmsCompose.ts:toHint/noSharedGroup, dmsReport.tsx:noSharedGroup/noGroups** — "fælles grupper" rendered as `eqimattanik ataatsimoorutigisaqar-` ("groups had in common"). `ataatsimoorutigisaq` is not in the dictionary; it is built from *ataatsimoorpoq*. An alternative is `eqimattat ataatsimut ilaasortaaffigisasi` (groups you are both members of).
3. **settingsVerification.tsx: badge** — `ilisarnaat` (kendetegn). The first draft used `nalunaaqutaq`, which the back-translation exposed as "a clock". Confirm `ilisarnaat` reads as a profile badge.
4. **cDelete.ts:postsAndMessages** — the literal replacement text `"slettet"` is kept Danish, because that is what the backend writes into the post body; `en` wrote "deleted". A speaker should confirm what Greenlandic users actually see there.
5. **dmsMenu.ts:reportSpam, dmsReport.tsx:title** — `Spam pillugu nalunaarutigiuk` ("report about spam"); *spam* left as a loan. Also `cDms.tsx:noReportsYet`.
6. **settingsNotifications.tsx:unsupported, cInstall.tsx:iosSteps/addToHomeScreen** — "hjemmeskærm" → `saqqaa` ("the front", the same word the glossary uses for the feed). The quoted iOS menu label `"Saqqaanut ilanngukkiuk"` is my rendering; iOS itself has no Greenlandic UI, so the user's phone will show Danish or English.
7. **settingsNotifications.tsx:quietHoursHeading** — `Piffissaq nipaatsoq` ("quiet time"); `from`/`to` as `Aallartiffia`/`Naaffia` (its start / its end).
8. **settingsNotifications.tsx:thisDeviceHeading etc.** — "enhed" → `atortoq` (apparatus). Ordbogen has no device sense; `atortoq` is from the 1926/1927 dictionaries.
9. **settings.ts:newsExperimentIntro** — quotes another lane's string "Indret mit feed" as `»Saqqaa aaqqissoruk«`; must be aligned with whatever the feed lane chooses.
10. **cBot.ts:signInToSeeWhat** — `botti akissuminut qanoq pisimasoq` is a clause to slot into `SignInToSee`'s "Log ind for at se {what}." In Greenlandic the verb will end up after `{what}`; the cSignIn lane should end its frame with the verb (`{what} takuniarlugu iserit`).
11. **dms.tsx:tenureDays/Weeks/Months/Years** — `Ullut 5 ilaasortaavoq` ("days 5 is-a-member"); the duration is a bare plural noun + number, no case ending. A speaker may prefer `ullut 5-ni`.
12. **Names with case endings** — `dmsCompose.ts:pendingFromThem` (-mit/-imit), `firstMessageTo` (-mut/-imut), `dmsReport.tsx:adminsSee`, `cDms.tsx:reported/onlyTheirMessages` (-p/-ip) branch on whether the name ends in a vowel. Names ending in a silent Danish letter (e.g. *Anne*, *Ole*) get the vowel ending, which may be wrong.
13. **cDataExport.ts** — "eksport" is everywhere rendered as `zip-fili`, and "bestil" as `piniaruk` (ask for it). Confirm that reads naturally.
14. **settingsAccount.tsx:twoFactor** — `Marlunnik uppernarsaaneq` ("verification with two"); no established term found.
15. **settingsAccount.tsx:sessions** — `Isersimanerit atuuttut` ("current sign-ins"); the dictionary's *session* is a meeting.
16. **verify.ts:cprAlreadyBound** — `MitID-kinaassuseq una konto alla uppernarsarniarlugu atorneqareerpoq`; compound "MitID-identitet" with a hyphen.
17. **dms.tsx:moreWaiting** — kept the `+N` idiom before the noun (`+2 oqariartuutit utaqqipput`) against the noun-then-number rule, because the "+" only reads as a prefix.
18. **settingsNotifications.tsx:activity / posts** — "Aktivitet på dine opslag" → `Allagarsiussatinni pisut`; "Nyt indhold i dine grupper" → `Eqimattatinni imaq nutaaq` (imaq = content, dictionary sense "contents of a container/what is written").

No errors found in the `da`/`en` blocks.

## web: feed, posts, comments, composer, polls, events, media, formatting, news (lane W3)

1. **`format.ts:fullDate`** — I followed ICU's `kl-GL` order (*2026 septembarip 12,
   tallimanngorneq*) instead of the Danish weekday-first order; and `dateAtTime`
   uses *nal.* for *kl.*. `cCalendar.ts:dayAndMonth` puts the month in the genitive
   (`${month}p ${day}`), which relies on every month name ending in a vowel (they do).
2. **`lib/counts.ts` puts the number BEFORE the noun** (`3 peqataasut`) for
   `format.ts:attendee/interested` — Greenlandic would say *peqataasut 3*. The
   helper is outside this lane; the kl noun forms are right, the order isn't.
3. **`cPost.ts:anonymous` = "Ateqanngitsoq"** (nameless) for *Anonym*, used across
   cPost, cComments, cComposer, cPolls, cImage. The dictionary's phrase is long;
   a speaker may prefer *kinaassutsiminik isertuisoq* or a loan.
4. **`cTime.ts`** compact units `m / t / u / s` (minutsi / tiimi / ulloq / sapaatip
   akunnera) — there's no established Greenlandic abbreviation set; *s* for week
   is a guess.
5. **`cAudio.ts:pause` = "Unikaallatsiguk"** — causative of *unikaallappoq*; not a
   dictionary form.
6. **`cImage.ts:cropHint`** uses the loans *scrollerit* / *slideri*; and
   `cLocation.ts` keeps *Region* as is.
7. **`cPost.ts:fromGroup`, `cLinkPreview.ts:invitedTo/postBy`** inflect the group /
   author name (`-mit/-imit`, `-mut/-imut`, `-p/-ip`) by branching on the last
   letter as the brief says; names ending in *q* or *k* take *-up* in real
   Greenlandic, which this doesn't do.
8. **"valgfrit"** is *(piumagaanni)* here and in cGroupRules, but *(pisariaqanngitsoq)*
   in cFlag — pick one in the glossary.
9. **`cEmoji.ts`** category names *Kiinnat* (Smileys) and *Atortut* (Objects) are
   judgement calls; *Sammisassat* (Activities) too.
10. **`feed.tsx:createGroupHint`** "Ujagakkat nassaarinngikkukkit" (if you don't
    find what you're looking for) — nutserut didn't parse *ujagakkat*.
11. **`cRichContent.ts:showLess`** "Naatsunngortiguk" (shorten it) — a paraphrase.
12. **`events.ts:areYouSure`** "Ilumut?" (Really?) — short, idiomatic, but not a
    literal *Er du sikker?*.

## web: sign-in, header, about, site admin, moderation, invitations, profiles, search (lane W4)

1. **cSignIn.ts:toSee** — `${what} takuniarlugu.` follows the "Iserit" link, so the screen reads
   *Iserit eqimattat ilaasortaat takuniarlugu.* The purpose clause after the imperative is
   speech-like but the object is sometimes plural (*ilaasortaat*) where `-lugu` is singular;
   `-lugit` can't be chosen from a string. May want *takuniarlugit* or a rewording of the component.
2. **auth.tsx:signingIn / creatingAccount / resetting** — progress states as passives
   (*Isertinneqarputit…*, *Konto pilersinneqarpoq…*, *Nutaanngortinneqarpoq…*); MT read
   *isertinneqarputit* as "you changed". A native idiom for "signing in…" would be better.
3. **auth.tsx reset flow** — "nulstil" rendered as *nutaanngortippaa* (renew) throughout
   (`resetPasswordHeading`, `resetSent`, `resetIntro`, `couldNotReset`, `passwordChangedIntro`).
   A speaker may prefer *allanngortippaa* (change) or a Sullissivik term.
4. **cModeration.tsx:reviewedBy** — "Beholdt af Mette" became `{status} — {name}`; the name is a
   ReactNode so the ablative *-mit* can't be attached. Same trick in **decisions.tsx:inGroup**
   (`Eqimattat: {group}`) and **invitations.tsx:signedInAs** (`Isersimavutit: {name}`).
5. **cAffiliation.ts / cSearch.ts:inGroup / cModeration.tsx:reportedBy / invitations.tsx:joinGroup**
   — the name IS a string there, so I hyphenate a case ending and branch on the last letter
   (`-mi`/`-imi`, `-mit`/`-imit`, `-mut`/`-imut`). Names ending in a digit or punctuation get the
   consonant form. Check that this reads acceptably on real group names.
6. **cModeration.tsx:anonymous** — *Ateqanngitsoq* ("nameless"). Another lane may have chosen a
   different word for anonymous posts in the feed; align them.
7. **cSiteHeader.ts:home / admin** — *Saqqaa* for "Hjem" (the feed is the front page) and
   *Aqutsineq* for the "Admin" link.
8. **admin.ts:grant / revoke** — *Ammaruk* / *Matuuk* ("open/close it") for giving one person an
   experiment; and *periarfissaq* for "funktion (under udvikling)".
9. **feedback / isummersuut** — the whole feedback area hangs on *isummersorpoq* / *isummersuut*,
   which ordbog.gl's lookup did not return although it is common administrative Greenlandic.
10. **profile.ts cover/avatar** — *qulaani asseq* for the cover image and *profilip assinga* for
    the profile picture are descriptive coinages.
11. **about.tsx:dayHeading** — `${day}. ${month} ${year}` (Danish-style order) because `month`
    arrives already formatted by another lane's `format` module; CLDR `kl-GL` would put the year
    first (*2026 septembarip 12*). Decide once for the whole app.
12. **about.tsx:tally / changelogInDanish** — the tally puts the count after the participle
    (*ilanngunneqartut 3, allanngortinneqartut 2 aamma aaqqinneqartoq 1*); `changelogInDanish`
    is filled in for kl (*Allannguutit qallunaatut allassimapput.*) since the lines stay Danish.
13. **adminFeedback.ts:defaultSubject** — *Theta-mut isummersorninnut akissut*: the `-nnut`
    possessive is the same for "my" and "your"; MT read it as "my". Sent to a member, so it
    should read as "your feedback".
14. **auth.tsx:passwordChangedIntro** — *Atortutit allat tamarmik anisinneqarput* uses *atortut*
    (equipment) for "enheder" (devices).

Also noted, not fixed (not mine to edit): nothing wrong found in the `da`/`en` blocks.
`kl-check.py` cannot parse `cHidden.ts` because its `da`/`en` blocks are one-liners; the `kl`
block is written in the same one-line style. `cSiteHeader.ts` reports `menu` and `account` as
identical to Danish; both are loanwords that are the same in Greenlandic (*Menu*, *Konto*).
