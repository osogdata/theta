import type { Metadata } from "next";
import Link from "next/link";
import { StepBackChip } from "@/components/StepBackChip";
import { cn } from "@/components/ui/cn";
import { ABOUT_COLUMN_CLASS } from "@/app/om/aboutColumn";
import { getLocale } from "@/lib/i18n/server";
import { Item, Mail, Section } from "./parts";
import { PolicyEn } from "./PolicyEn";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THETA'S PRIVACY POLICY (OSO-698) — art. 13 GDPR, in plain Danish.
 *
 * Every sentence here is a claim about how the code behaves, and several were
 * only made true to be able to write them: people lists need a login
 * (OSO-695), an author's delete removes the text (OSO-696), ended login
 * sessions are purged after 30 days (OSO-697), a report's copy is purged 90
 * days after it is handled — and 90 days after it was filed if it never is
 * (OSO-699). A member
 * deletes their own account (OSO-692), and the files nothing uses any more
 * are reaped 30 days on — the next night for a deleted account's (OSO-701).
 * Bot logs (`group_bot_traces`) are purged 90 days after they were written
 * (BOT_TRACE_RETENTION_DAYS, OSO-701).
 * A login keeps its IP truncated to the /24 (/48) and its user agent cut to
 * "Browser / OS" (src/auth/ip.ts, user-agent.ts); closed feedback is purged
 * 180 days after it was closed (FEEDBACK_RETENTION_DAYS, drizzle/0065) — in
 * Theta only; the Linear issue built from it is not purged by this code. A
 * deleted account's feedback goes with it, its files the next night
 * (`app_delete_account`, drizzle/0210, OSO-2334).
 * Backups: CNPG base backup + WAL, uploads and OpenBao — 30 days at Hetzner,
 * encrypted before they leave the cluster (new-cluster infra plan, Tasks 10/15).
 * Change the behaviour and this page is wrong
 * — so a change to retention, processors, cookies or visibility updates it in
 * the same PR, and moves UPDATED. The English text (PolicyEn.tsx, shown when
 * Theta is in English) is a translation of this one: change both together.
 *
 * The processor list is also our sub-processor register. Video has been
 * self-hosted on our own storage since 2026-11-10 (OSO-1450), so Bunny is
 * no longer a processor. Calls run on our own LiveKit, so it is none either.
 * syv.ai gets a feedback voice memo's audio, and only that
 * (modules/feedback/transcription.ts); there is no DPA with it, which the
 * list's opening sentence says. Bifrost is not a processor: our server sends
 * it the typed address text and nothing about the member
 * (modules/places/search.ts), so it sits under "Indhold fra andre".
 * The cookies listed are every one the code sets: `_t` (auth/session.ts),
 * `theta_locale` (lib/i18n), and oidc-provider's three for "Log ind med
 * Theta" (modules/interop/oidc/provider.ts, its default names and `ttl`).
 */
const UPDATED = "22. december 2026";
/** The same day, in the English text. */
const UPDATED_EN = "22 December 2026";

export async function generateMetadata(): Promise<Metadata> {
  return (await getLocale()) === "en"
    ? {
        title: "Privacy policy",
        description: "How Theta handles your information.",
      }
    : {
        title: "Privatlivspolitik",
        description: "Hvordan Theta behandler dine oplysninger.",
      };
}

export default async function PrivatlivspolitikPage() {
  // English when Theta is shown in English; Danish otherwise, Greenlandic included.
  if ((await getLocale()) === "en") return <PolicyEn updated={UPDATED_EN} />;
  return (
    // Om Theta's ground, cards on grey, as the accessibility statement: in the
    // app it is the header's colour too, so the page and the bar are one.
    <div className="min-h-screen bg-ground">
      {/* Om Theta's column (its padding, the app's closer top), narrowed to a text's reading width. */}
      <article
        lang="da"
        className={cn(ABOUT_COLUMN_CLASS, "max-w-3xl space-y-4")}
      >
        {/* Back to the form they came from, filled in as they left it (OSO-1923). */}
        <StepBackChip />
        {/* As the accessibility statement: the page's name heads its first card, and in
            the app it is the header's above (mobile WebScreen), so the card drops it there
            and starts with its date. */}
        <section className="bg-surface rounded-card border border-border p-6">
          <h1 className={`${PAGE_TITLE} native:sr-only`}>
            Privatlivspolitik for Theta
          </h1>
          <p className="text-sm text-muted-foreground mt-2 native:mt-0">
            Senest opdateret {UPDATED}
          </p>
          <h2 className="mt-5 text-lg font-bold text-foreground">
            Hvem er ansvarlig
          </h2>
          <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">
            <p>
              Theta drives af Os &amp; Data FMBA (CVR 45327809), Thoravej 29 2.,
              2400 København NV, som er dataansvarlig for dine oplysninger. Har
              du spørgsmål, eller vil du bruge dine rettigheder, så skriv til{" "}
              <Mail />.
            </p>
          </div>
        </section>

        <Section title="Hvad vi behandler, og hvorfor">
          <ul className="space-y-3">
            <Item
              basisLabel="Grundlag"
              title="Din konto"
              basis="aftale (art. 6, stk. 1, litra b)"
            >
              Navn, e-mail, adgangskode (gemt som et hash, vi ikke kan læse),
              profil- og coverbillede, beskrivelse, og det område du bor i, hvis
              du selv udfylder det. Så du kan logge ind og være med. Vi gemmer
              også, om du har brugt dit ene gratis navneskift. Når du skifter
              navn, gemmer vi dit tidligere navn i 30 dage, så du kan fortryde
              skiftet fra den mail, vi sender.
            </Item>
            <Item basisLabel="Grundlag" title="Det du deler" basis="aftale">
              Opslag, kommentarer, beskeder, reaktioner, afstemninger,
              tilmeldinger til begivenheder, billeder, videoer og filer, og dine
              svar, når du søger om at blive medlem af en gruppe.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="MitID-verificering"
              basis="samtykke (litra a)"
            >
              Du vælger selv, om du vil verificere dig. Når verificering er et
              krav for at deltage på Theta, skal du være verificeret for at
              skrive opslag, kommentere, reagere, blive medlem af grupper og
              sende beskeder. Du kan altid læse med uden. Vi får ikke dit
              CPR-nummer. Vi gemmer det id, MitID-tjenesten giver dig, en
              envejs-kode (hash) af det, så samme person ikke kan verificere
              flere konti, og hvornår du blev verificeret. Vi læser din
              fødselsdato fra MitID for at se, at du er fyldt 18 år, men vi
              gemmer den ikke. Et MitID hører til den konto, det verificerede,
              så vi gemmer også, hvilken konto koden hører til. Skal dit MitID
              flyttes til en anden konto, så skriv til support@theta.dk.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Bekræftet navn"
              basis="samtykke (litra a)"
            >
              Du vælger selv, om du vil slå Bekræftet navn til. Gør du, gemmer
              vi dit fulde navn, som MitID giver os det, eller som en
              medarbejder hos Theta skriver det af fra dit pas eller kørekort i
              verificeringsmødet. Dit viste navn er et af dine fornavne og et
              senere navn. Alle, der er logget ind, ser et blåt mærke ved dit
              navn. Dit fulde navn ser kun du og Thetas support. Vi gemmer navnet, så længe
              Bekræftet navn er slået til. Slår du det fra, flytter support dit
              MitID til en anden konto, eller trækkes en verificering fra Theta
              tilbage, sletter vi det med det samme.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Verificering uden MitID (møde med Theta)"
              basis="samtykke (litra a og databeskyttelseslovens § 11)"
            >
              Har du ikke MitID, kan du bede om at blive verificeret i et
              videomøde med os. Vi gemmer din anmodning og din begrundelse. I
              mødet viser du et pas eller kørekort med billede og CPR-nummer. Vi
              optager ikke mødet og gemmer ikke et billede af dit ID. Vi gemmer
              ikke dit CPR-nummer, kun en envejs-kode (hash) af det, så samme
              CPR-nummer ikke kan verificere flere konti, og hvem der
              verificerede dig og hvornår. Vi bruger fødselsdatoen i dit
              CPR-nummer til at se, at du er fyldt 18 år. Du giver samtykket, når du sender
              anmodningen, og kan trække det tilbage ved at skrive til <Mail />.
              Så fjerner vi verificeringen.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Invitationer"
              basis="legitim interesse (litra f)"
            >
              Inviterer et medlem dig på e-mail, gemmer vi din e-mailadresse og
              hvem der inviterede dig, så invitationen virker.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Login og sikkerhed"
              basis="legitim interesse"
            >
              IP-adresse uden det sidste led (fx 203.0.113.0) og browsertype og
              styresystem (fx &quot;Firefox / Linux&quot;) for hver login, og
              serverlogs med IP-adresse. For at beskytte din konto og Theta og
              finde fejl.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Fejlrapporter"
              basis="legitim interesse"
            >
              Går noget galt, sendes en rapport til vores fejlsporingstjeneste
              med tekniske oplysninger om fejlen og din browser. Tjenesten er
              sat op til ikke at få din IP-adresse, og tekst og billeder på
              skærmen sløres.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="E-mails og notifikationer"
              basis="aftale"
            >
              Vi sender mails om din konto og, efter dine indstillinger, om
              aktivitet i dine grupper med korte uddrag. Slår du push til i din
              browser, sendes beskederne krypteret gennem browserens
              push-tjeneste (fx Google eller Apple), som ikke kan læse dem.
              Bruger du Theta-appen, sendes notifikationens titel og tekst i
              stedet gennem Expos push-tjeneste, som kan læse dem.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Feedback"
              basis="legitim interesse"
            >
              Det du sender via feedback-knappen, også lydbeskeder og billeder.
              Lydbeskeder kan blive skrevet ud til tekst. Så sender vi lyden til
              syv.ai, som laver den om til tekst. Det er kun lydbeskeder i
              feedback, der bliver sendt til syv.ai.
            </Item>
            <Item
              basisLabel="Grundlag"
              title="Gruppebots"
              basis="legitim interesse"
            >
              I grupper, hvor administratoren har slået en bot til, sendes tråde
              og beskeder, som botten skal svare på, til en AI-tjeneste for at
              lave svaret. Vi gemmer en log over hver samtale med botten i 90
              dage. Alle, der kan læse botsvaret, kan se loggen; en privat
              samtale med botten kan kun deltagerne se.
            </Item>
          </ul>
        </Section>

        <Section title="Hvem kan se hvad">
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Offentlige grupper:</strong> opslag og kommentarer kan
              læses af alle, også uden login, med forfatterens navn og billede,
              og kan findes af søgemaskiner.
            </li>
            <li>
              <strong>Private grupper:</strong> kun medlemmer ser opslag og
              medlemslisten. Et opslag, som forfatteren selv har gjort
              offentligt, kan dog læses af alle med linket til opslaget. Det,
              der beskriver gruppen, kan alle se, også uden login: navn,
              billede, placering, antal medlemmer, hvilken gruppe den hører
              under, det, der står under Om, spørgsmålene til at blive medlem
              og nogle af gruppens indstillinger.
            </li>
            <li>
              <strong>Skjulte grupper:</strong> vises ikke i søgning, lister
              eller forslag. For alle, der har gruppens link, er den ellers som
              en privat gruppe.
            </li>
            <li>
              <strong>Thetas team i private og skjulte grupper:</strong> for at
              behandle en anmeldelse kan Thetas administratorer og moderatorer
              åbne en privat eller skjult gruppe og læse den i op til 2 timer
              ad gangen, men ikke skrive i den. Vi gemmer, hvem der åbnede
              gruppen, hvornår og hvorfor. Sletter Thetas team en gruppe, får
              gruppens administratorer og moderatorer besked med årsagen.
            </li>
            <li>
              <strong>Din profil og medlemslister:</strong> kun for personer,
              der er logget ind på Theta. Er man ikke medlem af en gruppe, ser
              man kun de første 20 på listen og kan søge efter et navn. Hvornår
              du meldte dig ind, ser kun gruppens administratorer og
              moderatorer. For at ingen kan hente medlemslister eller navne i stort omfang,
              tæller vi, hvor mange medlemmer hver konto får vist i dag, og
              hvor mange personer den finder ved at søge, og sletter tallene
              igen dagen efter.
            </li>
            <li>
              <strong>Beskeder:</strong> kun deltagerne i samtalen. Beskeder,
              samtalenavne og uddragene i notifikationer er krypteret i
              databasen og i vores backups med en nøgle for hver samtale.
              Nøglerne ligger i et separat nøglesystem på vores servere i
              Danmark, som logger, hver gang en nøgle bliver hentet. Det gælder
              fuldt ud fra den 13. november 2026, når de sidste backups fra før
              krypteringen er slettet. Theta skal stadig kunne læse beskederne
              for at vise dem, sende notifikationer (de første 100 tegn står i
              mails og push-beskeder) og — skriver du til en bot — sende
              samtalen til botten.
            </li>
            <li>
              <strong>Anmeldt indhold:</strong> anmelder nogen et opslag, en
              kommentar eller en besked, gemmer vi en kopi, som moderatorerne og
              Thetas administratorer kan se — også hvis det bagefter bliver
              slettet. Indhold, der er anmeldt til Theta som ulovligt, gemmes
              for Thetas team, også hvis kontoen slettes.
            </li>
            <li>
              <strong>Anonyme opslag:</strong> dit navn vises ikke, men Theta
              gemmer, hvem der skrev det, så vi kan håndtere misbrug.
            </li>
          </ul>
        </Section>

        <Section title="Følsomme oplysninger">
          <p>
            Theta beder ikke om oplysninger om fx helbred, politisk eller
            religiøs overbevisning. Deler du den slags selv, eller afslører dit
            medlemskab af en gruppe det, behandler vi det kun for at vise det
            til dem, du har valgt at dele det med. Grundlaget er dit
            udtrykkelige samtykke (art. 9, stk. 2, litra a), og du trækker det
            tilbage ved at forlade gruppen eller slette indholdet.
          </p>
        </Section>

        <Section title="Hvem hjælper os (databehandlere)">
          <p>Alle undtagen syv.ai er bundet af en databehandleraftale med os.</p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Servere og database:</strong> DTU Computerome, i Danmark.
            </li>
            <li>
              <strong>Backup:</strong> Hetzner, i Tyskland. Vores backups
              krypteres, før de sendes, så Hetzner ikke kan læse dem.
            </li>
            <li>
              <strong>Fejlrapporter:</strong> Sentry, i Tyskland.
            </li>
            <li>
              <strong>E-mail:</strong> Resend (USA). Mails sendes fra Irland,
              men oplysninger om dem (modtager, emne, tidspunkt og om de blev
              leveret) og Resends logs gemmes i USA.
            </li>
            <li>
              <strong>MitID:</strong> Idura, i Danmark.
            </li>
            <li>
              <strong>Gruppebots:</strong> Berget AI, i Sverige.
            </li>
            <li>
              <strong>Push-notifikationer i Theta-appen:</strong> Expo (USA).
            </li>
            <li>
              <strong>Lydbeskeder i feedback, som skal skrives ud til tekst:</strong>{" "}
              syv.ai, i Danmark. De får kun lyden fra lydbeskeden.
            </li>
            <li>
              <strong>
                Feedback, som vi sender videre til vores udviklingsværktøj:
              </strong>{" "}
              Linear, i EU.
            </li>
          </ul>
          <p>
            Nogle af dem er amerikanske virksomheder. De fleste opbevarer vores
            data i EU; Expo behandler push-notifikationer i USA, og Resend
            gemmer oplysninger om de mails, vi sender, i USA. Overførsler til
            USA sker under EU-US Data Privacy Framework eller EU&apos;s
            standardkontraktbestemmelser.
          </p>
        </Section>

        <Section title="Indhold fra andre">
          <p>
            <strong>YouTube-videoer starter først, når du klikker.</strong>{" "}
            Indtil da er der kun et billede, som vi selv henter. Trykker du på
            afspil, hentes videoen fra YouTube (Google, USA), og de får din
            IP-adresse og kan gemme data i din browser.
          </p>
          <p>
            <strong>
              Billeder på linkkort og i Nyheder henter vi for dig.
            </strong>{" "}
            Når et opslag viser et link med billede, eller Nyheder viser en
            artikel, kommer billedet og mediets ikon fra theta.dk. Det website,
            der linkes til, får altså ikke din IP-adresse, bare fordi du ruller
            forbi. Klikker du på linket, er du naturligvis ovre hos dem.
          </p>
          <p>
            <strong>Gruppekortet</strong> henter stadig korttegningerne direkte
            fra OpenStreetMap (Storbritannien). De får din IP-adresse.
          </p>
          <p>
            <strong>Adressesøgningen på kortet:</strong> søger du en adresse
            frem, når du sætter en nål på kortet, slår vores server den op hos
            Klimadatastyrelsen (en dansk myndighed). De får kun den tekst, du
            har skrevet, ikke din IP-adresse eller hvem du er.
          </p>
        </Section>

        <Section title="Hvor længe vi gemmer">
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <strong>Konto, profil og indhold:</strong> indtil du sletter det.
              Du kan selv slette hele din konto under{" "}
              <Link
                href="/indstillinger/konto"
                className="text-primary hover:underline"
              >
                Indstillinger → Konto
              </Link>
              . Det sker med det samme: din profil forsvinder, dine opslag,
              kommentarer og beskeder bliver erstattet af &quot;slettet&quot;
              (andres svar bliver stående), og dine dokumenter og begivenheder
              slettes helt.
            </li>
            <li>
              <strong>Opslag, kommentarer og beskeder, du selv sletter:</strong>{" "}
              teksten fjernes med det samme. Billeder og filer i dem kan
              derefter ikke ses af andre, og selve filerne slettes 30 dage
              efter. Sletter du hele din konto, er dine filer væk inden for et
              døgn. Fjerner en moderator dit indhold, gemmer vi det som
              dokumentation for afgørelsen, indtil du sletter din konto.
            </li>
            <li>
              <strong>Logs over samtaler med gruppebots:</strong> 90 dage,
              derefter slettes de automatisk.
            </li>
            <li>
              <strong>Kopier af anmeldt indhold:</strong> 90 dage efter
              anmeldelsen er behandlet — og senest 90 dage efter anmeldelsen,
              hvis sagen aldrig afgøres.
            </li>
            <li>
              <strong>Feedback:</strong> 180 dage efter vi har behandlet den,
              med lydbeskeder og billeder. Feedback, vi ikke har behandlet
              endnu, gemmes, til den er behandlet. Har vi sendt den videre til
              Linear, ligger den dér, til vi lukker sagen og sletter den.
              Sletter du din konto, sletter vi din feedback på Theta med det samme,
              og lydbeskeder og billeder er væk inden for et døgn.
            </li>
            <li>
              <strong>Bekræftet navn:</strong> så længe det er slået til.
            </li>
            <li>
              <strong>MitID-oplysninger:</strong> så længe din konto findes. Vi
              gemmer koden af hvert MitID, din konto har haft, også hvis support
              har flyttet det til en anden konto, eller du har verificeret dig
              med et andet MitID. Så gælder en suspendering eller sletning fra
              Theta også dem. Sletter du din konto, gemmer vi koden i 30 dage
              uden forbindelse til nogen konto, så den ikke kan bruges på en ny
              konto med det samme, og derefter sletter vi den.
            </li>
            <li>
              <strong>Suspendering og sletning fra Theta:</strong> suspenderer
              Theta din konto, sætter vi koden af hvert MitID, kontoen har haft,
              og af dit CPR-nummer, hvis Theta har verificeret dig, på en
              spærreliste uden forbindelse til nogen konto. Så kan de ikke
              bruges til at verificere en anden konto, mens suspenderingen
              varer: 7 dage, 30 dage eller til vi ophæver den. Ophæver vi den,
              eller slutter den, sletter vi koderne fra listen inden for et
              døgn. Sletter Theta din konto, bliver koderne på listen for altid,
              så du ikke kan verificere en ny konto med samme MitID eller
              CPR-nummer. Koden af et MitID er lavet ud fra det id,
              MitID-tjenesten giver os, ikke ud fra dit CPR-nummer, så vi kan
              ikke se ud fra koden, hvem du er. Vi kan kun genkende det samme
              MitID, hvis det bliver brugt igen. Af et CPR-nummer står der også
              kun en kode på listen, ikke selve nummeret, og den bruges kun til
              at genkende det samme CPR-nummer, hvis det bliver brugt igen.
            </li>
            <li>
              <strong>Verificering uden MitID:</strong> anmodningen, til den er
              behandlet. Koden af dit CPR-nummer, og hvem der verificerede dig,
              indtil verificeringen fjernes, eller du sletter din konto.
            </li>
            <li>
              <strong>Udelukkelser og blokeringer:</strong> er du udelukket fra
              en gruppe, eller har nogen blokeret dig, når du sletter din konto,
              gemmer vi koden af dit MitID (eller af dit CPR-nummer, hvis Theta
              har verificeret dig) sammen med udelukkelsen eller blokeringen, så
              længe den varer. Kommer du tilbage med samme MitID, gælder den
              igen.
            </li>
            <li>
              <strong>Login-sessioner (IP og browser):</strong> 30 dage efter du
              logger ud, eller sessionen udløber.
            </li>
            <li>
              <strong>Serverlogs:</strong> kort tid — fristen styres af vores
              driftsopsætning.
            </li>
            <li>
              <strong>Fejlrapporter:</strong> 90 dage.
            </li>
            <li>
              <strong>Backups:</strong> 30 dage hos Hetzner, hvorefter
              sletninger også er ude af backup.
            </li>
          </ul>
        </Section>

        <Section title="Cookies">
          <p>
            Theta bruger kun cookies, der er nødvendige, for at Theta virker,
            eller som husker et valg, du selv har truffet. Ingen statistik,
            reklame eller sporing.
          </p>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>
              <code>_t</code>: holder dig logget ind. Den udløber efter et år,
              eller når du logger ud.
            </li>
            <li>
              <code>theta_locale</code>: husker det sprog, du har valgt. Den
              gemmes i et år.
            </li>
            <li>
              <code>_session</code>, <code>_interaction</code> og{" "}
              <code>_interaction_resume</code>: bruges kun, når du logger ind i
              en forbundet app med Theta. <code>_session</code> husker, at du
              er logget ind, i 14 dage. De to andre holder styr på selve
              login-forløbet i højst en time. Hver af dem har en{" "}
              <code>.sig</code>-cookie ved siden af, som viser, at den ikke er
              ændret.
            </li>
          </ul>
          <p>
            Nogle ting gemmes kun i din egen browser, fx lyst/mørkt tema og
            kladder, du ikke har sendt.
          </p>
        </Section>

        <Section title="Dine rettigheder">
          <p>
            Du har ret til at få indsigt i dine oplysninger og få dem udleveret,
            få forkerte oplysninger rettet, få dem slettet, begrænse eller gøre
            indsigelse mod behandlingen, og trække et samtykke tilbage. Skriv
            til <Mail />, så svarer vi inden for en måned. Din konto kan du selv
            slette under Indstillinger → Konto, og dine data kan du selv hente
            som en zip-fil under Indstillinger → Privatliv.
          </p>
          <p>
            Vil du klage, kan du kontakte Datatilsynet, Carl Jacobsens Vej 35,
            2500 Valby,{" "}
            <a
              href="https://www.datatilsynet.dk"
              className="text-primary hover:underline"
            >
              datatilsynet.dk
            </a>
            .
          </p>
        </Section>

        <Section title="Ændringer">
          <p>
            Ændrer vi politikken væsentligt, fortæller vi det på Theta. Datoen
            øverst viser seneste version. Se også{" "}
            <Link href="/om" className="text-primary hover:underline">
              Om Theta
            </Link>{" "}
            og vores{" "}
            <Link
              href="/boernesikkerhed"
              className="text-primary hover:underline"
            >
              standarder for børnesikkerhed
            </Link>
            .
          </p>
        </Section>
      </article>
    </div>
  );
}
