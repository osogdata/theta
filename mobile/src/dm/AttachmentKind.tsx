import { Ionicons } from "../ui/icons";

export type AttachmentKind = "image" | "video" | "audio" | "file";

/** What a message carries, as the inbox's icons: picture, video camera, mic, paperclip. */
export const ATTACHMENT_ICONS = { image: "image-outline", video: "videocam-outline", audio: "mic-outline", file: "attach-outline" } as const;

/**
 * A message with no words, inside a Text: its kind's icon and name ("Billede"),
 * as the inbox's last line — in a reply's quote and the bar over the field.
 * An unknown kind (an upload still being processed, or one this build does not
 * know) reads as an attachment.
 */
export function AttachmentKindText({ kind, name }: { kind: AttachmentKind | null | undefined; name: string }) {
  return (
    <>
      <Ionicons name={ATTACHMENT_ICONS[kind && kind in ATTACHMENT_ICONS ? kind : "file"]} size={14} />
      {` ${name}`}
    </>
  );
}
