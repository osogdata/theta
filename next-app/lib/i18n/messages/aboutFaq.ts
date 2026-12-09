import { defineMessages } from "../core";

/**
 * OFTE STILLEDE SPØRGSMÅL on /om (OSO-1684). The Danish is the text the
 * project wrote and is used word for word; English is a translation of it.
 *
 * A topic is `tN`, its questions `tNqM` and each answer `tNqMa`. An answer
 * is a little markdown: `**bold**`, `*italic*`, `[text](href)`, a paragraph per
 * blank line, `- ` and `1. ` lists and a `## ` subheading, read by `FaqText`.
 */
export const FAQ_TOPICS = [
  { topic: "t1", questions: ["t1q1", "t1q2", "t1q3", "t1q4"] },
  {
    topic: "t2",
    questions: ["t2q1", "t2q2", "t2q3", "t2q4", "t2q5", "t2q6", "t2q7"],
  },
  { topic: "t3", questions: ["t3q1", "t3q2", "t3q3"] },
  { topic: "t4", questions: ["t4q1", "t4q2", "t4q3", "t4q4", "t4q5"] },
  { topic: "t5", questions: ["t5q1", "t5q2", "t5q3", "t5q4", "t5q5"] },
  {
    topic: "t6",
    questions: [
      "t6q1",
      "t6q2",
      "t6q3",
      "t6q4",
      "t6q5",
      "t6q6",
      "t6q7",
      "t6q8",
      "t6q9",
    ],
  },
  { topic: "t7", questions: ["t7q1", "t7q2"] },
] as const;

export default defineMessages({
  da: {
    t1: "Theta",
    t1q1: "Hvad er Theta?",
    t1q1a:
      "Theta er et digitalt medborgerhus: en platform, hvor foreninger, frivillige og andre fællesskaber kan samles. Det særlige er, at Theta er ejet af civilsamfundet, og at rammerne skal besluttes demokratisk af dem, platformen er til for.",
    t1q2: "Hvad er formålet med Theta?",
    t1q2a:
      "Theta er et mobiliseringsprojekt. Vi bygger både teknologi og en organisation, der understøtter demokratiet.\n\nDigitale fællesskaber fungerer – men i dag bor de på kommercielle platforme, som hverken borgerne eller organisationerne ejer eller har demokratisk indflydelse på. Platformene er præget af bots, desinformation, svindel og skadelige algoritmer, og grupper kan blive lukket uden varsel. Theta skal give fællesskaberne et hjem, hvor de selv er med til at bestemme rammerne.",
    t1q3: "Hvordan adskiller Theta sig fra andre sociale medier?",
    t1q3a:
      "Theta er et forsøg på at bygge en ny digital infrastruktur – og på at finde ud af, hvordan teknologi kan styrke demokratiet i stedet for at svække det. Forskellen ligger i tre ting: **ejerskabet**, **forretningsmodellen** og **teknologien** bag. Du kan læse mere om alle tre længere nede.",
    t1q4: "Hvad betyder det, at Theta er en betaversion?",
    t1q4a:
      "Det betyder, at Theta ikke er “færdig”. Det, du ser og bruger nu, er den første version, og platformen skal udvikles videre i samarbejde med administratorerne bag Danmarks 9.000 Facebookgrupper og med civilsamfundets organisationer.\n\nProjektet er planlagt i faser over det første årti:\n\n- **Fase 1** (december 2026 – december 2028) er udviklings- og mobiliseringsfasen.\n- Derefter følger en **etableringsfase**, hvor platformen skaleres op, og en bæredygtig finansieringsmodel gradvist bliver indført.",
    t2: "Ejerskab og samarbejdspartnere",
    t2q1: "Hvem ejer Theta?",
    t2q1a:
      "Theta skal ejes af Foreningen Theta, hvor Røde Kors, Red Barnet og DGI sidder i bestyrelsen. Theta bliver med andre ord ejet af civilsamfundet.\n\nOg ejerkredsen skal vokse: Målet er mindst 50 ejere i 2028 og et repræsentantskab af organisationer og digitale frivillige.",
    t2q2: "Hvorfor er det vigtigt, at Theta er demokratisk ejet?",
    t2q2a:
      "Vi mener, at sociale medier bør ses som kritisk infrastruktur. I Danmark har vi en lang tradition for at eje den slags demokratisk, så vi sikrer fair forsyning og deler overskuddet.\n\nDemokratisk ejerskab giver platformen legitimitet, forpligter dem, der ejer den, og beskytter mod, at den bliver solgt til big tech. På de store platforme træffer én ejer de grundlæggende beslutninger. På Theta bliver de truffet af de fællesskaber, platformen er til for.",
    t2q3: "Hvem bakker op om Theta?",
    t2q3a:
      "Et voksende antal organisationer har meldt ud, at de støtter, at vi bygger alternativet sammen – gennem brede samarbejder mellem civilsamfund, frivillige, medier og fonde og med demokratisk ejerskab fra start. Se listen over støtterne her: [om.theta.dk/tilkendegivelser](https://om.theta.dk/tilkendegivelser/)",
    t2q4: "Hvem er Os & Data?",
    t2q4a:
      "Os & Data er en NGO organiseret som en demokratisk erhvervsdrivende forening (F.M.B.A.) med et almennyttigt formål. Vi er et hold af forskellige faglige profiler, der vil styrke det digitale demokrati og give os alle det bedste udgangspunkt for vores digitale liv. Læs mere om os her: [osogdata.dk](https://osogdata.dk)\n\nOs & Data skal ikke eje Theta, men er initiativtager, projektleder og udvikler i Thetas første leveår.",
    t2q5: "Hvem er CAISA?",
    t2q5a:
      "CAISA er Det Nationale Center for AI i Samfundet ved Københavns Universitet.\n\nThetas algoritmer til moderation, anbefalinger og sortering af indhold skal være gennemsigtige og justerbare og understøtte fællesskaberne. Teknologien skal også bruges til at skabe adgang for de mest udsatte grupper. Derfor har vi nogle af Danmarks klogeste AI-forskere med på holdet.",
    t2q6: "Hvorfor slår alle de små alternativer sig ikke bare sammen?",
    t2q6a:
      "Theta er medlem af Nordic Media Lab – en sammenslutning af mere end 10 nordiske alternativer. Der foregår løbende samtaler og forhandlinger om at konsolidere, så det kan sagtens være, at vi kommer til at se sammenlægninger i det danske økosystem.\n\nMen alternativerne er bygget af forskellige folk med forskellige strategier og formål, og der er nogle principper, vi står fast på, som kan gøre det svært bare at lægge sig sammen:\n\n- Demokratisk ejerskab forankret i civilsamfundet\n- En non-profit-forretningsmodel\n- Brugerne er med i design og byggeproces fra start\n- Nye funktioner indføres med omtanke, så vi ikke kopierer noget, der måske er effektivt og efterspurgt, men som ikke understøtter fællesskaber og demokratisk debat\n\nDerudover drømmer vi ikke om at erstatte én gigant med en anden. Vi – og mange andre alternativer i Europa – drømmer om et økosystem af hundredvis af digitale alternativer, som brugerne kan vælge og navigere imellem, og som teknisk kan “snakke sammen”. Det kaldes interoperabilitet (se under *Teknologien*).",
    t2q7: "Hvad hvis Theta ikke findes om nogle år? Tør jeg flytte mine fællesskaber?",
    t2q7a:
      "Det er en helt fair bekymring. Ingen behøver forlade andre platforme fra den ene dag til den anden – fællesskaberne kan flytte i deres eget tempo. Målet er en fremtid med flere platforme, der kan tale sammen, i stedet for én dominerende aktør.\n\nSamtidig gør vi alt, hvad vi kan, for at Theta også findes om nogle år. Fondene står sammen om fase 1 og har til hensigt at fortsætte opbakningen, hvis projektet udvikler sig som planlagt. Målet er, at foreninger og frivillige kan stole på, at platformen stadig er her om ti år – og at Theta kan overvinde den berygtede netværkseffekt og blive værdifuld for brugerne uden at holde på dem med fastholdelsesmekanismer.",
    t3: "Økonomi",
    t3q1: "Hvem betaler for Theta?",
    t3q1a:
      "De danske fonde giver fødselshjælpen i den kritiske etableringsfase – den fase, som i dag kvæler mange reelle alternativer.\n\nFase 1 (december 2026 – december 2028) har en samlet budgetramme på 33,2 mio. kr. Over 25 mio. kr. er allerede sikret fra TrygFonden, Bikubenfonden, Tuborgfondet, Østifterne, LB Foreningen, Alm. Brand Foreningen 1792, AKF Fonden og Honoréfonden.",
    t3q2: "Hvad er forretningsmodellen bag Theta?",
    t3q2a:
      "Den er under udvikling – og det er med vilje. Fondenes fødselshjælp skal give brugere og organisationer stabilitet og tryghed, så de tør flytte. Det giver os samtidig tid til at bygge en forretningsmodel, der har demokratisk opbakning.\n\nPå sigt udvikler vi forretningsmodellen sammen med ejerne og brugerne, og den skal være forenelig med non-profit og almennytte. Vi udelukker ikke på forhånd bestemte modeller – fx betaling gennem medlemskaber og organisationer, frivillig brugerbetaling, annoncer på etiske vilkår eller deling af data med forskere.\n\nDer skal ikke skabes overskud til ejere eller aktionærer, men driften og udviklingen skal finansieres.",
    t3q3: "Kommer der reklamer på Theta?",
    t3q3a:
      "Det er ikke besluttet endnu. Theta er et forsøg på at udfordre de etablerede forretningsmodeller, og vi har endnu ikke landet, hvordan platformen skal finansieres på lang sigt. Annoncer på etiske vilkår er én af de muligheder, vi ikke udelukker – men beslutningen træffes sammen med ejerne og brugerne (se ovenfor).",
    t4: "Fællesskaberne på Theta",
    t4q1: "Hvad er forskellen på en offentlig og en privat gruppe?",
    t4q1a:
      "Grupperne er lige nu en central funktion på Theta. Når du opretter en gruppe, vælger du, om den skal være offentlig eller privat. Begge typer vises på listen over alle grupper, men alle Theta-brugere kan blive medlem af en offentlig gruppe, mens private grupper er mere lukkede.",
    t4q2: "Hvor kan jeg finde nye grupper?",
    t4q2a:
      "Theta vokser hver dag, og der er allerede mange små fællesskaber på platformen. Under **“Udforsk grupper”** finder du et overblik over alle de grupper, der er oprettet – så kig dig omkring!",
    t4q3: "Hvordan kan jeg invitere andre til Theta?",
    t4q3a:
      "Theta bliver bedre, jo flere fra dit område og dine fællesskaber der er med. Med dit eget invitationslink kan du invitere dem direkte og vise dem de grupper, du selv er glad for. Lav dit invitationslink her: [https://app.theta.dk/inviter](/inviter)",
    t4q4: "Hvorfor kan Theta ikke alt det samme som andre sociale medier?",
    t4q4a:
      "Det, du ser nu, er den første version af Theta. Især i starten skal platformen spejle Facebookgruppernes funktioner og navigation, så det bliver så gnidningsfrit som muligt at flytte. Fundamentet er det, foreninger og frivillige kender i forvejen: grupper med opslag, kommentarer og filer, begivenheder og private beskeder.",
    t4q5: "Hvordan gør I med børn og unge på Theta?",
    t4q5a:
      "Børn og unge skal fortsat kunne være en del af civilsamfundets fællesskaber – fx i idrætsforeningen og spejdertroppen. Vi udvikler løsningen sammen med børne- og ungeorganisationerne og i overensstemmelse med lovgivningen.\n\n## Sådan er det i dag\n\nFor at deltage på Theta skal man være verificeret – enten med MitID eller i et kort videomøde med os, hvor man viser pas eller andet billed-ID. Ledere og forældre kan altså allerede bruge Theta nu med MitID, mens børn skal verificeres manuelt. Det fungerer, men det skalerer ikke så godt til fx alle spejdere i Danmark.\n\nHar jeres forening et medlemssystem, kan det kobles på, så medlemmerne automatisk kommer i de rigtige grupper. Det erstatter dog ikke den personlige verificering.\n\n## Det kommer i løbet af de næste 3-4 måneder\n\nVi tilføjer en mulighed, hvor verificerede organisationer selv kan verificere og invitere brugere til udvalgte grupper. En 11-årig kan så blive inviteret ind i sin spejdergruppe uden at have adgang til resten af Theta.\n\nVi vil gerne udvikle løsningen sammen med en rigtig organisation – så tag endelig fat i os!",
    t5: "Verificering og privatliv",
    t5q1: "Hvorfor skal man overhovedet verificere sig?",
    t5q1a:
      "Theta skal være et sted, hvor der sidder en medborger i den anden ende. Derfor beder vi alle om at vise, at de er et rigtigt menneske, før de skriver, reagerer eller bliver medlem af en gruppe.\n\n- **Færre falske profiler:** På andre platforme er en stor del af profilerne falske. De bliver brugt til at så splid, sprede ekstremt indhold, svindle og påvirke valg. Det er meget sværere, når hver konto hører til ét rigtigt menneske.\n- **Én person, én konto:** Bliver nogen udelukket for at bryde reglerne, kan de ikke bare oprette en ny konto og fortsætte.\n- **Tryghed uden overvågning:** Alternativet til at verificere brugerne er at gennemse langt mere af det, der bliver skrevet i fællesskaberne. Det vil vi helst undgå.\n- **Vi ved ikke, hvem du er:** Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen, og at du har én verificeret konto.",
    t5q2: "Hvad gør I med mine oplysninger, når jeg verificerer mig?",
    t5q2a:
      "## Når du bruger MitID\n\nDu logger ind hos MitID gennem vores leverandør Idura. Vi får ikke dit navn, din adresse eller dit CPR-nummer. Vi får kun et tilfældigt nummer, der hører til dit MitID. Det kunne se sådan ud: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Det nummer gemmer vi ikke. Vi laver det om til en envejskode og gemmer kun koden.\n\n## Hvad er en envejskode?\n\nEn envejskode (også kaldet envejskryptering eller hashing) er en regnemetode, der laver et nummer om til en lang række tegn. Det samme nummer giver altid den samme kode, men man kan ikke regne baglæns fra koden til nummeret. Det minder om et fingeraftryk: Man kan se, om to aftryk er ens, men man kan ikke se på aftrykket, hvem det tilhører.\n\n## Hvad bruger vi koden til?\n\nKun til én ting. Prøver nogen at verificere en konto mere med det samme MitID, kan vi se, at koden findes i forvejen, og sige nej. Det sker, uden at vi ved, hvem nogen af personerne er.\n\n## Hvis du bliver verificeret i et videomøde\n\nI mødet ser en medarbejder hos Theta CPR-nummeret på dit pas eller kørekort. Nummeret bliver lavet om til en envejskode med det samme, og vi gemmer kun koden. Selve nummeret bliver ikke gemt, og du sender os ikke et billede af din legitimation. Vi gemmer også din begrundelse for ikke at bruge MitID og tidspunktet for dit samtykke.\n\n## Hvad kan andre se?\n\nKun et mærke på din profil, der viser, at du er verificeret.\n\n## Hvis du fortryder\n\nFjerner du din MitID-verificering under Indstillinger › Verificering, sletter vi koden. Bliver en verificering fra Theta trukket tilbage, sletter vi også den kode.\n\nDu kan læse mere i vores [privatlivspolitik](/privatlivspolitik).",
    t5q3: "Jeg bruger ikke MitID. Kan jeg så være på Theta?",
    t5q3a:
      "Vi vil gerne komme brugere, der ikke vil bruge MitID, i møde. Lige nu lægger vi op til et digitalt eller fysisk møde, hvor man kan vise os dokumentation.\n\nVi overvejer også, at organisationer skal kunne søge om at blive “verifikationsaktør”, så du selv kan vælge, hvilken organisation der verificerer dig – fx din spejderklub. På den måde har vi også nogen at holde ansvarlige, hvis deres “verificerede brugere” pludselig opfører sig råddent i hobetal.",
    t5q4: "Kan man så slet ikke være anonym?",
    t5q4a:
      "Jo. Du kan stadig deltage anonymt i et medborgerhus, hvis medborgerhuset tillader det – ligesom i Facebookgrupper.\n\nMen ingen har hidtil “turdet” bygge en platform, hvor man faktisk skal stå ved, hvem man er, og hvad man gør. Hvis vi skal være en platform for demokratisk debat og for fysiske og digitale fællesskaber for alle danskere (også de yngste), skal vi passe bedre på hinanden. Begge dele skal kunne eksistere – men de (ansvars)“frie” platforme findes allerede i stort tal. Vi tror, at rigtig mange danskere hungrer efter en platform med mere tryghed og sikkerhed for, at der sidder en medborger i den anden ende.",
    t5q5: "Er mine data krypteret?",
    t5q5a:
      "Ja, på flere måder:\n\n- **På vej til og fra Theta:** Al trafik mellem din telefon eller computer og Theta er krypteret (HTTPS). Det samme gælder forbindelserne mellem Thetas servere og databasen.\n- **På serverne:** Alle Thetas diske i datacentret er krypteret. Det gælder databasen og alle de billeder, videoer og filer, der bliver delt på Theta. Billeder, videoer og filer bliver desuden krypteret hver for sig med platformspecifikke nøgler.\n- **Private beskeder:** Beskeder, samtalenavne og uddrag i notifikationer er krypteret i databasen med en nøgle for hver samtale. Nøglerne ligger i et separat nøglesystem, som logger, hver gang en nøgle bliver hentet.\n- **Backup:** Vores backups bliver krypteret, før de forlader datacentret, så virksomheden, der opbevarer dem, ikke kan læse dem.\n\nDit brugernavn og din mailadresse ligger på de krypterede diske, men er ikke krypteret særskilt i databasen. Dit navn bliver vist på Theta, og vi skal kunne sende dig mails.\n\nPrivate beskeder er ikke end-to-end-krypteret, som fx i Signal. Theta skal kunne læse dem for at vise dem til dig og sende notifikationer. Anmelder nogen en besked, kan moderatorerne og Thetas administratorer se en kopi af den.\n\nDu kan læse mere i vores [privatlivspolitik](/privatlivspolitik), og koden ligger åbent på [github.com/osogdata/theta](https://github.com/osogdata/theta).",
    t6: "Teknologien",
    t6q1: "Hvorfor kalder I Theta en “digital infrastruktur”?",
    t6q1a:
      "Infrastruktur er samfundets fysiske og organisatoriske anlæg – det, der skal til, for at samfundet kan fungere. Tænk på vandforsyning, jernbaner, elnettet og telefonforbindelser.\n\nVi mener, at sociale medier bør betragtes som kritisk infrastruktur, fordi de er afgørende for, at vores fællesskaber kan fungere. Theta er både et digitalt anlæg – platformen, du ser her – og et organisatorisk anlæg, der gør demokratisk deltagelse mulig. Derfor er Theta mere end en hjemmeside eller et socialt medie.",
    t6q2: "Hvordan er Theta bygget op, og hvem bygger den?",
    t6q2a:
      "Lige nu er det partnerne i Os & Data, der udvikler den tekniske del af Theta sammen med aktører fra civilsamfundet og digitale frivillige. I Os & Data sidder fx Niels og Thea og koder og vedligeholder det, du ser på skærmen.\n\nTheta startede på Discourse, en open source-platform til internetfora, som gav os et gennemtestet fundament, så vi hurtigt kunne komme fra start. Siden har vi bygget vores egen platform, fordi grupperne er kernen i Theta: Hvem der må se hvad i en offentlig, privat eller hemmelig gruppe, skal være helt rigtigt hver gang – og det ville vi have fuld kontrol over.\n\nPlatformen er bygget på velkendte og veldokumenterede open source-komponenter, og oven på den laver vi vores egne apps. Det giver os også frihed til at flytte dele af Theta over på protokoller – en måde at sikre, at forskellige systemer kan tale sammen. Det vil vi gerne udforske i de kommende år.\n\nEr du nørd og nysgerrig efter teknologien bag? Dokumentationen ligger åbent her: [github.com/osogdata/theta](https://github.com/osogdata/theta)",
    t6q3: "Hvor bor Theta-platformen?",
    t6q3a:
      "Som alle andre digitale tjenester er Theta afhængig af datacentre for at kunne lagre, behandle og levere information sikkert og effektivt.\n\nTheta bor i Computerome på Risø – et sikkert dansk datacenter, der ejes af DTU (Danmarks Tekniske Universitet) og fuldt ud overholder GDPR og NIS2. Læs mere om Computerome her: [computerome.dk](https://www.computerome.dk)",
    t6q4: "Hvordan sikrer I, at Theta virker og er sikker?",
    t6q4a:
      "Vi bruger automatiske værktøjer (CI/CD), der tjekker koden, hver gang den ændres. Før en ændring når ud til brugerne, bliver den testet grundigt – og hver uge scanner vi hele kodebasen for sikkerhedshuller.",
    t6q5: "Hvad er open source – og hvorfor er Theta det?",
    t6q5a:
      "Open source betyder, at kildekoden til et stykke software er frit tilgængelig for alle. Det er vigtigt for os, at platformen bliver 100 % open source, så andre kan genbruge dele af vores arbejde, og så lignende projekter i andre lande kan komme endnu lettere fra start.",
    t6q6: "Hvad betyder interoperabilitet, og hvorfor er det vigtigt?",
    t6q6a:
      "Interoperabilitet er lidt af en mundfuld, men i praksis betyder det, at vi bygger en platform, der kan slå bro til mange andre platforme. Vi tror på en fremtid, hvor sociale platforme kan tale sammen, så du ikke er låst fast til én platform og dens ejere – og hvor du kan nå dit netværk fra flere platforme, uden at alle skal være samme sted som dig.\n\nEn del af idéen er også, at det skal være let at flytte data fra ét sted til et andet. Derfor bygger vi digitale “flyttebusser”, så brugerne kan importere og eksportere data fra deres grupper.",
    t6q7: "Er mit feed styret af en algoritme?",
    t6q7a:
      "Ikke i øjeblikket. Men det kan det blive med tiden – hvis du selv vælger det. Sammen med CAISA undersøger vi, hvordan AI kan bruges på en måde, der understøtter demokratiet, fx som et AI-baseret moderationsværktøj eller som algoritmer, brugerne selv kan justere.",
    t6q8: "Hvordan vil I bruge AI på platformen?",
    t6q8a:
      "Vi kommer til at eksperimentere med AI i forskellige funktioner, blandt andet:\n\n- **Anbefalingsalgoritmer**, som brugerne selv har indflydelse på, og som hjælper dem med at finde relevante fællesskaber, viden og debatter.\n- **Hjælp til moderation**, så administratorer får hjælp til at få øje på potentielt problematisk indhold, der skal ses af et menneske. Der vil altid sidde et menneske for enden af beslutningen om at moderere.\n- **Bedre søgning**: Hvornår er den næste generalforsamling? Har der tidligere været rådgivning og debat om skolevægring? AI kan hjælpe fællesskaber og deres administratorer med at give brugerne den information, de leder efter.",
    t6q9: "Bruger I AI til at udvikle Theta?",
    t6q9a:
      "Ja. Os & Datas medarbejdere må gerne bruge AI i udviklingen. Vores udviklere bruger fx Claude Code og andre AI-baserede softwareudviklingsværktøjer, fordi det gør dem i stand til at nå meget længere og reagere på feedback meget hurtigere.\n\nSom organisation er vi dog meget bekymrede over AI-industriens voksende magt, og derfor undersøger vi aktivt teknologiens rolle på Theta. Sammen med forskningscentret CAISA arbejder vi på, hvordan man – hvis det er muligt – kan lave AI-funktioner, der understøtter digitale fællesskaber i stedet for at kannibalisere dem.",
    t7: "Vær med og kontakt os",
    t7q1: "Hvordan kan jeg være med til at bygge og udvikle Theta?",
    t7q1a:
      "Theta skal udvikles af civilsamfundets organisationer, administratorer og alle jer, der bruger platformen. Er der noget, der ikke virker, eller savner du en funktion? Så klik på den lille lampe øverst til højre og giv os din feedback.\n\nOg det er ikke kun teknisk input, vi gerne vil have! Kom også meget gerne med idéer til fx forretningsmodeller eller måder at organisere platformen på. Theta skal udvikles af og for civilsamfundet.",
    t7q2: "Hvem kan jeg spørge, hvis jeg har spørgsmål om Theta?",
    t7q2a:
      "Der er allerede en række åbne grupper på Theta, hvor du kan stille spørgsmål eller se, om andre har spurgt om det samme – tjek fx gruppen [“Velkommen til Theta”](/grupper/316305051440143).\n\nDu kan også altid skrive til os på [support@theta.dk](mailto:support@theta.dk).\n\nEr du journalist og vil høre mere om projektet? Så er du meget velkommen til at skrive til vores presseansvarlige, Tine Maria Borresø, på [tine@osogdata.dk](mailto:tine@osogdata.dk).",
  },
  en: {
    t1: "Theta",
    t1q1: "What is Theta?",
    t1q1a:
      "Theta is a digital community centre: a platform where associations, volunteers and other communities can come together. What makes it special is that Theta is owned by civil society, and that its rules are to be decided democratically by the people it exists for.",
    t1q2: "What is the purpose of Theta?",
    t1q2a:
      "Theta is a mobilisation project. We are building both technology and an organisation that supports democracy.\n\nDigital communities work, but today they live on commercial platforms that neither citizens nor organisations own or have any democratic say over. The platforms are riddled with bots, disinformation, scams and harmful algorithms, and groups can be shut down without warning. Theta is meant to give communities a home where they help set the rules themselves.",
    t1q3: "How is Theta different from other social media?",
    t1q3a:
      "Theta is an attempt to build a new digital infrastructure, and to find out how technology can strengthen democracy instead of weakening it. The difference lies in three things: the **ownership**, the **business model** and the **technology** behind it. You can read more about all three further down.",
    t1q4: "What does it mean that Theta is a beta version?",
    t1q4a:
      "It means that Theta isn’t “finished”. What you see and use now is the first version, and the platform will be developed further together with the admins behind Denmark’s 9,000 Facebook groups and with civil society organisations.\n\nThe project is planned in phases over the first decade:\n\n- **Phase 1** (December 2026 to December 2028) is the development and mobilisation phase.\n- After that comes an **establishment phase**, in which the platform is scaled up and a sustainable funding model is gradually introduced.",
    t2: "Ownership and partners",
    t2q1: "Who owns Theta?",
    t2q1a:
      "Theta is to be owned by Foreningen Theta (the Theta Association), whose board includes the Danish Red Cross, Save the Children Denmark and DGI. In other words, Theta will be owned by civil society.\n\nAnd the circle of owners is set to grow: the goal is at least 50 owners in 2028 and a council of representatives made up of organisations and digital volunteers.",
    t2q2: "Why does it matter that Theta is democratically owned?",
    t2q2a:
      "We believe social media should be seen as critical infrastructure. In Denmark we have a long tradition of owning that kind of thing democratically, so that we ensure fair supply and share the surplus.\n\nDemocratic ownership gives the platform legitimacy, commits those who own it, and protects it from being sold to big tech. On the big platforms, one owner makes the fundamental decisions. On Theta, they are made by the communities the platform exists for.",
    t2q3: "Who supports Theta?",
    t2q3a:
      "A growing number of organisations have announced that they support building the alternative together, through broad collaborations between civil society, volunteers, media and foundations, and with democratic ownership from the start. See the list of supporters here (Danish): [om.theta.dk/tilkendegivelser](https://om.theta.dk/tilkendegivelser/)",
    t2q4: "Who are Os & Data?",
    t2q4a:
      "Os & Data is an NGO organised as a democratic cooperative (F.M.B.A.) with a public-benefit purpose. We are a team of people with different professional backgrounds who want to strengthen digital democracy and give all of us the best starting point for our digital lives. Read more about us here (Danish): [osogdata.dk](https://osogdata.dk)\n\nOs & Data will not own Theta, but is the initiator, project lead and developer during Theta’s first years.",
    t2q5: "Who are CAISA?",
    t2q5a:
      "CAISA is the National Centre for Artificial Intelligence in Society at the University of Copenhagen.\n\nTheta’s algorithms for moderation, recommendations and sorting of content must be transparent and adjustable, and support the communities. The technology must also be used to give access to the most vulnerable groups. That’s why some of Denmark’s sharpest AI researchers are on the team.",
    t2q6: "Why don’t all the small alternatives just join forces?",
    t2q6a:
      "Theta is a member of Nordic Media Lab, an alliance of more than 10 Nordic alternatives. There are ongoing talks and negotiations about consolidating, so we may well see mergers in the Danish ecosystem.\n\nBut the alternatives are built by different people with different strategies and aims, and there are some principles we stand firm on that can make it hard simply to merge:\n\n- Democratic ownership rooted in civil society\n- A non-profit business model\n- Users take part in design and building from the start\n- New features are introduced with care, so we don’t copy something that may be effective and in demand but doesn’t support communities and democratic debate\n\nBeyond that, we don’t dream of replacing one giant with another. We, and many other alternatives in Europe, dream of an ecosystem of hundreds of digital alternatives that users can choose and move between, and that can technically “talk to each other”. That’s called interoperability (see under *The technology*).",
    t2q7: "What if Theta doesn’t exist in a few years? Dare I move my communities?",
    t2q7a:
      "That’s a perfectly fair concern. Nobody has to leave other platforms overnight. Communities can move at their own pace. The goal is a future with several platforms that can talk to each other, instead of one dominant player.\n\nAt the same time, we are doing everything we can to make sure Theta is still here in a few years. The foundations stand together behind phase 1 and intend to continue their support if the project develops as planned. The goal is that associations and volunteers can trust that the platform will still be here in ten years, and that Theta can overcome the notorious network effect and become valuable to users without holding on to them with lock-in mechanisms.",
    t3: "Finances",
    t3q1: "Who pays for Theta?",
    t3q1a:
      "Danish foundations are providing the start-up help in the critical establishment phase, the phase that today stifles many real alternatives.\n\nPhase 1 (December 2026 – December 2028) has a total budget of DKK 33.2 million. More than DKK 25 million has already been secured from TrygFonden, Bikubenfonden, Tuborgfondet, Østifterne, LB Foreningen, Alm. Brand Foreningen 1792, AKF Fonden and Honoréfonden.",
    t3q2: "What is the business model behind Theta?",
    t3q2a:
      "It’s under development, and that’s on purpose. The foundations’ start-up help is meant to give users and organisations stability and security, so they dare to move. At the same time, it gives us time to build a business model with democratic backing.\n\nIn the long run, we will develop the business model together with the owners and users, and it must be compatible with non-profit and public benefit. We don’t rule out particular models in advance, for example payment through memberships and organisations, voluntary user payment, ads on ethical terms, or sharing data with researchers.\n\nNo profit is to be made for owners or shareholders, but running and developing the platform has to be funded.",
    t3q3: "Will there be ads on Theta?",
    t3q3a:
      "That hasn’t been decided yet. Theta is an attempt to challenge the established business models, and we haven’t yet settled how the platform will be funded in the long term. Ads on ethical terms are one of the options we don’t rule out, but the decision will be made together with the owners and users (see above).",
    t4: "Communities on Theta",
    t4q1: "What’s the difference between a public and a private group?",
    t4q1a:
      "Groups are currently a central feature of Theta. When you create a group, you choose whether it should be public or private. Both kinds are shown in the list of all groups, but every Theta user can join a public group, while private groups are more closed.",
    t4q2: "Where can I find new groups?",
    t4q2a:
      "Theta grows every day, and there are already many small communities on the platform. Under **“Explore Groups”** you’ll find an overview of all the groups that have been created, so have a look around!",
    t4q3: "How can I invite others to Theta?",
    t4q3a:
      "Theta gets better the more people from your area and your communities join. With your own invitation link, you can invite them directly and show them the groups you like. Make your invitation link here: [https://app.theta.dk/inviter](/inviter)",
    t4q4: "Why can’t Theta do everything other social media can?",
    t4q4a:
      "What you see now is the first version of Theta. Especially at the start, the platform is meant to mirror the features and navigation of Facebook groups, so that moving is as smooth as possible. The foundation is what associations and volunteers already know: groups with posts, comments and files, events and private messages.",
    t4q5: "What about children and young people on Theta?",
    t4q5a:
      "Children and young people must still be able to be part of civil society’s communities, for example in the sports club and the scout troop. We are developing the solution together with children’s and youth organisations and in line with the law.\n\n## How it works today\n\nTo take part on Theta, you have to be verified, either with MitID or in a short video meeting with us, where you show a passport or other photo ID. So leaders and parents can already use Theta now with MitID, while children have to be verified manually. It works, but it doesn’t scale well to, say, every scout in Denmark.\n\nIf your association has a membership system, it can be connected so that members automatically end up in the right groups. It doesn’t replace personal verification, though.\n\n## Coming in the next 3 to 4 months\n\nWe’re adding an option where verified organisations can verify and invite users to selected groups themselves. An 11-year-old can then be invited into their scout group without having access to the rest of Theta.\n\nWe’d like to develop the solution together with a real organisation, so do get in touch!",
    t5: "Verification and privacy",
    t5q1: "Why verify at all?",
    t5q1a:
      "Theta should be a place where there is a fellow citizen at the other end. That is why we ask everyone to show that they are a real person before they post, react or join a group.\n\n- **Fewer fake profiles:** On other platforms, a large share of profiles are fake. They are used to sow discord, spread extreme content, scam people and influence elections. That is much harder when every account belongs to one real person.\n- **One person, one account:** If someone is excluded for breaking the rules, they cannot just create a new account and carry on.\n- **Safety without surveillance:** The alternative to verifying users is to look through far more of what is written in the communities. We would rather avoid that.\n- **We don’t know who you are:** Verification does not mean we know who you are. We only know that you are someone, and that you have one verified account.",
    t5q2: "What do you do with my information when I verify?",
    t5q2a:
      "## When you use MitID\n\nYou log in with MitID through our supplier Idura. We don’t get your name, your address or your CPR number. We only get a random number that belongs to your MitID. It could look like this: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. We don’t store that number. We turn it into a one-way code and store only the code.\n\n## What is a one-way code?\n\nA one-way code (also called one-way encryption or hashing) is a calculation that turns a number into a long string of characters. The same number always gives the same code, but you can’t work backwards from the code to the number. It is a bit like a fingerprint: you can see whether two prints match, but you can’t tell from the print whose it is.\n\n## What do we use the code for?\n\nOnly one thing. If someone tries to verify another account with the same MitID, we can see that the code already exists and say no. That happens without us knowing who any of the people are.\n\n## If you are verified in a video meeting\n\nIn the meeting, someone at Theta sees the CPR number on your passport or driving licence. The number is turned into a one-way code straight away, and we store only the code. The number itself is not stored, and you don’t send us a picture of your ID. We also store your reason for not using MitID and the time you gave your consent.\n\n## What can others see?\n\nOnly a badge on your profile showing that you are verified.\n\n## If you change your mind\n\nIf you remove your MitID verification under Settings › Verification, we delete the code. If a verification from Theta is withdrawn, we delete that code too.\n\nYou can read more in our [privacy policy](/privatlivspolitik).",
    t5q3: "I don’t use MitID. Can I still be on Theta?",
    t5q3a:
      "We want to accommodate users who don’t want to use MitID. Right now we offer a digital or in-person meeting where you can show us documentation.\n\nWe’re also considering letting organisations apply to become “verification providers”, so you can choose which organisation verifies you, for example your scout club. That way we also have someone to hold accountable if their “verified users” suddenly start behaving badly en masse.",
    t5q4: "So can’t you be anonymous at all?",
    t5q4a:
      "Yes, you can. You can still take part anonymously in a community centre if that community centre allows it, just like in Facebook groups.\n\nBut until now nobody has “dared” to build a platform where you actually have to stand by who you are and what you do. If we are to be a platform for democratic debate and for physical and digital communities for all Danes (including the youngest), we have to take better care of each other. Both must be able to exist, but the (accountability-)“free” platforms already exist in large numbers. We believe a great many Danes are hungry for a platform with more safety and the assurance that there is a fellow citizen at the other end.",
    t5q5: "Is my data encrypted?",
    t5q5a:
      "Yes, in several ways:\n\n- **On the way to and from Theta:** All traffic between your phone or computer and Theta is encrypted (HTTPS). So are the connections between Theta’s servers and the database.\n- **On the servers:** All of Theta’s disks in the data centre are encrypted. That covers the database and every picture, video and file shared on Theta. Pictures, videos and files are also encrypted one by one with platform-specific keys.\n- **Private messages:** Messages, conversation names and the excerpts in notifications are encrypted in the database with one key per conversation. The keys live in a separate key system that logs every time a key is fetched.\n- **Backups:** Our backups are encrypted before they leave the data centre, so the company that stores them cannot read them.\n\nYour username and email address sit on the encrypted disks, but are not encrypted separately in the database. Your name is shown on Theta, and we need to be able to send you emails.\n\nPrivate messages are not end-to-end encrypted, as they are in Signal, for example. Theta has to be able to read them to show them to you and send notifications. If someone reports a message, the moderators and Theta’s admins can see a copy of it.\n\nYou can read more in our [privacy policy](/privatlivspolitik), and the code is open at [github.com/osogdata/theta](https://github.com/osogdata/theta).",
    t6: "The technology",
    t6q1: "Why do you call Theta “digital infrastructure”?",
    t6q1a:
      "Infrastructure is society’s physical and organisational facilities: what it takes for society to function. Think of water supply, railways, the power grid and telephone lines.\n\nWe believe social media should be seen as critical infrastructure, because it is essential for our communities to function. Theta is both a digital facility (the platform you see here) and an organisational facility that makes democratic participation possible. That’s why Theta is more than a website or a social medium.",
    t6q2: "How is Theta built, and who builds it?",
    t6q2a:
      "Right now it’s the partners in Os & Data who develop the technical side of Theta, together with civil society players and digital volunteers. At Os & Data, Niels and Thea, for example, code and maintain what you see on the screen.\n\nTheta started on Discourse, an open-source platform for internet forums, which gave us a well-tested foundation so we could get started quickly. Since then we have built our own platform, because groups are the core of Theta: who may see what in a public, private or secret group has to be exactly right every time, and we wanted full control over that.\n\nThe platform is built on well-known and well-documented open-source components, and on top of it we make our own apps. That also gives us the freedom to move parts of Theta onto protocols: a way of making sure different systems can talk to each other. We’d like to explore that in the coming years.\n\nAre you a nerd curious about the technology behind it? The documentation is openly available here: [github.com/osogdata/theta](https://github.com/osogdata/theta)",
    t6q3: "Where does the Theta platform live?",
    t6q3a:
      "Like all other digital services, Theta depends on data centres to store, process and deliver information safely and efficiently.\n\nTheta lives in Computerome at Risø, a secure Danish data centre owned by DTU (Technical University of Denmark) that fully complies with GDPR and NIS2. Read more about Computerome here: [computerome.dk](https://www.computerome.dk)",
    t6q4: "How do you make sure Theta works and is secure?",
    t6q4a:
      "We use automated tools (CI/CD) that check the code every time it changes. Before a change reaches users, it is tested thoroughly, and every week we scan the whole codebase for security holes.",
    t6q5: "What is open source, and why is Theta open source?",
    t6q5a:
      "Open source means that the source code of a piece of software is freely available to everyone. It’s important to us that the platform becomes 100% open source, so others can reuse parts of our work, and so similar projects in other countries can get started even more easily.",
    t6q6: "What does interoperability mean, and why does it matter?",
    t6q6a:
      "Interoperability is a bit of a mouthful, but in practice it means that we are building a platform that can bridge to many other platforms. We believe in a future where social platforms can talk to each other, so you aren’t locked into one platform and its owners, and where you can reach your network from several platforms without everyone having to be in the same place as you.\n\nPart of the idea is also that it should be easy to move data from one place to another. That’s why we’re building digital “moving vans”, so users can import and export data from their groups.",
    t6q7: "Is my feed controlled by an algorithm?",
    t6q7a:
      "Not at the moment. But it may be in time, if you choose it yourself. Together with CAISA, we are exploring how AI can be used in a way that supports democracy, for example as an AI-based moderation tool or as algorithms users can adjust themselves.",
    t6q8: "How will you use AI on the platform?",
    t6q8a:
      "We will experiment with AI in various features, including:\n\n- **Recommendation algorithms** that users themselves have a say over, and that help them find relevant communities, knowledge and debates.\n- **Help with moderation**, so admins get help spotting potentially problematic content that a human needs to look at. There will always be a human making the final decision to moderate.\n- **Better search**: When is the next general meeting? Has there been advice and debate about school refusal before? AI can help communities and their admins give users the information they are looking for.",
    t6q9: "Do you use AI to develop Theta?",
    t6q9a:
      "Yes. Os & Data’s staff may use AI in development. Our developers use Claude Code and other AI-based software development tools, for example, because it lets them get much further and respond to feedback much faster.\n\nAs an organisation, though, we are very concerned about the growing power of the AI industry, and so we are actively examining the technology’s role on Theta. Together with the research centre CAISA, we are working on how, if possible, to make AI features that support digital communities instead of cannibalising them.",
    t7: "Get involved and contact us",
    t7q1: "How can I help build and develop Theta?",
    t7q1a:
      "Theta is to be developed by civil society organisations, admins and all of you who use the platform. Is something not working, or are you missing a feature? Then click the little lamp in the top right and give us your feedback.\n\nAnd it’s not only technical input we’d like! You’re also very welcome to bring ideas for, say, business models or ways of organising the platform. Theta is to be developed by and for civil society.",
    t7q2: "Who can I ask if I have questions about Theta?",
    t7q2a:
      "There are already a number of open groups on Theta where you can ask questions or see whether others have asked the same. Check out the group [“Velkommen til Theta”](/grupper/316305051440143), for example.\n\nYou can also always write to us at [support@theta.dk](mailto:support@theta.dk).\n\nAre you a journalist wanting to hear more about the project? You’re very welcome to write to our press officer, Tine Maria Borresø, at [tine@osogdata.dk](mailto:tine@osogdata.dk).",
  },
  // Unreviewed Greenlandic (OSO-1684): drafts for the translator; shown in Danish until approved.
  kl: {
    t1: "Theta",
    t1q1: "Theta suua?",
    t1q1a:
      "Theta tassaavoq innuttaasut katersortarfiat digitaliusoq: platformi, peqatigiiffiit, kajumissutsiminnik sulisut peqatigiinnerillu allat naapiffigisinnaasaat. Immikkut ittuuvoq Theta innuttaaqatigiinnit pigineqarmat, malittarisassallu platformip atuisussaanit demokratiskiusumik aalajangerneqassammata.",
    t1q2: "Theta sumut siunertaqarpa?",
    t1q2a:
      "Theta tassaavoq inuit peqataatinnissaannik suliniut. Teknologiimik aamma kattuffimmik demokratiimik tapersersuisumik sanaartorpugut.\n\nPeqatigiinnerit digitaliusut ingerlapput, kisianni ullumikkut niuernermik siunertalinnik platformeqarput, innuttaasunit kattuffinnilluunniit pigineqanngitsunik demokratiskiusumillu sunniuteqarfigineqarsinnaanngitsunik. Platformit bottinit, paasissutissanik eqqunngitsunik, peqquserlunnernik algoritminillu ajoqutaasunik sunnerneqarsimapput, eqimattallu kalerriinertaqanngitsumik matuneqarsinnaapput. Theta peqatigiinnernut angerlarsimaffiliissaaq, tassani malittarisassat aalajangersarnerini namminneq peqataasinnaallutik.",
    t1q3: "Theta qanoq inuit attaveqatigiittarfiinit allanit allaanerua?",
    t1q3a:
      "Theta tassaavoq attaveqaasersuutinik digitaliusunik nutaanik sanaartorniarneq, aammalu teknologiip demokratii sanngiillisinnagu qanoq nakussatsissinnaaneraa paasiniarneq. Assigiinngissutaapput pingasut: **piginnittuuneq**, **niuernermik aaqqissuussineq** aamma **teknologii** tunuaniittoq. Pingasuusut tamarmik pillugit ataani atuarnerusinnaavutit.",
    t1q4: "Theta betaversioniunera qanoq isumaqarpa?",
    t1q4a:
      "Tassa Theta suli “naammassinngilaq”. Maanna takusat atortakkatillu tassaavoq versioni siulleq, platformilu Danmarkimi Facebookimi eqimattat 9.000-it aqutsisuinik innuttaaqatigiillu kattuffiinik suleqateqarluni ineriartortinneqassaaq.\n\nSuliniut ukiut qulit siulliit ingerlanerini immikkoortunut pilersaarusiorneqarsimavoq:\n\n- **Immikkoortoq 1** (decembari 2026-imit decembari 2028-mut) tassaavoq ineriartortitsinermi peqataatitsinermilu immikkoortoq.\n- Tamatuma kingorna **aallartitsinermi immikkoortoq** malissaaq, platformi annertusarneqassalluni aningaasalersuinissamullu periaaseq ataavartoq arriitsumik atulersinneqassalluni.",
    t2: "Piginnittuuneq suleqatillu",
    t2q1: "Kia Theta pigaa?",
    t2q1a:
      "Theta Foreningen Theta-mit pigineqassaaq, siulersuisuniillutik Røde Kors, Red Barnet aamma DGI. Allatut oqaatigalugu Theta innuttaaqatigiinnit pigineqalissaaq.\n\nPiginnittullu amerlisassapput: Siunertaavoq 2028-mi piginnittut minnerpaamik 50-iunissaat, kattuffinnillu digitalikkullu kajumissutsiminnik sulisunit sinniisoqarfeqalernissaq.",
    t2q2: "Sooq Theta demokratiskiusumik pigineqarnissaa pingaaruteqarpa?",
    t2q2a:
      "Isumaqarpugut inuit attaveqatigiittarfii attaveqaasersuutitut pingaaruteqarluinnartutut isigineqartariaqartut. Danmarkimi taamaattunik demokratiskiusumik piginnittarneq sivisuumik ileqqorisimavarput, taamaalilluta pilersuineq naligiimmik qulakkeertarparput sinneqartoorutillu avitseqatigiissutigalugit.\n\nDemokratiskiusumik piginnittuuneq platformimut tunngavissaqarnermik pilersitsivoq, piginnittunut pisussaaffiliivoq, big tech-imullu tunineqarnissaanit illersuilluni. Platformini anginerni piginnittup ataatsip aalajangiinerit tunngaviusut aalajangertarpai. Theta-mi peqatigiinnernit platformip atugassiarisaanit aalajangerneqartarput.",
    t2q3: "Theta kikkunnit tapersersorneqarpa?",
    t2q3a:
      "Kattuffiit amerliartortut nalunaarutigereerpaat taarsiussamik peqatigiilluta sanaartornissarput tapersersoraat, innuttaaqatigiit, kajumissutsiminnik sulisut, tusagassiuutit aningaasaateqarfiillu akornanni suleqatigiissitsinikkut, aallaqqaataaniillu demokratiskiusumik pigineqarluni. Tapersersuisut allattorsimaffiat maani takuuk: [om.theta.dk/tilkendegivelser](https://om.theta.dk/tilkendegivelser/)",
    t2q4: "Os & Data kinaava?",
    t2q4a:
      "Os & Data tassaavoq NGO, peqatigiiffittut niuernermik ingerlatsisutut demokratiskiusutut (F.M.B.A.) aaqqissuussaq tamanullu iluaqutaasussamik siunertalik. Sulisuuvugut ilinniagaqarnikkut assigiinngitsunik tunuliaqutallit, digitalimik demokratii nakussatsikkusullugu tamattalu digitalimik inuunitsinnut aallaavissaqarluarnissarput kissaatigalugu. Uagut pillugut paasisaqarnerorusukkuit (qallunaatut): [osogdata.dk](https://osogdata.dk)\n\nOs & Data-p Theta piginnissanngilaa, kisianni Theta-p ukiuini siullerni aallarnisaasuuvoq, suliniummut siuttuulluni ineriartortitsisuullunilu.",
    t2q5: "CAISA kinaava?",
    t2q5a:
      "CAISA tassaavoq Københavns Universitet-imi Det Nationale Center for AI i Samfundet.\n\nTheta-p algoritmii nakkutilliinermut, innersuussinermut imarisallu tulleriiaarnerannut atorneqartut takusinnaasuussapput, aaqqiivigineqarsinnaassallutik peqatigiinnerillu tapersersortassallugit. Teknologii aamma inunnut atugarliornerpaanut iserfissaqartitsinissamut atorneqassaaq. Taamaattumik Danmarkimi AI-mik ilisimatuut silatunerpaat ilaat suleqatigaagut.",
    t2q6: "Sooq taarsiussat mikisut tamarmik kattunngillat?",
    t2q6a:
      "Theta Nordic Media Lab-imi ilaasortaavoq, tassaavoq Nunani Avannarlerni taarsiussat 10-it sinnerlugit kattuffiat. Ataatsimoortitsinissaq pillugu oqaloqatigiinnerit isumaqatiginninniarnerillu ingerlaannarput, taamaattumik Danmarkimi digitalimik pinngortitami kattussisoqarnissaa ilimanaateqarluarpoq.\n\nKisianni taarsiussat inunnit assigiinngitsunit, periaatsinik siunertanillu assigiinngitsunik sanaajupput, tunngavigisatsinnillu aalajaatsunik peqarpugut, kattunnissaq ajornakusoortissinnaasunik:\n\n- Demokratiskiusumik piginnittuuneq innuttaaqatigiinni tunngaveqartoq\n- Niuernermik aaqqissuussineq sinneqartoorutissarsiunngitsoq (non-profit)\n- Atuisut aallaqqaataaniit ilusiliinermi sanaartornermilu peqataapput\n- Atuuffiit nutaat eqqarsaatigilluarlugit atulersinneqartarput, taamaalilluta sunniuteqarluartunik piumaneqartunillu, kisianni peqatigiinnernik demokratiskiusumillu oqallinnernik tapersersuinngitsunik assilinninnata\n\nAammattaaq anginerpaartaq ataaseq allamik taarsernissaa kissaatiginngilarput. Uagut, Europamilu taarsiussat allat amerlasuut, takorloorparput taarsiussat digitaliusut untritilippassuit pinngortitaat, atuisut akornanni toqqaasinnaasaat ingerlaarfigisinnaasaallu, teknikkikkullu “oqaloqatigiissinnaasut”. Tamanna interoperabilitetimik taaneqarpoq (takuuk *Teknologii* ataani).",
    t2q7: "Theta ukiut arlallit qaangiuppata peqarunnaarpat qanoq? Peqatigiinnikka nuussallugit toqqissisimasinnaavunga?",
    t2q7a:
      "Tamanna isumaaluutigineqarnissaa naleqqulluinnarpoq. Kinaluunniit platformit allat ullormit ullormut qimattariaqanngilai, peqatigiinnerit namminneq sukkassutsitik malillugu nuussinnaapput. Siunertaavoq siunissami platformit arlallit oqaloqatigiissinnaasut, ataatsip naalagaanerata taarsiullugu.\n\nTaamatuttaaq sapinngisatsinnik iliorpugut Theta ukiut arlallit qaangiuppata suli peqarnissaanut. Aningaasaateqarfiit immikkoortoq 1 ataatsimoorlutik tapersersorpaat, suliniullu pilersaarutit malillugit ineriartorpat tapersersuinertik ingerlateqqikkusuppaat. Siunertaavoq peqatigiiffiit kajumissutsiminnillu sulisut tatigisinnaassagaat platformi ukiut qulit qaangiuppata suli maaniissasoq, Theta-lu attaveqatigiinnerup sunniutaa tusaamasaq qaangersinnaassagaa atuisunullu naleqarluni, atuisut tigummiinnarniarlugit periaatsinik atuinngikkaluarluni.",
    t3: "Aningaasaqarneq",
    t3q1: "Theta kimit akilerneqarpa?",
    t3q1a:
      "Danmarkimi aningaasaateqarfiit aallartitsinermi immikkoortumi pingaaruteqarluinnartumi inunngornermi ikiuisuupput, immikkoortoq, ullumikkut taarsiussanik piviusunik amerlasuunik nungusaasartoq.\n\nImmikkoortoq 1 (decembari 2026-imit decembari 2028-mut) aningaasartuutissatut 33,2 mio. kr.-inik tamakkiisumik killiliuffeqarpoq. 25 mio. kr.-it sinnerlugit TrygFonden, Bikubenfonden, Tuborgfondet, Østifterne, LB Foreningen, Alm. Brand Foreningen 1792, AKF Fonden aamma Honoréfonden-imit qulakkeerneqareerput.",
    t3q2: "Theta-p tunuani niuernermik aaqqissuussineq sunaava?",
    t3q2a:
      "Suli ineriartortinneqarpoq, tamannalu piaaraluta taamaappoq. Aningaasaateqarfiit inunngornermi ikiuinerat atuisunut kattuffinnullu aalajaannermik toqqissisimanermillu tunniussissaaq, nuunnissamut qunusaarnatik. Tamatumalu peqatigisaanik piffissaqalersippaatigut niuernermik aaqqissuussinermik demokratiskiusumik tapersersorneqartumik sanaartornissatsinnut.\n\nSivisunerusumik isigalugu niuernermik aaqqissuussineq piginnittut atuisullu peqatigalugit ineriartortissavarput, non-profit-imullu tamanullu iluaqutaasumut naapertuuttuussaaq. Aaqqissuussinerit aalajangersimasut siumoortumik itigartinngilavut, ass. ilaasortaanikkut kattuffiitigulluunniit akiliineq, atuisut kajumissutsiminnik akiliinerat, ileqqorissaarnermut naapertuuttumik nittarsaassinerit imaluunniit ilisimatusartunut paasissutissanik avitseqatigiinneq.\n\nPiginnittunut aktiaatilinnulluunniit sinneqartoorutissarsiortoqassanngilaq, kisianni ingerlatsineq ineriartortitsinerlu aningaasalersorneqassapput.",
    t3q3: "Theta-mi nittarsaassinernik peqalissava?",
    t3q3a:
      "Suli aalajangerneqanngilaq. Theta tassaavoq niuernermik aaqqissuussinerit pioreersut unammillerniarnerat, platformilu sivisuumik qanoq aningaasalersorneqassanersoq suli aalajangiunngilarput. Ileqqorissaarnermut naapertuuttumik nittarsaassinerit periarfissat itigartinngisatta ilagaat, kisianni aalajangiineq piginnittut atuisullu peqatigalugit pissaaq (qulaani takuuk).",
    t4: "Theta-mi peqatigiinnerit",
    t4q1: "Eqimattat tamanut ammasut matoqqasullu qanoq assigiinngissuteqarpat?",
    t4q1a:
      "Eqimattat maannakkut Theta-mi atuuffiit qitiusut ilagaat. Eqimattamik pilersitsiguit tamanut ammasuussanersoq matoqqasuussanersorluunniit toqqassavat. Assigiinngitsut marluk tamarmik eqimattat tamarmik allattorsimaffianni takutinneqarput, kisianni Theta-mi atuisut tamarmik eqimattami tamanut ammasumi ilaasortanngorsinnaapput, eqimattalli matoqqasut matoqqanerupput.",
    t4q2: "Eqimattat nutaat sumi nassaarisinnaavakka?",
    t4q2a:
      "Theta ulluinnarni annertusiartorpoq, platformimilu peqatigiinnerit mikisut amerlasuut pereerput. **“Eqimattat misissukkit”** ataani eqimattat pilersinneqarsimasut tamarmik takusinnaavatit, taamaattumik misissuigit!",
    t4q3: "Allanik Theta-mut qanoq qaaqqusisinnaavunga?",
    t4q3a:
      "Inuit amerlanerusut peqataappata Theta pitsaanerulissaaq. Linki nammineq pigisat atorlugu inunnik Theta-mut qaaqqusisinnaavutit, eqimattallu nammineq ilaasortaaffigisatit inassutigisinnaavatit. Qaaqqusissummut linkit maani suliariuk: [https://app.theta.dk/inviter](/inviter)",
    t4q4: "Sooq Theta inuit attaveqatigiittarfiisa allat pisinnaasaannik tamanik pisinnaanngila?",
    t4q4a:
      "Maanna takusat tassaavoq Theta-p versionia siulleq. Pingaartumik aallaqqaammut platformi Facebookimi eqimattat atuuffiinik ingerlaarfiinillu assilissaaq, nuunnissaq sapinngisamik oqitsunngorlugu. Tunngaviuvoq peqatigiiffiit kajumissutsiminnillu sulisut ilisimareersaat: eqimattat allagarsiussanik, oqaaseqaatinik filinillu imallit, pisussat oqariartuutillu matoqqasut.",
    t4q5: "Theta-mi meeqqat inuusuttullu qanoq iliuuseqarfigisarpisigik?",
    t4q5a:
      "Meeqqat inuusuttullu innuttaaqatigiit peqatigiinnerinut ilaasinnaannassapput, ass. timersoqatigiiffimmi spejderillu eqimattaanni. Aaqqiissut meeqqat inuusuttullu kattuffiinik peqateqarluta inatsisillu naapertorlugit ineriartortipparput.\n\n## Ullumikkut ima ippoq\n\nTheta-mi peqataaniaruit uppernarsarsimassaatit, MitID atorlugu imaluunniit uagutsinnik videokkut ataatsimiinnermi naatsumi, tassani passit assilissallu allat ilisarnaataasut takutissallugit. Siuttut angajoqqaallu maannakkut MitID atorlugu Theta atorsinnaavaat, meeqqalli assaannarmik uppernarsarneqartariaqarput. Tamanna ingerlavoq, kisianni ass. Danmarkimi spejderinut tamanut annertusarneqarsinnaanngitsorujussuuvoq.\n\nPeqatigiiffissinni ilaasortanik allattuiffeqarpat atassuserneqarsinnaavoq, ilaasortat nammineerlutik eqimattanut eqqortunut ilanngunneqartarnissaat siunertaralugu. Taamaattorli inummut ataatsimut uppernarsaaneq taarsersinnaanngilaa.\n\n## Qaammatini tulliuttuni 3-4-ni pilissaaq\n\nPeriarfissamik ilassivugut, kattuffiit uppernarsakkat namminneq atuisunik uppernarsaasinnaalissallutik eqimattanullu toqqakkanut qaaqqusisinnaalissallutik. Taava 11-inik ukiulik spejderit eqimattaannut qaaqqusaasinnaavoq, Theta-p sinneranut iserfissaqanngikkaluarluni.\n\nAaqqiissut kattuffimmik piviusumik peqateqarluta ineriartortikkusupparput, taamaattumik attaveqarfigitigut!",
    t5: "Uppernarsaaneq namminermullu paasissutissat",
    t5q1: "Sooq kinaassuseq uppernarsarneqartariaqarpa?",
    t5q1a:
      "Theta tassaassaaq innuttaasup naatsorsuutigisinnaasaa. Taamaattumik kikkut tamaasa qinnuigisarpagut kinaanertik uppernarsassagaat, allatsigatik, qisuariartigatik imaluunniit eqimattami ilaasortanngortigatik.\n\n- **Profilit salloqittaatit ikinnerusut:** Platformini allani profilit ilarpassui salloqittaataapput. Aaqqiagiinnginnermik pilersitsiniutitut, imarisanik ingasattajaartorujussuarnik siaruarterinissamut, peqquserlunnermut toqqaanissamillu sunniiniarnermut atorneqartarput. Tamakku ajornakusoornerulissapput konto tamarmik inuttaveqarunik.\n- **Inuk ataaseq, konto ataaseq:** Malittarisassanik unioqqutitsineq pissutigalugu mattussisoqarpat, kontomik nutaamik pilersitsiinnarluni ingerlaqqittoqarsinnaanngilaq.\n- **Toqqissisimaneq nakkutiginninnertaqanngitsoq:** Atuisut uppernarsanngikkutsigit, peqatigiinnerni allanneqartut annertunerujussuarmik misissortariaqassavavut. Tamanna pinaveersaarusupparput.\n- **Kinaanerit ilisimanngilarput:** Uppernarsaaneq isumaqanngilaq kinaanerit nalunngikkipput. Taamaallaat nalunngilarput arlaannut ilaasutit kontoqarlutillu uppernarsakkamik.",
    t5q2: "Uppernarsarneqarninni paasissutissat uannut tunngasut qanoq atortarpisigit?",
    t5q2a:
      "## MitID atorukku\n\nPilersuisorput Idura aqqutigalugu MitID-mut isertarputit. Atit, najukkat inuup-normualuunniit pissanngilagut. Normu nalaatsortoq MitID-nut atasoq pissavarput. Soorlu imatut isikkoqarsinnaavoq: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Normu taanna toqqussanngilarput. Kodimut utertinneqarsinnaanngitsumut allanngortissavarput kodilu kisiat toqqorlugu.\n\n## Kodi utertinneqarsinnaanngitsoq suua?\n\nKodi utertinneqarsinnaanngitsoq (aamma paasiuminaallisakkamik hashingimilluunniit taaneqartartoq) kisitsinermi periaasaavoq, naqinnerpassuit atorlugit normuliuutaasoq. Normu taannaaguni kodilimik assinganik pilersitsiuaannarpoq, utimullu kodimiit normumut kisinneqarsinnaanani. Inussat ipaasaanut assinguvoq: ipaasat marluk assigiinnersut takuneqarsinnaapput ipaasamili takuneqarsinnaanngilaq kiap piginerai.\n\n## Kodi sumut atortarparput?\n\nAtaasiinnaq. MitID taanna atorlugu kontomik allamik uppernarsaaniartoqarpat, takusinnaavarput kodi atuutereernersoq itigartillugulu. Tamanna pissaaq kina taamaaliornersoq takusinnaanatigu.\n\n## Videokkut ataatsimiinnermi uppernarsarneqaruit\n\nSulisup Thetameersup naapinnerani taassuma passinniittoq biilernermulluunniit allagartanniittoq inuup normua takussavaa. Normu ingerlaannaq kodimut utertinneqarsinnaanngitsumut allanngortinneqassaaq, kodilu kisiat toqqussavarput. Normutaa toqqorneqassanngilaq aamma kinaassutsimut ilisarnaatinni asseq nassiutissanngilat. Aamma sooq MitID-mik atuinnginninnut peqqutit toqqussavarput akuersissuteqarnerpillu ullua.\n\n## Allat suna takusinnaavaat?\n\nProfilinni uppernarsarneqarsimanerit taamaallaat takuneqarsinnaavoq.\n\n## Peqqissimiguit\n\nMitID-mik uppernarsaanerit Inissiiffiit › Uppernarsaaneq-mi peerukku, kodi peertarparput. Theta-mit uppernarsaaneq tunuartinneqarpat, kodi taanna aamma peertarparput.\n\n[Namminermut paasissutissat pillugit politikkitsinni](/privatlivspolitik) atuarnerusinnaavutit.",
    t5q3: "MitID atunngilara. Taava Theta-mi peqataasinnaavunga?",
    t5q3a:
      "Atuisut MitID atorusunngitsut naapikkusupparput. Maannakkut digitalikkut imaluunniit timikkut ataatsimiinnissaq siunnersuutigaarput, tassani uppernarsaatinik takutitsisinnaallutit.\n\nAamma eqqarsaatigaarput kattuffiit “uppernarsaasartutut” qinnuteqarsinnaalernissaat, taamaalilluni kattuffik sorleq uppernarsaasussaanersoq nammineq toqqarsinnaallugu, ass. spejderit peqatigiiffiat. Taamaalilluta akisussaatitassaqassaagut, “atuisuisa uppernarsakkat” amerlasoorpassuarmik ajortumik pissusilersulerpata.",
    t5q4: "Taava ateqanngitsuusinnaanngivippunga?",
    t5q4a:
      "Ateqanngitsuusinnaavutit. Innuttaasut katersortarfianni ateqanngitsutut suli peqataasinnaavutit, katersortarfiup akuerippagu, Facebookimi eqimattani pisartutut.\n\nKisianni maannamut kinaluunniit “sapersimanngilaq” platformimik sanaartornissaq, tassani kinaanerlutit iliuuserisatillu ilumut akisussaaffigisariaqarlugit. Demokratiskiusumik oqallinnermut timikkullu digitalikkullu peqatigiinnernut danskit tamarmik (aamma inuusunnerpaat) platformiussagutta, imminnut paarilluarnerusariaqarpugut. Marluullutik atuussinnaassapput, kisianni platformit (akisussaaffimmit) “namminersortut” amerlaqisut pioreerput. Upperaarput danskit amerlaqisut platformimik toqqissisimanarnerusumik, akiani innuttaaqataasoqartoq qularnaannerusumik, kissaateqartut.",
    t5q5: "Paasissutissakka paasiuminaallisagaappat (krypteret)?",
    t5q5a:
      "Aap, arlalinnik periaaseqarluta:\n\n- **Theta-mut Theta-millu ingerlaarnerminni:** Oqarasuaativit qarasaasiavilluunniit Theta-llu akornanni attaveqarneq tamarmi paasiuminaallisagaavoq (HTTPS). Theta-p serveriisa databasillu akornanni attaveqarnerit aamma taamaapput.\n- **Serverini:** Theta-p diskii datacenterimiittut tamarmik paasiuminaallisagaapput. Tamanna databasimut assinullu, videonut filinullu Theta-mi siammarneqartunut tamanut atuuppoq. Assit, videot filillu aamma immikkut tamarmik paasiuminaallisarneqartarput, platformimut immikkut matuersaatit atorlugit.\n- **Oqariartuutit matoqqasut:** Oqariartuutit, oqaloqatigiinnerit aqqi nalunaarutinilu oqariartuutit ilaat databasimi paasiuminaallisagaapput, oqaloqatigiinnermut ataatsimut matuersaat ataaseq atorlugu. Matuersaatit immikkut matuersaateqarfimmiipput, matuersaammik aallertoqaraangat tamatigut nalunaarsuisartumi.\n- **Backup:** Backupivut datacenterimit anninnginnerminni paasiuminaallisarneqartarput, taamaalilluni suliffeqarfiup toqqortuisup atuarsinnaanngilai.\n\nAtuisutut atit e-mailillu diskini paasiuminaallisakkaniipput, databasimili immikkut paasiuminaallisagaanngillat. Atit Theta-mi takutinneqartarpoq, e-mailinillu nassissinnaasariaqarpatsigit.\n\nOqariartuutit matoqqasut end-to-end-imik paasiuminaallisagaanngillat, soorlu Signal-imi. Theta-p atuarsinnaasariaqarpai ilinnut takutissinnaajumallugit nalunaarutinillu nassiussisinnaajumalluni. Oqariartuut nalunaarutigineqarpat, nakkutilliisut Theta-llu aqutsisui assilineranik takusinnaapput.\n\n[Namminermut paasissutissat pillugit politikkitsinni](/privatlivspolitik) atuarnerusinnaavutit, kodilu ammasumik uani takuneqarsinnaavoq: [github.com/osogdata/theta](https://github.com/osogdata/theta).",
    t6: "Teknologii",
    t6q1: "Sooq Theta “attaveqaasersuutitut digitaliusutut” taasarpisiuk?",
    t6q1a:
      "Attaveqaasersuutit tassaapput inuiaqatigiit sanaartugaat timikkut aaqqissuussinikkullu, inuiaqatigiit ingerlasinnaaniassappata pisariaqartut. Eqqarsaatigikkit imermik pilersuineq, jernbanit, innaallagissamik aqqutit oqarasuaatikkullu attaveqaatit.\n\nIsumaqarpugut inuit attaveqatigiittarfii attaveqaasersuutitut pingaaruteqarluinnartutut isigineqartariaqartut, peqatigiinnitta ingerlasinnaanissaannut aalajangiisuummata. Theta tassaavoq sanaartugaq digitaliusoq, platformi maani takusat, aammalu aaqqissuussineq demokratiskiusumik peqataasinnaanermik periarfissiisoq. Taamaattumik Theta nittartakkamit inuilluunniit attaveqatigiittarfiannit annertuneruvoq.",
    t6q2: "Theta qanoq sanaajua, kialu sanaartorpaa?",
    t6q2a:
      "Maannakkut Os & Data-mi suleqatigiit Theta-p teknikkikkut ilaa ineriartortippaat, innuttaaqatigiinnit suleqatinik digitalikkullu kajumissutsiminnik sulisunik peqateqarlutik. Os & Data-mi ass. Niels aamma Thea isiginnaarummi takusat kodilerlugit aserfallatsaaliortarpaat.\n\nTheta Discourse-imi aallartippoq, tassaasoq internettimi oqallittarfinnut open source-platformi, tunngavimmik misilerarluagaasumik tunniussisoq, sukkasuumik aallarnissinnaaniassagatta. Tamatuma kingorna platformimik namminerisatsinnik sanaartorpugut, eqimattat Theta-p qitiummatigit: Kia suna takusinnaaneraa eqimattami tamanut ammasumi, matoqqasumi toqqortamiluunniit eqqortuuaannassaaq, tamannalu tamakkiisumik aqussinnaarusupparput.\n\nPlatformi open source-imik ilisimaneqarluartunik allaaserineqarluartunillu ilaqarluni sanaajuvoq, qulaanilu appinik namminerisatsinnik sanaartortarpugut. Tamatuma aamma periarfissippaatigut Theta-p ilaannik protokollinut nuussinissamut, systemit assigiinngitsut oqaloqatigiissinnaanissaannik qulakkeerinissamut periaaseq. Tamanna ukiuni aggersuni misissorusupparput.\n\nTeknologiimik soqutiginnilluinnarpit tunuaniittullu paasiumavigit? Allaaserinninneq ammasumik maaniippoq: [github.com/osogdata/theta](https://github.com/osogdata/theta)",
    t6q3: "Theta-platformi sumiippa?",
    t6q3a:
      "Digitalimik kiffartuussinerit allat tamarmik assigalugit Theta paasissutissanik toqqorsivinnik pisariaqartitsivoq, paasissutissat isumannaatsumik pitsaasumillu toqqorsinnaaniassammagit, suliarisinnaaniassammagit tunniussinnaaniassammagillu.\n\nTheta Risø-mi Computerome-miippoq, Danmarkimi paasissutissanik toqqorsivik isumannaatsoq, DTU-mit (Danmarks Tekniske Universitet) pigineqartoq GDPR-ilu NIS2-lu tamakkiisumik malittarisaa. Computerome pillugu maani atuarnerugit: [computerome.dk](https://www.computerome.dk)",
    t6q4: "Theta ajunngitsumik atorneqarsinnaanissaa isumannaatsuunissaalu qanoq qulakkeertarpisiuk?",
    t6q4a:
      "Sakkunik nammineerluni ingerlasunik (CI/CD) atuivugut, kodi allanngortinneqaraangat tamaviat misissortartunik. Allanngortitaq atuisunut anngutsinnagu misilerarluarneqartarpoq, sapaatillu akunneri tamaasa kodi tamaat isumannaannginnernik misissortarparput.",
    t6q5: "Open source suua, sooqlu Theta taamaattuua?",
    t6q5a:
      "Open source isumaqarpoq software-p kodiata aallaavia tamanit atorneqarsinnaasoq. Uagutsinnut pingaaruteqarpoq platformi 100 %-imik open source-iulernissaa, allat suliatta ilaannik atueqqissinnaaqqullugit, nunanilu allani suliniutit assingusut suli oqinnerusumik aallarnissinnaaqqullugit.",
    t6q6: "Interoperabilitet qanoq isumaqarpa, sooqlu pingaaruteqarpa?",
    t6q6a:
      "Interoperabilitet oqaaseq sivisoorujussuuvoq, kisianni piviusumik isumaqarpoq platformimik sanaartortugut platformit allat amerlasuut ikaarfigisinnaasaannik. Siunissaq upperaarput, tassani inuit attaveqatigiittarfii oqaloqatigiissinnaasut, platformimut ataatsimut piginnittuinullu parnaaqqasimanngikkallutit, platformillu arlallit aqqutigalugit attaveqatitit anguniarsinnaallugit, tamarmik illit sumiiffinniinnissaat pisariaqartinnagu.\n\nEqqarsaatip ilagaa aamma paasissutissat sumiiffimmiit sumiiffimmut allamut oqitsumik nuunneqarsinnaanissaat. Taamaattumik digitalimik “nuussissutinik” sanaartorpugut, atuisut eqimattaminniit paasissutissat eqqussinnaaniassammatigit anillatsissinnaaniassammatigillu.",
    t6q7: "Allagarsiussat takusakka algoritmimit aqunneqarpat?",
    t6q7a:
      "Maannakkut aqunneqanngillat. Kisianni piffissap ingerlanerani taamaalisinnaapput, nammineq toqqarukku. CAISA peqatigalugu misissorparput AI qanoq demokratiimik tapersersuisumik atorneqarsinnaanersoq, ass. AI-mik tunngavilimmik nakkutilliinermi sakkutut imaluunniit algoritmitut atuisut nammineq aaqqiivigisinnaasaannik.",
    t6q8: "Platformimi AI qanoq atorniarpisiuk?",
    t6q8a:
      "Atuuffinni assigiinngitsuni AI misileraaffigissavarput, soorlu:\n\n- **Innersuussinermi algoritmit**, atuisut nammineq sunniuteqarfigisinnaasaat, peqatigiinnernik, ilisimasanik oqallinnernillu naleqquttunik nassaarnissaannut ikiuisut.\n- **Nakkutilliinermi ikiuineq**, aqutsisut imarisanik ajornartorsiutaasinnaasunik inummit takuneqartussanik maluginiaanissaannut ikiorneqassammata. Nakkutilliinissaq pillugu aalajangiineq inummit naggataatigut aalajangerneqartuaannassaaq.\n- **Ujaasineq pitsaanerusoq**: Ataatsimeersuarneq tulliuttoq qaqugu ingerlanneqassava? Atuarfimmut najuunnginneq pillugu siusinnerusukkut siunnersuisoqarsimava oqallittoqarsimavaluunniit? AI peqatigiinnernut aqutsisuinullu ikiuisinnaavoq, atuisut paasissutissanik ujaasisaminnik tunniunniarlugit.",
    t6q9: "Theta ineriartortinniarlugu AI atortarpisiuk?",
    t6q9a:
      "Aap. Os & Data-mi sulisut ineriartortitsinermi AI atorsinnaavaat. Ineriartortitsisutta ass. Claude Code aamma AI-mik tunngaveqartut software-mik ineriartortitsinermi sakkut allat atortarpaat, ungasinnerujussuarmut anguniaqqullugit isummersuutinullu sukkanerujussuarmik qisuariarsinnaaqqullugit.\n\nKattuffittulli AI-mik suliffissuaqarfiup pissaaneqarnerulerneranik isumaaluuteqaqaagut, taamaattumillu teknologiip Theta-mi inissisimanera sulissutigalugu misissorparput. Ilisimatusarnermut qitiusoqarfik CAISA peqatigalugu sulissutigaarput AI-mik atuuffiit, ajornanngippat, qanoq pilersinneqarsinnaanersut, digitalimik peqatigiinnernik nungusaanatik tapersersuisut.",
    t7: "Peqataagit attaveqarfigisigullu",
    t7q1: "Theta-p sanaartornerani ineriartortinneranilu qanoq peqataasinnaavunga?",
    t7q1a:
      "Theta innuttaaqatigiit kattuffiinit, aqutsisunit platformimillu atuisunit tamassinnit ineriartortinneqassaaq. Sunik ajortoqarpa, atuuffimmilluunniit amigaateqarpit? Taava qulleq mikisoq qulaani talerpiup tungaaniittoq tooruk isummersuutinnillu nassiussigit.\n\nTeknikkikkullu siunnersuutit kisimik pinngitsut kissaatigaagut! Aamma isumassarsianik ass. niuernermik aaqqissuussinissamut imaluunniit platformip aaqqissuunnissaanut periaatsinik nassiussilluarit. Theta innuttaaqatigiinnit innuttaaqatigiinnullu ineriartortinneqassaaq.",
    t7q2: "Theta pillugu apeqquteqaruma kimut apeqquteqarsinnaavunga?",
    t7q2a:
      "Theta-mi eqimattat ammasut arlallit pioreerput, apeqquteqarfigisinnaasatit allalluunniit taamatut apeqquteqarsimanersut takuniarfigisinnaasatit, ass. eqimattaq [“Velkommen til Theta”](/grupper/316305051440143) misissoruk.\n\nAamma qaqugukkulluunniit e-mailikkut [support@theta.dk](mailto:support@theta.dk) allaffigisinnaavatsigut.\n\nTusagassiortuuvit suliniullu pillugu paasisaqarnerusorusuppit? Taava tusagassiornermut akisussaasorput, Tine Maria Borresø, e-mailikkut [tine@osogdata.dk](mailto:tine@osogdata.dk) allaffigilluarsinnaavat.",
  },
  klPending: [
    "t1",
    "t1q1",
    "t1q1a",
    "t1q2",
    "t1q2a",
    "t1q3",
    "t1q3a",
    "t1q4",
    "t1q4a",
    "t2",
    "t2q1",
    "t2q1a",
    "t2q2",
    "t2q2a",
    "t2q3",
    "t2q3a",
    "t2q4",
    "t2q4a",
    "t2q5",
    "t2q5a",
    "t2q6",
    "t2q6a",
    "t2q7",
    "t2q7a",
    "t3",
    "t3q1",
    "t3q1a",
    "t3q2",
    "t3q2a",
    "t3q3",
    "t3q3a",
    "t4",
    "t4q1",
    "t4q1a",
    "t4q2",
    "t4q2a",
    "t4q3",
    "t4q3a",
    "t4q4",
    "t4q4a",
    "t4q5",
    "t4q5a",
    "t5",
    "t5q1",
    "t5q1a",
    "t5q2",
    "t5q2a",
    "t5q3",
    "t5q3a",
    "t5q4",
    "t5q4a",
    "t5q5",
    "t5q5a",
    "t6",
    "t6q1",
    "t6q1a",
    "t6q2",
    "t6q2a",
    "t6q3",
    "t6q3a",
    "t6q4",
    "t6q4a",
    "t6q5",
    "t6q5a",
    "t6q6",
    "t6q6a",
    "t6q7",
    "t6q7a",
    "t6q8",
    "t6q8a",
    "t6q9",
    "t6q9a",
    "t7",
    "t7q1",
    "t7q1a",
    "t7q2",
    "t7q2a",
  ],
});
