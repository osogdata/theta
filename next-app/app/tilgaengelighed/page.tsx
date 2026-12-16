import { cookies } from "next/headers";
import type { Metadata } from "next";
import { Card } from "@/components/ui/Card";
import { cn } from "@/components/ui/cn";
import { ABOUT_COLUMN_CLASS } from "@/app/om/aboutColumn";
import { getLocale } from "@/lib/i18n/server";
import { FeedbackDoor } from "./FeedbackDoor";
import { WCAG_EN } from "./wcagStatusEn";
import {
  LEVEL_A,
  LEVEL_AA,
  LEVEL_AAA,
  type WcagRow,
  type WcagStatus,
} from "./wcagStatus";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THETA'S ACCESSIBILITY STATEMENT (OSO-1339) — every WCAG 2.1 success
 * criterion, level by level, and how far Theta has come with it, in plain
 * Danish, and how to say something does not work.
 *
 * The rows live in wcagStatus.ts. A Tilgængelighed PR updates the status of
 * the rows it moves there (what it completes is `done`, as the page ships with
 * it), moves UPDATED, and commits it as
 * "Tilgængelighed: Opdater status for tabellerne på tilgængelighed-side."
 *
 * A problem is reported through "Giv feedback", which reaches the team as the
 * rest of the feedback does. The address is the privacy policy's, for anyone
 * who cannot use the button — the very people this page is for.
 *
 * IN ENGLISH when Theta is in English (`TEXT.en`, the rows' English in
 * wcagStatusEn.ts); Danish otherwise, Greenlandic included. A change to the
 * Danish text changes the English with it.
 */
const UPDATED = { da: "4. december 2026", en: "4 December 2026" };

type Lang = "da" | "en";
const langOf = async (): Promise<Lang> =>
  (await getLocale()) === "en" ? "en" : "da";

const TEXT = {
  da: {
    title: "Tilgængelighed",
    description:
      "Hvordan Theta kan bruges med skærmlæser, tastatur, større tekst og høj kontrast, og hvor langt Theta er med hvert krav i WCAG 2.1.",
    heading: "Tilgængelighed på Theta",
    updated: "Senest opdateret",
    below:
      "Nedenfor kan du se de krav, som de tre niveauer indebærer, og hvorvidt vi er i mål.",
    status: { done: "Opfyldt", part: "Delvist opfyldt", none: "Ikke opfyldt" },
    levels: [
      {
        title: "Niveau A",
        sub: "Det grundlæggende. Fx har billeder en beskrivelse, så en skærmlæser kan læse dem op, og alt kan bruges med tastatur.",
      },
      {
        title: "Niveau AA",
        sub: "Fx står tekst tydeligt frem, og siden kan forstørres, uden at noget går i stykker.",
      },
      {
        title: "Niveau AAA",
        sub: "Det ekstra. Fx endnu stærkere kontrast og større knapper, der er lettere at ramme. Ikke alt kan nås for alt indhold.",
      },
    ],
    met: (met: number, of: number) => `${met} af ${of} opfyldt`,
    cols: ["Nr.", "Beskrivelse", "Status"],
  },
  en: {
    title: "Accessibility",
    description:
      "How Theta can be used with a screen reader, keyboard, larger text and high contrast, and how far Theta has come with each requirement in WCAG 2.1.",
    heading: "Accessibility on Theta",
    updated: "Last updated",
    below:
      "Below you can see the requirements the three levels involve, and whether we have met them.",
    status: { done: "Met", part: "Partly met", none: "Not met" },
    levels: [
      {
        title: "Level A",
        sub: "The basics. For example, pictures have a description so a screen reader can read them aloud, and everything can be used with a keyboard.",
      },
      {
        title: "Level AA",
        sub: "For example, text stands out clearly, and the page can be zoomed without anything breaking.",
      },
      {
        title: "Level AAA",
        sub: "The extra. For example, even stronger contrast and larger buttons that are easier to hit. Not everything can be reached for all content.",
      },
    ],
    met: (met: number, of: number) => `${met} of ${of} met`,
    cols: ["No.", "Description", "Status"],
  },
};

export async function generateMetadata(): Promise<Metadata> {
  const t = TEXT[await langOf()];
  return { title: t.title, description: t.description };
}

export default async function TilgaengelighedPage() {
  // Signed in, by the session cookie: the feedback button is drawn at once (`FeedbackDoor`).
  const signedIn = (await cookies()).has("_t");
  const lang = await langOf();
  const t = TEXT[lang];
  return (
    // Om Theta's ground, cards on grey: in the app it is the header's colour
    // too, so the page and the bar above it are one (Thea, 2026-11-20).
    <div className="min-h-screen bg-ground">
      {/* Om Theta's column (its padding, the app's closer top), narrowed to a text's reading width. */}
      <article
        lang={lang}
        className={cn(ABOUT_COLUMN_CLASS, "max-w-3xl space-y-4")}
      >
        {/* As Om Theta: the page's name heads its first card, and in the app it is the
            header's above (mobile WebScreen), so the card drops it there and starts
            with its date and text. */}
        <Card className="p-6">
          <h1 className={`${PAGE_TITLE} native:sr-only`}>
            {t.heading}
          </h1>
          <p className="text-sm text-muted-foreground mt-2 native:mt-0">
            {t.updated} {UPDATED[lang]}
          </p>
          <div className="mt-4 space-y-3 text-sm text-foreground leading-relaxed">
            {lang === "en" ? (
              <p>
                Theta should be usable by everyone. We start from the
                international guidelines for accessibility on digital platforms,{" "}
                <WcagLink />, which describe three levels of success criteria:
                A, AA (covers A) and AAA (covers A and AA). By law, all public
                authorities&apos; websites and apps in Denmark must meet level
                AA, so we have decided that this is the minimum here too. To the
                best of our ability we have examined ourselves and made
                corrections, and we now believe Theta meets level AA. So we are
                now working on the AAA requirements that are relevant to Theta.
              </p>
            ) : (
              <p>
                Theta skal kunne bruges af alle. Vi tager udgangspunkt i de
                internationale retningslinjer for tilgængelighed på digitale
                platforme, <WcagLink />, som beskriver tre niveauer af
                succeskriterier: A, AA (dækker A) og AAA (dækker A og AA).
                Ifølge loven skal alle offentlige myndigheders hjemmesider og
                apps leve op til niveau AA, så det har vi besluttet også skal
                være minimumskravet her. Efter bedste evne har vi undersøgt os
                selv og rettet til, og vi mener nu, at Theta lever op til niveau
                AA. Derfor arbejder vi nu på at imødekomme de AAA-krav, der er
                relevante for Theta.
              </p>
            )}
            <FeedbackDoor signedIn={signedIn} lang={lang} />
            <p>{t.below}</p>
          </div>
        </Card>

        {LEVELS.map((level, i) => (
          <LevelTable
            key={level.id}
            id={level.id}
            {...t.levels[i]}
            rows={
              lang === "en"
                ? level.rows.map((row) => ({ ...row, ...WCAG_EN[row.crit] }))
                : level.rows
            }
            t={t}
          />
        ))}
      </article>
    </div>
  );
}

/** A status the page shows: `na` rows are left off it (`LevelTable`). */
type ShownStatus = Exclude<WcagStatus, "na">;

// The fill is a hint; the word says it (WCAG 1.4.1). In forced colours the
// fill is dropped and the transparent border draws the pill.
const STATUS_PILL: Record<ShownStatus, string> = {
  done: "bg-success-muted text-success-muted-foreground",
  part: "bg-warning-muted text-warning-muted-foreground",
  none: "bg-destructive-muted text-destructive-muted-foreground",
};

/** WCAG 2.1 itself, the source of the levels and of what they ask. */
const WCAG_URL = "https://www.w3.org/TR/WCAG21/#abstract";

function WcagLink() {
  return (
    <a href={WCAG_URL} className="text-primary underline">
      WCAG 2.1
    </a>
  );
}

/** The three levels; their titles and lines are in `TEXT`, in the same order. */
const LEVELS = [
  { id: "a", rows: LEVEL_A },
  { id: "aa", rows: LEVEL_AA },
  { id: "aaa", rows: LEVEL_AAA },
];

type Text = (typeof TEXT)["da"];

/** Each status in a member's words: met, partly, or not. */
function StatusPill({ status, label }: { status: ShownStatus; label: string }) {
  return (
    <span
      className={cn(
        "inline-block rounded-full border border-transparent px-2 py-0.5 text-xs font-semibold whitespace-nowrap forced-colors:border-[CanvasText]",
        STATUS_PILL[status],
      )}
    >
      {label}
    </span>
  );
}

/** One level's card: its heading, how many are met, and a row per success criterion. */
function LevelTable({
  id,
  title,
  sub,
  rows: all,
  t,
}: {
  id: string;
  title: string;
  sub: React.ReactNode;
  rows: WcagRow[];
  t: Text;
}) {
  // A criterion about something Theta doesn't have (live video, shaking the phone,
  // Theta's own videos) isn't shown, nor counted (Thea, 2026-11-27).
  const rows = all.filter(
    (row): row is WcagRow & { status: ShownStatus } => row.status !== "na",
  );
  const met = rows.filter((row) => row.status === "done").length;
  const headingId = `niveau-${id}`;
  return (
    <section
      aria-labelledby={headingId}
      className="bg-surface rounded-card border border-border p-6"
    >
      <h2 id={headingId} className="text-lg font-bold text-foreground">
        {title}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{sub}</p>
      <p className="mt-2 text-sm font-semibold text-foreground">
        {t.met(met, rows.length)}
      </p>
      <table
        aria-labelledby={headingId}
        className="mt-4 w-full text-left text-sm text-foreground"
      >
        <thead>
          <tr className="border-b border-border-strong text-xs text-muted-foreground">
            {t.cols.map((col, i) => (
              <th
                key={col}
                scope="col"
                className={cn("py-2 font-semibold", i < 2 && "pr-3")}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.crit}
              className="border-b border-border last:border-b-0 align-top"
            >
              <th
                scope="row"
                className="py-3 pr-3 font-semibold whitespace-nowrap tabular-nums"
              >
                {row.crit}
              </th>
              {/* Long Danish words break inside the narrow column, never past it (lang="da" hyphenates). */}
              <td className="py-3 pr-3 break-words hyphens-auto">
                <span className="block font-semibold">{row.name}</span>
                <span className="block mt-0.5 text-muted-foreground leading-relaxed">
                  {row.description}
                </span>
              </td>
              <td className="py-3">
                <StatusPill status={row.status} label={t.status[row.status]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
