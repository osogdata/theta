import type { Metadata } from "next";
import Link from "next/link";
import { PRIVACY_CONTACT_EMAIL } from "@/lib/privacy";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THETA'S STANDARDS AGAINST CHILD SEXUAL ABUSE AND EXPLOITATION (OSO-891).
 *
 * Google Play requires every app in the Social category to publish these and
 * link them from the Play Console's "Child safety standards" form: public,
 * readable anywhere, not a PDF. The English section is for that review.
 *
 * Like /privatlivspolitik, every sentence is a claim about what Theta does.
 * "Anmeld" in the app reaches the GROUP's administrators, not Theta's team —
 * there is no queue across groups yet (OSO-892) — so the page sends reports
 * about children to the mail address as well, and promises no more than that.
 * When OSO-892 lands, say so here and move UPDATED. Legal text, so exempt
 * from the i18n ratchet like the privacy policy (ratchets.json i18nIgnoreFiles).
 */
const UPDATED = "30. september 2026";

export const metadata: Metadata = {
  title: "Børnesikkerhed",
  description: "Thetas standarder mod seksuelt misbrug og udnyttelse af børn.",
};

export default function BoernesikkerhedPage() {
  return (
    <div className="min-h-screen bg-background">
      {/* Danish only, whatever language Theta is shown in (WCAG 3.1.1). */}
      <article lang="da" className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <header>
          <h1 className={PAGE_TITLE}>
            Thetas standarder mod seksuelt misbrug og udnyttelse af børn
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Senest opdateret {UPDATED}</p>
        </header>

        <Section title="Nultolerance">
          <p>
            Theta har nultolerance over for seksuelt misbrug og udnyttelse af børn. Det er
            forbudt at dele, efterspørge, fremstille eller linke til materiale, der viser
            seksuelt misbrug af børn, og at bruge Theta til at komme i kontakt med børn med et
            seksuelt formål (grooming), til at presse nogen med seksuelle billeder
            (sextortion), eller til på anden måde at seksualisere eller udnytte børn.
          </p>
        </Section>

        <Section title="Theta er for voksne">
          <p>
            Man skal være fyldt 18 år for at have en konto på Theta. Får vi at vide, at en
            konto tilhører en person under 18 år, lukker vi den.
          </p>
        </Section>

        <Section title="Sådan anmelder du">
          <ul className="list-disc pl-5 space-y-2">
            <li>
              <strong>Er et barn i fare lige nu, så ring 112.</strong>
            </li>
            <li>
              Skriv til Theta på <Mail />, og skriv &quot;Børnesikkerhed&quot; i emnefeltet.
              Send et link til opslaget, kommentaren, beskeden eller profilen, men{" "}
              <strong>send aldrig selve materialet videre</strong>, heller ikke til os.
            </li>
            <li>
              Du kan også anmelde opslag, kommentarer og beskeder direkte i appen og på
              hjemmesiden med &quot;Anmeld&quot;. Den anmeldelse går til gruppens
              administratorer, så skriv også til os, når det handler om børn.
            </li>
            <li>
              Du kan altid anmelde til politiet på{" "}
              <a href="https://politi.dk" className="text-primary hover:underline">
                politi.dk
              </a>{" "}
              eller på 114.
            </li>
          </ul>
        </Section>

        <Section title="Det gør vi">
          <p>Når vi får kendskab til materiale eller adfærd, der udnytter børn,</p>
          <ul className="list-disc pl-5 space-y-2">
            <li>fjerner vi indholdet og lukker de konti, der står bag,</li>
            <li>anmelder vi det til politiet, og</li>
            <li>gemmer vi det, politiet skal bruge til efterforskningen, så længe de beder om det.</li>
          </ul>
          <p>
            Vi svarer på henvendelser om børnesikkerhed så hurtigt som muligt og prioriterer dem
            over alt andet.
          </p>
        </Section>

        <Section title="Kontakt">
          <p>
            Theta drives af Os &amp; Data FMBA (CVR 45327809), Thoravej 29 2., 2400 København
            NV. Henvendelser om børnesikkerhed og om, hvordan vi forebygger og håndterer
            misbrugsmateriale, sendes til <Mail />. Se også vores{" "}
            <Link href="/privatlivspolitik" className="text-primary hover:underline">
              privatlivspolitik
            </Link>
            .
          </p>
        </Section>

        <section lang="en" className="bg-surface rounded-card border border-border p-6">
          <h2 className="text-lg font-bold text-foreground">In English: child safety standards</h2>
          <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">
            <p>
              Theta has zero tolerance for child sexual abuse and exploitation (CSAE). Sharing,
              requesting, producing or linking to child sexual abuse material (CSAM), grooming,
              sextortion, and any other sexualisation or exploitation of children are
              prohibited. Theta is for adults: members must be 18 or older, and we close
              accounts we learn belong to anyone younger.
            </p>
            <p>
              To report a concern, email <Mail /> with &quot;Child safety&quot; in the subject,
              with a link to the content or profile but never the material itself. Posts,
              comments and messages can also be reported in the app and on the website
              (&quot;Anmeld&quot;); those reports reach the group&apos;s administrators, so
              please email us as well. If a child is in immediate danger, call 112.
            </p>
            <p>
              When we learn of CSAE, we remove the content, close the accounts involved, report
              it to the Danish police, and preserve what the police need
              for as long as they ask. Theta is run by Os &amp; Data FMBA, Denmark; our contact
              for child safety is <Mail />.
            </p>
          </div>
        </section>
      </article>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-surface rounded-card border border-border p-6">
      <h2 className="text-lg font-bold text-foreground">{title}</h2>
      <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">{children}</div>
    </section>
  );
}

function Mail() {
  return (
    <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="text-primary hover:underline">
      {PRIVACY_CONTACT_EMAIL}
    </a>
  );
}
