# Glossary: Danish → Greenlandic (Kalaallisut)

**Status: reviewed (2026-10-08).** A professional Greenlandic translator read
every term and every string in the review app
([theta-translation-review](https://github.com/osogdata/theta-translation-review), private,
oversaet.theta.dk). The Kalaallisut column holds her choices; where she
answered a question by email, that answer is what stands here. The ⚠ marks and
the source column are from the first, machine-assisted draft (2026-09-29) and
say how the DRAFT was checked, not the reviewed word. A new string uses the
words here; anything the table does not cover is a judgement call for the next
review.

The Greenlandic is West Greenlandic (Kalaallisut) in the 1973 orthography,
which is what Oqaasileriffik, the Language Secretariat, standardises. Numbers
and dates are formatted with the Danish tag (`INTL_TAG.kl` is `da-DK`): the
translator decided that a date on its own is written exactly as in Danish,
*2. okt. 2026*, *2. maj 2026*, Danish month names included. Weekdays stay
Greenlandic (*sapaat*, *pingasunngorneq*). A month INSIDE a sentence is the
Greenlandic one, inflected: *Pilersinneqarpoq aggustimi 2025-mi* (Oprettet
august 2025), from `fmt.kl.monthYear`. Case endings on a name or a number go
through `klCase` / `klNum`: a number takes its ending from how it is read in
Danish (*48-t*, *13-it*, *Budget 2027-mut*).

## How this was verified

| source | what it is good for |
|---|---|
| [ordbog.gl](https://ordbog.gl) — Oqaasileriffik's dictionaries, chiefly *Ordbogen (2003)* and *Oqaatsit allattukkat (2018)* | the word for a Danish noun or verb, with example phrases |
| MediaWiki's Kalaallisut localisation (`languages/i18n/kl.json` in the MediaWiki repository) | UI words a Greenlandic-speaking community actually chose: *Toqqoruk* (Save), *Peeruk* (Delete), *Iserit* (Log in), *Ujarlerit* (Search), *Ikiuutit* (Help) |
| [nutserut.gl](https://nutserut.gl) — Oqaasileriffik's rule-based Danish↔Greenlandic machine translation | the *morphology* (an imperative ending, a plural, a case ending on a name), and a back-translation to see whether a sentence still says what the Danish said. Its word choice is often wrong (*Log ind* → "measure the speed"), so never take a whole string from it |
| [sullissivik.gl](https://www.sullissivik.gl) and [knr.gl](https://knr.gl/kl) in Greenlandic | public-sector and media UI: *Iserfissaq* (login), *Ikiuutit* (help), *Ujarlerit* (search), *Nutaarsiassat* (news), *isiginnaaruk* (watch), *tusarnaaruk* (listen) |

Marks in the tables: ✓ found in a dictionary or a community localisation;
MT = the form came from nutserut (morphology only); ⚠ a judgement call.

## Voice

- **Match the Danish tone: plain, warm and short.** The Danish says *du*, so
  the Greenlandic uses the second person (*-tit*, *-vit*) and never "the user".
- **Sentence case everywhere**: *Eqimattanik pilersitsigit*, not *Eqimattanik
  Pilersitsigit*.
- **Buttons are imperatives**, as the Danish is. A button that acts on a known
  thing takes the transitive imperative (*Peeruk* — delete it, *Toqqoruk* —
  save it). A button that makes something new puts the thing in `-mik` and
  uses the intransitive imperative (*Eqimattanik pilersitsigit* — create a
  group; *Kontomik pilersitsigit* — create an account).
- **Don't translate the product name.** *Theta* is *Theta*. When it needs a
  case ending, hyphenate it: *Theta-mi* (in Theta), *Theta-mut* (to Theta).
- **Don't translate group names, people's names or anything a member wrote.**
- **Loanwords are respelled**, not left Danish: *fili*, *konto*, *mappi*,
  *kladdi*, *profili*, *video*, *e-mail*. A Greenlandic string with æ, ø or å
  in it is Danish that was never translated, and the test fails it.

## Core nouns

| Danish | Kalaallisut (sg. / pl.) | source | notes |
|---|---|---|---|
| gruppe / grupper | *eqimattaq / eqimattat* | reviewer | One group is *eqimattaq*, several *eqimattat* (the reviewer, 2026-10-08: "Eqimattaq = gruppe / Eqimattat = grupper"), with matching agreement. The first draft used *eqimattat* for both, and strings she did not touch still do; new strings use the singular for one group |
| undergruppe | eqimattat ataaniittut | ⚠ | "the group below", after *underafdeling* → *immikkoortortaq ataaniittoq* |
| overgruppe | eqimattat pingaarnerit | ⚠ | "the main group" |
| fællesskab | peqatigiinneq | MT ⚠ | the dictionary only has the adverb *katinngarmik* (together) |
| opslag | allagarsiussaq / allagarsiussat | ✓ Ordbogen | a notice one puts up; *allagarsiivoq* = posts a notice |
| kommentar | oqaaseqaat / oqaaseqaatit | ✓ Ordbogen | |
| svar (n.) | akissut / akissutit | ✓ Ordbogen | the verb is *Akiuk* (reply to it) |
| besked / beskeder | *oqariartuut / oqariartuutit* | ✓ Ordbogen | the DM inbox is **Oqariartuutit** |
| samtale | oqaloqatigiinneq | ✓ Ordbogen | |
| begivenhed | pisussaq / pisussat | ✓ Ordbogen | "something that will happen"; the dictionary's *pisimasoq* is one that already did |
| tilmelding | nalunaarneq | ✓ Ordbogen | *tilmeld dig* → **Nalunaarit** |
| deltager | peqataasoq / peqataasut | ✓ Ordbogen | *deltager* (RSVP yes) → **Peqataavunga**, *deltager ikke* → **Peqataanngilanga** |
| afstemning | taasineq | ✓ Ordbogen | |
| stemme (n.) / stem (v.) | taasineq / Taasigit | ✓ Ordbogen, MT | |
| dokument / dokumenter | *allakkiaq/allakkiat* | ✓ Ordbogen |  |
| mappe | mappi / mappit | ✓ Ordbogen | |
| fil | fili / filit | ✓ Ordbogen (edb) | |
| vedhæftning | *Kakkiussaq/kakkiussat* | ✓ Ordbogen (*bilag*) | "something attached" |
| notifikation | nalunaarut / nalunaarutit | ✓ Ordbogen (*meddelelse*) | a *påmindelse* (reminder) is *eqqaasitsissut* |
| feed | Saqqaa | ⚠ | "the front", MediaWiki's word for the main page; Theta's feed is its front page. Where "feed" means the stream of posts, say *allagarsiussat* |
| profil | profili | ⚠ | a loan. The dictionary's *saneraanit isigisaq* is a face in profile |
| konto | konto | ✓ Ordbogen, MediaWiki | *kontomik pilersitsigit* = create an account |
| medlem / medlemmer | ilaasortaq / ilaasortat | ✓ Ordbogen | |
| medlemskab | ilaasortaaneq | ✓ Ordbogen | |
| følger (n.) | *malitsi/malitsit* | ✓ Ordbogen | *følg* → **Malinnaagit** ⚠ ("follow along") |
| administrator / admin | aqutsisoq / aqutsisut | ✓ Ordbogen | |
| moderator | nakkutilliisoq / nakkutilliisut | ✓ Ordbogen (*tilsynsførende*) | |
| regel / regler | malittarisassaq / malittarisassat | ✓ Ordbogen | *gruppens regler* → *eqimattat malittarisassaat* |
| anmeldelse / anmeld | nalunaarutiginninneq / Nalunaarutigiuk | ✓ Ordbogen | the moderation report. *Unnerluutigaa* (reports to the police) is too strong |
| afgørelse / afgørelser | aalajangiineq / aalajangiinerit | ✓ Ordbogen | |
| anmodning (om adgang) | qinnuteqaat | ✓ Ordbogen | *Anmod om adgang* → **Ilanngunnissamut qinnuteqarit** ⚠ (ask to be let in) |
| invitation / inviter | qaaqqusissut / Qaaqqusigit | ✓ Oqaatsit 2018, Ordbogen | |
| verificering / verificeret | uppernarsaaneq / uppernarsagaq | ✓ Ordbogen / ⚠ | MitID stays *MitID* |
| offentlig / privat / hemmelig | *tamanut ammasoq / matoqqasoq / toqqortaq* | ✓ / ⚠ / ✓ | *matoqqasoq* is "closed", which is what a private group is |
| favorit | piukkunnerusaq / piukkunnerusat | ✓ Ordbogen ⚠ | the dictionary's sense is "the preferred one" |
| Hjælperen | Ikiorti | ✓ Ordbogen | the group bot's default name; keep *Hjælperen* when a group named its bot that |
| kanal | kanali / kanalit | ✓ Ordbogen | |
| udseende | *isikkoq* | ✓ Ordbogen |  |
| indstillinger | *inissiiffiit* | ✓ MediaWiki ⚠ | MediaWiki's *Preferences*. Nothing in the dictionary covers the software sense |
| eksperimentelt | misiliutit | ⚠ | "things on trial", from *misiliineq* (experiment) |
| privatliv | namminermut paasissutissat | ✓ MediaWiki ⚠ | literally "information about oneself", MediaWiki's *privacy* |
| privatlivspolitik | namminermut paasissutissat pillugit politikki | ⚠ | |
| søg / søgning | Ujarlerit / ujaasineq | ✓ MediaWiki, KNR, Ordbogen | |
| udforsk | Misissuigit | ⚠ | from *misissorpaa* (explores it) |
| skabelon | *iluseq* | ✓ Ordbogen, MediaWiki |  |
| referat | imaqarniliaq | MT ⚠ | the everyday administrative word; the dictionary's *ataatsimiinnilersaarut* is longer |
| kladde | *missingiut* | ✓ Ordbogen |  |
| massepost | ataatsikkut nassiussaq | ⚠ | "sent at once" (to every subgroup) |
| bruger | atuisoq / atuisut | ✓ Ordbogen, MediaWiki | |
| hjælp | *ikiuut/ikiuutit* | ✓ MediaWiki, Sullissivik |  |
| link | *linki / linkit* | ✓ MediaWiki |  |
| adgangskode | isissutissaq | ✓ MediaWiki, Greenlandic-English 2018 | |
| kode (login-kode) | kodi / kodit | ✓ Ordbogen (*kodinik*, *kodia*) | the one-time sign-in code; a password stays *isissutissaq* |
| knap | *attataasaq* | ⚠ | "the thing one presses"; *Tryk på knappen* → *naqitaq tooruk* |
| e-mail | e-mail | ✓ Ordbogen | *e-mailikkut* = by e-mail |
| billede / billeder | asseq / assit | ✓ Ordbogen | |
| video | video / videot | ✓ Ordbogen | |
| lyd | nipi | ✓ Ordbogen | |
| kort (map) | nunap assinga | ✓ Ordbogen | |
| sted | sumiiffik | ✓ Ordbogen | |
| adresse | najugaq | ✓ Ordbogen | |
| kalender | ullorsiutit | ✓ Ordbogen | |
| navn | ateq | ✓ Ordbogen | |
| beskrivelse | nassuiaat | ⚠ | "explanation", the usual form-field word; the dictionary's *allaatiginninneq* is the act of describing |
| overskrift / titel | qulequtaq | ✓ Ordbogen | |
| tekst | allagaq | ✓ Ordbogen | |
| fejl | kukkuneq | ✓ Ordbogen, MediaWiki | |
| advarsel | mianersoqqussut | ✓ Ordbogen | |
| ejer | piginnittoq | ✓ Ordbogen | |
| gæst | pulaartoq | ✓ Ordbogen | |
| adgang | isersinnaatitaaneq | ✓ Ordbogen | |
| tilladelse | akuersissut | ✓ Ordbogen | |
| reaktion | qisuariarneq | ✓ Ordbogen | |
| sikkerhed | *isumannaallisaaneq* | ✓ Ordbogen |  |
| arkiv | allagaataasivik | ✓ Ordbogen | |
| sprog | oqaatsit | ✓ MediaWiki | the language names are *Dansk*, *English*, *Kalaallisut* in every language |
| tema (lys/mørk) | tema — qaamasoq / taartoq | ⚠ / ✓ | |

## Common verbs and buttons

| Danish | Kalaallisut | source |
|---|---|---|
| Gem | Toqqoruk | ✓ MediaWiki, Ordbogen (edb) |
| Gemmer… / Gemt | Toqqorneqarpoq… / Toqqorneqareerpoq | ✓ morphology |
| Annuller | Unitsiguk | ✓ MediaWiki |
| Slet | Peeruk | ✓ MediaWiki |
| Fjern | *Peeruk* | ✓ Ordbogen |
| Rediger | Aaqqissoruk | ✓ MediaWiki, Ordbogen |
| Luk | Matujuk | ✓ Ordbogen |
| Send | Nassiuguk | ✓ MediaWiki |
| Opret | Pilersiguk; *Opret X* → *X-mik pilersitsigit* | ✓ MediaWiki |
| Tilføj | Ilanngukkiuk | ✓ Ordbogen, MT |
| Skjul / Vis | *Isertoruk / Takutiguk* | ✓ Ordbogen, MT |
| Vis flere / Vis mere | *Takusassat ilakkit* | ⚠ |
| Prøv igen | *Misileeqqigit* | ✓ MediaWiki |
| Fortsæt | *Nangiguk* | MT ⚠ |
| Tilbage | Uterit | ✓ MediaWiki |
| Del | Siammaruk | ⚠ from *siammarpoq* (spreads) |
| Kopier link | Innersuut kopeeruk | ✓ MediaWiki |
| Kopieret | Kopeerneqarpoq | ✓ morphology |
| Forlad (gruppen) | (Eqimattat) qimakkit | ⚠ plural object, because *eqimattat* is plural |
| Bliv medlem | *Ilaasortanngorit* | MT |
| Log ind / Log ud | Iserit / Anigit | ✓ MediaWiki, Sullissivik |
| Opret konto | Kontomik pilersitsigit | ✓ MediaWiki |
| Glemt adgangskode | *Isissutissaq puigorpiuk?* | ⚠ |
| Upload | *Ilanngussigit /ilannguguk* | ✓ MediaWiki |
| Hent (download) | Aajuk | MT ⚠ |
| Indlæser… / Henter… | Utaqqilaarit… | ⚠ "wait a moment", the usual UI idiom |
| Omdøb | *Nutaamik atseruk* | MT |
| Flyt | Nuuguk | ✓ MediaWiki |
| Svar | *Akiguk* | ✓ Ordbogen |
| Reager | *Qisuariarit* | MT |
| Afspil | Ingerlatiguk | ⚠ "start it"; *isiginnaaruk* (watch it) and *tusarnaaruk* (listen to it) where the thing is a video or a sound |
| Vælg | Toqqaruk | ✓ Ordbogen |
| Bekræft | Uppernarsaruk | ✓ Ordbogen |
| Godkend / Afvis | Akueruk / Itigartiguk | ✓ Ordbogen |
| Bloker | Asseruk | ✓ MediaWiki |
| Opdater | Nutarteruk | ✓ Oqaasersiorfik |
| Afslut | Naammassiuk | ✓ Ordbogen |
| Læs mere | Atuarnerugit | MT |
| Ja / Nej | Aap / Naagga | ✓ |
| eller / og | imaluunniit / aamma | ✓ |
| alle | tamarmik (subject) / tamaasa (object) | ✓ |
| Tak / Velkommen | Qujanaq / Tikilluarit | ✓ Ordbogen |

## Recurring phrases

| Danish | Kalaallisut | source |
|---|---|---|
| Noget gik galt | Ajutoorpoq | ⚠ "it failed" |
| Noget gik galt. Prøv igen. | *Ajutoorpoq. Misileeqqigit.* |  |
| … kunne ikke gemmes | … toqqorneqarsinnaanngilaq | ✓ morphology |
| Du skal være logget ind | Isersimassaatit | ✓ morphology |
| Du har ikke adgang til dette | Uunga isersinnaatitaanngilatit | ⚠ |
| Blev ikke fundet / findes ikke | *Nassaarineqanngilaq/Piunngilaq* | MT |
| Ingen … endnu | …qanngilaq suli (*Allagarsiussaqanngilaq suli* — no posts yet) | ✓ Ordbogen pattern |
| Vil du slette …? | … peerniarpiuk? | MT |
| Du har 3 nye beskeder | Oqariartuutit 3 nutaat pigaatit | MT |
| for X minutter siden | minutsit X matuma siorna | ⚠ |
| i går / i dag / i morgen | ippassaq / ullumi / aqagu | ✓ Ordbogen |
| Spring til indhold | *Imarisaanukarit* | MT |

## Grammar traps

- **The verb comes last.** *Gruppen har 12 medlemmer* → *Eqimattat ilaasortat
  12-it pigaat*. Don't keep Danish word order.
- **Numbers follow the noun, and the noun is plural from 2 up**: *ilaasortaq
  1*, *ilaasortat 3*, and *0* takes the plural too. Write a plural as a
  function, as the Danish does.
- **Case endings on names and numbers are hyphenated**: *Niels-imit*
  (from Niels), *{name}-p* (Niels's), *{name}-mut* (to Niels), *12-it*
  (twelve, plural). After a vowel the ending is *-p / -mut / -mit*; after a
  consonant an *i* is inserted: *-ip / -imut / -imit*. Where a message
  function receives a name, prefer a word order that leaves the name
  uninflected (*{name}: oqaaseqaat*); when an ending is unavoidable, branch
  on the last letter.
- **No articles, no grammatical gender.** *En gruppe* and *gruppen* are both
  *eqimattat*.
- **A question is marked by the mood, not only the "?"**: *Slette opslaget?*
  → *Allagarsiussaq peerniarpiuk?*
- **Don't build a sentence out of pieces.** Greenlandic word order and
  agreement won't survive concatenation; put the values into one message
  function.
- **Some Danish is ambiguous.** *Svar* can be a noun (*akissut*) or a verb
  (*Akiuk*); *Del* is *Siammaruk* here, never *avippaa* (divide). Read the
  component before you translate.

<!-- terms-added:start -->
## Terms added during the translation (2026-09-29, unreviewed)

Chosen by the seven translation lanes for words the tables above lack, each
with the source the lane gave. Lane letters: W = web, M = native app, B =
backend. Read with the same caution as the ⚠ terms above.

| Danish | Kalaallisut | source / reasoning | lane |
|---|---|---|---|
| "hej der" (no name) | *Uumaannguaaq* | judgement | B |
| (kommentar)tråd | oqaaseqarfik | judgement ("place for comments"); *allaffik* is an office, avoid | W1 |
| accepter | *Akueriuk* | Ordbogen (*akueraa*) | W1 |
| accepter / accepterer… | *Akueriuk/akuerineqarpoq...* | ✓ Ordbogen (akueraa) | W2 |
| admin (menu link) | Aqutsineq | judgement — the area, not the role | W4 |
| admin dashboard | *Aqutsisup quppernera* | judgement | W4 |
| administrer (group-header button) | Aqutsineq | web's admin-area name ⚠ (MT gives the imperative *aqukkiuk*) | M1 |
| administrer på nettet | Nittartakkami aqukkit | MT (aquppaa) + web *nittartagaq* | M1 |
| af en moderator | nakkutilliisumit | glossary + ablative | B |
| aflyst | taamaatinneqarpoq | Ordbogen (*taamaatippaa*) | B |
| afsender | nassitsisoq | Ordbogen | W1 |
| afspil (audio/video) | Tusarnaaruk / Isiginnaaruk | glossary | W3 |
| afventer (status) | Utaqqivoq | morphology | W4 |
| afventer / behandlet / afvist (report status) | *utaqqineqarpoq/suliarineqarsimavoq/itigartinneqarsimavoq* | ✓ Ordbogen (suliaraa) | W2 |
| afvis / afviser… | Itigartiguk / Itigartinneqarpoq… | glossary reuse | W2 |
| ai-bot | AI-botti | W2's loan | M1 |
| aktive (grupper, sortering) | *peqataasut* | derived from the above, superlative | W1 |
| aktive sessioner | isersimanerit atuuttut | judgement (dictionary's *session* is a meeting) | W2 |
| aktivere (konto) / aktiveringslink | aallartippaa → Konto aallartiguk / aallartitsinissamut innersuut | Ordbogen (*aktiverer programmet* = programmi aallartippaa) | W4 |
| aktivitet | ingerlatat | judgement (Ordbogen *suliniut* is "endeavour") | W4 |
| aktivitet (på dine opslag) | *Pisoq/Pisut* | judgement ("things that happen") | W2 |
| aktivitet (stats) | sammisat | Ordbogen (*klubben byder på aktiviteter* → *sammisassaqartitsivoq*) | W1 |
| aktivér / afmeld | Ikiguk / Taamaatiguk | ✓ Ordbogen (afmelde → taamaatippaa) | W2 |
| alle dokumenter i x | *allakkiat tamaasa* | web groupDocuments | M1 |
| altid til / altid fra | *tamatigut ikeqqasoq/qaminngasoq* | morphology | W2 |
| andet | allat | Ordbogen | W1 |
| anmodet {ago} | *noqqaavoq* | web cAdmin reuse | M1 |
| anmodet {when} | *qinnuigaa* | morphology | W4 |
| anmodning (dm request) | qinnuteqaat | glossary reuse | W2 |
| anonym | *Isertuisoq (kinaassutsiminik)* | judgement — the dictionary's *kinaassutsiminik isertuisoq* is too long for a chip | W3 |
| anonym (author label) | kinaassutsiminik isertuisoq | Ordbogen | W1 |
| anonyme opslag | allagarsiussat ateqanngitsut | judgement ("nameless posts") | W1 |
| ansøg om medlemskab | Ilaasortanngornissamut qinnuteqarit | Ordbogen + glossary pattern | W4 |
| ansøgere skal besvare disse spørgsmål | Qinnuteqartut apeqqutit ukua akissavaat | web reuse | M1 |
| ansøgningsspørgsmål / ansøger | qinnuteqarnermi apeqqutit / qinnuteqartoq | Ordbogen | W1 |
| antal dage | *Ullut amerlassusii* | judgement | W1 |
| api-nøgle | API-mut matuersaat | Ordbogen (*nøgle*) | W4 |
| artikel | allaaserisaq | judgement; Ordbogen's *aviisimut ilanngutassiaq* is long | W2 |
| automatisk | nammineq | Ordbogen | W4 |
| avanceret | *nutaaliaasumik/sukumiinerusut* | judgement ("in more detail") | W1 |
| badge | ilisarnaat | ✓ Oqaatsit 1997 (kendetegn). NOT *nalunaaqutaq*, which is a clock | W2 |
| begrundelse | *peqqutaasoq/pissutaasoq* | Ordbogen (*peqqut*) | W1 |
| begrænset (privacy level) | killilik | Ordbogen | W1 |
| behandles (video) | suliarineqarpoq | Ordbogen *suliaraa* | W3 |
| behandlet af | *Sullissisoq* | morphology | W2 |
| behold / beholdt | Tigummiinnaruk / Tigummiinnarneqarpoq | Ordbogen (*beholde* → tigummiinnaruk), MT | W4 |
| behold opslag? | *Allagarsiussaq atatiinnarpiuk?* | web *Tigummiinnaruk* + morphology | M1 |
| beholdt af x (`reviewedby`) | X — name | web cModeration's dash form | M1 |
| bemærkning (moderatorens) | oqaaseqaat | Ordbogen | W4 |
| beskedanmodninger | *Nalunaaruteqarluni noqqaaneq* | judgement | M2 |
| beskæring / beskære (et billede) | qiorneq / qiorpaa | ✓ Ordbogen (beskære et billede → qiorpaa) | M2 |
| bestil (eksport) | piniaruk / piniarit | ✓ Ordbogen (bestille 2 → pisiariniarpaa; shortened) ⚠ | W2 |
| billede i af n, delt af x (a11y) | *X n-t ilaat i, name: siammarnera* | web's *N-t ilaat M* + *name: ilanngussaa* pattern | M1 |
| billedvisning (lightbox) | assinik takutitsineq | judgement | W3 |
| bindestreg / understreg | kittoraateeraq / ataatigut titarneq | Ordbogen; *understreg* built from *ataatigut titarpaa* | B |
| bio | *imminut ilisaritinneq* | judgement — "description of oneself" | W4 |
| blokering / blokeret / fjern blokering | *assersuineq/assersorneqarpoq/assersimajunnaarsiguk* | ⚠ built on MediaWiki's *Asseruk* | W2 |
| bogklub / støttegruppe / hobbygruppe / patientforening | *Atuakkerituut/tapersersoqatigiit/aliikkutallit/napparsimasut peqatigiiffiat* | Ordbogen roots | W1 |
| boligforening | *Ineqartut peqatigiiffiat/ineqartut peqatigiiffiii* | MT, judgement | W1 |
| bortvis / bortvist | Peersiguk / peersinneqarpoq | Ordbogen (*bortvise = peersippaa*) | W1 |
| bot / ai-bot | botti / AI-botti | loan | W2 |
| bot / botten | botti | loan, judgement | W1 |
| browser | browseri | ✓ Ordbogen | W2 |
| bruger-id | atuisup ID-a | morphology | W2 |
| brugerdefinerede | Nammineq (emojit) | judgement | W3 |
| brugerdefinerede emojis | *Atuisut namminneq emojiat* | judgement ("the group's own") | W1 |
| brugernavn | *Atuisup aqqa* | Ordbogen *atuisoq* + *ateq* | B |
| bryde en regel / hvilken regel er brudt | *malittarisassamik unioqqutitsineq/malittarisassaq sorleq unioqqutinneqarpa* | Ordbogen (*overtræde*) | W4 |
| bygget {when} | {when} sananeqarpoq | morphology | W4 |
| civilsamfund | *innuttaaqatigiit* | judgement | W4 |
| cover (label) / gruppens coverbillede | *saqqaani asseq* | brief's *qulaani asseq* | M1 |
| cover / coverbillede | *saqqaani asseq* | judgement ("the picture at the top"); dictionary has only the verb *cover = ulippaa* | W1 |
| coverbillede | *saqqaani asseq* | aligned with cGroupHeader | W3 |
| daglig opsummering | *ullormut eqikkaaneq* | Ordbogen (*opsummering = eqikkaaneq*) | W1 |
| data | paasissutissat | Ordbogen | W4 |
| data (er data, ikke tekst) | *paasissutissaavoq* | loan + -u- | B |
| del af x | Uunga ilaasut: X | judgement ⚠ | M1 |
| deltager (in a conversation) | peqataasoq / peqataasut | glossary reuse | W2 |
| deltager (rsvp yes) / kan ikke | Peqataavunga / Peqataasinnaanngilanga | glossary + morphology | W3 |
| deltager du? | *Peqataassavit?* | MT, ✓ | M1 |
| der er ingen opslag at vise endnu | Suli allagarsiussaqanngilaq | web feed.tsx | M1 |
| ingen opslag endnu — vær den første! (event discussion) | Suli allagarsiussaqanngilaq - siulliugit! | feed line + the reviewer's *siulliugit* | M1 |
| du kan tilmelde dig, når du er medlem af (én af grupperne / gruppen) bag begivenheden | Nalunaarniaruit eqimattani makkunani ataatsimi ilaasortanngorit / pisussap eqimattaanut ilaasortanngorit | built on *Nalunaarniaruit ilaasortanngorit* (joinToRsvp) | M1 |
| skriv et opslag (event discussion) | Allagarsiussamik allagit | pattern of *Oqaaseqaammik allagit* | M1 |
| detaljer | *Mikisualuit* | judgement | W3 |
| dine data | *Paasissutissat ilinnut tunngasut* | ✓ Ordbogen | W2 |
| dine fællesskaber | *peqataaffigisatit* | glossary | W1 |
| diskussion | oqallinneq | Ordbogen, MediaWiki | W1 |
| dit feed | *Saqqat* | web feed.tsx | M1 |
| dit for- og efternavn | *Atit naggatillu* | web profile reuse | M1 |
| døgn | ulloq unnuarlu | ✓ Ordbogen | W2 |
| e-mailadresse | e-mail | glossary loan; Ordbogen's *najugaq* is a postal address | W1 |
| eksperimenter pr. gruppe | *eqimmattani ataasiakkaani misiliinerit* | glossary *misiliutit* + morphology | W4 |
| eksport (data export) | zip-fili | judgement — Ordbogen's *eksport* is trade; the export IS a zip | W2 |
| eksport (dine data er klar) | *paasissutissat ilinnukartut piareerput* | cDataExport *Paasissutissatit* | B |
| eksporter csv | CSV aajuk | judgement — it downloads a file, so the glossary's *Aajuk* | W1 |
| ekstern tjeneste | kiffartuussivik avataaneersoq | Ordbogen (*tjeneste* = kiffartuussineq, *ekstern* = avataaneersoq) | B |
| emne (e-mail) | sammisaq | Ordbogen | W4 |
| emoji-kategorier | Kiinnat, Inuit, Pinngortitaq, Nerisassat imigassallu, Angalaneq sumiiffiillu, Sammisassat, Atortut, Ilisarnaatit, Erfalasut | Ordbogen; *Kiinnat* (faces) for Smileys and *Atortut* for Objects are judgement | W3 |
| en rigtig person | inuk piviusoq | judgement | W2 |
| endpoint / klient / integration / editor / server | *Naanera/sullitaq/ilanngutitaaneq/aaqqissuisoq/serveri* | loans (Ordbogen has *serveri*) | B |
| enhed (device) | *attaveqaat* | ✓ 1926/1927 dictionaries ("something in use"); ⚠ Ordbogen's *enhed* is only the unit-of-measure sense | W2 |
| erstattet af | -mik taarserneqassapput | ✓ Ordbogen | W2 |
| et par linjer om dig selv | *Ilinnut tunngasut naatsumik* | judgement | M1 |
| et tal fra 1 til 365 | Kisitsit 1-imit 365-imut | glossary hyphen rule | M1 |
| eventplanlægning | pisussanik pilersaarusiorneq | glossary *pisussaq* + *pilersaarusiorneq* (planning) | W1 |
| fane (ui tab) | *fane/fanet* | judgement — the dictionary's *fane* is a flag; "section" is what the tabs are | W1 |
| farezone | *mianersorfissaq/navianartoq* | judgement ("where one must be careful") | W1 |
| fastgjort (pinned post) | *nipputitsitaq* | ✓ Ordbogen (nipitippaa), back-translates "fastklæbet" | M2 |
| fastgør / frigør (pin menu, OSO-876) | *Nipputiguk / Kaanngartiguk* | morphology on *nipitippaa* (imperative; *-aajarpaa* = remove); back-translate "påklæb den" / "fjern … fastklæbet". Ordbogen's *fastgøre* = aalajangerpaa was passed over to stay with *Nipititaq* | M2 |
| kun gruppens administratorer kan fastgøre opslag | Eqimattat aqutsisuisa kisimik allagarsiussat nipitissinnaavaat. | modelled on the moderators-hide line, *aqutsisut* per glossary; back-translates "Ledere af gruppen alene kan påklæbe opslagene" | B |
| favoritgruppe (a11y) | eqimattat piukkunnerusat | glossary reuse | M1 |
| fed / kursiv / understreget | *erseqqissagaq/uingasoq/ataatigut titagaq* | Ordbogen (*pualasuunik naqinneqarpoq*, *uingasoq*, *ataatigut titarpaa*) | W3 |
| feedback | *utertitsivoq* | aligned with cFeedback | W3 |
| feedback (n.) / giv feedback | *Utertitsineq/utertitsiffiginninneq* | judgement — *isummersorpoq* "states one's opinion" (Inatsisartut usage: høringssvar = isummersuutit); Ordbogen's *suliap sunniutaanik malugi | W4 |
| fejlede | ajutoorpoq | glossary *Noget gik galt* | W1 |
| fejlfindingslog | *kukkunernut ujarliutit* | judgement ("records for error-hunting") | W1 |
| felt (form/api field) | immersugassaq | aligned with invitations.tsx *Immersugassat* | B |
| festival / konference / arrangement | festivaali / ataatsimiinneq / aaqqissuussaq | Ordbogen | W1 |
| filtrerede ord | *oqaatsit nermussat* | ✓ Ordbogen (filtrere → nakkartippaa) | W2 |
| filtype | filip suussusaa | groupDocuments | B |
| fjern favorit (swipe label) | *piukkunnerusaq peeruk* | glossary reuse | M1 |
| fjern mit svar | *Akissutiga peeruk* | glossary + morphology | M1 |
| flere handlinger / flere emoji | Iliuutsit allat / Emojit allat | glossary reuse (iliuutsit) | M2 |
| flere valg | *Toqqagassat arlaqarnerusut* | Ordbogen *arlallit* | W3 |
| flere valg / flere handlinger (a11y "more options") | toqqagassat allat / iliuutsit allat | judgement; the web's "Flere valg" is the poll sense | M1 |
| flyt op / flyt ned | Qummut nuuguk / Ammut nuuguk | web cGroupRules | M1 |
| flyt op / ned | qummut / ammut nuuguk | glossary *Nuuguk* | W1 |
| fodboldklub / løbegruppe / svømmeklub | arsaattartut / arpattartut / naluttartut | Ordbogen roots ("the footballers / runners / swimmers") | W1 |
| for n minutter/timer/dage/uger siden | minutsi(t) / nalunaaquttap akunnera(-i) / ulloq/ullut / sapaatip akunnera(-i) N matuma siorna | glossary pattern + ✓ Ordbogen nouns | M1 |
| forbindelse (network) | attaveqarneq (`Attaveqarnerit misissoruk`) | W-lanes' *Internetimut attaveqarnerit* | M2 |
| forespørgsel / anmodning (http request) | *Apeqquteqaat /qinugit* | glossary's *anmodning*; judgement to reuse it for the HTTP sense | B |
| forfatter (af opslag) | allattoq / allattup | judgement — "the writer"; Ordbogen has only *skribent* = allaatiginnittartoq | W4 |
| forhåndsvisning | siumoortumik takutitaq | judgement | W3 |
| forlad samtalen / forlader… | Oqaloqatigiinneq qimaguk / Qimanneqarpoq… | MT (qimappaa) | W2 |
| formatering | ilusilersuineq | judgement (*ilusilersorpaa* = shapes it) | W3 |
| fornavn(e) / efternavn(e) | *Ateq/naggat* | Ordbogen | W4 |
| forrige / næste (billede) | siulia / tullia | Ordbogen | W3 |
| forskningsenhed | ilisimatusarfik | Ordbogen (*forskning* → ilisimatusarneq) | W4 |
| forslag til personer | Inuit siunnersuutigineqartut | glossary reuse (siunnersuutit) | M2 |
| forsøg (for mange forsøg) | misileraanerit | judgement | W2 |
| fortryd | *Peqqissimigit* | judgement (*utertippaa* = brings it back) | W1 |
| fortsæt redigering | *allatat nangiguk* | morphology | W3 |
| fra / til (time range) | *mit/mut* | judgement | W2 |
| fuld skærm | Tamakkiisumik takutiguk | judgement, after W2's *Tamakkiisumik ammaruk* | M2 |
| fuld visning | tamakkiisumik | judgement | W2 |
| fuldt booket | inissaaruppoq ("has no places left") | Ordbogen *inissaq* + -erup-; judgement | W3 |
| funktion (under udvikling) | *atuuffissaq* | judgement — "possibility"; MT read *atorsinnaassuseq* as "correctness" | W4 |
| funktioner (features) | atuuffiit | ✓ Ordbogen (funktion → atorneq) ⚠ | W2 |
| fx / f.eks. | ass. | standard abbreviation of *assersuutigalugu* | W1 |
| fælles grupper | *Eqimattat ataatsimoorfiit* | W2's *ataatsimoorutigisaqarpoq* | M2 |
| færdig (done editing) | Naammassiuk | glossary (Afslut) ⚠ — Ordbogen also gives *inerpaa* | M1 |
| følg mine indstillinger | *inissiiffikka malikkit* | morphology | W2 |
| galleri (tab) | assit | judgement — the tab holds pictures and videos; Ordbogen's *gallerii* is a picture gallery/theatre balcony | W1 |
| galleri / vælg fra biblioteket | Assit / Assinit toqqaagit | judgement (the dictionary's *biblioteki* is a book library) | M2 |
| galleri-tilladelse | *Assinut isersinnaanera akueriuk* | MT morphology | M2 |
| genindlæs | *nuterteruk* | glossary *Nutarteruk* | B |
| genindlæs (siden) | qupperneq nutarteruk | glossary *Nutarteruk* + MediaWiki *qupperneq* (page) | W1 |
| genkende | ilisarivaa → ilisarisinnaanerulissavaatsit | Ordbogen | W4 |
| gensend / gensendt | *Nassiuteqqiguk/nassiuteqqinneqarpoq* | morphology (*-qqip-* again) | W1 |
| genåbn | Ammaqqiuk | morphology | W4 |
| giv adgang / fjern adgang (experiment grant) | *Ammaruk/matujuk* | judgement — "open it / close it" | W4 |
| godkend x / afvis x | *Akueriuk/itigartiguk* | glossary | M1 |
| gruppen er slettet | Eqimattat peerneqarput | morphology (plural agreement) | M1 |
| grupperegler | Eqimattat malittarisassaat | glossary | M1 |
| grænsen er n mb | Killissaa N MB | W3 *Killissaa* | B |
| grænsen er … | Killissaa … | Ordbogen *killik* | W3 |
| gør din profil færdig / udfyld din profil | Profilit naammassiuk / Profilit immersoruk | Ordbogen | W4 |
| gør x til admin? / gør til admin | X aqutsisunngortinniarpiuk? / Aqutsisunngortiguk | morphology (-nngortippaa) | M1 |
| handlinger (for dette opslag) | iliuutsit | Ordbogen *iliuuseq* | W3 |
| handlinger (menu) | iliuutsit | Ordbogen (*handling = iliuuseq*) | W1 |
| hej {name} | Aluu {name} | common Greenlandic greeting (loan); Ordbogen has none for *hej* | B |
| hele landet / hele danmark | Nuna tamakkerlugu / Danmark tamakkerlugu | Ordbogen | W3 |
| hemmelige grupper | *eqimattat toqqortat* | glossary *isertugaq* + -u- + -soq (*isertugaat* read as "the group's secrets") | B |
| hent (loading groups) | *aaneqarput* | Ordbogen *aavaa* | W3 |
| henvis til regel | malittarisassamut innersuussigit | Ordbogen (*anbefale*: innersuussivoq) | W4 |
| hjem (nav) | *Saqqaanut* | glossary *feed* = Saqqaa; Theta's home is the feed | W4 |
| hjemmeskærm | *saqqaa (isiginnaarutip saqqaa)* | ⚠ "the front" | W2 |
| hold (long-press) | tigummiuk | ✓ Ordbogen (tigummivaa) | M2 |
| identitet | kinaassuseq | Ordbogen | B |
| identitet / verificer din identitet | kinaassuseq / Kinaassutsit uppernarsaruk | Ordbogen | W4 |
| ignorere (roligt ignorere denne e-mail) | soqutigissanngilat | Ordbogen (*soqutiginngilaa*) | B |
| ignorér (button) | *Qaangiinnaruk* | judgement — "pass it over"; *soqutiginngilaa* has no natural imperative | W4 |
| indbakke (din indbakke) | *oqariartuutit / oqariartuutitit* | judgement | W2 |
| indhold (content) | imarisaq | glossary (*Imarisaanut pissigit*), cGroupAdmin; NOT *imaq* (the sea) | B |
| indhold til gennemgang (nav row) | Imarisaq misissugassaq | judgement | M1 |
| indrapportering | nalunaarutiginninneq | glossary reuse | W2 |
| indsæt (paste) | ikkuguk | judgement | W4 |
| info | paasissutissat | Ordbogen (*oplysning*) | W1 |
| ingen (no location chosen) | Soqanngilaq | ✓ Ordbogen (ingen → soqanngilaq) | M1 |
| ingen medlemmer hedder "x" | Ilaasortat "X"-mik ateqanngillat | web groups.ts pattern | M1 |
| ingen resultater for “x” | *"X"-imi soqanngilaq* | morphology; keeps the query uninflected | W4 |
| ingen tale registreret | *Oqaluttumik malussartoqanngilaq* | Ordbogen | W4 |
| installer | Ikkussoruk | ✓ Ordbogen (ikkussorpaa, indoor sense) | W2 |
| instruks | ilitsersuut | ✓ Ordbogen | W2 |
| instruktioner | ilitsersuutit | Ordbogen | W1 |
| interessegruppe | *soqutigisaqaqatigiit* | Ordbogen (*soqutigisaq*) + *-qatigiit* | W1 |
| interesserede (n) | Soqutiginnittut (N) | web events.ts | M1 |
| interesseret (rsvp) | Soqutigaara ("I'm interested in it") | Ordbogen *soqutigaa* | W3 |
| interesseret / interesserede (n.) | soqutiginnittoq / soqutiginnittut | Ordbogen | W3 |
| internetforbindelse | *internettimut attavik* | judgement | W4 |
| invitationslink | *linki qaaqqusissut* | compound of two glossary words | W1 |
| ja tak / ikke nu | *Aap, qujanaq/maannakkuunngitsoq* | judgement | W2 |
| kalender (tab) / åbner kalendervisningen på nettet | Ullorsiutit / Ullorsiutit nittartakkami ammarpai | glossary | M1 |
| kalenderfilen kunne ikke laves | Ullorsiutinut fili pilersinneqarsinnaanngilaq | morphology | M1 |
| kamera | assiliissut | ✓ Ordbogen (2003) | M2 |
| kanaler (push/email) | kanalit | glossary reuse | W2 |
| kassér (discard) | *igiguk/igikkit* | Oqaasersiorfik *igippaa*; aligned with cFeedback | W3 |
| kassér (feedback) | *igiguk* | judgement — "throw it away"; Ordbogen's *kasiilerpaa* is for rejects | W4 |
| kl. (hour option) | nal. | ✓ Ordbogen abbreviation | W2 |
| kl. (klokken) | nal. | common Greenlandic notice usage (*nalunaaqutaq*) | W3 |
| kl. (time) | nal. | W2's choice, reused | M1 |
| kl. hh.mm | nal. hh.mm | W3 *nal.*, ICU `kl-GL` uses `14.05` | B |
| kladde, gem som kladde | Kladditut toqqoruk | glossary (kladdi) | M2 |
| klokken / minut (poll time picker) | *Nalunaaqutaq/minutti/minutsit 15-it qaangiuppata* | ✓ Ordbogen | M2 |
| knap | attataasaq | Ordbogen | B |
| knib (to zoom) | *pussuguk* | ✓ Ordbogen (knibe → pussuppaa; finger → inuaq, pl. inussat) | M2 |
| kode | kodi | Ordbogen | B |
| kolonne | spalti | ✓ Ordbogen | W2 |
| kommende (begivenheder) | *pisussat* | Ordbogen (*aggersoq*) | W3 |
| kommende / tidligere (begivenheder) | *pisussat/pisimasut* | Ordbogen | W1 |
| kommende begivenheder | *pisussat* | W3 | B |
| kommenter (v.) | Oqaaseqarit | morphology, MT | W3 |
| kommenterede | *-mut/nut oqaaseqarpoq* | W3 *Oqaaseqarit* | B |
| kommer snart | qanittukkut pissaaq | judgement | W2 |
| kommune | kommuuni | Ordbogen | W1 |
| kompakt tilstand | *eqimalluinnarneq/eqimalluinnartut* | ✓ Ordbogen (kompakt) ⚠ | W2 |
| konflikt | *Aaqqiagiinnginneq* | Ordbogen | B |
| kontakt en administrator | aqutsisumut saaffiginnigit | Ordbogen *saaffiginnippoq* | B |
| kopi (gemt ved anmeldelse) | *assinga* | Ordbogen | W4 |
| kopierer invitationens link (a11y) | *Qaassusissummut innersuussut assilivaa* | morphology | M1 |
| kort (map) | nunap assinga | glossary | W1 |
| kræver godkendelse | akuersissummik piumasaqarpoq | MT morphology | W1 |
| kun gruppens administratorer kan … | eqimattat aqutsisuisa kisimik …-sinnaavaat / -sinnaapput | dmsReport *Eqimattat aqutsisuisa … kisimik* | B |
| kunne ikke blive medlem | *Ilaasortanngorsinnaanngilaq* | morphology | M1 |
| kvalitet | pitsaassuseq | ✓ Ordbogen | W2 |
| linje (et par linjer) | titarnerit marlussuit | Ordbogen (*linie*), MT | W4 |
| linjeskift | *titarnertaap tullianut nuuppoq* | Ordbogen *linie* = titarneq | W3 |
| liste | allattorsimaffik | Ordbogen (*allattuiffik*) | W1 |
| listevisning / kalendervisning | *allattorsimaffimmiittut/ullorsiutiniittut* | Ordbogen *listi* + -tut; judgement | W3 |
| logger ind… | Isertinneqarputit… | morphology — "you are being let in" (*isertippaa*), parallel to *Toqqorneqarpoq…* | W4 |
| login (siden) / gå til login | *iserfissaq/iserfissamukarit* | Sullissivik | W4 |
| lukkede grupper | eqimattat matoqqasut | glossary | W2 |
| lydfiler | nipinik filit | glossary | W2 |
| lydløs | nipaatsoq | Ordbogen (*nipaappoq*) | W1 |
| læst | atuarneqartoq | morphology (ulæst = atuarneqanngitsoq, W2) | M2 |
| mappen (a11y "du er i mappen x") | Mappimiipputit: X | morphology | M1 |
| mapper, omdøb, flyt og udskift filer | *Mappit, atseqqitaq, nuussineq filinillu taarsiineq* | glossary nouns ⚠ | M1 |
| marker alle som læst | Tamaasa atuarneqareersutut nalunaaqutsikkit | MT morphology (*nalunaaqutserpaa*) | W4 |
| markering / markeret (flag) | nalunaaqutsiineq / nalunaaqutserneqartoq | Ordbogen (*markere = nalunaaqutserpaa*) | W1 |
| markér som behandlet? | Suliarineqareersutut nalunaaqutserniarpiuk? | web + morphology | M1 |
| markér som … | …-tut nalunaaqutseruk | ✓ Ordbogen (markere → nalunaaqutserpaa) | W2 |
| match (søgning) | naapertuuttut | judgement | W1 |
| med henvisning til regel n | malittarisassaq N (…) innersuussutigalugu | aligned with cModeration *innersuussigit* | B |
| medier (outlets) | tusagassiuutit | Ordbogen (*tusagassiaq*) | W3 |
| medier / danske medier | tusagassiuutit / Danmarkimi tusagassiuutit | ✓ Ordbogen | W2 |
| medlem af gruppen (skal være) | eqimattani ilaasortaassaatit | MT morphology, W3 *eqimattani ilaasortaanngilatit* | B |
| medlem siden {date} | Ilaasortaalerpoq {date} | judgement — avoids inflecting a formatted date | W4 |
| medlemmer og roller | *ilaasortat atuuffiillu* | web's *Ilaasortat & inissisimaffiit* | M1 |
| medlemskab (section) | Ilaasortaaneq | glossary | M1 |
| megapixel | megapixelit | loan | B |
| menu (a11y) | Menu | web reuse; Ordbogen's screen sense is *periarfissat* | M1 |
| mest aktive | ingerlatsinerpaat / (opslag) sammineqarnerpaat | morphology | W4 |
| mikrofon / browserindstillinger | mikrofoni / browserit inissiffissai | Ordbogen + glossary | W4 |
| miljø (dette miljø) | uani ("here") | judgement — *avatangiisit* is the natural environment | B |
| mislykkedes | Ajutoorpoq | glossary | W3 |
| mitid-forløbet er udløbet | MitID-ikkut uppernarsaanerit atorunnaareerpoq | web's *atorunnaareerpoq* (udløbet) ⚠ | M1 |
| mitid-vinduet | MitID-ip igalaasaa | ✓ Ordbogen (vindue, på en computer → igalaasaq) | M1 |
| modellen | modeli | loan | W1 |
| moderering | nakkutilliineq | from the glossary's *nakkutilliisoq* | W1 |
| modereringstilstand | nakkutilliinerup ilusaa | judgement ("the form of the supervision") | W1 |
| modtager | tigusisussaq | ✓ Oqaatsit 1997, Greenlandic-English 2018 | W2 |
| måneder | *januaari … decembari — only inside a sentence, inflected (aggustimi 2025-mi); a date on its own is Danish: 2. okt. 2026* | Ordbogen + ICU kl-GL | W3 |
| n match | Naapertuuttut N | web groups.ts | M1 |
| n nye (unread badge) | nutaaq 1 / nutaat N | morphology | M1 |
| n venter på gennemgang | Misissugassat N | web reuse (nothingPending → Misissugassaqanngilaq) | M1 |
| nabolag | eqqaamiut | Ordbogen (*nabolag = eqqaq*; *eqqaamiut* = the people around) | W1 |
| navngiv / ret navnet | atseruk / atia allanngortiguk | ✓ Ordbogen (atserpaa) | W2 |
| nogen (an actor with no name) | Arlaat | Ordbogen *arlaat* ("one of them"); judgement | B |
| note (moderator) | nalunaarsugaq | Ordbogen | W4 |
| note (valgfri note) | *allagaaraq* | judgement | W2 |
| notifikationer slået fra | *Nalunaarutit qaminngapput* | morphology | W2 |
| nulstil adgangskode / nulstillingslink | *isissutissaq atorunnaarsiguk/isissutissamik atorunnaarsitsinermut linki* | judgement — *nutaanngortippaa* (renews it, DGO 1871/1926); Ordbogen's *aallaqqaataanit … aaqqippaa* is a stopwatch reset | W4 |
| nyhed / nyheder | nutaarsiassaq / nutaarsiassat | Ordbogen, KNR | W3 |
| nyheder | Nutaarsiassat | Ordbogen, KNR | W4 |
| nævn (mention) | *taaguk/taakkit, arlaannik taasigit* | ✓ Ordbogen (taavaa = nævner ham) ⚠ MT reads *taakkit* as another verb | M2 |
| nævnte dig | *illit taavaatit* | Ordbogen (*omtale* → oqaatigaa); *taasivoq* also means "votes" (cPolls *Taasigit*), so avoided | B |
| nøgle (api/idempotency key) | matuersaat | Ordbogen; aligned with adminFeedback *API-mut matuersaat* | B |
| offentlig (badge) | TAMANUT AMMASOQ | glossary, upper-cased as the Danish | M1 |
| ofte brugt | *Akulikitsumik atugaasoq/atugaasut* | ✓ Ordbogen (ofte → akulikitsumik) | M2 |
| og n andre | aamma allat N / aamma alla 1 | Ordbogen | B |
| om (tab) | pillugu | MediaWiki | W1 |
| omdøb | Atseqqikkiuk | glossary | W1 |
| omtale / omtaler | *eqqartuineq/eqqartorpaa/eqqartorneqarnerit (taaneqarnerit)* | ✓ Ordbogen (nævne → taavaa) | W2 |
| omtaler (@) | taaneqarnerit | Ordbogen (*omtale = taavaa*) | W1 |
| opdateret | nutarterneqarpoq | glossary *Nutarteruk* | B |
| opdatering (ota update id) | nutarterineq ⚠ | built on nutarterpaa; the dictionary's phrase is far too long | M2 |
| opret et opslag i gruppen (a11y) | Eqimattani allagarsiussamik pilersitsigit | glossary pattern | M1 |
| opret invitationslink? | *linkimik qaaqqusissummik pilersitsiniarpit?* | web's *Qaaqqusissut-innersuut* + morphology | M1 |
| opret og del | *Pilersiguk siammarterlugulu* | morphology (contemporative -lugu + -lu) | M1 |
| oprettet af (label) | Pilersitsisoq | web events.ts | M1 |
| optag / optag igen / optager… | Immiussigit / Immiuseqqigit / Immiussivoq… | Ordbogen (*immiuppaa* = records), MT | W4 |
| ord / ordliste | *oqaaseq/oqaatsit allattorsimaffiat* | Ordbogen | W3 |
| ordliste | oqaatsit allattukkat | Ordbogen | W1 |
| originale videoer | videot piviusut | judgement | W2 |
| overgruppe: x | Eqimattat pingaarnerit: X | glossary | M1 |
| overgruppen x (admin i) | Eqimattat pingaarnerit X: aqutsisoq | glossary (eqimattat pingaarnerit) | M2 |
| parameter | *Uuttuut* | loan; Ordbogen has nothing | B |
| pause (audio) | *Unikkallarneq* | Ordbogen *unikaallappoq* (takes a little break) + causative | W3 |
| pause (video) | *Unikkallartiguk* | Ordbogen has *unillatsiarneq* (a short pause); causative imperative built on it | M2 |
| permanent link | *linki ataavartoq* | MediaWiki | W1 |
| person / personer | inuk / inuit | Ordbogen | W1 |
| persona | *kinaassuseq* | judgement ("its identity") | W1 |
| personen kunne ikke udelukkes | Inuk asserneqarsinnaanngilaq | morphology | M1 |
| placering | *inissiiffik* | glossary *sted* | W4 |
| plads (i en begivenhed) | inissaq / inissat | Ordbogen | W3 |
| populært | *nuannarineqarnerpaaq/nuannarineqarnerpaat* | Ordbogen | W1 |
| postnummer / postnumre | postnormu / postnormut | Ordbogen | W1 |
| privatlivspolitik (link) | Theta-p namminermut paasissutissat pillugit politikkia | glossary | W2 |
| problem | ajornartorsiut | Ordbogen, Oqaatsit 2018 | W3 |
| procent | procenti | loan | M2 |
| profilbillede | profilimi asseq | W3 | B |
| profilbillede / coverbillede | *Profilip assitaa / saqqaani asseq* | judgement — "the picture at the top" for cover | W4 |
| profilkort | profilip allagartaa | judgement | W4 |
| profilsynlighed | *Profilimi takussaassuseq* | ✓ Ordbogen (synlig → takussaasoq) | W2 |
| ramme (crop frame) | sinaakkut | ✓ Ordbogen | M2 |
| reagerede på | *mut/nut qisuariarpoq* | glossary *qisuariarneq*, intransitive so the actor stays uninflected | B |
| reageret | Qisuariarpunga | MT morphology | W3 |
| redigeret | aaqqissorneqarpoq | MT morphology | W3 |
| referater | imaqarniliat | glossary | W1 |
| region | nunap immikkoortua | judgement (Ordbogen *nunap ilaa*) | W1 |
| region / kommune / postnummer | *Nunap immikkoortua/kommuni/allakkeriviup ilisarnaataa* | Ordbogen 2003 (*kommune*, *postnormu*) | W3 |
| regler n/max | Malittarisassat N/max | glossary | M1 |
| reserveret | inniminnerneqarpoq | Ordbogen (*reservere* → inniminnerpaa) | B |
| resultat | *inernera* | Ordbogen | W3 |
| roadmap: værktøjer / roller / eksport | *atortut/atuuffiit/avammut nuussineq* | judgement | W4 |
| rollen blev ikke ændret | *atuffia allanngortinneqanngilaq* | web's *inissisimaffik* for role | M1 |
| ryd | Peeruk | MT | W3 |
| ryd søgningen «x» | Ujaasineq «X» peeruk | glossary | M1 |
| sag (feedback item) | suliassaq | Ordbogen | W4 |
| sat op (configured) | *aaqqissuussaavoq* | aligned with adminFeedback *aaqqissuunneqarsimanngilaq* | B |
| se x i medlemmer og roller (a11y) | *ataani takukkit x ilaasortat atuuffiillu* | judgement | M1 |
| sekund | *issanneq/issannerit* | Ordbogen (*sekundilersuut*) | B |
| sendt (status) | nassiunneqareerpoq | morphology, mirrors *Toqqorneqareerpoq* | W1 |
| sendt {date} (a11y) | nassiunneqarpoq {date} | web reuse | M1 |
| server | serveri (`serverimut`) | loan | M2 |
| sikkerhed | isumannaassuseq | glossary | W2 |
| skift (adgangskode) | taarseruk | ✓ Ordbogen (erstatte → taarserpaa) | W2 |
| skift til x? / skift | Uunga allanngortinniarpiuk: X? / Allanngortiguk | judgement ⚠ | M1 |
| skriv noget… | *Allagit* | MT / judgement | M1 |
| skriv videre | *Allannerit nangiguk* | MT morphology | W4 |
| slet :code: / :code: fjernes fra gruppen | :code: peeruk / :code: eqimattanit piiarneqassaaq | glossary | M1 |
| slip (filerne) | iperakkit | Ordbogen (*slippe = iperarpaa*) | W1 |
| slug / id / issue / bot / persona | left as is (hyphenated when inflected: slug-imilluunniit, id-imut, bot-ip) | rule from the glossary for product names | W4 |
| slå anonymt fra | Ateqanngitsuujunnaarit | morphology | W3 |
| slå lyd til / fra, lydløs | *Nipi ikiguk/nipi qamiguk/nipaqanngitsoq* | ✓ Ordbogen (nipi; ikippaa/qamippaa as W2 used for notifications) | M2 |
| slå notifikationer til / fra | Nalunaarutit ikikkit / qamikkit | ✓ Ordbogen (ikippaa / qamippaa, a switch) | W2 |
| slå op (publish) | Saqqummiuguk | web precedent (*saqqummiuguk* in cComposer) | M2 |
| slå til / slå fra | Ikikkiuk / Qamikkiuk | Ordbogen (*ikippaa* / *qamippaa*) | W4 |
| spam / anmeld for spam | *spam/spamitut nalunaarutigiuk* | ⚠ loan, "report about spam" | W2 |
| spam-anmeldelser | *Spam-imik nalunaarutiginninnerit* | glossary *nalunaarutiginninneq* + loan *spam* | W1 |
| sportsforening | timersoqatigiiffik | Ordbogen | W1 |
| spring over / næste | *Qaangiinnaaruk/tullianut* | Ordbogen (*næste = tulleq*), judgement | W1 |
| spørgsmål | apeqqut | Ordbogen | W3 |
| spørgsmålet / reglen findes ikke længere | *Apeqqut/malittarisassaq atorunnaarpoq* | web decisions' *pijunnaarpoq* | M1 |
| standard (emojis) | *nalinginnaasoq/nalinginnaasut* | Greenlandic-English 2018 | W3 |
| standard (nulstil til) | nalinginnaasoq | judgement | W1 |
| standardsvar | akissut nalinginnaasoq | judgement | W2 |
| statistik | *kisitsisinngortitaq/kisitsisinngortat* | judgement — Ordbogen has *statistiki*, MediaWiki *Kisitsisinngorlugit paasissutissat*; "the figures" is short and clear | W1 |
| status | Killiffik | W2's choice, reused | M1 |
| status (tjekker status) | killiffik | ✓ Oqaatsit 1997 | W2 |
| stemmebesked | *Nipilimmik oqariartuut* | judgement — "message by voice" | W4 |
| stemmer (n., count) | taasineq 1 / taasinerit n | Ordbogen | W3 |
| stille timer | *Akunnerit nipaatsut* | W2 | M2 |
| stryg (swipe) | sanimut tagiaruk | ✓ Ordbogen (stryge → tagiarpaa "strokes it") ⚠ | M1 |
| største / nyeste | annerpaat / nutaanerpaat | Ordbogen (*størst* = annerpaaq) | W1 |
| support | *Ikiuut* | loan | W2 |
| suspender / suspenderet | *Tunuartiguk/tunuartitaavoq/utaqqiisaagallartumik* | Ordbogen (*suspenderer ham = tunuartippaa*, *midlertidig = utaqqisaannaagallartoq*) | W1 |
| svarede på | *-mut/-nut akivoq* | Ordbogen | B |
| synes godt om (like) | Iluaraara ("I like it") | Ordbogen (*lide 2*: iluaraa) | W3 |
| synkronisér med linear | *Linear-imik nutarteruk* | judgement — "update from Linear"; Ordbogen only has clocks/films | W4 |
| synlighed | *takussaaneq* | derived from Ordbogen *takussaasoq* (visible) | W1 |
| så ved andre, hvem de skriver med | *taava allat kinaanerit takussavaat* | judgement ("then others will know who you are") | M1 |
| søg efter medlemmer… (group tab) | Ilaasortanik ujarlerit... | web cMembers (admin screen keeps web's *ujaasigit*) | M1 |
| tag et billede | Assiliigit | ✓ Ordbogen (assilivoq), morphology | M2 |
| tegn (character) | naqinneq / naqinnerit | Ordbogen (*bogstav*), aligned with auth.tsx | B |
| tegn (characters) | naqinnerit | ✓ Ordbogen (edb) | W2 |
| tegn (i en adgangskode) | naqinneq / naqinnerit | Ordbogen (*bogstav*) | W4 |
| tekst / stemme (mode) | Allagaq / Nipi | Ordbogen | W4 |
| tekststørrelse | allakkat angissusaat | ✓ Ordbogen | W2 |
| telefon | oqarasuaat | ✓ Ordbogen | W2 |
| tema lys / mørk / system | qaamasoq / taartoq / systemi | glossary + loan | W2 |
| tidligere (begivenheder) | *pereersut* | Ordbogen (*qaangerpaa* = passes it); judgement | W3 |
| tidspunkt | piffissaq | ✓ Ordbogen | W2 |
| tidszone | nalunaaqutaqatigiissoq | Ordbogen | B |
| til (banned until) | Tikillugu | web reuse | M1 |
| til gennemgang (section) | Misissugassat | same | M1 |
| tilføj til kalender | Ullorsiutinut ilanngukkiuk | glossary | W3 |
| tilføjet / ændret / fikset (changelog) | Ilanngunneqartut / Allanngortinneqartut / Aaqqinneqartut | morphology | W4 |
| tilhører en anden bruger | atuisup allap pigaa | Ordbogen *pigaa* | B |
| tilladt | akuerisaq | Ordbogen | W1 |
| tillid | tatiginninneq | ✓ Ordbogen | W2 |
| tilmelder… / joining | Ilaasortanngortinneqarpoq… | morphology | W1 |
| tilmeldt (enhed) | nalunaarsorneqarsimasoq | ✓ Ordbogen (tilmelde) | W2 |
| tilpasset | *tulluarsagaq* | judgement | W1 |
| tilpasset (custom preset) | Naleqqussagaq | MT + web precedent (*naleqqussaruk* = tilpas) | M2 |
| time (hour) | nalunaaquttap akunnera / akunneri | Ordbogen; W3 used the loan *tiimi* in compact form — pick one | B |
| titel | *Taaguut/taaguuseruk* | glossary | W1 |
| to-faktor-godkendelse | marlunnik uppernarsaaneq | ⚠ | W2 |
| tom (mappe) | imaqanngilaq | Ordbogen | W1 |
| transskribér / transskriberer | Allagaanngortiguk / allagaanngortinneqarpoq | judgement — "turn into text" | W4 |
| transskription | *Allaqqiineq* | loan ⚠ | W2 |
| tryg | ernumananngitsoq | Ordbogen (*trygge omgivelser*) | W4 |
| tryk for at prøve igen | *Misileeqqinnissaq tooruk* | web reuse (tooruk) | M1 |
| træk ned for at prøve igen | *Misileeqqinniarlutit ammut nusuguk (ammoortiguk)* | MT (atimut/ammut + nusuppaa) ⚠ | M1 |
| udeluk / udelukket (ban) | *Mattuguk/mattussaavoq; qaqugumulluunniit =atajuartussamik* | MediaWiki *Asseruk* (block) + Ordbogen *permanent = atajuartoq* | W1 |
| udeluk / udelukket fra ventelisten | *Mattuguk/Utaqqisunit mattunneqarpoq* | glossary *Bloker* reused; Ordbogen's *ilaatinngilaa* has no clean imperative | W4 |
| udelukket fra | *-nit mattunneqarpoq* | aligned with groupsAdmin2 | B |
| udelukket fra ventelisten | *Utaqqisunit mattunneqarpoq* | web cAdmin reuse (the code sends m.da anyway) | M1 |
| udfyld din profil | Profilit immersoruk | web profile reuse | M1 |
| udgives (post) | saqqummiunneqassaaq | Ordbogen *udgive* → saqqummersippaa / saqqummiuppaa | W3 |
| udskift / udskifter | Taarseruk / taarserneqarpoq | Ordbogen (*udskifte = taarserpaa*). NOT *taarsiguk* (= darken it) | W1 |
| udvid / minimér | *allisiguk / millisiguk* | ✓ Ordbogen (allivaa, millisippaa edb) | W2 |
| ugedage | sapaat, ataasinngorneq, marlunngorneq, pingasunngorneq, sisamanngorneq, tallimanngorneq, arfininngorneq | Ordbogen + ICU kl-GL | W3 |
| ugyldig | atorsinnaanngitsoq ("unusable") | aligned with web lanes (*Qaaqqusissut atorsinnaanngitsoq*) | B |
| ukendt | Ilisimaneqanngitsoq | Ordbogen | W3 |
| ulæst | atuarneqanngitsoq | ✓ Ordbogen | W2 |
| ulæst(e) | atuarneqanngitsoq / atuarneqanngitsut | Ordbogen | W4 |
| upload fejlede / kunne ikke uploade x | *X ikkunneqarsinnaanngilaq* | glossary *ilisiuk* passive | W4 |
| uventet fejl | kukkuneq ilimaginngisaq | ✓ Ordbogen | W2 |
| valgfri(t) | (piumagaanni) | judgement ("if wanted") | W1 |
| valgfrit | (piumagaanni) | aligned with W-lane cGroupRules; cFlag used *(pisariaqanngitsoq)* — merge one | W3 |
| valgfrit (optional) | (pisariaqanngitsoq) | judgement — "not required"; Ordbogen has *nammineq qinigassaq* | W4 |
| valgmulighed | qinigassaq | Ordbogen | W3 |
| vedhæft fil | Fili ilanngukkiuk | glossary reuse (ilanngussaq) | W2 |
| vedhæftningsvælgeren (luk vedhæftning) | *Kakkiussivik* | coined, -vik on ilanngussaq | M2 |
| velkommen tilbage | Tikilluarit | judgement — no idiomatic "welcome back" found; MT gave nonsense | W4 |
| velkomsthilsen | tikilluaqqusissut | Ordbogen root (*tikilluaqquneqarpoq*) | W1 |
| venstre / højre | saamimmut / talerpimmut | Ordbogen | W3 |
| venteliste / tilmeld ventelisten | *Utaqqisut allattorsimaffiat/utaqqisutut nalunaarit* | Ordbogen (*utaqqisunut allappaa*) + glossary *Nalunaarit* | W4 |
| ventende (badge "3 venter") | utaqqisut | W2 | M2 |
| ventende / afventende | utaqqisut | Ordbogen (*utaqqivoq*) | W1 |
| venter (queued) | utaqqivoq | Ordbogen | W1 |
| venter på godkendelse | akuerineqarnissamik utaqqivoq | Ordbogen *godkendelse* = akuersissut; verbal form by MT morphology | B |
| verificering mislykkedes | Uppernarsaaneq iluatsinngilaq | web verify.ts | M1 |
| viderestiller til | -mut ingerlateqqinneqarputit | morphology | W2 |
| vil du acceptere invitationen? | Qaaqqusissut akuerissaviuk? | morphology | W4 |
| villavej / opgang | *aqqusineq/isertarfiit* | Ordbogen | W1 |
| vis mindre | Naatsunngortiguk ("shorten it") | judgement | W3 |
| visningsnavn | ateq takutinneqartartoq | judgement | W2 |
| vælg et andet billede | Assimik allamik toqqaagit | web *Assimik toqqaagit* | M1 |
| værdi | *nalinga/nalingat* | Ordbogen | B |
| værktøj / værktøjssvar | *sannat/sannatip akissutaa* | ✓ Ordbogen | W2 |
| værktøjer | *sannatit* | MediaWiki *toolbox* | W1 |
| x anmeldte y | X-p/-ip Y nalunaarutigaa | web dmsReport's -p/-ip branch | M1 |
| x i alt | X katillugit | web cMembers | M1 |
| {n} i alt | {n} katillugit | judgement | W4 |
| åben / løst / ignoreret | Ammasoq / Naammassisaq / Soqutiginngisaq | Ordbogen (*løse* → naammassivaa, *ignorere* → soqutiginngilaa) | W4 |
| åbent (link) | tamanut ammasoq / ammasoq | glossary *offentlig* | W1 |
| åbn | Ammaruk | Ordbogen | W1 |
| åbner formularen på nettet | Immersugassaq nittartakkami ammarpaa | web invitations' *immersugassat* | M1 |
| åbner x (a11y hint: opens the …) | X ammarpaa | ✓ Ordbogen (ammarpaa), judgement for the hint form | M1 |
| ændringen blev ikke gemt | Allannguut toqqorneqanngilaq | morphology | M1 |
| ændringer | allannguutit | Ordbogen | W3 |

### Where two lanes chose differently

The first form is what the messages now use in that lane's files; the second
is the other lane's. Pick one and apply it everywhere.

| Danish | one lane | the other |
|---|---|---|
| begrundelse | peqqutaa (W1) | pissutaasoq (W2) |
| farezone | mianersortariaqarfik (W1) | ulorianartut (W2) |
| begrundelse | peqqutaa (W1) | pissutaa (W3) |
| avanceret | sukumiinerusumik (W1) | Sukumiinerusut ("more detailed") (W3) |
| enhed (device) | atortoq (W2) | atortoq / atortutit allat (W4) |
| begrundelse | peqqutaa (W1) | peqqut / peqqutaa (W4) |
<!-- terms-added:end -->

## Strings added after the translation (2026-09-29, unreviewed)

Built from the terms above, not from new vocabulary: *X aanneqarpoq…* (as
`groups.loadingGroup`), *X-mut uterit* (as `groups.backToGroup`),
*…-tut nalunaaqutseruk* (as `notifications.markUnread`).

| Danish | Kalaallisut |
|---|---|
| Indlæser afgørelse / samtale / begivenhed / diskussion / dokument / opslag… | *Aalajangiineq/Oqaloqatigiinneq/Pisussaq/Oqallinneq/Allagaat/Allagarsiussaq aaneqarpoq...* |
| Indlæser notifikationer | *Nalunaarutit aaneqarput...* |
| Tilbage til begivenheden | Pisussamut uterit |
| Tilbage til Indhold & moderering | *Imarisamut/nakkutilliinermut uterit* |
| Markér som læst | Atuarneqartutut nalunaaqutseruk |
| Kun for medlemmer af X / Kun for medlemmer | X: ilaasortanut kisimi / Ilaasortanut kisimi |
| For at se begivenheden skal du tilmelde dig gruppen X. | Pisussaq takuniarlugu eqimattanut X ilaasortanngorit. |
| For at se begivenheden skal du være medlem af mindst én af følgende grupper: | Pisussaq takuniarlugu eqimattani makkunani minnerpaamik ataatsimi ilaasortaasariaqarputit: |

## Strings added for the side menu (2026-09-30, unreviewed)

Built from the terms above: *tamarmik* ("all of them") on the nouns the menu
already uses, as `cGroup.showAllGroups` does with *tamaasa*.

| Danish | Kalaallisut |
|---|---|
| Alle grupper | Eqimattat tamarmik |
| Alle begivenheder | Pisussat tamarmik |
| Hovedmenu (the menu's name for a screen reader) | Menu |
| Admin (the button on a group you moderate) | Aqutsineq |
| Administrer {gruppe} (the button's spoken name) | Aqutsineq: {gruppe} |
| Administrer {gruppe}, {n} venter (the button's spoken name when something is waiting) | Aqutsineq: {gruppe} ({n}) |

## Strings added for reordering the side menu (2026-10-01, unreviewed)

Built from the terms above: *Qummut / Ammut nuuguk* (flyt op / ned),
*Naammassiuk* (færdig), *atuarneqanngitsut* (ulæste, as `cChat.unread`), and
*qulleq* / *allerleq* (the top / bottom one) for øverst / nederst.

| Danish | Kalaallisut |
|---|---|
| Ændr rækkefølgen | Tulleriiaarnera allanngortiguk |
| Færdig | Naammassiuk |
| Flyt {gruppe} (the handle's spoken name) | Nuuguk: {gruppe} |
| Træk for at flytte, eller klik for flere muligheder | Nuukkumallugu nusuguk, imaluunniit periarfissanut allanut tooruk |
| Flyt øverst / op / ned / nederst | Qullermut / Qummut / Ammut / Allermut nuuguk |
| {gruppe} er flyttet til plads {i} af {n} (read out after a move) | {gruppe} nuunneqarpoq: {i}/{n} |
| {n} ulæste (the picture's badge, read out) | Atuarneqanngitsut {n} |
| Tilbage til {gruppe} (the link at the top of a group's admin pages on a phone) | Uterit: {gruppe} |
| Gruppens sider (the name of a group's tab row, read out) | Eqimattap qupperneri |
| Vis begivenheder (the name of the Kommende/Tidligere switch, read out) | Pisussat takutikkit |
| {n} venter (what is waiting, read out on Administration ›) | {n} utaqqisut |
| Visning (the name of the list/calendar switch on Begivenheder, read out) | Takutitsineq |
| Administration (the name of the site admin's own menu: Dashboard, Feedback log) | Aqutsineq |
| Ny gruppebesked (Ny besked opened from a group card) | Eqimattamut oqariartuut nutaaq |
| Sortér grupper (Aktive / Største / Nyeste, for a screen reader) | Eqimattat tulleriiaakkit |
| Rækkefølgen blev ikke gemt (Grupper in the app) | Tulleriiaarneq toqqorneqarsinnaanngilaq. Misileqqiuk. |
| Udforsk begivenheder (the heading of /begivenheder) | Pisussat misissukkit (after "Eqimattat misissukkit", Udforsk grupper) |
| Mine (the Alle / Mine toggle on the app's Begivenheder tab) | Pisussakka (after "Eqimattakka", Mine grupper) |
| Linket er klar — tryk igen for at dele det (Invitér, when the group's first link was just made) | Innersuut piareerpoq — siammarterniarlugu tooqqeqqiguk |
| Send en invitation til {gruppe} (heads the share drawer for a group's invitation link) | {gruppe}-mut qaaqqusissut nassiuguk |
| Ingen forbindelse — viser det sidst hentede (the app's toast, offline; OSO-1068) | Attaveqanngilaq — toqqorneqarsimasut takutinneqarput (judgement: *toqqorneqarpoq* + *takutiguk*, for the next review) |
| Ikke gemt på telefonen (a page the app has not kept, offline) | Oqarasuaammi matumani toqqorneqanngilaq |
| Du er offline, og det her har appen ikke hentet før. Det kommer frem, når du er online igen. | Attaveqanngilaq, una suli aaneqanngilaq. Takutinneqassaaq attaveqaqqikkuit. (judgement, for the next review) |
| Du ser det, appen sidst hentede. Nyt kommer frem, når du er online igen. (the profile's offline card) | Toqqorneqarsimasut takutinneqarput. Nutaat takutinneqassapput attaveqaqqikkuit. (judgement, for the next review) |

## Strings added for the Nyheder tab (2026-10-20, unreviewed)

`experiments/news/messages.ts` and the Eksperimentelt card (`settings.ts`). Built
from the terms above: *Saqqaa* (feed), *Eqimattat* (Grupper), *Nutaarsiassat*
(Nyheder), *tusagassiuutit* (medier), *inissiiffiit* (indstillinger),
*Toqqaruk* (vælg), *tamarmik* (alle), *nutarterneqarpoq* (opdateret),
*atortoq* (enhed). All judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Grupper / Nyheder (the two tabs over the feed) | Eqimattat / Nutaarsiassat |
| Danmark / Alle / Grønland (chips) | Danmark / Tamarmik / Kalaallit Nunaat |
| Silkeborg og Herning (a chip) | Silkeborg aamma Herning |
| Mine kommuner / Tilføj kommune / Fjern {kommune} | Kommunikka / Kommuni ilaguk / {kommune} peeruk |
| Landsdækkende / Politi / Lokale medier (outlet groups) | Nuna tamakkerlugu / Politiit / Najukkanni tusagassiuutit |
| Vælg din kommune for at få lokale nyheder | Najukkanni nutaarsiassat takujumallugit kommunit toqqaruk |
| Opdateret {klokken} (a police case) | Nutarterneqarpoq {klokken} |
| Gælder på hjemmesiden og i appen, på alle dine enheder. | Nittartakkami app-imilu atuuppoq, atortutinni tamani. |

## Strings added for invite-only events (2026-10-30, unreviewed)

The attendee's side of "Efter invitation" (`next-app/lib/i18n/messages/eventAttendance.ts`).
Built from the terms above: *qaaqqusissut* (invitation), *qinnuteqaat*
(anmodning, after *Ilanngunnissamut qinnuteqarit*), *peqataaneq* (deltagelse),
*aaqqissuussisut* (arrangørerne, `eventOrganizers`), *itigartinneqarpoq*
(afvist), *utaqqivoq* (afventer), *allagaaraq* (note). All judgement calls,
for the next review.

| Danish | Kalaallisut |
|---|---|
| Efter invitation (the event badge) | Qaaqqusissummik ⚠ |
| Du er inviteret | Qaaqqusaavutit |
| Anmod om at deltage | Peqataanissamut qinnuteqarit |
| Besked til arrangørerne (valgfri) | Aaqqissuussisunut allagaaraq (pisariaqanngitsoq) |
| Din anmodning afventer arrangørernes svar | Qinnuteqaatit aaqqissuussisut akissuteqarnissaannik utaqqivoq |
| Træk anmodning tilbage | Qinnuteqaat tunuartiguk |
| Din anmodning blev afvist | Qinnuteqaatit itigartinneqarpoq |
| Besked fra arrangørerne | Aaqqissuussisunit allagaaraq |
| Din anmodning er sendt | Qinnuteqaatit nassiunneqarpoq |

## Strings added for a video's upload phases (2026-11-10, unreviewed)

The app's attachment tile while it uploads (`mobile/src/i18n/messages/compose.ts`,
OSO-1473). Passives in *-neqarpoq*, like the existing *Ilineqarpoq* (Uploader):
*allanngortippaa* (changes it, converts it) and *piareersarpaa* (prepares it),
Ordbogen roots. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Konverterer {n} % (an HDR video made SDR, or copied out of Photos) | Allanngortinneqarpoq {n} % |
| Forbereder {n} % (the file's fingerprint, before the transfer) | Piareersarneqarpoq {n} % |
| Uploader {n} % | Ilineqarpoq {n} % |

## Strings added for a pick that failed (2026-11-11, unreviewed)

The app's composers when the photo picker cannot hand over what was chosen
(`mobile/src/i18n/messages/compose.ts`, OSO-1481). *aaneqarsinnaanngilaq*
as the existing "kunne ikke hentes" lines; *toqqakkat* (what you chose) from
*toqqarpaa*. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Noget af det valgte ligger i iCloud og kunne ikke hentes. Åbn det i Fotos, så det hentes ned, og vælg det igen. (replaced the "Videoen ligger i iCloud … Tjek forbindelsen" line: *ilaat* some of them, *ammakkit* open them, *aaneqqullugit* so they are fetched, *toqqaqqikkit* choose them again) | Toqqakkatit ilaat iCloudimiipput aaneqarsinnaanngillallu. Fotos-imi ammakkit aaneqqullugit, toqqaqqikkillu. |
| Det valgte kunne ikke hentes. Prøv igen. | Toqqakkatit aaneqarsinnaanngillat. Misileeqqigit. |
| Henter det valgte … (the tray's placeholder tile, VoiceOver) | Toqqakkatit aaneqarput… |

## Strings added for the intro on Begivenheder (2026-11-11, unreviewed)

The line under "Udforsk begivenheder" no longer promises events "omkring dig"
(`next-app/lib/i18n/messages/events.ts:intro`, OSO-1336). *pisussat*
(kommende begivenheder) and *tamanut ammasoq* (offentlig) from the glossary,
*Theta tamakkerlugu* after *Nuna tamakkerlugu* (hele landet). Judgement calls,
for the next review.

| Danish | Kalaallisut |
|---|---|
| Kommende begivenheder i dine grupper og åbne begivenheder fra hele Theta. | Pisussat eqimattatinni aammalu pisussat tamanut ammasut Theta tamakkerlugu. |

## Strings added for a signed-out link (2026-11-11, unreviewed)

The app's login screen when a link to a group, a post or an event opened it
signed out (`mobile/src/i18n/messages/auth.tsx`, OSO-1257). The nouns in the
allative (*eqimattamut*, *allagarsiussamut*, *pisussamut*: "to a
group/post/event"), *ammarpat* (you opened it) from *ammarpaa*; the second
sentence is the existing invitation line's. *atuaruk* (read it) from
*atuarpaa*, *browserimi* the glossary's *browseri* in the locative. Judgement
calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Du åbnede et link til en gruppe. Log ind, så åbner den bagefter. | Eqimattamut linki ammarpat. Iserit, taava kingorna ammassaaq. |
| Du åbnede et link til et dokument. Log ind, så åbner det bagefter. (*allakkiamut*, the glossary's *allakkiaq* in the allative) | Allakkiamut linki ammarpat. Iserit, taava kingorna ammassaaq. |
| Du åbnede et link til et opslag. Log ind, så åbner det bagefter. | Allagarsiussamut linki ammarpat. Iserit, taava kingorna ammassaaq. |
| Du åbnede et link til en begivenhed. Log ind, så åbner den bagefter. | Pisussamut linki ammarpat. Iserit, taava kingorna ammassaaq. |
| Læs i browseren | Browserimi atuaruk |

## Strings added for a members-only sub-group in a personal link (2026-11-12, unreviewed)

The new-link dialog (web `next-app/lib/i18n/messages/inviter.ts`) and sheet
(app `mobile/src/i18n/messages/invites.ts`) mute a members-only sub-group
(OSO-1492). *Ilaasortanut kisimi* as cGroup's "Kun for medlemmer";
*inassutigineqarsinnaanngilaq* from *inassutigaa* (recommends it), as the
dialog's *Eqimattanik inassuteqarit*. A judgement call, for the next review.

| Danish | Kalaallisut |
|---|---|
| Kun for medlemmer, kan ikke anbefales | Ilaasortanut kisimi, inassutigineqarsinnaanngilaq |

## Strings added for event series (2026-11-11, unreviewed)

"Gentag" on a new event, the line on a series' page and the scope question
(OSO-1283; `next-app/lib/i18n/messages/cEvents.ts`, which the app reads too). Built from
*uteqqippoq* (comes back, as in *uteqqiguk*), *sapaatip akunnera* (week),
*qaammat* (month), *ataasiarluni* (once), *tikillugu* (up to) and *tulliuttut*
(the following ones). The server's notification and its "Vælg en slutdato…"
answer stay Danish in kl for now. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Gentag | Uteqqittarpoq |
| Gentages ikke | Uteqqittanngilaq |
| Hver uge / Hver 2. uge / Hver 3. uge | Sapaatip akunnerani ataasiarluni / Sapaatip akunnerini 2-ni ataasiarluni / … 3-ni … |
| Månedligt (samme ugedag) | Qaammammut ataasiarluni |
| Indtil | Naggataa |
| Gentages hver uge til {dato} | Sapaatip akunnerani ataasiarluni uteqqittarpoq, {dato} tikillugu |
| +{n} flere datoer | +{n} allat |
| har oprettet en gentagende begivenhed | pisussanik uteqqittartunik pilersitsivoq |
| Kun denne / Alle kommende | Una kisiat / Tulliuttut tamarmik |
| «X» er aflyst fra {dato} | «X» {dato} aallarnerfigalugu taamaatinneqarpoq (unreviewed, 2026-11-12) |
| Ret (Aflys) kun denne dato eller alle kommende? | Una kisiat imaluunniit tulliuttut tamarmik allanngortinneqassappat (taamaatinneqassappat)? |

## Strings added for the event form's parts (2026-11-12, unreviewed)

The web form's four parts and its Arrangør / Medarrangør-grupper (OSO-1488;
`cEvents.ts`, `eventOrganizers.ts`, `eventFaq.ts`, `cGroupPicker.ts`). Built from
the words those modules already use: *aaqqissuussisoq* (organiser), *aqutsisoq*
(admin), *aaqqissuisoq* (editor), *qaaqqusissut* (invitation), *sumiiffik*
(place) and *eqimattaq* (group). Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Om / Tid / Sted | Pillugu / Piffissaq / Sumiiffik |
| Hvad sker der, og hvem står bag? | Suna pisussaava, kikkullu aaqqissuussisuuppat? |
| Navn * / Dato * / Fra * / Til | Taaguut * / Ulloq * / Aallartinnera * / Naammassinera |
| Stedets navn | Sumiiffiup taaguutaa |
| + Tilføj link (fx billetside eller videomøde) | + Linkimik ilanngussigit (assersuutigalugu bilitsinik pisiniarfik imaluunniit videokkut ataatsimiinneq) |
| Tilføj coverbillede / Vises øverst på begivenheden og i feedet. | Saqqaani assimik ilanngussigit / Pisussap qulaani feedimilu takutinneqassaaq. |
| Ingen grænse | Killeqanngitsoq |
| Åbent link / Medarrangør-grupper / Invitation | Linki ammasoq / Eqimattat aaqqissuussiqatigiit / Qaaqqusissut |
| Kun grupper, du er admin af. | Eqimattat aqutsisuiffigisatit kisimik. |
| Arrangør * / Vises som | Aaqqissuussisoq * / Ima takutinneqassaaq |
| Kun admins kan lade gruppen stå som arrangør. | Aqutsisut kisimik eqimattaq aaqqissuussisutut takutissinnaavaat. |
| Spørgsmål og svar (FAQ) | Apeqqutit akissutillu (FAQ) |
| Ingen grupper fundet / Du kan højst vælge {n} grupper. | Eqimattat nassaarineqanngillat / Eqimattat {n} amerlanerpaaffissaraat. |
| Find en gruppe / Vælg en gruppe som arrangør. / Skriv et navn. | Eqimattamik ujarlerit / Eqimattamik aaqqissuussisussamik toqqaagit. / Taaguummik allagit. |
| Begivenheden vises også i disse grupper. | Pisussaq aamma eqimattani makkunani takutinneqassaaq. |
| Hvem kan se og tilmelde sig, og hvem arrangerer med (under Avanceret) | Kikkut takusinnaavaat nalunaarsinnaallutillu, kikkullu aaqqissuussiqataappat |
| Træk nålen for at flytte den (`cPin.ts`) | Nalunaarut nuunniarlugu tummarsiguk |

## Strings added for unsaved changes (2026-11-12, unreviewed)

The save bar on a group's settings and the dialog before leaving them with
unsaved changes (`next-app/lib/i18n/messages/unsavedChanges.ts`, OSO-1493).
*allannguutitit* (your changes) from the glossary's *allannguutit*;
*toqqorneqanngillat* the plural of *toqqorneqanngilaq*; *toqqornagu* (without
saving it) and *qimanniarpiuk* (do you mean to leave it) on the pattern of
*iginiarpiuk*; *annaassavatit* (you will lose them) and *Allatat nangiguk* from
the composer's discard dialog. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Du har ændringer, der ikke er gemt | Allannguutitit suli toqqorneqanngillat |
| Fortryd / Gem / Gemmer… | Peqqissimigit / Toqqoruk / Toqqorneqarpoq… |
| Forlad siden uden at gemme? | Toqqornagu qimanniarpiuk? |
| Dine ændringer er ikke gemt. Forlader du siden nu, mister du dem. | Allannguutitit suli toqqorneqanngillat. Maanna qimassagukku annaassavatit. |
| Forlad siden / Fortsæt redigering | Qimaguk / Allatat nangiguk |

## Strings added for a group's own cards under Om (2026-11-11, unreviewed)

The cards a group admin adds under Om (OSO-594): the web's editor
(`next-app/lib/i18n/messages/groupSidebarCards.ts`), the app's settings
(`mobile/src/i18n/messages/adminSettings.ts`) and the server's refusals
(`backend/src/messages/groups.ts`). "Kort" (a card, not a map) is rendered
as *allagaq* (a text), since *nunap assinga* is the map; Om is the tab's
*Pillugu*; *qulequtaq* (titel) and *imai* (its contents) from the glossary
and Ordbogen. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Kort under Om | Pillugu ataani allakkat |
| Fx nyttige links eller svar på det, folk plejer at spørge om. Hvert kort vises for sig under Om. | Assersuutigalugu linkit iluaqutaasut, apeqqutigineqartartunulluunniit akissutit. Allagaq tamarmi Pillugu ataani immikkut takutinneqassaaq. |
| Titel / Tekst (a card's two fields) | Qulequtaq / Imai |
| + Tilføj kort / Nyt kort / Kort {n} | + Allakkamik ilanngussigit / Allagaq nutaaq / Allagaq {n} |
| Flyt kort {n} op / ned, Fjern kort {n} | Allagaq {n} qummut / ammut nuuguk, Allagaq {n} peeruk |
| Kortet findes ikke længere | Allagaq piujunnaarpoq |
| Hvert kort skal have en titel. / en tekst. | Allagaq tamarmi qulequtaqartariaqarpoq. / imaqartariaqarpoq. |
| Rediger {titel} (a card's pencil on the group page) / Rediger kort | {titel} aaqqissoruk / Allagaq aaqqissoruk |
| Slet kortet {titel}? | Allagaq {titel} peerniarpiuk? |
| Kortet blev ikke gemt. Prøv igen. | Allagaq toqqorneqanngilaq. Misileqqiuk. |

## Strings added for a post with only attachments (2026-11-11, unreviewed)

The second line of a push or mail about a post, comment or reply with no text
(`backend/src/messages/notifications.ts`, `sharedAttachments`, OSO-1203).
*siammarpaa* / *siammarpai* (spread it / them, the glossary's *Del*) and the
glossary's nouns with the number after them. Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Delte et billede | Siammarpaa: asseq 1 |
| Delte 3 billeder | Siammarpai: assit 3 |
| Delte et billede og en video | Siammarpai: asseq 1 aamma video 1 |
| Delte en lydfil / 2 lydfiler | Siammarpaa: nipimik fili 1 / Siammarpai: nipinik filit 2 |
| Delte en fil / 2 filer | Siammarpaa: fili 1 / Siammarpai: filit 2 |

## Strings added for the bell's own switch (2026-11-11, unreviewed)

The third column of the notification settings (`next-app/lib/i18n/messages/settingsNotifications.ts`,
`mobile/src/i18n/messages/settings.ts`, OSO-1298). *app-imi* as in the existing
*Nittartakkami app-imilu atuuppoq*; *allattorsimaffik* (list) and *kisitsit*
(number) for the bell and its badge; *qamippaa* (slå fra) from the glossary.
Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| I appen (the column, and "I appen: {kategori}" for a screen reader) | App-imi |
| I appen betyder klokken og tallet på den. Slår du alle tre fra, får du slet ikke den slags notifikation. | App-imi tassaavoq nalunaarutit allattorsimaffiat kisitsisaalu. Pingasuusut tamarmik qamikkukkit, nalunaarutit taamaattut pissanngilatit. |

## Strings added for Flyt under en anden gruppe (2026-11-24, unreviewed)

The move dialog and screen (web `next-app/lib/i18n/messages/cSubGroupTree.ts`,
app `mobile/src/i18n/messages/subgroups.ts`, OSO-1572). *Eqimattat ataaniittut*
is the glossary's *undergruppe*, said twice for "undergrupper til
undergrupper"; *aqutsisuuffigisatit* (the ones you are admin of) as the
existing *Eqimattat aqutsisuuffigisatit akornanni toqqaasinnaavutit*, with
*kisiisa* (only). Judgement calls, for the next review.

| Danish | Kalaallisut |
|---|---|
| Grupper der allerede er undergrupper til undergrupper kan ikke have undergrupper (maks tre niveauer) | Eqimattat ataaniittut ataaniittuusut eqimattanik ataaniittunik peqarsinnaanngillat (annerpaamik qaffasissutsit pingasut) |
| Du kan kun flytte under grupper, du er admin af. | Eqimattat aqutsisuuffigisatit kisiisa ataannut nuussisinnaavutit. |
