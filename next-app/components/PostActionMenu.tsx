import { ActionMenu, ActionMenuItem, ActionMenuNote } from "@/components/ui/ActionMenu";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPost";
import common from "@/lib/i18n/messages/common";
import documents from "@/lib/i18n/messages/groupDocuments";
import bookmarks from "@/lib/i18n/messages/bookmarks";

/**
 * The ⋮ menu on a post: open the post, write to its participants (OSO-1047),
 * edit, hide/show again, pin, share in the group chat (OSO-1634), make public or private (OSO-931), file it in the
 * group's documents (OSO-1255), turn its notifications off or on (OSO-1640),
 * save it to Gemte opslag or take it off, delete, flag. Flagging opens Anmeld
 * (`ContentReport`): a dialog, or on a phone its own page (OSO-1532).
 *
 * EVERY ACTION IS A CAPABILITY, NOT A ROLE. The props were `isAuthor` and
 * `isMod`, and the menu decided from them which of three actions to draw:
 * `isMod && !isAuthor` drew Skjul, `isAuthor || isMod` drew Slet. That is an
 * authorisation rule, restated in a component, in a language that cannot
 * enforce it. `PostCapabilities` comes from the predicate the route applies
 * (D11), so the menu now draws what the viewer may actually do.
 */
export function PostActionMenu({
  authorName,
  open,
  setOpen,
  onOpenPost,
  onMessageParticipants,
  onAddToDocuments = null,
  canEdit,
  onStartEdit,
  editLoading,
  canHide,
  onHide,
  canUnhide,
  onUnhide,
  canPin,
  onPin,
  canUnpin,
  onUnpin,
  onShareInChat = null,
  canMakePublic = false,
  onMakePublic,
  canMakePrivate = false,
  onMakePrivate,
  notificationsMuted = null,
  onToggleNotifications,
  bookmarked = null,
  onToggleBookmark,
  canDelete,
  onDelete,
  canFlag,
  flagDone,
  onFlag,
}: {
  /** Names the ⋮ by its post: "Handlinger for opslag fra {navn}". */
  authorName: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** "Gå til opslag" — opens the post's own page (OSO-882); `null` on that page itself. */
  onOpenPost: (() => void) | null;
  /** OSO-1047: "Skriv til deltagerne" — `null` when there is nobody else on the post to write to. */
  onMessageParticipants: (() => void) | null;
  /** OSO-1255: "Tilføj til dokumenter" — `null` when no file on the post is left to file. */
  onAddToDocuments?: (() => void) | null;
  canEdit: boolean;
  onStartEdit: () => void;
  editLoading: boolean;
  canHide: boolean;
  onHide: () => void;
  /** `hide`'s mirror: true for a moderator on a post that IS hidden (OSO-378). */
  canUnhide: boolean;
  onUnhide: () => void;
  /** OSO-876: a group admin, on a visible post that is not pinned. */
  canPin: boolean;
  onPin: () => void;
  /** `pin`'s mirror: a group admin, on a post that IS pinned. */
  canUnpin: boolean;
  onUnpin: () => void;
  /** OSO-1634: "Del i gruppechatten" — `null` without `can.shareInChat`. */
  onShareInChat?: (() => void) | null;
  /** OSO-931: the author, where the group allows public posts. */
  canMakePublic?: boolean;
  onMakePublic?: () => void;
  /** `makePublic`'s mirror: the author, on a post that IS public. */
  canMakePrivate?: boolean;
  onMakePrivate?: () => void;
  /**
   * OSO-1640: whether the viewer has silenced the post (`notificationsMuted`),
   * which draws "Slå notifikationer fra / til for opslaget"; `null` for a
   * reader who cannot.
   */
  notificationsMuted?: boolean | null;
  onToggleNotifications?: () => void;
  /**
   * Whether the viewer has saved the post (`isBookmarked`), which draws "Gem
   * opslag" / "Fjern fra gemte"; `null` where it cannot be saved (signed out,
   * or a post in an event's discussion, which the list cannot show).
   */
  bookmarked?: boolean | null;
  onToggleBookmark?: () => void;
  canDelete: boolean;
  onDelete: () => void;
  canFlag: boolean;
  flagDone: boolean;
  /** Opens Anmeld. */
  onFlag: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const td = useT(documents);
  const tb = useT(bookmarks);
  return (
    <ActionMenu
      label={t.postActions(authorName)}
      // `flex`: without it the button sits on a line of text inside the
      // wrapper and lands 1px off the centre `PostCard` lines it up on.
      className="ml-auto flex"
      // Wide enough that "Tilføj til dokumenter" stays on one line (OSO-1255).
      panelClassName="min-w-48"
      open={open}
      onOpenChange={setOpen}
    >
      {onOpenPost && <ActionMenuItem onSelect={onOpenPost}>{t.goToPost}</ActionMenuItem>}
      {onMessageParticipants && (
        <ActionMenuItem onSelect={onMessageParticipants}>{t.messageParticipants}</ActionMenuItem>
      )}
      {canEdit && (
        <ActionMenuItem onSelect={onStartEdit} disabled={editLoading}>
          {tc.edit}
        </ActionMenuItem>
      )}
      {onAddToDocuments && (
        <ActionMenuItem onSelect={onAddToDocuments}>{td.addToDocumentsAction}</ActionMenuItem>
      )}
      {canHide && <ActionMenuItem onSelect={onHide}>{tc.hide}</ActionMenuItem>}
      {canUnhide && <ActionMenuItem onSelect={onUnhide}>{t.showAgain}</ActionMenuItem>}
      {canPin && <ActionMenuItem onSelect={onPin}>{t.pin}</ActionMenuItem>}
      {canUnpin && <ActionMenuItem onSelect={onUnpin}>{t.unpin}</ActionMenuItem>}
      {onShareInChat && <ActionMenuItem onSelect={onShareInChat}>{t.shareInChat}</ActionMenuItem>}
      {canMakePublic && onMakePublic && (
        <ActionMenuItem onSelect={onMakePublic}>{t.makePublic}</ActionMenuItem>
      )}
      {canMakePrivate && onMakePrivate && (
        <ActionMenuItem onSelect={onMakePrivate}>{t.makePrivate}</ActionMenuItem>
      )}
      {notificationsMuted !== null && onToggleNotifications && (
        <ActionMenuItem onSelect={onToggleNotifications}>
          {notificationsMuted ? t.unmuteNotifications : t.muteNotifications}
        </ActionMenuItem>
      )}
      {bookmarked !== null && onToggleBookmark && (
        <ActionMenuItem onSelect={onToggleBookmark}>{bookmarked ? tb.unsave : tb.save}</ActionMenuItem>
      )}
      {canDelete && (
        <ActionMenuItem onSelect={onDelete} destructive>
          {tc.delete}
        </ActionMenuItem>
      )}
      {canFlag &&
        (flagDone ? (
          <ActionMenuNote>{t.reported}</ActionMenuNote>
        ) : (
          <ActionMenuItem onSelect={onFlag}>{t.report}</ActionMenuItem>
        ))}
    </ActionMenu>
  );
}
