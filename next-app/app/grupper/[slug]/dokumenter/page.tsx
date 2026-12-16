"use client";

import { use, useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { invalidateGroupDocuments, useV1Group } from "@/lib/hooks/useGroupPage";
import { useTitle } from "@/lib/hooks/useTitle";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  getDocuments,
  getDocumentFolders,
  createDocument,
  deleteDocument,
  createDocumentFolder,
  deleteDocumentFolder,
  renameDocumentFolder,
  updateDocument,
} from "@/lib/api/documents";
import { MAX_PAGE_LIMIT } from "@/lib/api/theta";
import { useUpload } from "@/lib/hooks/useUpload";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import type { DocumentFolder, ThetaDocument } from "@/lib/api/documents";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import {
  ActionMenu,
  ActionMenuItem,
  COMPACT_ONLY,
  HOVER_ROW_ONLY,
} from "@/components/ui/ActionMenu";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { cn } from "@/components/ui/cn";
import { ExtensionBadge, FileIcon, FolderIcon } from "@/components/DocumentBadge";
import {
  documentPath,
  formatDocumentDate,
  formatFileSize,
} from "@/lib/documents";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
} from "@/components/ui/Dialog";
import { Card } from "@/components/ui/Card";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupDocuments";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import {
  MAX_FOLDER_FILES,
  filesUnder,
  pickedFolderName,
  shareableFiles,
} from "./folderUpload";
import { GroupTabHeading } from "@/components/GroupTabHeading";

/**
 * FOLDERS IN THE DOCUMENT TAB — OSO-587, made real by OSO-716.
 *
 * The tab was one flat list sorted by date, which is the stated reason an
 * association stayed on Google Drive. ONE LEVEL, not a tree.
 *
 * A FOLDER IS A ROW NOW. It used to be the string on `documents.folder` and
 * nothing else, and this file's header used to say "there is no 'create
 * folder' button, because there is nothing to create". That was true and it
 * was the complaint: a folder could not be made empty, could not be deleted,
 * and deleted itself when the last file was moved out of it. `document_folders`
 * is the row; folders are created, renamed and deleted on purpose.
 *
 * THREE THINGS THAT STILL FOLLOW FROM THE SHAPE, and are easy to get wrong:
 *
 *   - The folder LIST is its own request. Grouping the loaded page would hide
 *     every folder whose files are all older than it, and the shelf is
 *     cursor-paged. It is also the only place an EMPTY folder appears at all.
 *   - A SEARCH ignores the folder you are standing in and looks everywhere.
 *     Somebody hunting for a file does not know which folder it went into —
 *     that is the whole complaint — so each hit shows the folder it lives in.
 *   - WHICH FOLDER IS OPEN IS AN ID, and its name is read out of the folder
 *     list rather than copied into state. A rename then redraws the
 *     breadcrumb by itself, and a folder deleted under you drops you back to
 *     the root instead of leaving a heading for something that is gone.
 */

/**
 * THE DRAG'S OWN MEDIA TYPE — OSO-718.
 *
 * IT IS NOT `text/plain`, and that is what keeps the two drag features apart.
 * The tab has been an upload drop zone since OSO-609, and that listener fires
 * only when `dataTransfer.types` includes `"Files"` — so a row dragged INSIDE
 * the page, carrying this type and no files, is invisible to it. Neither
 * handler needed a flag to tell it which drag is happening.
 *
 * The payload is the document's id as text, because `getData` returns strings
 * and nothing more is needed: the row it came from is still on screen.
 */
const DOCUMENT_DRAG_TYPE = "application/x-theta-document";

/** Whether a drag event is one of OUR rows rather than a file from the desktop. */
function isDocumentDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes(DOCUMENT_DRAG_TYPE);
}

/**
 * MOVE ONE FILE INTO ONE FOLDER — the single mutation behind BOTH ways of
 * doing it.
 *
 * ONE PATH, on purpose, and the precedent is in this file: the upload drop
 * "goes through the same mutation the button does… two paths that answered
 * 'hvor havnede filen' differently would be the bug this avoids by not having
 * a second path at all". A drop that moved a file with its own call would
 * drift from the dialog the first time either grew an invalidation.
 *
 * It invalidates BOTH lists — the shelf the row is on and the folder counts
 * beside it. The group's `documentCount` is untouched: the file did not leave
 * the group, which is why `invalidateGroupDocuments` is not called here and is
 * on create and delete.
 */
function useMoveDocument(groupId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      documentId,
      folderId,
    }: {
      documentId: number;
      folderId: number | null;
    }) => updateDocument(documentId, { folderId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", groupId],
      });
    },
  });
}

/**
 * "Flyt til mappe".
 *
 * THE "NY MAPPE" FIELD IS TWO REQUESTS NOW, and that is the honest shape:
 * `createDocumentFolder` then the move. It used to be one, because naming a
 * folder was the only way to create one — typing "Kurser" into this box WAS
 * the create — and that implicitness is what OSO-716 removed. The field stays
 * because the move dialog is where somebody realises they need a new folder;
 * only creating it is now a thing that happened, which the folder list shows
 * even if the move afterwards fails.
 *
 * THE NAME IS NOT MATCHED HERE. The server refuses a name that differs only in
 * case from one the group has — a unique index on `lower(btrim(name))` — and
 * says which folder took it. Re-implementing that fold in the browser is how
 * two clients end up disagreeing about what "Kurser" means.
 *
 * Only folders the viewer may create are offered the field: creating one is a
 * group-admin act, moving a file is the file's own `can.delete`, and those are
 * different predicates (D11).
 */
function MoveDialog({
  open,
  currentId,
  folders,
  canCreateFolder,
  pending,
  onMove,
  onCreateAndMove,
  onCancel,
}: {
  open: boolean;
  currentId: number | null;
  folders: DocumentFolder[];
  canCreateFolder: boolean;
  pending: boolean;
  onMove: (folderId: number | null) => void;
  onCreateAndMove: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const [newFolder, setNewFolder] = useState("");
  const trimmed = newFolder.trim();

  return (
    <Dialog open={open} onClose={pending ? undefined : onCancel}>
      <DialogHeader onClose={onCancel} closeDisabled={pending}>
        <DialogTitle>{t.moveToFolder}</DialogTitle>
        <DialogDescription>
          {t.moveIntro}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="space-y-1">
          <button
            type="button"
            disabled={pending || currentId === null}
            onClick={() => onMove(null)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded-lg text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
          >
            <FileIcon />
            {t.noFolder}
            {currentId === null && (
              <span className="text-xs text-muted-foreground">{t.currentLocation}</span>
            )}
          </button>
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              disabled={pending || folder.id === currentId}
              onClick={() => onMove(folder.id)}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-left rounded-lg text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors"
            >
              <FolderIcon />
              <span className="truncate">{folder.name}</span>
              {folder.id === currentId && (
                <span className="text-xs text-muted-foreground">{t.currentLocation}</span>
              )}
            </button>
          ))}
        </div>
        {canCreateFolder && (
          <form
            className="flex gap-2 mt-3 pt-3 border-t border-border"
            onSubmit={(e) => {
              e.preventDefault();
              if (trimmed) onCreateAndMove(trimmed);
            }}
          >
            <Input
              type="text"
              value={newFolder}
              onChange={(e) => setNewFolder(e.target.value)}
              aria-label={t.newFolderLabel}
              placeholder={t.newFolderPlaceholder}
              maxLength={60}
              className="flex-1 text-sm"
            />
            <Button type="submit" variant="secondary" disabled={pending || !trimmed}>
              {t.create}
            </Button>
          </form>
        )}
      </DialogBody>
      {/* No footer: "Annullér" is the ✕. */}
    </Dialog>
  );
}

/**
 * "Omdøb" — OSO-611.
 *
 * ONE FIELD, ON PURPOSE. `documents.description` exists and nothing reads it,
 * and taking it along here was the explicitly optional half of the ticket: for
 * a document, "Referat, generalforsamling 2026" belongs in the NAME, and a
 * second box turns a rename into a form somebody has to fill in and maintain.
 * The column stays dead.
 *
 * THE FILENAME IS NOT TOUCHED. The title is the display name; the file behind
 * it keeps the name it was uploaded under, which is what a reader gets when
 * they download it. Saying so under the field is cheaper than the support
 * question.
 */
function RenameDialog({
  title,
  pending,
  onRename,
  onCancel,
}: {
  title: string;
  pending: boolean;
  onRename: (title: string) => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const [value, setValue] = useState(title);
  const trimmed = value.trim();

  return (
    <Dialog open onClose={pending ? undefined : onCancel}>
      <DialogHeader onClose={onCancel} closeDisabled={pending}>
        <DialogTitle>{t.renameDocument}</DialogTitle>
        <DialogDescription>
          {t.renameIntro}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && trimmed !== title) onRename(trimmed);
          }}
        >
          <Input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={t.documentName}
            maxLength={200}
            autoFocus
            className="w-full text-sm"
          />
          <div className="flex justify-end gap-2">
            <Button type="submit" disabled={pending || !trimmed || trimmed === title}>
              {pending ? t.saving : t.save}
            </Button>
          </div>
        </form>
      </DialogBody>
    </Dialog>
  );
}

/**
 * "Ny mappe" / "Omdøb mappe" — one dialog, because the two are one form.
 *
 * `current` IS THE MODE: a name means rename, `null` means create. Every other
 * difference (the title, the button, what counts as a taken name) falls out of
 * that one value.
 *
 * THE COLLISION IS CAUGHT BEFORE THE REQUEST. The server refuses a name that
 * differs only in case from one the group has — a unique index on
 * `lower(btrim(name))` — so the button is disabled and says which folder holds
 * it. The check here is a courtesy against the list already on screen; the
 * index is the rule.
 */
function FolderNameDialog({
  current,
  folders,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  /** The folder being renamed, or `null` to create a new one. */
  current: string | null;
  folders: DocumentFolder[];
  pending: boolean;
  /** The server's sentence, when it refused anyway. */
  error?: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT(m);
  const [value, setValue] = useState(current ?? "");
  const trimmed = value.trim();
  const key = (name: string) => name.trim().toLowerCase();
  const takenBy = folders.find(
    (folder) => key(folder.name) === key(trimmed) && key(folder.name) !== key(current ?? ""),
  );
  const ready = !!trimmed && trimmed !== current && !takenBy;

  return (
    <Dialog open onClose={pending ? undefined : onCancel}>
      <DialogHeader onClose={onCancel} closeDisabled={pending}>
        <DialogTitle>{current === null ? t.newFolder : t.renameFolder}</DialogTitle>
        <DialogDescription>
          {current === null
            ? t.newFolderIntro
            : t.renameFolderIntro}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSubmit(trimmed);
          }}
        >
          <Input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={t.folderName}
            placeholder={current === null ? t.folderNamePlaceholder : undefined}
            maxLength={60}
            autoFocus
            className="w-full text-sm"
          />
          {takenBy && (
            <p className="text-xs text-warning-muted-foreground">
              {current !== null ? t.folderTakenRename(takenBy.name) : t.folderTaken(takenBy.name)}
            </p>
          )}
          {error && !takenBy && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="submit" disabled={pending || !ready}>
              {pending
                ? current === null
                  ? t.creating
                  : t.saving
                : current === null
                  ? t.createFolder
                  : t.save}
            </Button>
          </div>
        </form>
      </DialogBody>
    </Dialog>
  );
}

/**
 * A FOLDER ON THE SHELF, and the two things an admin can do to it.
 *
 * THE CARD WAS A SINGLE `<button>` and could not stay one: a ⋮ inside a button
 * is a button inside a button, which is invalid and which browsers resolve by
 * dropping the inner one. So the card is a row, the name and the count are the
 * button that opens it, and the menu sits beside them.
 *
 * `canManage` IS THE GROUP'S OWN `can.moderate`, passed down rather than
 * recomputed — and it is the same predicate `PATCH`/`DELETE
 * …/documents/folders/{id}` apply, so a ⋮ that is drawn is a ⋮ that works
 * (D11). It is deliberately STRICTER than the `can.delete` on a file: a folder
 * holds other members' files, and the member who put one file in it is not
 * thereby entitled to rename or delete a shelf of twenty. It was
 * `can.administer` until OSO-717 — keeping the shelf tidy is moderation work,
 * and making it an admin's alone is what sent people to the admins to get a
 * typo in a folder name fixed.
 *
 * THE DELETE REMOVES THE FILES — OSO-716, and it is the reason the
 * confirmation counts them out loud. It used to put them back in the loose
 * list, because a folder was a string on those same files and there was
 * nothing else "delete" could do.
 */
function FolderCard({
  folder,
  folders,
  groupId,
  canManage,
  onOpen,
  onDropDocument,
}: {
  folder: DocumentFolder;
  /** The whole list, so the rename dialog can spot a name that is taken. */
  folders: DocumentFolder[];
  groupId: number;
  /** `group.can.moderate` — the predicate the three folder routes apply. */
  canManage: boolean;
  onOpen: () => void;
  /** The page moves it — one mutation for the drop and the dialog alike. */
  onDropDocument: (documentId: number) => void;
}) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  /**
   * BOTH LISTS, BOTH TIMES. A rename changes the card and the folder shown on
   * every row under it; a delete takes the rows away entirely.
   */
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
    void queryClient.invalidateQueries({
      queryKey: ["group-document-folders", groupId],
    });
  };

  const renameMutation = useMutation({
    mutationFn: (name: string) => renameDocumentFolder(groupId, folder.id, name),
    onSuccess: () => {
      setRenaming(false);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteDocumentFolder(groupId, folder.id),
    onSuccess: () => {
      setConfirmDelete(false);
      invalidate();
      /**
       * THE GROUP'S OWN COUNT MOVED, which is new. While a delete only
       * unfiled the files, nothing left the group and this call was
       * deliberately absent; now the files are gone and the tab's footer
       * would keep the old number until a reload (OSO-432, same shape).
       */
      invalidateGroupDocuments(queryClient);
    },
  });

  return (
    <div
      /**
       * A DROP TARGET FOR A ROW DRAGGED FROM THE LIST — OSO-718.
       *
       * `preventDefault` on `dragover` is what makes an element droppable at
       * all; without it the browser refuses the drop and the card would
       * silently do nothing. It is called only for OUR drag, so a file dragged
       * from the desktop still falls through to the tab's upload zone
       * underneath (`isDocumentDrag`).
       *
       * `onDragLeave` clears the highlight without a depth count, unlike the
       * upload zone: this card's children are two elements deep and the
       * pointer crossing them re-fires `dragenter` on the card itself, which
       * sets it again in the same tick.
       */
      onDragOver={(e) => {
        if (!isDocumentDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!isDocumentDrag(e)) return;
        e.preventDefault();
        setDragOver(false);
        const id = Number(e.dataTransfer.getData(DOCUMENT_DRAG_TYPE));
        if (Number.isSafeInteger(id) && id > 0) onDropDocument(id);
      }}
      className={cn(
        "relative flex items-center gap-1 rounded-lg bg-surface-2 transition-colors",
        dragOver ? "ring-2 ring-violet-500 bg-muted" : "hover:bg-muted",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex-1 min-w-0 flex items-center gap-2.5 p-3 text-left"
      >
        <span className="shrink-0 text-muted-foreground">
          <FolderIcon size={20} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground truncate">
            {folder.name}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t.fileCount(folder.documentCount)}
          </span>
        </span>
      </button>

      {canManage && (
        <ActionMenu label={t.folderActions(folder.name)} className="pr-1">
          <ActionMenuItem onSelect={() => setRenaming(true)}>{t.rename}</ActionMenuItem>
          <ActionMenuItem onSelect={() => setConfirmDelete(true)} destructive>
            {t.deleteFolder}
          </ActionMenuItem>
        </ActionMenu>
      )}

      {renaming && (
        <FolderNameDialog
          current={folder.name}
          folders={folders}
          pending={renameMutation.isPending}
          onSubmit={(name) => renameMutation.mutate(name)}
          onCancel={() => setRenaming(false)}
        />
      )}
      {/* THE COUNT IS IN THE QUESTION AND IN THE TITLE, because this deletes
          other people's files and cannot be undone. An empty folder gets a
          different, quieter question: there is nothing to lose, and a warning
          about files that do not exist is how people learn to click through
          warnings. */}
      <ConfirmDialog
        open={confirmDelete}
        title={t.deleteFolderTitle(folder.name, folder.documentCount)}
        description={
          folder.documentCount === 0
            ? t.folderIsEmpty
            : t.deleteFolderWarning
        }
        confirmLabel={folder.documentCount === 0 ? t.deleteFolder : t.deleteFolderAndFiles}
        pendingLabel={t.deleting}
        pending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}

function DocumentRow({
  doc,
  groupId,
  groupSlug,
  canDelete,
  canCreateFolder,
  folders,
  showFolder,
}: {
  doc: ThetaDocument;
  groupId: number;
  /** For the permanent link. Not for access — see `documentPath`. */
  groupSlug: string;
  canDelete: boolean;
  /**
   * Whether the MOVE DIALOG may offer to create a folder — `group.can.moderate`.
   * A different predicate from `canDelete` on purpose: moving a file is the
   * file's own business, making a folder is the group's (D11).
   */
  canCreateFolder: boolean;
  folders: DocumentFolder[];
  /** In a search, a hit can be from anywhere — say where it lives. */
  showFolder: boolean;
}) {
  const locale = useLocale();
  const t = useT(m);
  const queryClient = useQueryClient();
  const upload = useUpload();
  const { status: copyStatus, copy } = useCopyToClipboard();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moving, setMoving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  /**
   * ONE LABEL, TWO LAYOUTS. The hover row's button and the menu's row are the
   * same copy with the same three states, so the state lives here rather than
   * being spelled out twice and drifting the moment one of them gains a word.
   */
  const copyLabel =
    copyStatus === "copied"
      ? t.copiedBang
      : copyStatus === "failed"
        ? t.tryAgain
        : t.copyLink;

  /** The one move mutation — see `useMoveDocument`. The dialog closes here. */
  const moveMutation = useMoveDocument(groupId);

  /**
   * "NY MAPPE" IN THE MOVE DIALOG: create, then move into what was created.
   *
   * TWO REQUESTS, IN THIS ORDER, and the folder survives a failed move — which
   * is the right way round. The alternative, moving first, cannot exist: there
   * is nothing to move into until the folder is a row.
   */
  const createAndMoveMutation = useMutation({
    mutationFn: async (name: string) => {
      const folder = await createDocumentFolder(groupId, name);
      return updateDocument(doc.id, { folderId: folder.id });
    },
    onSuccess: () => {
      setMoving(false);
      void queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", groupId],
      });
    },
  });

  /**
   * A rename touches ONLY the shelf — the file did not move, so no folder's
   * count changed and the folder list is left alone. Same route as the move,
   * with the folder key ABSENT rather than sent as `undefined`: the server
   * tells "leave it alone" from "unfile it" by whether the key is there.
   */
  const renameMutation = useMutation({
    mutationFn: (title: string) => updateDocument(doc.id, { title }),
    onSuccess: () => {
      setRenaming(false);
      void queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
    },
  });

  /**
   * "Udskift fil" — OSO-610. The document keeps its id, its name and its
   * folder; only the bytes change, so a link that was shared still resolves
   * and the row does not jump on the shelf.
   *
   * The upload is scoped to THIS group's document tab, exactly as the publish
   * scopes it (§1.11) — a file minted for somewhere else is refused by the
   * server, and asking for the right scope here is what stops that being a
   * confusing 422 for a member who did nothing wrong.
   *
   * REPLACE IN PLACE, NO VERSION HISTORY: the previous file disappears. That
   * is decided, and it is why the button confirms nothing beyond the file
   * picker — there is no "are you sure" that could offer to keep the old one.
   */
  const replaceMutation = useMutation({
    mutationFn: async (file: File) => {
      const uploaded = await upload.mutateAsync({
        file,
        scope: { type: "document", groupId },
      });
      return updateDocument(doc.id, { uploadId: uploaded.id });
    },
    onSuccess: () => {
      // Only the shelf: no folder count moved and the group's document count
      // is unchanged — the file was replaced, not added or removed.
      void queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
    },
  });
  const replacing = replaceMutation.isPending || upload.isPending;

  /**
   * ABSOLUTE, because it is going into somebody's mail or another app's
   * message box, where a path alone means nothing. `window` is safe to read
   * inside the handler below — this file is a client component and the handler
   * only runs after a click.
   */
  const docPath = documentPath({ id: doc.id, group: { slug: groupSlug } });
  const shareUrl =
    typeof window === "undefined" ? docPath : window.location.origin + docPath;

  const deleteMutation = useMutation({
    // A document is addressed by its own id, not nested under its group.
    mutationFn: () => deleteDocument(doc.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["group-documents", groupId] });
      // The folder it was in may have just become empty, which means it stops
      // existing — there is no folder row to leave behind.
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", groupId],
      });
      // `documentCount` is on the group document, so a delete has to make it be
      // read again — exactly as the upload above does. This invalidated
      // `["group-by-slug"]`, a key deleted with the by-slug hook, so the shelf
      // lost the row while the count under it kept the old number until a
      // reload (OSO-432, same shape).
      invalidateGroupDocuments(queryClient);
    },
  });

  return (
    <div
      /**
       * DRAGGABLE ONLY IF THE VIEWER MAY MOVE IT — `canDelete` is the move's
       * own predicate (the API reuses it rather than publishing a
       * `can.move`), so a row that cannot be moved cannot be picked up. A
       * drag that ended in a 403 would be the worst of both: the file appears
       * to leave the shelf and then does not.
       *
       * THE DRAG IS A SHORTCUT, NOT THE FEATURE. HTML5 drag-and-drop does not
       * exist on touch and cannot be reached from the keyboard, so ⋮ → "Flyt"
       * stays the way this is done; this is for a mouse that is already over
       * the row.
       */
      draggable={canDelete}
      onDragStart={(e) => {
        e.dataTransfer.setData(DOCUMENT_DRAG_TYPE, String(doc.id));
        e.dataTransfer.effectAllowed = "move";
      }}
      className="flex items-center gap-3 p-3 rounded-lg hover:bg-surface-2/50 transition-colors group"
    >
      {/* THE ROW OPENS THE DOCUMENT'S OWN PAGE, not the file (OSO-1339): its
          name, size and who shared it, with "Åbn filen" and "Del link" there. */}
      <Link href={docPath} className="shrink-0">
        <ExtensionBadge extension={doc.extension ?? ""} />
      </Link>
      <div className="flex-1 min-w-0">
        <Link
          href={docPath}
          className="text-sm font-medium text-foreground hover:text-primary transition-colors truncate block"
        >
          {doc.title}
        </Link>
        {/* ONE PIECE AT A TIME ONTO A NEW LINE, never one word: as a row that
            could not wrap, each piece shrank to its longest word when the
            line ran short (heavier Høj kontrast text, larger text), and
            "20. okt. 2026" stood one word under the other. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
          <span className="whitespace-nowrap">{formatFileSize(doc.filesize, locale)}</span>
          <span>&middot;</span>{/* i18n-ignore: a separator, not a word */}
          <span className="whitespace-nowrap">{formatDocumentDate(doc.createdAt, locale)}</span>
          <span>&middot;</span>{/* i18n-ignore: a separator, not a word */}
          <span className="min-w-0 break-words">{doc.uploadedBy?.name ?? t.unknown}</span>
          {showFolder && doc.folder && (
            <>
              <span>&middot;</span>{/* i18n-ignore: a separator, not a word */}
              <span className="inline-flex max-w-full items-center gap-1 truncate">
                <FolderIcon size={12} />
                {doc.folder.name}
              </span>
            </>
          )}
        </div>
      </div>
      {/**
        FIVE ACTIONS, AND ONLY ONE LAYOUT MAY DRAW THEM AT A TIME — OSO-688.
 
        On a mouse they are a hover row and always were. On a touch screen
        `pointer-fine:` never hid them, so all five sat permanently beside
        every file: on a phone they took the whole row, the title's
        `flex-1 min-w-0 truncate` lost to five `shrink-0` buttons and squeezed
        to nothing, and the size/date/uploader line rendered ON TOP of them.
        That is the screenshot the reporter sent.
 
        Below `lg`, or on a coarse pointer, the row is not drawn and the same
        actions are the ⋮ — the split `ui/ActionMenu` names and `MessageBubble`
        already uses for the same complaint (OSO-660).
 
        NOTHING IS DUPLICATED ACROSS THE TWO. The file input and the three
        dialogs are rendered ONCE, below both: a `<input type="file">` inside
        the `hidden` half cannot be opened by the menu in the other.
      */}
      <div className="shrink-0 flex items-center gap-1">
        {/* EVERYBODY WHO CAN SEE THE FILE CAN SHARE IT — the link carries no
            access of its own, so passing it on is not passing on a key: whoever
            opens it is asked the group's own content rule (OSO-612). */}
        <span className={HOVER_ROW_ONLY}>
          <button
            onClick={() => void copy(shareUrl)}
            className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 transition-all rounded"
            title={t.copyPermanentLink}
          >
            {copyLabel}
          </button>
          {canDelete && (
            <button
              onClick={() => replaceInputRef.current?.click()}
              disabled={replacing}
              className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 transition-all rounded"
              title={t.replaceTitle}
            >
              {replacing ? t.replacing : t.replace}
            </button>
          )}
          {canDelete && (
            <button
              onClick={() => setRenaming(true)}
              className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 transition-all rounded"
              title={t.renameDocument}
            >
              {t.rename}
            </button>
          )}
          {canDelete && (
            <button
              onClick={() => setMoving(true)}
              className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 transition-all rounded"
              title={t.moveToFolder}
            >
              {t.move}
            </button>
          )}
          {canDelete && (
            <button
              onClick={() => setConfirmDelete(true)}
              className="p-1.5 text-subtle-foreground hover:text-red-500 dark:hover:text-red-400 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 transition-all rounded"
              title={t.deleteDocument}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          )}
        </span>

        <ActionMenu
          label={t.documentActions(doc.title)}
          className={COMPACT_ONLY}
        >
          {/* `keepOpen`, because the row IS the receipt: it relabels itself
              "Kopieret!" and auto-closing would take that away before it could
              be read. Same reason the post card's "Gå til opslag" does. */}
          <ActionMenuItem onSelect={() => void copy(shareUrl)} keepOpen>
            {copyLabel}
          </ActionMenuItem>
          {canDelete && (
            <ActionMenuItem
              onSelect={() => replaceInputRef.current?.click()}
              disabled={replacing}
            >
              {replacing ? t.replacing : t.replaceFile}
            </ActionMenuItem>
          )}
          {canDelete && (
            <ActionMenuItem onSelect={() => setRenaming(true)}>{t.rename}</ActionMenuItem>
          )}
          {canDelete && (
            <ActionMenuItem onSelect={() => setMoving(true)}>
              {t.moveToFolder}
            </ActionMenuItem>
          )}
          {canDelete && (
            <ActionMenuItem onSelect={() => setConfirmDelete(true)} destructive>
              {t.delete}
            </ActionMenuItem>
          )}
        </ActionMenu>
      </div>

      {canDelete && (
        <input
          ref={replaceInputRef}
          type="file"
          /* Named, because it is `sr-only` and opened from a button: without
             this it is a file field a reader meets with nothing to call it. */
          aria-label={t.replaceFileBehind(doc.title)}
          accept=".pdf,.doc,.docx,.odt,.ods,.odp,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) replaceMutation.mutate(file);
          }}
          className="sr-only"
        />
      )}
      {/* Mounted only while open, so it always opens on the name the row is
          showing rather than on whatever was typed and abandoned last time —
          the field's initial value is state. */}
      {renaming && (
        <RenameDialog
          title={doc.title}
          pending={renameMutation.isPending}
          onRename={(title) => renameMutation.mutate(title)}
          onCancel={() => setRenaming(false)}
        />
      )}
      <MoveDialog
        open={moving}
        currentId={doc.folder?.id ?? null}
        folders={folders}
        canCreateFolder={canCreateFolder}
        pending={moveMutation.isPending || createAndMoveMutation.isPending}
        onMove={(folderId) =>
          moveMutation.mutate(
            { documentId: doc.id, folderId },
            { onSuccess: () => setMoving(false) },
          )
        }
        onCreateAndMove={(name) => createAndMoveMutation.mutate(name)}
        onCancel={() => setMoving(false)}
      />
      {/* THE SHARED "ER DU SIKKER?", not the two buttons that used to swap
          into the row. Those were a sixth thing competing for the width this
          change is about, and on the compact layout they would have appeared
          with nothing to appear beside. */}
      <ConfirmDialog
        open={confirmDelete}
        title={t.deleteDocumentTitle}
        description={t.deleteDocumentDescription(doc.title)}
        confirmLabel={t.delete}
        pendingLabel={t.deleting}
        pending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}

export default function DocumentsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const t = useT(m);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.documentsTitle(group.name) : undefined);

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  /**
   * WHICH FOLDER IS OPEN — an id, and `null` is the tab's root: the folders,
   * then the files in no folder.
   *
   * THE NAME IS NOT HELD HERE. It is looked up in `folders` below, so a rename
   * redraws the breadcrumb without this state knowing anything happened, and a
   * folder deleted under you resolves to `undefined` and drops you back to the
   * root rather than leaving a heading for something that is gone.
   */
  const [openFolderId, setOpenFolderId] = useState<number | null>(null);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  /** A folder upload under way (OSO-1144): how far it has got. */
  const [folderProgress, setFolderProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  /** What the last folder upload came to, or why it never started. */
  const [folderResult, setFolderResult] = useState<
    | { ok: number; folder: string | null; failed: string[] }
    | { error: string }
    | null
  >(null);
  /**
   * The card, as STATE rather than a ref (OSO-1260): it is drawn only once the
   * list has arrived, and an effect reading a ref ran before that and was not
   * asked again, so the shelf never heard a drag from the desktop. As state,
   * the card appearing is what runs the listener effect.
   */
  const [dropZone, setDropZone] = useState<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  /** A dragged row is over the breadcrumb, which unfiles it (OSO-718). */
  const [dragOverRoot, setDragOverRoot] = useState(false);
  const queryClient = useQueryClient();
  const upload = useUpload();

  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchTimeoutRef.current = setTimeout(() => setDebouncedSearch(value), 300);
  }, []);

  /**
   * THE SERVER SEARCHES, AND THE SHELF IS WALKABLE.
   *
   * This read one page of 100 and filtered it in the browser, on the stated
   * grounds that the route "takes no `search`". It takes `?q=` and always
   * did — "`?q=` matches the title" — and the shelf is cursor-paged with no
   * "load more", so in a group with 340 documents the search box saw the 100
   * newest and answered "Ingen dokumenter matcher din søgning" beside a
   * footer reading "340 dokumenter", while the other 240 were unreachable by
   * scrolling too.
   *
   * The debounced term is part of the key, so a search is a request the
   * server answers over the WHOLE shelf, and `hasMore`/`nextCursor` are read
   * rather than thrown away.
   */
  const searchTerm = debouncedSearch.trim();

  /**
   * A SEARCH LOOKS EVERYWHERE, whichever folder you happen to be standing in.
   * Not knowing which folder a file went into is the complaint folders were
   * added to answer; a search scoped to the current folder would answer it by
   * making the file harder to find. `undefined` is "no folder filter", and it
   * is a different query from `null` ("the loose files").
   */
  const folderFilter = searchTerm ? undefined : openFolderId;

  const { data: folders = [] } = useQuery({
    queryKey: ["group-document-folders", group?.id],
    queryFn: () => getDocumentFolders(group!.id),
    enabled: !!group,
  });

  /**
   * The open folder's row, or `undefined` once it is gone. Everything that
   * prints a folder name reads this — see `openFolderId`.
   */
  const openFolder = folders.find((folder) => folder.id === openFolderId);

  const {
    data,
    isLoading,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ["group-documents", group?.id, searchTerm, folderFilter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      getDocuments(group!.id, {
        ...(searchTerm ? { q: searchTerm } : {}),
        folderId: folderFilter,
        ...(pageParam ? { cursor: pageParam } : {}),
        limit: MAX_PAGE_LIMIT,
      }),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled: !!group,
  });

  const createMutation = useMutation({
    mutationFn: async (file: File) => {
      const uploadResult = await upload.mutateAsync({
        file,
        scope: { type: "document", groupId: group!.id },
      });
      return createDocument(group!.id, {
        uploadId: uploadResult.id,
        title: file.name,
        // Uploading WHILE STANDING IN A FOLDER files it there. That is the
        // whole of "a document can be put in a folder at upload time" — no
        // extra dialog in the way of the common case, which is dropping a
        // file into the folder you already opened.
        folderId: openFolderId,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["group-documents", group?.id] });
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", group?.id],
      });
      invalidateGroupDocuments(queryClient);
    },
  });

  /**
   * "NY MAPPE" — the verb OSO-716 added, and the one this screen's header used
   * to say did not exist ("there is no 'create folder' button, because there
   * is nothing to create").
   *
   * IT DOES NOT OPEN THE NEW FOLDER. An admin making three folders in a row
   * would otherwise have to walk back to the root between each one, and the
   * card appearing on the shelf is already the confirmation that it worked.
   *
   * A `409` IS THE ONLY ERROR WORTH WORDING, and it is worth it because the
   * name that collides is usually a different spelling of what was typed —
   * "kurser" against the group's "Kurser". The server says which one; this
   * shows what it said rather than inventing its own sentence.
   */
  /**
   * THE DROP'S MOVE — the same `useMoveDocument` the row's dialog calls, for
   * the reason OSO-609 gives about the upload drop: two paths that answered
   * "hvor havnede filen" differently would be the bug avoided by not having a
   * second path at all.
   */
  const dropMove = useMoveDocument(group?.id ?? 0);

  const createFolderMutation = useMutation({
    mutationFn: (name: string) => createDocumentFolder(group!.id, name),
    onSuccess: () => {
      setCreatingFolder(false);
      void queryClient.invalidateQueries({
        queryKey: ["group-document-folders", group?.id],
      });
    },
  });

  /**
   * A WHOLE FOLDER — OSO-1144. Standing in a folder, its files go there, like
   * any upload; at the root a moderator gets a folder of the same name (the
   * one the group already has, if it has it), and anybody else gets the files
   * loose, since making a folder is a moderator's act. One file at a time, so
   * a failure is the file's own (a type the server does not take) and the
   * rest still land; the failures are named afterwards.
   */
  const uploadFile = upload.mutateAsync; // stable, unlike `upload` itself
  /** One folder upload at a time: a second drop mid-way is ignored. */
  const folderBusy = useRef(false);
  const uploadFolder = useCallback(
    async (name: string, picked: File[]) => {
      if (!group || folderBusy.current) return;
      const files = shareableFiles(picked);
      if (files.length === 0) return setFolderResult({ error: t.folderEmpty });
      if (files.length > MAX_FOLDER_FILES) {
        return setFolderResult({ error: t.folderTooBig(MAX_FOLDER_FILES) });
      }
      setFolderResult(null);
      folderBusy.current = true;
      setFolderProgress({ done: 0, total: files.length });

      let target: DocumentFolder | null = openFolder ?? null;
      const wanted = name.trim().slice(0, 60);
      if (!openFolder && group.can.moderate && wanted) {
        try {
          target =
            folders.find((f) => f.name.toLocaleLowerCase() === wanted.toLocaleLowerCase()) ??
            (await createDocumentFolder(group.id, wanted));
        } catch {
          folderBusy.current = false;
          setFolderProgress(null);
          return setFolderResult({ error: t.createFolderFailed });
        }
      }

      const failed: string[] = [];
      for (const [i, file] of files.entries()) {
        try {
          const uploaded = await uploadFile({
            file,
            scope: { type: "document", groupId: group.id },
          });
          await createDocument(group.id, {
            uploadId: uploaded.id,
            title: file.name,
            folderId: target?.id ?? null,
          });
        } catch {
          failed.push(file.name);
        }
        setFolderProgress({ done: i + 1, total: files.length });
      }

      folderBusy.current = false;
      setFolderProgress(null);
      setFolderResult({ ok: files.length - failed.length, folder: target?.name ?? null, failed });
      void queryClient.invalidateQueries({ queryKey: ["group-documents", group.id] });
      void queryClient.invalidateQueries({ queryKey: ["group-document-folders", group.id] });
      invalidateGroupDocuments(queryClient);
      // Show where it went.
      if (target) setOpenFolderId(target.id);
    },
    [group, folders, openFolder, uploadFile, queryClient, t],
  );

  const handleFolderSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      e.target.value = "";
      if (files.length > 0) void uploadFolder(pickedFolderName(files), files);
    },
    [uploadFolder],
  );

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files) return;
      Array.from(files).forEach((file) => createMutation.mutate(file));
      e.target.value = "";
    },
    [createMutation]
  );

  /**
   * MAY THIS VIEWER PUT A FILE HERE — the group's own `can.uploadDocument`
   * (D11), not "do I hold a row with status active" recomputed in the browser.
   *
   * IT WAS `can.createPost` until OSO-717, which was right only while the two
   * were equal. They are not: a group can now say that only its moderators
   * fill the document tab, and `createPost` knows nothing about that setting —
   * so the button would have been drawn for a member the route then refuses,
   * which is the C21/D11 shape this codebase keeps deleting.
   *
   * Read before the early return below, because the drop listener is a hook
   * and hooks cannot sit behind one.
   */
  const canUpload = !!group?.can.uploadDocument;
  const publish = createMutation.mutate;

  /**
   * DRAG-AND-DROP ONTO THE TAB — OSO-609.
   *
   * NATIVE LISTENERS, not React's synthetic ones, which is the same choice
   * `RichTextInput`'s "Native drop listener for files" makes: a drop the
   * browser is left to handle itself NAVIGATES THE WINDOW to the dropped file,
   * and only `preventDefault` on the native `dragover` stops it.
   *
   * IT GOES THROUGH THE SAME MUTATION THE BUTTON DOES, which is the point:
   * `createMutation` files the upload in `openFolder`, so a drop lands where
   * you are standing exactly as the button does. Two paths that answered
   * "hvor havnede filen" differently would be the bug this avoids by not
   * having a second path at all.
   */
  useEffect(() => {
    const el = dropZone;
    if (!el || !canUpload) return;
    /**
     * A DEPTH COUNT, not the last event seen. `dragenter`/`dragleave` fire
     * again for every child element the pointer crosses, so a highlight keyed
     * off `dragleave` alone flickers off the moment the cursor moves from the
     * card onto a row inside it.
     */
    let depth = 0;
    // Dragging TEXT or a link is not an upload. `types` is the only thing
    // readable during a drag — `dataTransfer.files` is empty until the drop.
    const hasFiles = (e: globalThis.DragEvent) =>
      e.dataTransfer?.types.includes("Files") ?? false;
    const onDragEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      depth += 1;
      setDragging(true);
    };
    const onDragOver = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: globalThis.DragEvent) => {
      depth = 0;
      setDragging(false);
      /**
       * A DROPPED FOLDER (OSO-1144) is in `files` as a pseudo-file with no
       * bytes, so it has to be caught first, through the entries. They are
       * read NOW: they die with the event.
       */
      const entries = Array.from(e.dataTransfer?.items ?? [], (item) =>
        item.webkitGetAsEntry?.() ?? null,
      );
      if (entries.some((entry) => entry?.isDirectory)) {
        e.preventDefault();
        void (async () => {
          for (const entry of entries) {
            if (!entry) continue;
            const files = await filesUnder(entry).catch(() => []);
            if (entry.isDirectory) await uploadFolder(entry.name, files);
            else files.forEach((file) => publish(file));
          }
        })();
        return;
      }
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      files.forEach((file) => publish(file));
    };
    el.addEventListener("dragenter", onDragEnter);
    el.addEventListener("dragover", onDragOver);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    return () => {
      el.removeEventListener("dragenter", onDragEnter);
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
    };
  }, [dropZone, canUpload, publish, uploadFolder]);

  // The toolbar and folders come with the first list; a search or another
  // folder reloads only the list.
  const arrival = useLoadGate(!isLoading, { once: true });
  const rows = useLoadGate(!isLoading);

  // Never a blank between the route's loader and the page's.
  if (!group) return <Loader />;
  if (!arrival.show) return <Loader />;

  // Already filtered, by the side that can see every row.
  const docs = data?.pages.flatMap((page) => page.items) ?? [];

  // At the root, above the loose files. Hidden while searching, which spans
  // every folder and would make a folder list beside it a lie.
  const showFolders = !searchTerm && openFolderId === null && folders.length > 0;
  const footerCount = searchTerm
    ? 0
    : openFolderId === null
      ? group.documentCount
      : (openFolder?.documentCount ?? 0);

  return (
    <div className={`max-w-4xl mx-auto${arrival.fade ? " animate-arrive" : ""}`}>
      <GroupTabHeading tab="tabDocuments" />
      {/* The whole card is the drop target, so a drop works over the empty
          state and over the folder cards too — not just over the list.
          It does not clip (OSO-1253): a short shelf cut a row's ⋮ panel off;
          the overlay rounds its own corners instead. */}
      <Card
        ref={setDropZone}
        className={cn(
          "relative",
          dragging && "border-violet-500 ring-2 ring-violet-500/40",
        )}
      >
        {dragging && (
          <div className="absolute inset-0 z-10 rounded-[inherit] pointer-events-none flex items-center justify-center bg-surface-2/90 text-sm font-medium text-foreground">
            {openFolder ? t.dropInFolder(openFolder.name) : t.dropHere}
          </div>
        )}
        {/* Hidden while searching: a search spans every folder, so a
            breadcrumb saying "you are in Kurser" beside results from
            elsewhere would be a lie. `openFolder` is kept, so clearing the
            search puts you back where you were. */}
        {openFolder && !searchTerm && (
          <div className="px-4 pt-4 flex items-center gap-2 text-sm">
            {/* THE WAY BACK OUT. Standing in a folder, the only move the cards
                cannot express is "take it out of this one" — there is no
                card for the loose list — so the breadcrumb that walks you
                back is also the target that sends a file there. */}
            <button
              type="button"
              onClick={() => setOpenFolderId(null)}
              onDragOver={(e) => {
                if (!isDocumentDrag(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDragOverRoot(true);
              }}
              onDragLeave={() => setDragOverRoot(false)}
              onDrop={(e) => {
                if (!isDocumentDrag(e)) return;
                e.preventDefault();
                setDragOverRoot(false);
                const id = Number(e.dataTransfer.getData(DOCUMENT_DRAG_TYPE));
                if (Number.isSafeInteger(id) && id > 0) {
                  dropMove.mutate({ documentId: id, folderId: null });
                }
              }}
              className={cn(
                "rounded px-1 transition-colors",
                dragOverRoot
                  ? "ring-2 ring-violet-500 text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t.allDocuments}
            </button>
            <span className="text-subtle-foreground">/</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground truncate">
              <FolderIcon />
              {openFolder.name}
            </span>
          </div>
        )}
        <div className="p-4 flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle-foreground pointer-events-none"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <Input
              type="text"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              aria-label={t.searchLabel}
              placeholder={t.searchPlaceholder}
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-border bg-surface-2 text-foreground placeholder-subtle-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          </div>

          {/* THE GROUP'S PREDICATE, not `canUpload`: keeping the shelf tidy
              is moderation work and putting a file on it need not be (D11,
              OSO-717). Hidden inside a folder, where "ny mappe" would read as
              a subfolder and there are none. */}
          {group.can.moderate && openFolderId === null && (
            <button
              type="button"
              onClick={() => setCreatingFolder(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-border text-foreground hover:bg-surface-2 transition-colors whitespace-nowrap"
            >
              <FolderIcon />
              {t.newFolder}
            </button>
          )}

          {canUpload && (
            <>
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={createMutation.isPending || upload.isPending}
                className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors whitespace-nowrap`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                {createMutation.isPending || upload.isPending
                  ? t.uploading
                  : openFolder
                    ? t.uploadTo(openFolder.name)
                    : t.uploadDocument}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.doc,.docx,.odt,.ods,.odp,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip"
                multiple
                onChange={handleFileSelect}
                className="sr-only"
              />
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                disabled={folderProgress !== null}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-border text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <FolderIcon />
                {folderProgress
                  ? t.uploadingProgress(folderProgress.done, folderProgress.total)
                  : t.uploadFolder}
              </button>
              <input
                ref={folderInputRef}
                type="file"
                // Not in React's typings, and the attribute is all a browser needs.
                {...{ webkitdirectory: "" }}
                multiple
                onChange={handleFolderSelect}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
              />
            </>
          )}
        </div>

        {/* A drop carries no `accept` filter, so the server's extension
            allowlist is the first thing a member hears "no" from — and until
            now it said nothing at all, from either path. */}
        {createMutation.isError && (
          <div role="alert" className="px-4 pb-3 -mt-1 text-sm text-destructive">
            {t.uploadFailed}
          </div>
        )}
        {folderResult && "error" in folderResult && (
          <div role="alert" className="px-4 pb-3 -mt-1 text-sm text-destructive">
            {folderResult.error}
          </div>
        )}
        <div role="status" className="px-4 empty:hidden pb-3 -mt-1 text-sm text-foreground">
          {folderProgress
            ? t.uploadingProgress(folderProgress.done, folderProgress.total)
            : folderResult && !("error" in folderResult)
              ? [
                  t.folderUploaded(folderResult.ok, folderResult.folder),
                  folderResult.failed.length > 0 ? t.folderSkipped(folderResult.failed) : "",
                ].join(" ").trim()
              : null}
        </div>

        {creatingFolder && (
          <FolderNameDialog
            current={null}
            folders={folders}
            pending={createFolderMutation.isPending}
            error={
              createFolderMutation.isError
                ? t.createFolderFailed
                : null
            }
            onSubmit={(name) => createFolderMutation.mutate(name)}
            onCancel={() => setCreatingFolder(false)}
          />
        )}

        {showFolders && (
          <div className="border-t border-border p-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
            {folders.map((folder) => (
              <FolderCard
                key={folder.id}
                folder={folder}
                folders={folders}
                groupId={group.id}
                /* The group's own predicate, which is the one the three folder
                   routes apply. Not "an admin, or whoever uploaded something
                   in here", recomputed — see `FolderCard`. */
                canManage={group.can.moderate}
                onOpen={() => setOpenFolderId(folder.id)}
                onDropDocument={(documentId) =>
                  dropMove.mutate({ documentId, folderId: folder.id })
                }
              />
            ))}
          </div>
        )}

        <div className={`border-t border-border${rows.show && rows.fade ? " animate-arrive" : ""}`}>
          {!rows.show && <Loader className="px-3" />}

          {rows.show && docs.length === 0 && (
            <div className="text-center py-12 px-4">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="mx-auto text-subtle-foreground mb-3"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              <p className="text-sm text-muted-foreground">
                {/* `openFolderId`, NOT `openFolder`. The row is looked up in a
                    list, so it is `undefined` at the root — and `undefined
                    !== null` is TRUE, which made the tab's own empty state
                    read "Mappen er tom" when the viewer was not in a folder
                    at all. The id is the state; the row is a lookup. */}
                {debouncedSearch
                  ? t.noSearchMatch
                  : openFolderId !== null
                    ? t.emptyFolder
                    : showFolders
                      ? t.noLooseFiles
                      : t.noDocumentsYet}
              </p>
              {!debouncedSearch && openFolderId === null && !showFolders && canUpload && (
                <p className="text-xs text-subtle-foreground mt-1">
                  {t.uploadFirst}
                </p>
              )}
            </div>
          )}

          {rows.show && docs.length > 0 && (
            <div className="divide-y divide-muted">
              {docs.map((doc) => (
                <DocumentRow
                  key={doc.id}
                  doc={doc}
                  groupId={group.id}
                  groupSlug={group.slug}
                  /* Whether the move dialog offers "ny mappe" — the group's
                     predicate, not the file's. See `DocumentRow`. */
                  canCreateFolder={group.can.moderate}
                  /* `can.delete` is the route's own predicate — not
                     "an admin, or the uploader", recomputed here. It governs
                     the move too: the API reuses it rather than publishing a
                     second boolean that would always equal it. */
                  canDelete={doc.can.delete}
                  folders={folders}
                  showFolder={!!searchTerm}
                />
              ))}
            </div>
          )}

          {/* A cursor-paged shelf that stops at page one is a shelf with no
              way to reach the rest of it. */}
          {rows.show && hasNextPage && (
            <div className="p-3 border-t border-border">
              <button
                type="button"
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                className="w-full px-4 py-2 text-sm font-medium text-foreground bg-surface-2 rounded-lg hover:bg-muted disabled:opacity-50 transition-colors"
              >
                {isFetchingNextPage ? t.fetching : t.showMoreDocuments}
              </button>
            </div>
          )}
        </div>

        {/* The count of where you are standing: the group's own at the root,
            the folder's inside one (OSO-1260), none while a search spans
            every folder. A cursor-paged collection has no `total` (§1.3/D4),
            and these are the same numbers without a second request. */}
        {footerCount > 0 && (
          <div className="px-4 py-2 border-t border-border text-xs text-subtle-foreground">
            {t.documentCount(footerCount)}
          </div>
        )}
      </Card>
    </div>
  );
}
