import { LogoIdent } from "@/components/LogoIdent";
import { ROOM } from "@/app/login/AuthCard";

/**
 * The standalone card page: one card, centred, on its own ground.
 *
 * It is the shape every SIGNED-OUT screen in the app already had — the
 * invitation page, and now the open-link landing page and the page that
 * finishes an open-link signup (OSO-409). Those last two were written with a
 * local `Shell` each, which is two copies of the same markup and, more to the
 * point, two copies of the `dark:` pair the ratchet counts.
 *
 * It carries the ident, so every screen built on it gets the logo without a
 * fourth copy of the header markup.
 *
 * RENDER IT DIRECTLY IN EVERY BRANCH — never through a wrapper component. A
 * `<LoadingState />` whose body is a `CenteredCard` is a DIFFERENT element type
 * at the same position as the `<CenteredCard>` the loaded branch returns, so
 * React tears the subtree down when the query resolves: the ident unmounts,
 * remounts, and replays its 3.2 s from a blank frame just as the page becomes
 * useful. Keeping `CenteredCard` as the element type in both branches is what
 * lets the logo stay put while the card's contents change under it.
 *
 * NOT in `components/ui/`: that directory is the published design system, and
 * a primitive added there needs a design-sync preview (team tooling) or it
 * ships importable with no card. This is a layout the app happens to reuse,
 * not a piece of the system.
 */
export function CenteredCard({
  children,
  cardClassName,
  still = false,
  title,
}: {
  children: React.ReactNode;
  cardClassName?: string;
  /** Draw the logo without its animation. */
  still?: boolean;
  /**
   * The page's name, for a state that draws no heading of its own — loading,
   * or a message alone. It becomes a hidden h1, so the page keeps one
   * (WCAG 1.3.1). Leave it out where the card shows its own h1.
   */
  title?: string;
}) {
  // The same rule as `AuthCard`: the page is the screen's height, the spaces
  // give first and then the logo (320 … 180px wide), before anything scrolls.
  return (
    <div className="h-dvh overflow-y-auto bg-ground flex flex-col items-center justify-center px-4">
      <div aria-hidden className={ROOM} />
      {/* The logo, not the page's h1: that is the card's own title, which says what the page is for (WCAG 1.3.1). */}
      <div className="flex justify-center shrink min-h-[110px] h-[196px]">
        <LogoIdent still={still} className="h-full w-auto max-w-full" />
      </div>
      <div aria-hidden className={ROOM} />
      <div className={`shrink-0 w-full max-w-sm bg-surface rounded-2xl border border-border p-[clamp(20px,4dvh,32px)] shadow-sm${cardClassName ? ` ${cardClassName}` : ""}`}>
        {title && <h1 className="sr-only">{title}</h1>}
        {children}
      </div>
      <div aria-hidden className={ROOM} />
    </div>
  );
}
