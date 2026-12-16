import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import { DotJoin } from "./DotJoin";
import m from "@/lib/i18n/messages/about";

type T = (typeof m)["da"];

/**
 * One line of /om's version box, a `<dt>` and its `<dd>`: drawn by the page
 * (Web, iPhone, Android) and by `AppVersionRow` in the browser (Din app). No
 * hooks, so both can use it.
 */

// Display version as major.minor, e.g. "0.8". The patch number from
// package.json is dropped: the build commit follows after a dot (`update`),
// "0.8 · f42115f", so it is not read as a third number.
export function formatVersion(version: string | null, t: T): string {
  if (!version) return t.unknown;
  const [major, minor] = version.split(".");
  return `${major}.${minor}`;
}

export function formatBuildDate(
  value: string | null | undefined,
  locale: Locale,
): string {
  const t = m[locale];
  if (!value) return t.unknown;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t.unknown;
  return date.toLocaleString(INTL_TAG[locale], {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Europe/Copenhagen",
  });
}

export function VersionRow({
  label,
  value,
  note,
  builtAt,
  locale,
  update,
}: {
  label: string;
  value: string;
  /** A second number after a dot: the build commit, "0.8 · 829bdaae0", or the app's update, "1.0.14 (1) · 01a24252". */
  update?: string | null;
  /** After a dot, in the label's grey: "opdateret 4. december 2026". */
  note?: string;
  /** Said on hover over the number; left out where there is no build time to say. */
  builtAt?: string | null;
  locale: Locale;
}) {
  const t = m[locale];
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      {/* Right-aligned, so the numbers line up at the box's edge (Thea, 2026-12-04). */}
      <dd className="min-w-0 text-right">
        <DotJoin
          parts={[
            {
              key: "value",
              node: (
                <span
                  className="font-mono text-foreground"
                  title={
                    builtAt === undefined
                      ? undefined
                      : t.builtAt(formatBuildDate(builtAt, locale))
                  }
                >
                  {value}
                </span>
              ),
            },
            ...(update
              ? [
                  {
                    key: "update",
                    node: (
                      <span className="font-mono text-foreground">
                        {update}
                      </span>
                    ),
                  },
                ]
              : []),
            ...(note
              ? [
                  {
                    key: "note",
                    node: (
                      <span className="text-subtle-foreground">{note}</span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </dd>
    </>
  );
}
