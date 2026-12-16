import type { useAttachments } from "@/lib/hooks/useAttachments";

type AddFiles = ReturnType<typeof useAttachments>["addFiles"];

/**
 * AN ARTICLE FROM THETA TAKES PICTURES ONLY (review of #257): its page draws
 * pictures, never a video or a file, so neither may be added, by the picker
 * or by a paste, where they would save and then show to nobody.
 */
export function picturesOnly(addFiles: AddFiles): AddFiles {
  return (files, altTextFor) => {
    if (!files) return;
    const pictures = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (pictures.length > 0) addFiles(pictures, altTextFor);
  };
}

/** The file picker's filter for an article's pictures. */
export const PICTURE_TYPES = "image/*";
