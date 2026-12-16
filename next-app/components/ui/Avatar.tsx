"use client";

import { useState, useSyncExternalStore } from "react";
import { isGroupAvatarUrl, letterAvatarFallbackUrl } from "@/lib/avatar";
import { cn } from "./cn";
import { useImageRetry } from "./RetryImg";

const SIZE_CLASSES = {
  /** For a face that is decoration beside a sentence that already names the
   *  person — the notification list's stack (OSO-605), not a byline. */
  xs: "w-6 h-6",
  /** Only as one of three faces squeezed into a 40px notification slot. */
  "2xs": "w-5 h-5",
  sm: "w-8 h-8",
  /** The header's own picture: 36px, as tall as its icons and search field. */
  header: "w-9 h-9",
  md: "w-10 h-10",
  lg: "w-12 h-12",
  /** Who invited you, over an invitation's heading (2026-12-04). */
  xl: "w-16 h-16",
  full: "w-full h-full",
} as const;

export interface AvatarProps {
  /** The avatar's URL — a photo, the server's letter avatar, or a conversation's composite. */
  url?: string | null;
  /** Display name — the alt text, and the letter when there is no URL at all. */
  name: string;
  size?: keyof typeof SIZE_CLASSES;
  /** The image's alt text, when it is not the name — `""` beside a name already on screen. */
  alt?: string;
}

/**
 * An avatar is the server's picture, always (OSO-949). A member with no photo
 * gets the server's letter avatar URL — the coloured initial in Neureal that
 * this component used to draw itself, now drawn once on the server so email,
 * push, the app and the web show the same thing. With no URL at all (a group
 * without a cover), or when the picture fails, it asks the server for the
 * name's letter instead; only if that fails too is it an empty circle.
 */
export function Avatar({ url, name, alt, size = "md" }: AvatarProps) {
  // The URLs that failed, not a flag: a new URL gets its chance.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const src = url && !broken.has(url) ? url : letterAvatarFallbackUrl(name);
  const sizeClass = SIZE_CLASSES[size];
  const arrival = useImageArrival(src);
  // One more try first: a failure is mostly a passing 429 (RetryImg).
  const retry = useImageRetry(src, () => setBroken((b) => new Set(b).add(src)));

  if (broken.has(src)) {
    return <div aria-hidden className={cn("rounded-full bg-surface-2 shrink-0", sizeClass)} />;
  }
  return (
    <img
      key={retry.key}
      {...arrival}
      src={src}
      alt={alt ?? name}
      className={cn(!isGroupAvatarUrl(src) && "rounded-full", "object-cover shrink-0", sizeClass, arrival.className, retry.waiting && "invisible")}
      onError={retry.onError}
    />
  );
}

/**
 * A PICTURE FADES IN WHEN IT COMES (2026-10-23), like the content around it:
 * one that loads after its row is on screen comes in over 0.2 s, rather than
 * popping into an empty circle. One the browser already has — seen before, or
 * drawn by the server and loaded before the page woke — is simply there.
 * Spread onto the `<img>`, with its `className` added to the image's own.
 *
 * ONCE A PICTURE: one this page has shown is never faded in again, however
 * often it is drawn anew — the conversation's bar drawn from the inbox, then
 * again with its messages, blinked its faces twice.
 */
export function useImageArrival(src: string): {
  ref: (img: HTMLImageElement | null) => void;
  onLoad: () => void;
  className: string;
} {
  // Drawn by the server: on screen already, whether it has loaded or not.
  const hydrating = useSyncExternalStore(noSubscription, () => false, () => true);
  // By the picture, not its address: a signed address changes with every
  // answer that carries it, the picture does not.
  const picture = src.split("?")[0];
  const [waiting, setWaiting] = useState(!hydrating && !shownPictures.has(picture));
  const arrived = () => {
    shownPictures.add(picture);
    setWaiting(false);
  };
  return {
    // Before the first paint: a picture the browser has is shown at once.
    ref: (img) => {
      if (img?.complete && img.naturalWidth > 0) arrived();
    },
    onLoad: arrived,
    className: waiting ? "opacity-0" : "transition-opacity duration-200 motion-reduce:transition-none",
  };
}
/** Every picture this page has shown. */
const shownPictures = new Set<string>();
const noSubscription = () => () => {};
