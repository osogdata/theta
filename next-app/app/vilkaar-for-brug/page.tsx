import type { Metadata } from "next";
import Link from "next/link";
import { StepBackChip } from "@/components/StepBackChip";
import { ABOUT_COLUMN_CLASS } from "@/app/om/aboutColumn";
import { cn } from "@/components/ui/cn";
import { PRIVACY_CONTACT_EMAIL, PRIVACY_POLICY_PATH } from "@/lib/privacy";
import { Section } from "../privatlivspolitik/parts";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THETA'S TERMS OF USE: short and general, in the shape of Oase's EULA
 * (numbered sections of a few sentences each), in plain Danish.
 *
 * Like /privatlivspolitik and /boernesikkerhed, a sentence here that says what
 * Theta does must stay true: 18+ (as /boernesikkerhed), "Anmeld" with its two
 * routes (the group's rules to its admins, illegal content to Theta, OSO-1594),
 * self-service deletion under Indstillinger → Konto (not as a group's last admin),
 * that member lists answer people outside a group with a short page only
 * and every account with a daily allowance (section 5, backend memberships.ts),
 * and (section 8, the DSA's art. 14/17/20 in short) that a member whose
 * content or account we act on is told why and can complain to admin@theta.dk.
 * Change one of those and this page in the same PR, and move UPDATED.
 * Danish only, whatever language Theta is shown in, and exempt from the i18n
 * ratchet like the other legal pages (ratchets.json i18nIgnoreFiles).
 */
const UPDATED = "12. december 2026";

export const metadata: Metadata = {
  title: "Vilkår for brug",
  description: "Vilkårene for at bruge Theta.",
};

/** Theta's source, offered to everyone who uses it over the network (AGPL § 13). */
const SOURCE_URL = "https://github.com/osogdata/theta";

/** Underlined: a link inside running text is not told apart by its colour alone (WCAG 1.4.1). */
const LINK = "text-primary underline underline-offset-2";

export default function VilkaarForBrugPage() {
  return (
    // Om Theta's ground and column, at a text's reading width, as the privacy policy.
    <div className="min-h-screen bg-ground">
      {/* Danish only, whatever language Theta is shown in (WCAG 3.1.1). */}
      <article lang="da" className={cn(ABOUT_COLUMN_CLASS, "max-w-3xl space-y-4")}>
        {/* Back to the form they came from, filled in as they left it (OSO-1923). */}
        <StepBackChip />
        <section className="bg-surface rounded-card border border-border p-6">
          <h1 className={PAGE_TITLE}>Vilkår for brug af Theta</h1>
          <p className="text-sm text-muted-foreground mt-2">Senest opdateret {UPDATED}</p>
          <h2 className="mt-5 text-lg font-bold text-foreground">1. Når du bruger Theta</h2>
          <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">
            <p>
              Theta drives af Os &amp; Data FMBA (CVR 45327809), Thoravej 29 2., 2400
              København NV. Når der står &quot;vi&quot; og &quot;os&quot;, er det os.
            </p>
            <p>
              Når du opretter en konto eller bruger Theta på hjemmesiden eller i appen,
              accepterer du disse vilkår. Er du ikke enig i dem, skal du lade være med at
              bruge Theta.
            </p>
          </div>
        </section>

        <Section title="2. Hvad Theta er">
          <p>
            Theta er et socialt netværk for fællesskaber. Man mødes i grupper, hvor man kan
            skrive opslag og kommentarer, dele billeder, videoer og filer, lave begivenheder og
            skrive beskeder til hinanden. Hver gruppe bestemmer selv, om alle kan læse med
            eller kun dens medlemmer.
          </p>
          <p>
            Theta er stadig under udvikling. Funktioner kan derfor komme til, ændre sig eller
            forsvinde undervejs.
          </p>
        </Section>

        <Section title="3. Din konto">
          <p>
            Du skal være fyldt 18 år for at have en konto på Theta, og du må kun have én
            konto. Når du verificerer dig, tjekker vi, at du er fyldt 18 år.
          </p>
          <p>
            Du kan skifte dit navn én gang. Din MitID-verificering hører til den konto, du
            verificerede, og kan kun flyttes til en anden konto, hvis du skriver til
            support@theta.dk.
          </p>
          <p>
            Du må ikke udgive dig for at være nogen, du ikke er. Brud kan medføre blokering
            fra Theta.
          </p>
          <p>
            Vi kan bede dig om at verificere dig, for eksempel med MitID, før du kan skrive,
            reagere, sende beskeder og blive medlem af grupper. Du har selv ansvaret for, at
            ingen andre logger ind på din konto.
          </p>
        </Section>

        <Section title="4. Grupper og deres administratorer">
          <p>
            Hver gruppe har administratorer, og ofte også moderatorer, der kan godkende nye
            medlemmer, fjerne opslag og kommentarer og fjerne medlemmer fra gruppen. En gruppe kan have sine egne regler,
            men de gælder altid ud over disse vilkår, ikke i stedet for dem.
          </p>
          <p>
            Med &quot;Anmeld&quot; kan du anmelde et opslag, en kommentar eller en besked.
            Bryder det gruppens regler, går anmeldelsen til gruppens administratorer og
            moderatorer. Er det ulovligt, går den til Theta, og gruppens administratorer får det
            ikke at vide. En hel gruppe kan du anmelde til Theta.
          </p>
        </Section>

        <Section title="5. Sådan opfører du dig">
          <p>Vi forventer, at du er ordentlig over for andre og overholder loven. Du må ikke:</p>
          <ul className="list-disc pl-5 space-y-2">
            <li>
              dele indhold, der er truende, krænkende, injurierende eller diskriminerende, eller
              som opfordrer til vold eller andet ulovligt,
            </li>
            <li>chikanere, forfølge eller true andre,</li>
            <li>dele andres personlige oplysninger, billeder eller beskeder uden tilladelse,</li>
            <li>dele noget, du ikke har rettighederne til,</li>
            <li>sende spam eller reklame, som ingen har bedt om,</li>
            <li>
              indsamle oplysninger om andre medlemmer automatisk eller i stort omfang, for
              eksempel ved at hente medlemslister, profiler eller opslag med et program,
            </li>
            <li>
              forsøge at forstyrre Theta eller få adgang til noget, du ikke har adgang til.
            </li>
          </ul>
          <p>
            Vi har nultolerance over for seksuelt misbrug og udnyttelse af børn. Læs mere om{" "}
            <Link href="/boernesikkerhed" className={LINK}>
              Thetas standarder for børnesikkerhed
            </Link>
            .
          </p>
        </Section>

        <Section title="6. Dit indhold">
          <p>
            Det, du skriver og deler på Theta, er stadig dit. Du giver os en ikke-eksklusiv og
            gratis ret til at gemme, vise, kopiere og sende det videre, så dem, du deler det
            med, kan se det på Theta og i de mails og notifikationer, vi sender. Sletter du det,
            fjerner vi det. Hvad vi gemmer længere, for eksempel i sikkerhedskopier, står i
            privatlivspolitikken.
          </p>
          <p>
            Du har selv ansvaret for det, du deler, og for at du har lov til at dele det.
          </p>
        </Section>

        <Section title="7. Når regler bliver brudt">
          <p>
            Bryder du disse vilkår eller loven, kan vi fjerne dit indhold, begrænse din
            adgang til Theta eller lukke din konto. Er det alvorligt, kan vi gøre det uden
            varsel, og er det potentielt strafbart, vil vi anmelde det til politiet.
          </p>
          <p>
            Du kan selv slette din konto under{" "}
            <Link href="/indstillinger/konto" className={LINK}>
              Indstillinger → Konto
            </Link>
            . Er du den eneste administrator i en gruppe, skal du først give den videre.
          </p>
        </Section>

        <Section title="8. Hvis du er uenig i en afgørelse">
          <p>
            Fjerner vi dit indhold, begrænser din adgang eller lukker din konto, fortæller vi
            dig hvorfor, medmindre loven forhindrer det.
          </p>
          <p>
            Er du uenig, kan du klage ved at skrive til <Mail />. Skriv, hvad det drejer sig om,
            og hvorfor du mener, afgørelsen er forkert. Vi ser på sagen igen og svarer dig med en
            begrundelse så hurtigt, vi kan. Er du stadig uenig, kan du klage til
            Konkurrence- og Forbrugerstyrelsen, der fører tilsyn med digitale tjenester i
            Danmark, eller til Datatilsynet, hvis det handler om dine personoplysninger.
          </p>
          <p>
            Er det en gruppes administratorer eller moderatorer, der har fjernet dit indhold eller fjernet dig fra
            gruppen, så tag det først op med dem. Mener du, at de har brudt disse vilkår, kan du
            skrive til os.
          </p>
        </Section>

        <Section title="9. Dine oplysninger">
          <p>
            Hvordan vi behandler dine oplysninger, står i{" "}
            <Link href={PRIVACY_POLICY_PATH} className={LINK}>
              Thetas privatlivspolitik
            </Link>
            .
          </p>
        </Section>

        <Section title="10. Navn og kildekode">
          <p>
            Thetas kildekode er fri software under licensen AGPL-3.0 eller nyere, og du kan
            finde den på{" "}
            <a href={SOURCE_URL} rel="noopener noreferrer" className={LINK}>
              github.com/osogdata/theta
            </a>
            . Navnet Theta og Thetas logo tilhører Os &amp; Data FMBA og må ikke bruges uden
            vores tilladelse.
          </p>
        </Section>

        <Section title="11. Ændringer i vilkårene">
          <p>
            Vi kan ændre disse vilkår. Den nyeste udgave står altid på denne side med
            datoen for, hvornår den sidst blev ændret. Er ændringerne væsentlige, giver vi
            besked i Theta, før de træder i kraft. Bruger du Theta, efter at ændringerne er
            trådt i kraft, accepterer du de nye vilkår.
          </p>
        </Section>

        <Section title="12. Ansvar">
          <p>
            Vi gør vores bedste for, at Theta virker og er sikker, men vi kan ikke love, at
            Theta altid er tilgængelig og uden fejl. Theta stilles til rådighed, som den er.
          </p>
          <p>
            Vi er ikke ansvarlige for det, andre brugere skriver og deler, og i det omfang loven
            tillader det, er vi ikke ansvarlige for indirekte tab eller følgeskader ved brug af
            Theta. Det begrænser ikke de rettigheder, du har efter ufravigelig lovgivning.
          </p>
        </Section>

        <Section title="13. Lovvalg og domstole">
          <p>
            Disse vilkår følger dansk ret. Kan vi ikke blive enige, afgøres sagen ved de
            danske domstole. Det begrænser ikke de rettigheder, du har efter ufravigelig
            lovgivning, for eksempel til at anlægge sag, der hvor du bor.
          </p>
        </Section>

        <Section title="14. Kontakt">
          <p>
            Har du spørgsmål til vilkårene eller til Theta, så skriv til <Mail />.
          </p>
        </Section>
      </article>
    </div>
  );
}

function Mail() {
  return (
    <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className={LINK}>
      {PRIVACY_CONTACT_EMAIL}
    </a>
  );
}
