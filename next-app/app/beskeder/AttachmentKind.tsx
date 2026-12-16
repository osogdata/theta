import type { ReactNode } from "react";

export type AttachmentKind = "image" | "video" | "audio" | "file";

/** Feather's image, video, mic and paperclip — the line icons the app draws elsewhere. */
const ICONS: Record<AttachmentKind, ReactNode> = {
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </>
  ),
  video: (
    <>
      <polygon points="23 7 16 12 23 17 23 7" />
      <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
    </>
  ),
  audio: (
    <>
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
    </>
  ),
  file: (
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  ),
};

/**
 * What a message carries, as one icon in the text's colour: the same icons in
 * the inbox's last line, a reply's quote, the bar over the field and a message
 * request. Silent to a screen reader; the kind's name next to it says it.
 */
export function AttachmentKindIcon({ kind }: { kind: AttachmentKind }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="inline-block align-[-2px] mr-1"
    >
      {ICONS[kind]}
    </svg>
  );
}

/** A message with no words: its kind's icon and name ("Billede"); an unknown kind reads as an attachment. */
export function AttachmentKindText({ kind, name }: { kind: AttachmentKind | null | undefined; name: string }) {
  return (
    <>
      <AttachmentKindIcon kind={kind && kind in ICONS ? kind : "file"} />
      {name}
    </>
  );
}
