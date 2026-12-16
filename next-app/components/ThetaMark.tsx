/**
 * The θ mark from `/favicon.png`: a black θ, turned white by a filter where
 * the ground is dark.
 *
 * Windows high contrast (forced colours) leaves images and filters alone, so
 * the filter follows Theta's theme, not the Windows one: a black θ on a black
 * Canvas, or a white one on a white Canvas, and the mark is gone. There the
 * picture is swapped for the same file as a MASK over a CanvasText fill,
 * which always stands out from the Canvas, and which carries `alt` there.
 * Normal looks keep the picture.
 *
 * `className` sizes both and must give an explicit width and height (a mask
 * has no size of its own). `tone="white"` is for the mark on the brand fill.
 */
export function ThetaMark({
  className,
  alt = "",
  tone = "auto",
  width,
  height,
}: {
  className: string;
  alt?: string;
  tone?: "auto" | "white";
  width?: number;
  height?: number;
}) {
  return (
    <>
      <img
        src="/favicon.png"
        alt={alt}
        width={width}
        height={height}
        className={`${className} ${tone === "white" ? "invert" : "dark:invert"} forced-colors:hidden`}
      />
      <span
        {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}
        className={`${className} hidden forced-colors:block forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText] [mask:url(/favicon.png)_center/contain_no-repeat]`}
      />
    </>
  );
}
