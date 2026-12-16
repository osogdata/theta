import { PRIVACY_CONTACT_EMAIL } from "@/lib/privacy";

/** The privacy policy's building blocks, shared by its Danish and English text. */

export function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-surface rounded-card border border-border p-6">
      <h2 className="text-lg font-bold text-foreground">{title}</h2>
      <div className="mt-3 space-y-3 text-sm text-foreground leading-relaxed">
        {children}
      </div>
    </section>
  );
}

/** One kind of data: what it is and why, then the legal basis on its own line. */
export function Item({
  title,
  basis,
  basisLabel,
  children,
}: {
  title: string;
  basis: string;
  /** "Grundlag", "Legal basis". */
  basisLabel: string;
  children: React.ReactNode;
}) {
  return (
    <li>
      <p className="font-semibold">{title}</p>
      <p>{children}</p>
      <p className="text-xs text-muted-foreground mt-0.5">
        {basisLabel}: {basis}
      </p>
    </li>
  );
}

export function Mail() {
  return (
    <a
      href={`mailto:${PRIVACY_CONTACT_EMAIL}`}
      className="text-primary hover:underline"
    >
      {PRIVACY_CONTACT_EMAIL}
    </a>
  );
}
