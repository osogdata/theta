import { defineMessages } from "../core";

/**
 * The words `lib/` helpers put around a number or a date: counts, month and
 * day names, file-size refusals, place labels. The helpers take the locale as
 * a REQUIRED parameter (`formatCount(n, locale)`), so a call site that forgot
 * to pass one is a type error rather than a Danish date on an English page.
 */
const MONTHS_DA = [
  "januar", "februar", "marts", "april", "maj", "juni",
  "juli", "august", "september", "oktober", "november", "december",
];
const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS_DA = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/**
 * GREENLANDIC MONTHS ONLY WHERE A SENTENCE INFLECTS THEM. A standalone kl
 * date is written exactly as a Danish one ("2. okt. 2026", "2. maj 2026"),
 * Danish month names included: the translator's decision (2026-10-08), so
 * `kl.month` below is the Danish table. Weekdays stay Greenlandic, as in her
 * own corrections ("Pingasunngorneq 22.50"). Inside a sentence
 * she inflects the Greenlandic month instead ("Pilersinneqarpoq aggustimi
 * 2025-mi"), and this table is the stem that `kl.monthYear` puts in the
 * locative.
 */
const MONTHS_KL = [
  "januaari", "februaari", "marsi", "apriili", "maaji", "juuni",
  "juuli", "aggusti", "septembari", "oktobari", "novembari", "decembari",
];
const DAYS_KL = [
  "sapaat", "ataasinngorneq", "marlunngorneq", "pingasunngorneq",
  "sisamanngorneq", "tallimanngorneq", "arfininngorneq",
];

export default defineMessages({
  da: {
    /** 1-based month; lowercase — Danish orthography inside a sentence. */
    month: (month: number) => MONTHS_DA[month - 1],
    /** 0 = Sunday, as `Date#getDay`. */
    weekday: (day: number) => DAYS_DA[day],
    /** "fredag d. 12. september 2026" */
    fullDate: (weekday: string, day: number, month: string, year: number) =>
      `${weekday} d. ${day}. ${month} ${year}`,
    /** "Fredag d. 12. september 2026 kl. 17.00" */
    dateAtTime: (date: string, time: string) => `${date} kl. ${time}`,
    /** "september 2026" — a group's or a member's "since" line; 1-based month. */
    monthYear: (month: number, year: number) => `${MONTHS_DA[month - 1]} ${year}`,
    /** "1.234 medlemmer" — a formatted count and its noun, in the language's order. */
    count: (n: string, word: string) => `${n} ${word}`,

    member: (n: number) => (n === 1 ? "medlem" : "medlemmer"),
    attendee: (n: number) => (n === 1 ? "deltager" : "deltagere"),
    interested: (n: number) => (n === 1 ? "interesseret" : "interesserede"),
    subGroup: (n: number) => (n === 1 ? "undergruppe" : "undergrupper"),
    comment: (n: number) => (n === 1 ? "kommentar" : "kommentarer"),
    reaction: (n: number) => (n === 1 ? "reaktion" : "reaktioner"),

    imageTooLarge: "Billedet er for stort",
    videoTooLarge: "Videoen er for stor",
    fileTooLarge: "Filen er for stor",
    /** "Filen er for stor (12,5 MB). Grænsen er 10 MB." */
    tooLarge: (noun: string, size: string, limitMb: number) =>
      `${noun} (${size}). Grænsen er ${limitMb} MB.`,

    wholeCountry: "Hele Danmark",
    greenland: "Grønland",
    faroeIslands: "Færøerne",
    /** The official name: "Aalborg Kommune", but "Københavns Kommune". */
    municipality: (name: string) => (name === "København" ? "Københavns Kommune" : `${name} Kommune`),
    tierCountry: "Hele landet",
    tierRegion: "Region",
    tierMunicipality: "Kommune",
    tierPostcode: "Postnr.",
  },
  en: {
    month: (month) => MONTHS_EN[month - 1],
    weekday: (day) => DAYS_EN[day],
    fullDate: (weekday, day, month, year) => `${weekday} ${day} ${month} ${year}`,
    dateAtTime: (date, time) => `${date} at ${time}`,
    monthYear: (month, year) => `${MONTHS_EN[month - 1]} ${year}`,
    count: (n, word) => `${n} ${word}`,

    member: (n) => (n === 1 ? "member" : "members"),
    attendee: (n) => (n === 1 ? "attendee" : "attendees"),
    interested: () => "interested",
    subGroup: (n) => (n === 1 ? "subgroup" : "subgroups"),
    comment: (n) => (n === 1 ? "comment" : "comments"),
    reaction: (n) => (n === 1 ? "reaction" : "reactions"),

    imageTooLarge: "The image is too large",
    videoTooLarge: "The video is too large",
    fileTooLarge: "The file is too large",
    tooLarge: (noun, size, limitMb) => `${noun} (${size}). The limit is ${limitMb} MB.`,

    wholeCountry: "All of Denmark",
    greenland: "Greenland",
    faroeIslands: "Faroe Islands",
    municipality: (name) => `${name} Municipality`,
    tierCountry: "Nationwide",
    tierRegion: "Region",
    tierMunicipality: "Municipality",
    tierPostcode: "Postcode",
  },
  kl: {
    /** Danish, as every standalone kl date: see `MONTHS_KL`. */
    month: (month) => MONTHS_DA[month - 1],
    weekday: (day) => DAYS_KL[day],
    /** "sapaat 11. oktober 2026" — the Danish date after a Greenlandic weekday (no Danish "d."). */
    fullDate: (weekday, day, month, year) => `${weekday} ${day}. ${month} ${year}`,
    /** "… 2026 nal. 15.00" — only the word for "kl." is Greenlandic. */
    dateAtTime: (date, time) => `${date} nal. ${time}`,
    /**
     * "aggustimi 2025-mi" — month and year in the locative, because every
     * caller puts it inside a sentence: "Pilersinneqarpoq aggustimi 2025-mi"
     * (Oprettet august 2025), "Ilaasortaalerpoq …" (Medlem siden …).
     */
    monthYear: (month, year) => `${MONTHS_KL[month - 1]}mi ${year}-mi`,
    /** "ilaasortat 1.234" — the numeral follows its noun. */
    count: (n, word) => `${word} ${n}`,

    member: (n) => (n === 1 ? "ilaasortaq" : "ilaasortat"),
    attendee: (n) => (n === 1 ? "peqataasoq" : "peqataasut"),
    interested: (n) => (n === 1 ? "soqutiginnittoq" : "soqutiginnittut"),
    subGroup: () => "eqimattat ataaniittut",
    comment: (n) => (n === 1 ? "oqaaseqaat" : "oqaaseqaatit"),
    reaction: (n) => (n === 1 ? "qisuariarneq" : "qisuariarnerit"),

    imageTooLarge: "Asseq angivallaarpoq",
    videoTooLarge: "Video angivallaarpoq",
    fileTooLarge: "Fili angivallaarpoq",
    tooLarge: (noun, size, limitMb) => `${noun} (${size}). Killissaa ${limitMb} MB.`,

    wholeCountry: "Danmark tamakkerlugu",
    greenland: "Kalaallit Nunaat",
    faroeIslands: "Savalimmiut",
    municipality: (name) => (name === "København" ? "Københavnip kommunia" : `${name} Kommune`),
    tierCountry: "Nuna tamakkerlugu",
    tierRegion: "Nunap immikkoortua",
    tierMunicipality: "Kommune",
    tierPostcode: "Allakkeriviup normua",
  },
  // Unreviewed Greenlandic draft (OSO-1753): shown in Danish.
  klPending: ["faroeIslands"],
});
