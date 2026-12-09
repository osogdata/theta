import { cn } from "@/components/ui/cn";
import { RetryImg } from "@/components/ui/RetryImg";
import { defaultTileColors, initialsOf } from "@/lib/tileColors";

/**
 * A GROUP'S PICTURE WHEN IT HAS NO COVER: its initials on the colour pair that
 * is that group's everywhere — see `defaultTileColors`. One component for every
 * place a group without a picture is drawn, so a group looks the same in the
 * side menu, on its card, in its header and in every list.
 *
 * `cover` is the large version — a card's or the header's cover area: the
 * group's colour fading out towards the bottom right, over whatever surface it
 * sits on, so it reads as a soft banner rather than a block of paint.
 * `"soft"` is the small one, a row's picture: it fades to 60%, not 30%, so
 * 12px initials keep their contrast on it.
 *
 * Size, shape and type size come from `className`; the colours never do.
 * Decorative: the group's name is always beside it or in its tooltip. The
 * transparent border is what draws the shape in Windows high contrast, where
 * the cover's gradient is dropped too (it is an image, which the system
 * colours keep): the forced letters sit on the system's ground, as on a flat one.
 */
export function GroupInitial({
  id,
  name,
  className,
  letters = 2,
  cover = false,
}: {
  id: number;
  name: string;
  className?: string;
  /** 0 draws the colour alone (the header's banner); 1 is for pictures too small for two. */
  letters?: 0 | 1 | 2;
  cover?: boolean | "soft";
}) {
  const look = groupInitialLook(id, name, letters, cover);
  return (
    <span
      aria-hidden="true"
      className={cn("flex items-center justify-center shrink-0 border border-transparent", cover && "forced-colors:!bg-none", className)}
      style={{ background: look.background, color: look.color }}
    >
      {look.text}
    </span>
  );
}

/** A group's picture in a row: its size, shape and initials' type. The transparent border draws the shape in Windows high contrast. */
export const GROUP_PICTURE_CLASS = "size-8 shrink-0 rounded-lg border border-transparent text-xs font-semibold";

/**
 * A group's picture in a row: its cover where it has one, else its initials
 * (`GroupInitial`). One place for the choice and the look, so a group's
 * picture is the same in the side menu, a pick list and a feed card's tab.
 * `className` adds to it (a fade-in), or makes it larger (a group chat's
 * face, `ConversationAvatar`). `fade`: a group's
 * colour fading out, as its card in Udforsk and its page's header draw it.
 */
export function GroupPicture({
  id,
  name,
  src,
  className,
  fade = false,
}: {
  id: number;
  name: string;
  src: string | null | undefined;
  className?: string;
  fade?: boolean;
}) {
  const initials = <GroupInitial id={id} name={name} cover={fade && "soft"} className={cn(GROUP_PICTURE_CLASS, className)} />;
  // A cover that fails twice is the initials, not a broken picture.
  if (src) return <RetryImg src={src} alt="" className={cn(GROUP_PICTURE_CLASS, "object-cover", className)} fallback={initials} />;
  return initials;
}

/**
 * The colours and letters `GroupInitial` draws, for a place that cannot
 * render React — the map's group points are Leaflet HTML — so a group without
 * a picture looks the same there as in the side menu.
 */
export function groupInitialLook(id: number, name: string, letters: 0 | 1 | 2 = 2, cover: boolean | "soft" = false) {
  const colors = defaultTileColors(id);
  return {
    // `border-box`: a gradient is sized to the box INSIDE the border and
    // then repeated, so the transparent border showed its bright start
    // again as a 1px line along the right and bottom edges.
    background: cover
      ? `linear-gradient(135deg, ${colors.background} 0%, color-mix(in srgb, ${colors.background} ${cover === "soft" ? 60 : 30}%, transparent) 100%) border-box`
      : colors.background,
    color: colors.letter,
    text: letters > 0 ? initialsOf(name, letters === 1 ? 1 : 2) : "",
  };
}
