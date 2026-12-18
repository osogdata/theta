-- ===========================================================================
-- ONE FAQ: Om Theta's questions join the editable list
-- ===========================================================================
--
-- /om had its own questions, written in the code (`aboutFaq`), and the
-- feedback page (/om/greatest-feedback, now /om/faq) had this table's. Two
-- lists called the same thing confused members, so both pages now show this
-- one, and the site's admins edit all of it in Redigér.
--
-- Om Theta's seven topics go FIRST, in their order on /om, and the topics
-- already here follow them. Three of Om Theta's questions are left out because
-- this list already answers them, in the wording the admins keep up to date:
-- how to invite others, how to find groups, and joining without MitID.
--
-- Danish only: the list has one language, as it had before.
--
-- DATA ONLY, nothing the previous build reads differently. Run once: a list
-- that already has "Ejerskab og samarbejdspartnere" is left as it is, so a dev
-- box that ran this under another number, or an admin who already added the
-- topic by hand, is not given it twice.

DO $$
DECLARE
  topic bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM feedback_faq_topics WHERE name = 'Ejerskab og samarbejdspartnere') THEN
    RETURN;
  END IF;
  UPDATE feedback_faq_topics SET position = position + 7;
    INSERT INTO feedback_faq_topics (position, name) VALUES (0, $faq$Theta$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvad er Theta?$faq$,
        $faq$Theta er et digitalt medborgerhus: en platform, hvor foreninger, frivillige og andre fællesskaber kan samles. Det særlige er, at Theta er ejet af civilsamfundet, og at rammerne skal besluttes demokratisk af dem, platformen er til for.$faq$),
      (topic, 1, $faq$Hvad er formålet med Theta?$faq$,
        $faq$Theta er et mobiliseringsprojekt. Vi bygger både teknologi og en organisation, der understøtter demokratiet.

Digitale fællesskaber fungerer – men i dag bor de på kommercielle platforme, som hverken borgerne eller organisationerne ejer eller har demokratisk indflydelse på. Platformene er præget af bots, desinformation, svindel og skadelige algoritmer, og grupper kan blive lukket uden varsel. Theta skal give fællesskaberne et hjem, hvor de selv er med til at bestemme rammerne.$faq$),
      (topic, 2, $faq$Hvordan adskiller Theta sig fra andre sociale medier?$faq$,
        $faq$Theta er et forsøg på at bygge en ny digital infrastruktur – og på at finde ud af, hvordan teknologi kan styrke demokratiet i stedet for at svække det. Forskellen ligger i tre ting: **ejerskabet**, **forretningsmodellen** og **teknologien** bag. Du kan læse mere om alle tre længere nede.$faq$),
      (topic, 3, $faq$Hvad betyder det, at Theta er en betaversion?$faq$,
        $faq$Det betyder, at Theta ikke er “færdig”. Det, du ser og bruger nu, er den første version, og platformen skal udvikles videre i samarbejde med administratorerne bag Danmarks 9.000 Facebookgrupper og med civilsamfundets organisationer.

Projektet er planlagt i faser over det første årti:

- **Fase 1** (december 2026 – december 2028) er udviklings- og mobiliseringsfasen.
- Derefter følger en **etableringsfase**, hvor platformen skaleres op, og en bæredygtig finansieringsmodel gradvist bliver indført.$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (1, $faq$Ejerskab og samarbejdspartnere$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvem ejer Theta?$faq$,
        $faq$Theta skal ejes af Foreningen Theta, hvor Røde Kors, Red Barnet og DGI sidder i bestyrelsen. Theta bliver med andre ord ejet af civilsamfundet.

Og ejerkredsen skal vokse: Målet er mindst 50 ejere i 2028 og et repræsentantskab af organisationer og digitale frivillige.$faq$),
      (topic, 1, $faq$Hvorfor er det vigtigt, at Theta er demokratisk ejet?$faq$,
        $faq$Vi mener, at sociale medier bør ses som kritisk infrastruktur. I Danmark har vi en lang tradition for at eje den slags demokratisk, så vi sikrer fair forsyning og deler overskuddet.

Demokratisk ejerskab giver platformen legitimitet, forpligter dem, der ejer den, og beskytter mod, at den bliver solgt til big tech. På de store platforme træffer én ejer de grundlæggende beslutninger. På Theta bliver de truffet af de fællesskaber, platformen er til for.$faq$),
      (topic, 2, $faq$Hvem bakker op om Theta?$faq$,
        $faq$Et voksende antal organisationer har meldt ud, at de støtter, at vi bygger alternativet sammen – gennem brede samarbejder mellem civilsamfund, frivillige, medier og fonde og med demokratisk ejerskab fra start. Se listen over støtterne her: [om.theta.dk/tilkendegivelser](https://om.theta.dk/tilkendegivelser/)$faq$),
      (topic, 3, $faq$Hvem er Os & Data?$faq$,
        $faq$Os & Data er en NGO organiseret som en demokratisk erhvervsdrivende forening (F.M.B.A.) med et almennyttigt formål. Vi er et hold af forskellige faglige profiler, der vil styrke det digitale demokrati og give os alle det bedste udgangspunkt for vores digitale liv. Læs mere om os her: [osogdata.dk](https://osogdata.dk)

Os & Data skal ikke eje Theta, men er initiativtager, projektleder og udvikler i Thetas første leveår.$faq$),
      (topic, 4, $faq$Hvem er CAISA?$faq$,
        $faq$CAISA er Det Nationale Center for AI i Samfundet ved Københavns Universitet.

Thetas algoritmer til moderation, anbefalinger og sortering af indhold skal være gennemsigtige og justerbare og understøtte fællesskaberne. Teknologien skal også bruges til at skabe adgang for de mest udsatte grupper. Derfor har vi nogle af Danmarks klogeste AI-forskere med på holdet.$faq$),
      (topic, 5, $faq$Hvorfor slår alle de små alternativer sig ikke bare sammen?$faq$,
        $faq$Theta er medlem af Nordic Media Lab – en sammenslutning af mere end 10 nordiske alternativer. Der foregår løbende samtaler og forhandlinger om at konsolidere, så det kan sagtens være, at vi kommer til at se sammenlægninger i det danske økosystem.

Men alternativerne er bygget af forskellige folk med forskellige strategier og formål, og der er nogle principper, vi står fast på, som kan gøre det svært bare at lægge sig sammen:

- Demokratisk ejerskab forankret i civilsamfundet
- En non-profit-forretningsmodel
- Brugerne er med i design og byggeproces fra start
- Nye funktioner indføres med omtanke, så vi ikke kopierer noget, der måske er effektivt og efterspurgt, men som ikke understøtter fællesskaber og demokratisk debat

Derudover drømmer vi ikke om at erstatte én gigant med en anden. Vi – og mange andre alternativer i Europa – drømmer om et økosystem af hundredvis af digitale alternativer, som brugerne kan vælge og navigere imellem, og som teknisk kan “snakke sammen”. Det kaldes interoperabilitet (se under *Teknologien*).$faq$),
      (topic, 6, $faq$Hvad hvis Theta ikke findes om nogle år? Tør jeg flytte mine fællesskaber?$faq$,
        $faq$Det er en helt fair bekymring. Ingen behøver forlade andre platforme fra den ene dag til den anden – fællesskaberne kan flytte i deres eget tempo. Målet er en fremtid med flere platforme, der kan tale sammen, i stedet for én dominerende aktør.

Samtidig gør vi alt, hvad vi kan, for at Theta også findes om nogle år. Fondene står sammen om fase 1 og har til hensigt at fortsætte opbakningen, hvis projektet udvikler sig som planlagt. Målet er, at foreninger og frivillige kan stole på, at platformen stadig er her om ti år – og at Theta kan overvinde den berygtede netværkseffekt og blive værdifuld for brugerne uden at holde på dem med fastholdelsesmekanismer.$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (2, $faq$Økonomi$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvem betaler for Theta?$faq$,
        $faq$De danske fonde giver fødselshjælpen i den kritiske etableringsfase – den fase, som i dag kvæler mange reelle alternativer.

Fase 1 (december 2026 – december 2028) har en samlet budgetramme på 33,2 mio. kr. Over 25 mio. kr. er allerede sikret fra TrygFonden, Bikubenfonden, Tuborgfondet, Østifterne, LB Foreningen, Alm. Brand Foreningen 1792, AKF Fonden og Honoréfonden.$faq$),
      (topic, 1, $faq$Hvad er forretningsmodellen bag Theta?$faq$,
        $faq$Den er under udvikling – og det er med vilje. Fondenes fødselshjælp skal give brugere og organisationer stabilitet og tryghed, så de tør flytte. Det giver os samtidig tid til at bygge en forretningsmodel, der har demokratisk opbakning.

På sigt udvikler vi forretningsmodellen sammen med ejerne og brugerne, og den skal være forenelig med non-profit og almennytte. Vi udelukker ikke på forhånd bestemte modeller – fx betaling gennem medlemskaber og organisationer, frivillig brugerbetaling, annoncer på etiske vilkår eller deling af data med forskere.

Der skal ikke skabes overskud til ejere eller aktionærer, men driften og udviklingen skal finansieres.$faq$),
      (topic, 2, $faq$Kommer der reklamer på Theta?$faq$,
        $faq$Det er ikke besluttet endnu. Theta er et forsøg på at udfordre de etablerede forretningsmodeller, og vi har endnu ikke landet, hvordan platformen skal finansieres på lang sigt. Annoncer på etiske vilkår er én af de muligheder, vi ikke udelukker – men beslutningen træffes sammen med ejerne og brugerne (se ovenfor).$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (3, $faq$Fællesskaberne på Theta$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvad er forskellen på en offentlig og en privat gruppe?$faq$,
        $faq$Grupperne er lige nu en central funktion på Theta. Når du opretter en gruppe, vælger du, om den skal være offentlig eller privat. Begge typer vises på listen over alle grupper, men alle Theta-brugere kan blive medlem af en offentlig gruppe, mens private grupper er mere lukkede.$faq$),
      (topic, 1, $faq$Hvorfor kan Theta ikke alt det samme som andre sociale medier?$faq$,
        $faq$Det, du ser nu, er den første version af Theta. Især i starten skal platformen spejle Facebookgruppernes funktioner og navigation, så det bliver så gnidningsfrit som muligt at flytte. Fundamentet er det, foreninger og frivillige kender i forvejen: grupper med opslag, kommentarer og filer, begivenheder og private beskeder.$faq$),
      (topic, 2, $faq$Hvordan gør I med børn og unge på Theta?$faq$,
        $faq$Theta er i dag kun for voksne: du skal være fyldt 18 år for at have en konto. Når du verificerer dig, med MitID eller i et kort videomøde med os, tjekker vi, at du er fyldt 18.

Børn og unge skal fortsat kunne være en del af civilsamfundets fællesskaber, fx i idrætsforeningen og spejdertroppen. Hvordan de kan være med på Theta, arbejder vi på sammen med børne- og ungeorganisationerne og i overensstemmelse med lovgivningen. Vil jeres organisation være med til det, så tag endelig fat i os!$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (4, $faq$Verificering og privatliv$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvorfor skal man overhovedet verificere sig?$faq$,
        $faq$Theta skal være et sted, hvor der sidder en medborger i den anden ende. Derfor beder vi alle om at vise, at de er et rigtigt menneske, før de skriver, reagerer eller bliver medlem af en gruppe.

- **Færre falske profiler:** På andre platforme er en stor del af profilerne falske. De bliver brugt til at så splid, sprede ekstremt indhold, svindle og påvirke valg. Det er meget sværere, når hver konto hører til ét rigtigt menneske.
- **Én person, én konto:** Bliver nogen udelukket for at bryde reglerne, kan de ikke bare oprette en ny konto og fortsætte.
- **Tryghed uden overvågning:** Alternativet til at verificere brugerne er at gennemse langt mere af det, der bliver skrevet i fællesskaberne. Det vil vi helst undgå.
- **Vi ved ikke, hvem du er:** Verificering betyder ikke, at vi ved, hvem du er. Vi ved bare, at du er nogen, og at du har én verificeret konto. Dit navn får vi kun at vide, hvis du selv vælger at verificere med navn.$faq$),
      (topic, 1, $faq$Hvad gør I med mine oplysninger, når jeg verificerer mig?$faq$,
        $faq$## Når du bruger MitID

Du logger ind hos MitID gennem vores leverandør Idura. Vi får ikke dit CPR-nummer eller din adresse. Vi får et tilfældigt nummer, der hører til dit MitID, din fødselsdato og dit navn. Nummeret kunne se sådan ud: 59fe44f8-cfb7-4b8c-a335-e9dd4e08122e. Det gemmer vi ikke. Vi laver det om til en envejskode og gemmer kun koden. Fødselsdatoen bruger vi kun til at se, at du er fyldt 18 år, og den gemmer vi ikke. Dit navn gemmer vi kun, hvis du selv slår Bekræftet navn til, og kun så længe det er slået til.

## Hvad er en envejskode?

En envejskode (også kaldet envejskryptering eller hashing) er en regnemetode, der laver et nummer om til en lang række tegn. Det samme nummer giver altid den samme kode, men man kan ikke regne baglæns fra koden til nummeret. Det minder om et fingeraftryk: Man kan se, om to aftryk er ens, men man kan ikke se på aftrykket, hvem det tilhører.

## Hvad bruger vi koden til?

Kun til én ting. Prøver nogen at verificere en konto mere med det samme MitID, kan vi se, at koden findes i forvejen, og sige nej. Det sker, uden at vi ved, hvem nogen af personerne er.

## Hvis du bliver verificeret i et videomøde

I mødet ser en medarbejder hos Theta CPR-nummeret på dit pas eller kørekort. Nummeret bliver lavet om til en envejskode med det samme, og vi gemmer kun koden. Selve nummeret bliver ikke gemt, og du sender os ikke et billede af din legitimation. Vi gemmer også din begrundelse for ikke at bruge MitID og tidspunktet for dit samtykke.

## Hvad kan andre se?

Et mærke på din profil, der viser, at du er verificeret. Slår du Bekræftet navn til, ser andre også et blåt mærke ved dit navn. Dit fulde navn ser kun du.

## Hvis du fortryder

Dit MitID hører til den konto, du verificerede, og kan ikke flyttes til en anden konto af sig selv. Skal det flyttes, så skriv til support@theta.dk. Sletter du din konto, gemmer vi koden i 30 dage, så den ikke kan bruges på en ny konto med det samme, og derefter sletter vi den. Bliver en verificering fra Theta trukket tilbage, sletter vi den kode med det samme.

Du kan læse mere i vores [privatlivspolitik](/privatlivspolitik).$faq$),
      (topic, 2, $faq$Kan man så slet ikke være anonym?$faq$,
        $faq$Jo. Du kan stadig deltage anonymt i et medborgerhus, hvis medborgerhuset tillader det – ligesom i Facebookgrupper.

Men ingen har hidtil “turdet” bygge en platform, hvor man faktisk skal stå ved, hvem man er, og hvad man gør. Hvis vi skal være en platform for demokratisk debat og for fysiske og digitale fællesskaber for alle danskere (også de yngste), skal vi passe bedre på hinanden. Begge dele skal kunne eksistere – men de (ansvars)“frie” platforme findes allerede i stort tal. Vi tror, at rigtig mange danskere hungrer efter en platform med mere tryghed og sikkerhed for, at der sidder en medborger i den anden ende.$faq$),
      (topic, 3, $faq$Er mine data krypteret?$faq$,
        $faq$Ja, på flere måder:

- **På vej til og fra Theta:** Al trafik mellem din telefon eller computer og Theta er krypteret (HTTPS). Det samme gælder forbindelserne mellem Thetas servere og databasen.
- **På serverne:** Alle Thetas diske i datacentret er krypteret. Det gælder databasen og alle de billeder, videoer og filer, der bliver delt på Theta. Billeder, videoer og filer bliver desuden krypteret hver for sig med platformspecifikke nøgler.
- **Private beskeder:** Beskeder, samtalenavne og uddrag i notifikationer er krypteret i databasen med en nøgle for hver samtale. Nøglerne ligger i et separat nøglesystem, som logger, hver gang en nøgle bliver hentet.
- **Backup:** Vores backups bliver krypteret, før de forlader datacentret, så virksomheden, der opbevarer dem, ikke kan læse dem.

Dit brugernavn og din mailadresse ligger på de krypterede diske, men er ikke krypteret særskilt i databasen. Dit navn bliver vist på Theta, og vi skal kunne sende dig mails.

Private beskeder er ikke end-to-end-krypteret, som fx i Signal. Theta skal kunne læse dem for at vise dem til dig og sende notifikationer. Anmelder nogen en besked, kan moderatorerne og Thetas administratorer se en kopi af den.

Du kan læse mere i vores [privatlivspolitik](/privatlivspolitik), og koden ligger åbent på [github.com/osogdata/theta](https://github.com/osogdata/theta).$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (5, $faq$Teknologien$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvorfor kalder I Theta en “digital infrastruktur”?$faq$,
        $faq$Infrastruktur er samfundets fysiske og organisatoriske anlæg – det, der skal til, for at samfundet kan fungere. Tænk på vandforsyning, jernbaner, elnettet og telefonforbindelser.

Vi mener, at sociale medier bør betragtes som kritisk infrastruktur, fordi de er afgørende for, at vores fællesskaber kan fungere. Theta er både et digitalt anlæg – platformen, du ser her – og et organisatorisk anlæg, der gør demokratisk deltagelse mulig. Derfor er Theta mere end en hjemmeside eller et socialt medie.$faq$),
      (topic, 1, $faq$Hvordan er Theta bygget op, og hvem bygger den?$faq$,
        $faq$Lige nu er det partnerne i Os & Data, der udvikler den tekniske del af Theta sammen med aktører fra civilsamfundet og digitale frivillige. I Os & Data sidder fx Niels og Thea og koder og vedligeholder det, du ser på skærmen.

Theta startede på Discourse, en open source-platform til internetfora, som gav os et gennemtestet fundament, så vi hurtigt kunne komme fra start. Siden har vi bygget vores egen platform, fordi grupperne er kernen i Theta: Hvem der må se hvad i en offentlig, privat eller hemmelig gruppe, skal være helt rigtigt hver gang – og det ville vi have fuld kontrol over.

Platformen er bygget på velkendte og veldokumenterede open source-komponenter, og oven på den laver vi vores egne apps. Det giver os også frihed til at flytte dele af Theta over på protokoller – en måde at sikre, at forskellige systemer kan tale sammen. Det vil vi gerne udforske i de kommende år.

Er du nørd og nysgerrig efter teknologien bag? Dokumentationen ligger åbent her: [github.com/osogdata/theta](https://github.com/osogdata/theta)$faq$),
      (topic, 2, $faq$Hvor bor Theta-platformen?$faq$,
        $faq$Som alle andre digitale tjenester er Theta afhængig af datacentre for at kunne lagre, behandle og levere information sikkert og effektivt.

Theta bor i Computerome på Risø – et sikkert dansk datacenter, der ejes af DTU (Danmarks Tekniske Universitet) og fuldt ud overholder GDPR og NIS2. Læs mere om Computerome her: [computerome.dk](https://www.computerome.dk)$faq$),
      (topic, 3, $faq$Hvordan sikrer I, at Theta virker og er sikker?$faq$,
        $faq$Vi bruger automatiske værktøjer (CI/CD), der tjekker koden, hver gang den ændres. Før en ændring når ud til brugerne, bliver den testet grundigt – og hver uge scanner vi hele kodebasen for sikkerhedshuller.$faq$),
      (topic, 4, $faq$Hvad er open source – og hvorfor er Theta det?$faq$,
        $faq$Open source betyder, at kildekoden til et stykke software er frit tilgængelig for alle. Det er vigtigt for os, at platformen bliver 100 % open source, så andre kan genbruge dele af vores arbejde, og så lignende projekter i andre lande kan komme endnu lettere fra start.$faq$),
      (topic, 5, $faq$Hvad betyder interoperabilitet, og hvorfor er det vigtigt?$faq$,
        $faq$Interoperabilitet er lidt af en mundfuld, men i praksis betyder det, at vi bygger en platform, der kan slå bro til mange andre platforme. Vi tror på en fremtid, hvor sociale platforme kan tale sammen, så du ikke er låst fast til én platform og dens ejere – og hvor du kan nå dit netværk fra flere platforme, uden at alle skal være samme sted som dig.

En del af idéen er også, at det skal være let at flytte data fra ét sted til et andet. Derfor bygger vi digitale “flyttebusser”, så brugerne kan importere og eksportere data fra deres grupper.$faq$),
      (topic, 6, $faq$Er mit feed styret af en algoritme?$faq$,
        $faq$Ikke i øjeblikket. Men det kan det blive med tiden – hvis du selv vælger det. Sammen med CAISA undersøger vi, hvordan AI kan bruges på en måde, der understøtter demokratiet, fx som et AI-baseret moderationsværktøj eller som algoritmer, brugerne selv kan justere.$faq$),
      (topic, 7, $faq$Hvordan vil I bruge AI på platformen?$faq$,
        $faq$Vi kommer til at eksperimentere med AI i forskellige funktioner, blandt andet:

- **Anbefalingsalgoritmer**, som brugerne selv har indflydelse på, og som hjælper dem med at finde relevante fællesskaber, viden og debatter.
- **Hjælp til moderation**, så administratorer får hjælp til at få øje på potentielt problematisk indhold, der skal ses af et menneske. Der vil altid sidde et menneske for enden af beslutningen om at moderere.
- **Bedre søgning**: Hvornår er den næste generalforsamling? Har der tidligere været rådgivning og debat om skolevægring? AI kan hjælpe fællesskaber og deres administratorer med at give brugerne den information, de leder efter.$faq$),
      (topic, 8, $faq$Bruger I AI til at udvikle Theta?$faq$,
        $faq$Ja. Os & Datas medarbejdere må gerne bruge AI i udviklingen. Vores udviklere bruger fx Claude Code og andre AI-baserede softwareudviklingsværktøjer, fordi det gør dem i stand til at nå meget længere og reagere på feedback meget hurtigere.

Som organisation er vi dog meget bekymrede over AI-industriens voksende magt, og derfor undersøger vi aktivt teknologiens rolle på Theta. Sammen med forskningscentret CAISA arbejder vi på, hvordan man – hvis det er muligt – kan lave AI-funktioner, der understøtter digitale fællesskaber i stedet for at kannibalisere dem.$faq$);
    INSERT INTO feedback_faq_topics (position, name) VALUES (6, $faq$Vær med og kontakt os$faq$) RETURNING id INTO topic;
    INSERT INTO feedback_faq_questions (topic_id, position, question, answer) VALUES
      (topic, 0, $faq$Hvordan kan jeg være med til at bygge og udvikle Theta?$faq$,
        $faq$Theta skal udvikles af civilsamfundets organisationer, administratorer og alle jer, der bruger platformen. Er der noget, der ikke virker, eller savner du en funktion? Så klik på den lille lampe øverst til højre og giv os din feedback.

Og det er ikke kun teknisk input, vi gerne vil have! Kom også meget gerne med idéer til fx forretningsmodeller eller måder at organisere platformen på. Theta skal udvikles af og for civilsamfundet.$faq$),
      (topic, 1, $faq$Hvem kan jeg spørge, hvis jeg har spørgsmål om Theta?$faq$,
        $faq$Der er allerede en række åbne grupper på Theta, hvor du kan stille spørgsmål eller se, om andre har spurgt om det samme – tjek fx gruppen [“Velkommen til Theta”](/grupper/316305051440143).

Du kan også altid skrive til os på [admin@theta.dk](mailto:admin@theta.dk).

Er du journalist og vil høre mere om projektet? Så er du meget velkommen til at skrive til vores presseansvarlige, Tine Maria Borresø, på [tine@osogdata.dk](mailto:tine@osogdata.dk).$faq$);
END $$;
