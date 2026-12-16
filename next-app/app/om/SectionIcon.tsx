import { FAQ_GLYPH } from "@/components/HeaderIcons";

/**
 * THE MARK BEFORE A BOX'S HEADING on /om (OSO-1684), each in the same green
 * square: Theta's mark for the platform, Os & Data's dandelion for the
 * project, an open book for the questions, a question mark for Ofte stillede spørgsmål.
 * In Windows high contrast the square is an outline and the mark the text
 * colour.
 *
 * Theta's mark is its favicon used as a MASK over the text colour; the other
 * two are lines in `currentColor`. So all three take the square's colour in
 * every theme. Decoration: the heading beside it says what the box is.
 */
export function SectionIcon({ mark }: { mark: "theta" | "osogdata" | "book" | "faq" }) {
  return (
    <span
      aria-hidden
      className={`flex size-10 shrink-0 items-center justify-center rounded-[10px] high-contrast:border high-contrast:border-foreground forced-colors:border forced-colors:border-[color:CanvasText] bg-success-muted text-accent`}
    >
      {mark === "faq" ? (
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {FAQ_GLYPH}
        </svg>
      ) : mark === "book" ? (
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2 5.5C4.5 4 8 4 12 6c4-2 7.5-2 10-.5V19c-2.5-1.5-6-1.5-10 .5-4-2-7.5-2-10-.5zM12 6v13.5" />
        </svg>
      ) : mark === "osogdata" ? (
        <OsOgDataMark />
      ) : (
        <span className="block size-[22px] bg-current [mask:url(/favicon.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText]" />
      )}
    </span>
  );
}

/**
 * Os & Data's dandelion as an icon: six of the 46 stems in their logo file,
 * spread around, each with its cross, in the book's stroke (2), so the three
 * marks weigh the same.
 */
const OS_OG_DATA_STEMS =
  "M8.64 13.96L5.46 15.82M5.79 14.35L5.13 17.28M6.93 16.15L3.99 15.48M8.55 10.20L3.56 7.61M4.75 6.69L2.43 8.60M4.55 8.80L2.63 6.48M12.16 8.11L12.38 2.47M11.43 3.63L13.33 1.30M11.22 1.51L13.55 3.42M15.24 9.84L18.27 7.81M16.90 8.44L19.64 7.19M17.65 6.45L18.89 9.18M15.36 13.96L17.83 15.39M16.48 14.73L19.18 16.06M18.50 14.05L17.16 16.74M12.67 15.83L13.57 20.91M12.77 19.63L14.36 22.18M14.84 20.11L12.29 21.70";

function OsOgDataMark() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={OS_OG_DATA_STEMS} />
      <circle cx="12" cy="12" r="2.29" fill="currentColor" stroke="none" />
    </svg>
  );
}
