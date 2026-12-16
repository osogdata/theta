import { defineMessages } from "../core";

const pad = (n: number) => String(n).padStart(2, "0");
const DA_DAYS = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
const DA_MONTHS = ["jan.", "feb.", "mar.", "apr.", "maj", "jun.", "jul.", "aug.", "sep.", "okt.", "nov.", "dec."];
const EN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Greenlandic writes a date on its own exactly as Danish ("2. okt. 2026", Danish month names; Naja, 2026-10-08),
// so `date` below is the Danish one. Only the weekday is Greenlandic, and "marl." is hers: "mar." would read as March.
const KL_DAYS = ["sapaat", "ataasinngorneq", "marlunngorneq", "pingasunngorneq", "sisamanngorneq", "tallimanngorneq", "arfininngorneq"];

/** The app's own short dates and clocks (src/dm/format.ts), written out per language. */
export default defineMessages({
  da: {
    clock: (d: Date) => `${pad(d.getHours())}.${pad(d.getMinutes())}`,
    /** "3. sep.", with the year when it is not this one. */
    date: (d: Date, withYear: boolean) => `${d.getDate()}. ${DA_MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`,
    today: (clock: string) => `I dag ${clock}`,
    yesterday: (clock: string) => `I går ${clock}`,
    /** "Mandag 09.13". */
    weekday: (d: Date, clock: string) => {
      const day = DA_DAYS[d.getDay()];
      return `${day[0].toUpperCase()}${day.slice(1)} ${clock}`;
    },
    /** Inside a sentence, a day this week: "tirsdag 14.30" (OSO-1640: "slået fra til tirsdag 14.30"). */
    dayAndClock: (d: Date, clock: string) => `${DA_DAYS[d.getDay()]} ${clock}`,
    /** "man.". */
    /** A post's age as the web writes it: "nu", "5m", "3t", "2d", "1u" (then `date`). */
    now: "nu",
    minutes: (n: number) => `${n}m`,
    hours: (n: number) => `${n}t`,
    days: (n: number) => `${n}d`,
    weeks: (n: number) => `${n}u`,
  },
  en: {
    clock: (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    date: (d, withYear) => `${d.getDate()} ${EN_MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`,
    today: (clock) => `Today ${clock}`,
    yesterday: (clock) => `Yesterday ${clock}`,
    weekday: (d, clock) => `${EN_DAYS[d.getDay()]} ${clock}`,
    dayAndClock: (d, clock) => `${EN_DAYS[d.getDay()]} ${clock}`,
    now: "now",
    minutes: (n) => `${n}m`,
    hours: (n) => `${n}h`,
    days: (n) => `${n}d`,
    weeks: (n) => `${n}w`,
  },
  kl: {
    clock: (d) => `${pad(d.getHours())}.${pad(d.getMinutes())}`,
    date: (d, withYear) => `${d.getDate()}. ${DA_MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`,
    today: (clock) => `Ullumi ${clock}`,
    yesterday: (clock) => `Ippassaq ${clock}`,
    weekday: (d, clock) => {
      const day = KL_DAYS[d.getDay()];
      return `${day[0].toUpperCase()}${day.slice(1)} ${clock}`;
    },
    dayAndClock: (d, clock) => `${KL_DAYS[d.getDay()]} ${clock}`,
    now: "maanna",
    minutes: (n) => `${n}m`,
    hours: (n) => `${n}t`,
    days: (n) => `${n}u`,
    weeks: (n) => `${n}s`,
  },
});
