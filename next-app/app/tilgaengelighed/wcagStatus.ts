/**
 * Where Theta stands on each of WCAG 2.1's 78 success criteria, one array per
 * level, in criterion-number order. `name` is the criterion's name in the
 * authorised Danish translation (w3.org/Translations/WCAG21-da); `description`
 * says in one plain sentence what it asks.
 *
 * `status` says what is true once the code it ships with is live: a
 * Tilgængelighed PR changes the rows it moves here, in the same PR — one word
 * each, `done` for what it completes — and commits it as "Tilgængelighed:
 * Opdater status for tabellerne på tilgængelighed-side." So there is no
 * "built but not out yet": that is the team's own status table, not this page.
 * A fix that also needs a new store build of the app is `done` all the same:
 * the code is out, and the app follows with its next version.
 *
 * - done — met
 * - part — partly met
 * - none — not met
 * - na   — Theta has nothing the criterion is about (left off the page)
 */
export type WcagStatus = "done" | "part" | "none" | "na";

export interface WcagRow {
  crit: string;
  name: string;
  description: string;
  status: WcagStatus;
}

export const LEVEL_A: WcagRow[] = [
  { crit: "1.1.1", name: "Ikke-tekstbaseret indhold", description: "Billeder, ikoner og knapper har en tekst, der siger, hvad de er.", status: "done" },
  { crit: "1.2.1", name: "Rent lydindhold (audio only) og rent videoindhold (video only) (forudindspillet)", description: "Optagelser med kun lyd eller kun billeder findes også som tekst.", status: "na" },
  { crit: "1.2.2", name: "Undertekster (forudindspillet)", description: "Videoer med lyd har undertekster.", status: "na" },
  { crit: "1.2.3", name: "Synstolkning eller mediealternativ (forudindspillet)", description: "Det, en video viser, bliver fortalt med en stemme eller skrevet som tekst.", status: "na" },
  { crit: "1.3.1", name: "Information og relationer", description: "Overskrifter, områder, lister og feltnavne kan læses af maskiner, ikke kun ses.", status: "done" },
  { crit: "1.3.2", name: "Meningsfuld rækkefølge", description: "Skærmlæseren læser i en rækkefølge, der giver mening.", status: "done" },
  { crit: "1.3.3", name: "Sensoriske egenskaber", description: "Vejledninger bygger ikke kun på form, placering eller lyd.", status: "done" },
  { crit: "1.4.1", name: "Anvendelse af farve", description: "Farve er aldrig den eneste måde at kende forskel på.", status: "done" },
  { crit: "1.4.2", name: "Kontrol af lyd", description: "Lyd, der starter af sig selv, kan stoppes.", status: "done" },
  { crit: "2.1.1", name: "Tastatur", description: "Alt kan bruges med et tastatur.", status: "done" },
  { crit: "2.1.2", name: "Ingen tastaturfælde", description: "Du sidder aldrig fast med tastaturet.", status: "done" },
  { crit: "2.1.4", name: "Genvejstaster", description: "Genveje med én tast kan slås fra.", status: "done" },
  { crit: "2.2.1", name: "Justerbar Tidsbegrænsning (Timing)", description: "Der er tid nok til at læse og handle.", status: "done" },
  { crit: "2.2.2", name: "Pause, stop, skjul", description: "Det, der bevæger sig, kan sættes på pause.", status: "done" },
  { crit: "2.3.1", name: "Grænseværdi på tre glimt eller derunder", description: "Intet blinker mere end tre gange i sekundet.", status: "done" },
  { crit: "2.4.1", name: "Spring over blokke", description: "Du kan springe forbi menuen.", status: "done" },
  { crit: "2.4.2", name: "Sider har titler", description: "Hver side har en titel.", status: "done" },
  { crit: "2.4.3", name: "Fokusrækkefølge", description: "Tastaturet flytter sig i en rækkefølge, der giver mening.", status: "done" },
  { crit: "2.4.4", name: "Formål med links (i kontekst)", description: "Du kan se, hvor et link fører hen, ud fra linket og sætningen omkring det.", status: "done" },
  { crit: "2.5.1", name: "Pegebevægelser (Pointer Gestures)", description: "Alt, hvad du kan gøre ved at stryge, knibe eller trække, kan også gøres med ét tryk.", status: "done" },
  { crit: "2.5.2", name: "Pege-annullering", description: "Der sker først noget, når du slipper, så du kan glide væk og fortryde.", status: "done" },
  { crit: "2.5.3", name: "Etiket i navn", description: "En knaps oplæste navn rummer den tekst, du ser på den.", status: "done" },
  { crit: "2.5.4", name: "Betjening via bevægelse", description: "Det, du gør ved at ryste eller vippe telefonen, kan også gøres på anden måde.", status: "na" },
  { crit: "3.1.1", name: "Sproget på siden", description: "Skærmlæseren ved, hvilket sprog siden er på.", status: "done" },
  { crit: "3.2.1", name: "I fokus", description: "Der sker ikke noget stort, bare fordi noget får fokus.", status: "done" },
  { crit: "3.2.2", name: "Ved input", description: "Et valg gør ikke noget stort uden varsel.", status: "done" },
  { crit: "3.3.1", name: "Identifikation af fejl", description: "Fejl bliver beskrevet med tekst.", status: "done" },
  { crit: "3.3.2", name: "Etiketter eller instruktioner", description: "Felter har et navn eller en vejledning.", status: "done" },
  { crit: "4.1.1", name: "Parsing", description: "Sidens kode er skrevet rigtigt.", status: "done" },
  { crit: "4.1.2", name: "Navn, rolle, værdi", description: "Alle knapper og felter har et navn, en rolle og en værdi, som skærmlæseren kan læse.", status: "done" },
];

export const LEVEL_AA: WcagRow[] = [
  { crit: "1.2.4", name: "Undertekster (direkte)", description: "Direkte video har undertekster.", status: "na" },
  { crit: "1.2.5", name: "Synstolkning (forudindspillet)", description: "Det, en video viser, bliver fortalt med en stemme.", status: "na" },
  { crit: "1.3.4", name: "Retning", description: "Virker både med telefonen på højkant og på langs.", status: "done" },
  { crit: "1.3.5", name: "Identificering af inputformål", description: "Felter siger, hvad de er til, så de kan udfyldes automatisk.", status: "done" },
  { crit: "1.4.3", name: "Kontrast (minimum)", description: "Tekst står tydeligt frem fra baggrunden (4,5:1).", status: "done" },
  { crit: "1.4.4", name: "Ændring af tekststørrelse", description: "Teksten kan gøres dobbelt så stor, uden at noget går i stykker.", status: "done" },
  { crit: "1.4.5", name: "Billeder af tekst", description: "Tekst er rigtig tekst, ikke billeder af tekst.", status: "done" },
  { crit: "1.4.10", name: "Ombrydningsvisning", description: "Virker på en smal skærm, uden at du skal rulle til siden.", status: "done" },
  { crit: "1.4.11", name: "Kontrast for ikke-tekstbaseret indhold", description: "Felter, ikoner og knapper står tydeligt frem (3:1).", status: "done" },
  { crit: "1.4.12", name: "Tekstafstand", description: "Tekst bliver ikke skåret af, når der kommer mere luft mellem linjer og bogstaver.", status: "done" },
  { crit: "1.4.13", name: "Indhold ved svævepegning (hover) eller fokus", description: "Tekster, der dukker op, kan lukkes og blive stående.", status: "done" },
  { crit: "2.4.5", name: "Flere måder", description: "Du kan finde sider på mere end én måde.", status: "done" },
  { crit: "2.4.6", name: "Overskrifter og etiketter", description: "Overskrifter og navne på felter siger, hvad de handler om.", status: "done" },
  { crit: "2.4.7", name: "Synligt fokus", description: "Du kan altid se, hvor du er med tastaturet.", status: "done" },
  { crit: "3.1.2", name: "Sprog, der anvendes til dele af indhold", description: "Tekst på et andet sprog er markeret, så den bliver udtalt rigtigt.", status: "done" },
  { crit: "3.2.3", name: "Konsekvent navigation", description: "Menuerne sidder samme sted på alle sider.", status: "done" },
  { crit: "3.2.4", name: "Konsekvent identifikation", description: "Det samme hedder det samme overalt.", status: "done" },
  { crit: "3.3.3", name: "Fejlforslag", description: "Fejlbeskeder siger, hvordan du retter fejlen.", status: "done" },
  { crit: "3.3.4", name: "Forhindring af fejl (juridisk, økonomisk, data)", description: "Vigtige handlinger kan tjekkes, bekræftes eller fortrydes.", status: "done" },
  { crit: "4.1.3", name: "Statusbeskeder", description: "Skærmlæseren siger til, når der dukker noget nyt op.", status: "done" },
];

export const LEVEL_AAA: WcagRow[] = [
  { crit: "1.2.6", name: "Tegnsprog (forudindspillet)", description: "Videoer har tegnsprog.", status: "none" },
  { crit: "1.2.7", name: "Udvidet synstolkning (forudindspillet)", description: "Videoen holder pause, så der er plads til at fortælle, hvad den viser.", status: "none" },
  { crit: "1.2.8", name: "Mediealternativ (forudindspillet)", description: "Hver video findes også i en fuld tekstudgave.", status: "none" },
  { crit: "1.2.9", name: "Rent lydindhold (direkte)", description: "Direkte lyd findes også som tekst.", status: "na" },
  { crit: "1.3.6", name: "Identificering af formål", description: "Hvad ikoner og dele af siden er til, kan læses af maskiner.", status: "part" },
  { crit: "1.4.6", name: "Kontrast (udvidet)", description: "Tekst står meget tydeligt frem fra baggrunden (7:1).", status: "done" },
  { crit: "1.4.7", name: "Lav eller ingen baggrundslyd", description: "Tale i optagelser er tydelig over baggrundslyden.", status: "na" },
  { crit: "1.4.8", name: "Visuel præsentation", description: "Du vælger selv tekstens farver, linjebredde og afstand.", status: "part" },
  { crit: "1.4.9", name: "Billeder af tekst (ingen undtagelser)", description: "Al tekst er rigtig tekst.", status: "done" },
  { crit: "2.1.3", name: "Tastatur (ingen undtagelse)", description: "Alt kan bruges med et tastatur, helt uden undtagelser.", status: "part" },
  { crit: "2.2.3", name: "Ingen timing", description: "Intet har en tidsgrænse.", status: "none" },
  { crit: "2.2.4", name: "Afbrydelser", description: "Afbrydelser kan udsættes eller slås fra.", status: "part" },
  { crit: "2.2.5", name: "Godkendelse på ny", description: "Du mister ikke noget, når du skal logge ind igen.", status: "done" },
  { crit: "2.2.6", name: "Timeouts", description: "Du får besked, hvis du kan miste dit arbejde ved ikke at gøre noget i et stykke tid.", status: "done" },
  { crit: "2.3.2", name: "Tre glimt", description: "Intet blinker mere end tre gange i sekundet.", status: "done" },
  { crit: "2.3.3", name: "Animation ved interaktion", description: "Bevægelser, der starter af noget, du gør, kan slås fra.", status: "done" },
  { crit: "2.4.8", name: "Placering", description: "Du kan se, hvor du er.", status: "part" },
  { crit: "2.4.9", name: "Formål med link (link alene)", description: "Linkets tekst siger alene, hvor det fører hen.", status: "done" },
  { crit: "2.4.10", name: "Sektionsoverskrifter", description: "Dele af siden har overskrifter.", status: "part" },
  { crit: "2.5.5", name: "Målstørrelse", description: "Knapper er mindst 44 × 44 punkter store.", status: "part" },
  { crit: "2.5.6", name: "Samtidige inputmekanismer", description: "Mus, tryk og tastatur virker på samme tid.", status: "done" },
  { crit: "3.1.3", name: "Usædvanlige ord", description: "Usædvanlige ord bliver forklaret.", status: "none" },
  { crit: "3.1.4", name: "Forkortelser", description: "Forkortelser bliver forklaret.", status: "none" },
  { crit: "3.1.5", name: "Læseniveau", description: "Svære tekster findes også i en let udgave.", status: "none" },
  { crit: "3.1.6", name: "Udtale", description: "Der står, hvordan svære ord udtales.", status: "none" },
  { crit: "3.2.5", name: "Ændring på anmodning", description: "Der sker ikke noget stort, medmindre du beder om det.", status: "part" },
  { crit: "3.3.5", name: "Hjælp", description: "Der er hjælp lige der, hvor du er.", status: "none" },
  { crit: "3.3.6", name: "Forhindring af fejl (alle)", description: "Alt, hvad du sender, kan tjekkes, bekræftes eller fortrydes.", status: "part" },
];
