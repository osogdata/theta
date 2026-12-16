/**
 * How an `@mention` looks inside rendered post, comment and event-description
 * HTML: the violet pill. It is a class string handed to `RichContent`, not a
 * rule in globals.css, because the DM bubble and the lightbox draw mentions
 * their own way. Tailwind reads this file like any other, so the arbitrary
 * variants below are generated.
 *
 * The ink is --primary-muted-foreground: violet-700 in Lys and violet-300 in
 * Mørk, as before; with Høj kontrast violet-800 in light (9.2:1 on the pill)
 * and violet-100 in dark (13:1). On hover the pill darkens a step and the
 * ink takes --primary-hover, a step stronger, so it stays past 7:1 there
 * too: Lys violet-800 8.3:1 on violet-100 (violet-700 was 6.4:1), Mørk and
 * dark Høj kontrast violet-200 7.7:1 on violet-900, light Høj kontrast
 * violet-900.
 */
export const MENTION_PILL =
  "[&_.mention]:text-primary-muted-foreground [&_.mention]:bg-violet-50 dark:[&_.mention]:bg-violet-950 [&_.mention]:px-1 [&_.mention]:py-0.5 [&_.mention]:rounded [&_.mention]:font-medium [&_.mention]:no-underline [&_.mention:hover]:bg-violet-100 [&_.mention:hover]:text-primary-hover dark:[&_.mention:hover]:bg-violet-900";
