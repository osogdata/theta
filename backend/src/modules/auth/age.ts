/**
 * THETA IS FOR PEOPLE AGED 18 AND OVER (vilkår for brug). Checked when an
 * identity is proved: the MitID token's `birthdate` claim, or the birthdate in
 * a CPR number staff type in for "Verificeret af Theta". The birthdate is
 * used for this comparison and never stored or logged.
 */

export const MINIMUM_AGE = 18;

type Ymd = { year: number; month: number; day: number };

/** Today's date as it is in Denmark, which is where a birthday starts. */
function todayInDenmark(now: Date): Ymd {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Copenhagen",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

function isRealDate({ year, month, day }: Ymd): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Full years of age on `now`. Someone born on 29 February has their birthday
 * on 1 March in other years, as Danish law counts it, so they turn 18 on
 * 1 March.
 */
function ageOn(birth: Ymd, now: Date): number {
  const today = todayInDenmark(now);
  let age = today.year - birth.year;
  const birthdayThisYear =
    birth.month === 2 && birth.day === 29 && !isRealDate({ year: today.year, month: 2, day: 29 })
      ? { month: 3, day: 1 }
      : birth;
  if (today.month < birthdayThisYear.month || (today.month === birthdayThisYear.month && today.day < birthdayThisYear.day)) {
    age -= 1;
  }
  return age;
}

/**
 * Is the holder of this ISO `YYYY-MM-DD` birthdate (the MitID `birthdate`
 * claim) 18 or older on `now`? `null` when it is not such a date: the caller
 * refuses rather than guesses.
 */
export function isAdultByBirthdate(birthdate: unknown, now: Date = new Date()): boolean | null {
  if (typeof birthdate !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthdate.trim());
  if (!m) return null;
  const birth = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (!isRealDate(birth)) return null;
  return ageOn(birth, now) >= MINIMUM_AGE;
}

/**
 * The birthdate in a CPR number (`DDMMYY-SSSS` or ten digits), with the
 * century read from the seventh digit as CPR-kontoret defines it. `null` for a
 * number that is not ten digits or not a real date.
 */
export function birthdateFromCpr(cpr: string): Ymd | null {
  const digits = cpr.replace(/\D/g, "");
  if (digits.length !== 10) return null;
  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const yy = Number(digits.slice(4, 6));
  const seventh = Number(digits[6]);
  let century: number;
  if (seventh <= 3) century = 1900;
  else if (seventh === 4 || seventh === 9) century = yy <= 36 ? 2000 : 1900;
  else century = yy <= 57 ? 2000 : 1800;
  const birth = { year: century + yy, month, day };
  return isRealDate(birth) ? birth : null;
}

/** Is the person this CPR number belongs to 18 or older on `now`? `null` when it holds no date. */
export function isAdultByCpr(cpr: string, now: Date = new Date()): boolean | null {
  const birth = birthdateFromCpr(cpr);
  return birth ? ageOn(birth, now) >= MINIMUM_AGE : null;
}
