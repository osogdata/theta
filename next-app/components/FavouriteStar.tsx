"use client";

import { useSetFavourite } from "@/lib/hooks/useMembers";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cFavourite";

/**
 * The star that marks a group a favourite — icon, button and mutation.
 *
 * ONE COPY. `GroupSidebar` and `UnifiedGroupSidebar` had each written out the
 * same icon, the same button, the same two Danish titles and the same
 * amber/hover pair; `/grupper/mine` (OSO-712) would have been the third.
 *
 * A VALUE, NOT A TOGGLE. `PUT …/favourite` took no body and flipped whatever
 * the row happened to be, so two tabs tapping the star twice left it in
 * whichever state the race decided. `PATCH …/membership {isFavourite}` states
 * the value it wants, computed from the `isFavourite` that was rendered — so
 * this component must be handed that, never left to read it itself.
 *
 * IT ALWAYS SITS INSIDE A ROW THAT NAVIGATES, on all three surfaces, so the
 * click is stopped here rather than at each call site. Two things the caller
 * still owes it: the row has to carry Tailwind's `group` class, or the
 * hover-reveal below never fires; and nothing about the star tells the reader
 * which group it belongs to, so the row's own link is what names it.
 *
 * `useSetFavourite` invalidates `["v1","groups"]`, which is every list built on
 * `useMyGroups` — that is why starring a group on `/grupper/mine` reorders the
 * sidebar beside it without either screen knowing about the other.
 *
 * A REFUSED CLICK SAYS SO. Both sidebars called `mutate` and dropped the
 * result, so a 4xx, a 5xx or a click made offline left the star exactly as it
 * was and said nothing — indistinguishable from a click that did not register,
 * which is the click the reader then repeats. That was survivable while this
 * was a decoration beside a navigation row; on `/grupper/mine` it is the
 * screen's own action, so the failure is drawn here, once, for all three
 * surfaces.
 *
 * The failed state deliberately drops the hide-until-hover classes: a star
 * that reports a failure only while the pointer is over it reports nothing.
 * `mutate` again and react-query clears `isError` on its own, so the retry is
 * simply the same click.
 *
 * AND THE FAILURE IS ABOUT ONE ASKED-FOR STATE, NOT ABOUT THIS COMPONENT.
 *
 * `isError` belongs to the mutation and outlives the reason for it: react-query
 * keeps it until the next `mutate` on the same instance, and this instance is
 * mounted for as long as its row is on screen. A click made offline in the
 * sidebar therefore left that star red and announcing a failure — and kept
 * announcing it after the SAME group was starred successfully from
 * `/grupper/mine` and refetched as a favourite, so the row sat there asserting
 * a failure about a state that had since become true.
 *
 * So the refusal is only still a refusal while the state it asked for is still
 * not the state we are being handed. `variables` is what this instance last
 * asked for; the moment `isFavourite` arrives agreeing with it — from this
 * click's own retry, from another surface, from a refetch — there is nothing
 * left to report and the star goes back to being a star.
 */
export function FavouriteStar({
  slug,
  isFavourite,
  alwaysVisible = false,
}: {
  slug: string;
  isFavourite: boolean;
  /** Shown before hover too — in a header, not a row that reveals it (OSO-855). */
  alwaysVisible?: boolean;
}) {
  const t = useT(m);
  const setFavourite = useSetFavourite();
  const failed = setFavourite.isError && setFavourite.variables?.isFavourite !== isFavourite;

  const label = failed
    ? errorText(setFavourite.error, t.notSaved)
    : isFavourite
      ? t.remove
      : t.add;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setFavourite.mutate({ ref: slug, isFavourite: !isFavourite });
      }}
      className={`flex-shrink-0 p-1 rounded transition-colors ${
        failed
          ? "text-destructive hover:text-destructive"
          : isFavourite
            ? "text-amber-400 hover:text-amber-500"
            : alwaysVisible
              ? "text-muted-foreground hover:text-amber-400"
              : "pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 text-gray-300 hover:text-amber-400"
      }`}
      title={label}
    >
      {/* Kept simple: the two copies this replaced were the same <svg> twice,
          differing in `fill` alone. */}
      <svg width="14" height="14" viewBox="0 0 24 24" fill={isFavourite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
      {/* The title alone is a mouse affordance. `role="alert"` is what reaches
          a reader who never hovers anything. */}
      {failed && <span role="alert" className="sr-only">{label}</span>}
    </button>
  );
}
