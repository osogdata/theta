"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type Attachment } from "@theta/api-client";
import { createDocument, getDocumentFolders } from "@/lib/api/documents";
import { readyAttachments } from "@/lib/attachments";
import { formatFileSize } from "@/lib/documents";
import type { Locale } from "@/lib/i18n/core";
import { invalidateGroupDocuments } from "@/lib/hooks/useGroupPage";
import { FileIcon, FolderIcon } from "@/components/DocumentBadge";
import { BackChevron } from "@/components/BackLink";
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupDocuments";

/** Where a post's files can be filed: its group. */
export interface DocumentsTarget {
  groupId: number;
  groupSlug: string;
}

/**
 * THE FILES A POST'S OR COMMENT'S ⋮ MAY OFFER — OSO-1255: ready files not in
 * the documents yet. `filed` is this page's own word since, because filing
 * does not change the post and its poll keeps answering "unchanged".
 */
export function filableFiles(attachments: Attachment[], filed: readonly number[]): Attachment[] {
  return readyAttachments(attachments).filter(
    (a) => a.kind === "file" && !a.inDocuments && !filed.includes(a.uploadId),
  );
}

/**
 * A file's name, told apart from another of `files` with the same name: two
 * "scan.pdf" rows must not look alike (OSO-1255). By size when that differs,
 * else by its place among them, "(2)".
 */
export function fileLabel(a: Attachment, files: Attachment[], locale: Locale): string {
  const twins = files.filter((b) => b.filename === a.filename);
  if (twins.length < 2) return a.filename;
  const size = a.filesize ? formatFileSize(a.filesize, locale) : "";
  const sizeTells =
    !!size && twins.every((b) => b.id === a.id || formatFileSize(b.filesize, locale) !== size);
  return `${a.filename} (${sizeTells ? size : twins.indexOf(a) + 1})`;
}

/**
 * "TILFØJ TIL GRUPPENS DOKUMENTER", FROM A POST'S OR COMMENT'S ⋮ — OSO-1143,
 * moved off the file chip by OSO-1255.
 *
 * A file somebody shared in the feed sinks with the post; this puts it on the
 * group's shelf without anybody uploading it again. The document points at
 * the same upload (`POST /groups/{ref}/documents` with the attachment's
 * `uploadId`), and the caller only offers it when the post's
 * `can.addToDocuments` says the route will take it (D11) and `filableFiles`
 * has something left.
 *
 * IN THE ⋮, NOT BESIDE THE CHIP: a file has no menu of its own, and the ⋮ is
 * where a post's other actions live. One row for all of a post's files; with
 * several, the dialog asks which first. Picking a folder IS the confirmation.
 */
export function AddToDocuments({
  files,
  target,
  open,
  onClose,
  onFiled,
}: {
  files: Attachment[];
  target: DocumentsTarget;
  open: boolean;
  onClose: () => void;
  /** The file is in (or already was): the caller stops offering it. */
  onFiled: (uploadId: number) => void;
}) {
  const t = useT(m);
  const locale = useLocale();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<Attachment | null>(null);
  const firstFolderRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLAnchorElement>(null);
  const firstFileRef = useRef<HTMLButtonElement>(null);
  // Set by "Vælg en anden fil" only, so the dialog's own opening keeps its focus.
  const cameBack = useRef(false);
  const attachment = picked ?? (files.length === 1 ? files[0] : null);

  // The shelf's own key, so the tab and this dialog share one read.
  const { data: folders = [], isPending: loadingFolders } = useQuery({
    queryKey: ["group-document-folders", target.groupId],
    queryFn: () => getDocumentFolders(target.groupId),
    enabled: open,
  });

  const file = useMutation({
    mutationFn: ({ a, folderId }: { a: Attachment; folderId: number | null }) =>
      createDocument(target.groupId, { uploadId: a.uploadId, folderId }),
    onSuccess: (_doc, { a }) => {
      onFiled(a.uploadId);
      void queryClient.invalidateQueries({ queryKey: ["group-documents", target.groupId] });
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", target.groupId],
      });
      invalidateGroupDocuments(queryClient);
    },
    // Somebody filed it first, from another tab or another person's ⋮. That
    // is the outcome this was for, so it is said as one, not as a failure.
    onError: (error, { a }) => {
      if (isThetaError(error, "conflict")) onFiled(a.uploadId);
    },
  });
  const alreadyIn = isThetaError(file.error, "conflict");
  // Kept from the press, because `onFiled` takes the file out of `files`.
  const done = file.isSuccess || alreadyIn ? file.variables?.a : undefined;

  // FOCUS FOLLOWS THE STEP. The button pressed unmounts each time, and the
  // caret would otherwise land on <body>: after a file is picked it goes to the
  // first folder (the way back, while the folders load), back again to the
  // first file, and after the filing to the link the result offers.
  useEffect(() => {
    if (picked && !done) (loadingFolders ? backRef : firstFolderRef).current?.focus();
    if (!picked && cameBack.current) {
      cameBack.current = false;
      firstFileRef.current?.focus();
    }
  }, [picked, loadingFolders, done]);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const close = () => {
    onClose();
    setPicked(null);
    file.reset();
  };

  const row = "w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded-lg text-foreground hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-violet-500 outline-none disabled:opacity-50 transition-colors";

  const choice = (a: Attachment, folderId: number | null, label: string, first?: boolean) => (
    <button
      key={folderId ?? "root"}
      ref={first ? firstFolderRef : undefined}
      type="button"
      // Not before the folders are in: a quick press would file it loose.
      disabled={file.isPending || loadingFolders}
      onClick={() => file.mutate({ a, folderId })}
      className={row}
    >
      {folderId == null ? <FileIcon /> : <FolderIcon />}
      <span className="truncate">{label}</span>
    </button>
  );

  return (
    <Dialog open={open} onClose={file.isPending ? undefined : close}>
      <DialogHeader onClose={close} closeDisabled={file.isPending}>
        <DialogTitle>{t.addToDocumentsTitle}</DialogTitle>
        <DialogDescription>
          {done
            ? done.filename
            : attachment
              ? t.pickFolderFor(fileLabel(attachment, files, locale))
              : t.pickFileToFile}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {done ? (
          <div role="status" className="space-y-3 text-sm text-foreground">
            <p>{alreadyIn ? t.alreadyInDocuments : t.addedToDocuments}</p>
            <Link
              ref={doneRef}
              href={`/grupper/${encodeURIComponent(target.groupSlug)}/dokumenter`}
              className="inline-block py-2 font-medium text-primary hover:underline"
            >
              {t.goToDocuments}
            </Link>
          </div>
        ) : attachment ? (
          <>
            <div className="space-y-1" aria-busy={loadingFolders}>
              {files.length > 1 && (
                <button
                  ref={backRef}
                  type="button"
                  disabled={file.isPending}
                  onClick={() => {
                    cameBack.current = true;
                    setPicked(null);
                    // A failure for this file is not the next file's.
                    file.reset();
                  }}
                  className={`${row} text-muted-foreground`}
                >
                  <BackChevron />
                  {t.pickAnotherFile}
                </button>
              )}
              {choice(attachment, null, t.noFolder, true)}
              {folders.map((folder) => choice(attachment, folder.id, folder.name))}
            </div>
            {file.isError && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {t.addToDocumentsFailed}
              </p>
            )}
          </>
        ) : (
          <div className="space-y-1">
            {files.map((a, i) => (
              <button
                key={a.id}
                ref={i === 0 ? firstFileRef : undefined}
                type="button"
                onClick={() => setPicked(a)}
                className={row}
              >
                <FileIcon />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {fileLabel(a, files, locale)}
                </span>
              </button>
            ))}
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}
