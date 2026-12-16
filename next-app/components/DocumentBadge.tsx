"use client";

import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cFiles";

/**
 * The coloured file-type square a document is drawn with.
 *
 * Lifted out of the document tab when OSO-612 gave a document a page of its
 * own: the tab, that page and (OSO-613) the card a shared link renders as all
 * draw the same file, and a PDF that is red on one surface and grey on another
 * reads as two different things.
 */

/**
 * Five kinds of file, each its own colour, the words at 7:1 or more on their
 * fill in Lys and Mørk (WCAG 1.4.6). The colours are tokens (`--file-*` in
 * globals.css), so Høj kontrast darkens the words, and adds an edge in their
 * colour (`hc-edge`); any other file is the muted grey. Native's
 * ExtensionBadge (mobile/src/documents/DocumentBadge.tsx) has the same five.
 */
const KIND_COLORS = {
  pdf: "bg-file-pdf text-file-pdf-foreground",
  text: "bg-file-text text-file-text-foreground",
  sheet: "bg-file-sheet text-file-sheet-foreground",
  slides: "bg-file-slides text-file-slides-foreground",
  other: "bg-muted text-muted-foreground",
} as const;

type FileKind = keyof typeof KIND_COLORS;

const KIND_OF: Record<string, FileKind> = {
  pdf: "pdf",
  doc: "text",
  docx: "text",
  odt: "text",
  txt: "text",
  rtf: "text",
  xls: "sheet",
  xlsx: "sheet",
  ods: "sheet",
  csv: "sheet",
  ppt: "slides",
  pptx: "slides",
  odp: "slides",
};

/** Which of the five a file is, by its extension. */
function fileKind(extension: string | null | undefined): FileKind {
  return KIND_OF[(extension ?? "").toLowerCase()] ?? "other";
}

export function ExtensionBadge({
  extension,
  size = "md",
}: {
  extension: string;
  /** `lg` is the document's own page, where the badge is the illustration. */
  size?: "md" | "lg";
}) {
  const t = useT(m);
  const kind = fileKind(extension);
  const box = size === "lg" ? "w-14 h-14 text-sm" : "w-10 h-10 text-xs";
  return (
    <span
      data-kind={kind}
      className={`inline-flex items-center justify-center rounded-lg border border-transparent hc-edge forced-colors:border-[CanvasText] font-bold ${box} ${KIND_COLORS[kind]}`}
    >
      {(extension || t.fileFallback).toUpperCase()}
    </span>
  );
}

/** A loose file, beside the folder rows in a "where does it go" list (OSO-1254). */
export function FileIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <polyline points="13 2 13 9 20 9" />
    </svg>
  );
}

/** One level, never a path — the divider a file is filed behind (OSO-587). */
export function FolderIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  );
}
