"use client";

import { useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCustomEmojis, createCustomEmoji, type OwnEmoji } from "@/lib/api/emojis";
import { useUpload } from "@/lib/hooks/useUpload";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { useHiddenGroup } from "@/lib/hooks/useGrouplessEvent";
import { customEmojisKey, invalidateCustomEmojis } from "@/lib/hooks/useGroupPage";
import { Input } from "./ui/Input";
import { EmojiGrid, EmojiNameBar, emojiSearchKeys } from "./EmojiGrid";
import { Drawer, useDrawerChoice } from "./ui/Drawer";
import { emojiFileError, sanitizeEmojiName, slugifyEmojiName } from "@/lib/emoji/upload";
import { useLocale, useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cEmoji";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { PerlerDialog, clearPerlerDraft } from "@/components/perler/PerlerDialog";
import perler from "@/lib/i18n/messages/cPerler";
import { OwnEmojiRow } from "@/components/OwnEmojiRow";
import { pickedImageUrl } from "@/lib/heic";

interface EmojiPickerProps {
  /** The group whose custom emoji it offers; none for a groupless event's discussion (OSO-1643). */
  groupId?: number;
  /** Called with the exact text to insert at the caret — `:shortcode:` for a
   * custom emoji, the literal unicode character for a standard one. */
  onSelect: (text: string) => void;
  canAdd?: boolean;
  groupSlug?: string;
}

export function EmojiPicker({ groupId, onSelect, canAdd }: EmojiPickerProps) {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  // The perleplade is portalled to <body>, outside this picker: while it is
  // open, a click on it is not "outside", and its Escape is its own.
  const [beadsOpen, setBeadsOpen] = useState(false);
  // Below `sm` the picker is the one drawer instead of the small anchored
  // popover (`useDrawerChoice`, asked as it opens), and its search box skips
  // autoFocus there so opening it doesn't summon the phone's keyboard.
  const { drawer: isMobile, popover, drawerGone } = useDrawerChoice(open);
  // Escape closes the picker — and, via `useDismissable`, is consumed doing
  // it. Do not put `escape: false` back: it was inherited from the hand-rolled
  // effect this was migrated from, which had no Escape handling at all, and it
  // meant that once `Dialog` learned to close on Escape (OSO-402) one keystroke
  // went past the open picker and asked whether to discard the post.
  const ref = useDismissable<HTMLDivElement>(popover && !beadsOpen, close);
  const queryClient = useQueryClient();
  const panelRef = useRef<HTMLDivElement>(null);
  const hiddenGroup = useHiddenGroup();

  const { data } = useQuery({
    queryKey: customEmojisKey(groupId),
    queryFn: () => getCustomEmojis(groupId!),
    // Not in a groupless event's discussion (OSO-1643) or under a Nyt post (OSO-2326): a hidden group has no emoji.
    enabled: open && groupId != null && !hiddenGroup,
  });

  const emojis = data?.items ?? [];

  // Reset at the point of closing rather than in an effect watching `open` —
  // `open` is local state, so every path that closes the picker goes through
  // here and the panel never re-opens holding a stale search or add form.
  function close() {
    setOpen(false);
    setAdding(false);
    setBeadsOpen(false);
    setSearch("");
  }

  function toggleOpen() {
    if (open) {
      close();
      return;
    }
    setOpen(true);
  }

  const panel = (
    <>
      {!adding && (
        <>
          <div className="p-2 border-b border-border">
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              {...emojiSearchKeys}
              aria-label={t.searchEmojiLabel}
              placeholder={t.searchEmoji}
              autoFocus={!isMobile}
              className="w-full bg-surface-2 border border-border rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          </div>

          {/* Top padding on the content, not the scroll box — see EmojiReactionPicker.
              52px lower where the name bar comes under it: the popover opens upward
              from a fixed spot, so it may not grow. */}
          <div className={isMobile ? "p-2" : "max-h-72 overflow-y-auto px-2 pb-2 [@media(hover:hover)]:max-h-[14.75rem]"}>
            <div className={isMobile ? undefined : "pt-2"}>
            <EmojiGrid
              customEmojis={emojis}
              search={search}
              onSelectStandard={(emoji) => { onSelect(emoji.char); close(); }}
              onSelectCustom={(emoji) => { onSelect(`:${emoji.shortcode}:`); close(); }}
              customEmptyMessage={canAdd ? t.noEmojisAddFirst : t.noEmojisInGroup}
            />
            </div>
          </div>

          <EmojiNameBar within={panelRef} />

          {emojis.length > 0 && !canAdd && (
            <div className="px-2 py-1.5 border-t border-border bg-surface-2">
              <p className="text-[0.625rem] text-subtle-foreground text-center">
                {t.shortcodeHint}
              </p>
            </div>
          )}

          {canAdd && (
            <div className="px-2 py-1.5 border-t border-border">
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="w-full flex items-center justify-center gap-1.5 text-xs text-primary hover:text-primary-muted-foreground hover:underline font-medium py-0.5"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                </svg>
                {t.addEmoji}
              </button>
            </div>
          )}
        </>
      )}

      {adding && groupId != null && (
        <UploadForm
          groupId={groupId}
          onDone={() => {
            setAdding(false);
            invalidateCustomEmojis(queryClient, groupId);
          }}
          onCancel={() => setAdding(false)}
          beadsOpen={beadsOpen}
          onBeadsOpenChange={setBeadsOpen}
        />
      )}
    </>
  );

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={toggleOpen}
        className="w-9 h-9 rounded-full hover:bg-amber-50 dark:hover:bg-amber-900/30 flex items-center justify-center text-amber-600 transition-colors"
        title={t.customEmojis}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M8 14s1.5 2 4 2 4-2 4-2" />
          <line x1="9" y1="9" x2="9.01" y2="9" />
          <line x1="15" y1="9" x2="15.01" y2="9" />
        </svg>
      </button>

      {isMobile && (
        <Drawer open={open} onClose={close} title={t.chooseEmoji} titleHidden onGone={drawerGone}>
          <div ref={panelRef}>{panel}</div>
        </Drawer>
      )}
      {popover && (
        <div ref={panelRef} className="absolute bottom-full mb-2 right-0 w-80 bg-surface rounded-xl border border-border shadow-lg z-50">
          {panel}
        </div>
      )}
    </div>
  );
}

function UploadForm({
  groupId,
  onDone,
  onCancel,
  beadsOpen,
  onBeadsOpenChange,
}: {
  groupId: number;
  onDone: () => void;
  onCancel: () => void;
  beadsOpen: boolean;
  onBeadsOpenChange: (open: boolean) => void;
}) {
  const t = useT(m);
  const tp = useT(perler);
  // See the admin form (`UploadEmojiForm`): the draft goes once the emoji exists.
  const fromBeads = useRef(false);
  const tc = useT(common);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [uploadId, setUploadId] = useState<number | null>(null);
  // OSO-1530 and the pick race: see the admin form (`UploadEmojiForm`).
  const [fromEmojiId, setFromEmojiId] = useState<number | null>(null);
  const pickSeq = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const locale = useLocale();

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    void acceptFile(file, false);
  };

  const acceptFile = async (file: File, beads: boolean) => {
    // CHECKED HERE TOO, not just on the admin page. This form had neither
    // check, so it would upload a 4 MB photo or a PDF and only learn better
    // from the server's refusal.
    const fileError = emojiFileError(file, locale);
    if (fileError) {
      setError(fileError);
      return;
    }

    const seq = ++pickSeq.current;
    setFromEmojiId(null);
    setUploadId(null);
    void pickedImageUrl(file).then((url) => {
      if (seq === pickSeq.current) setPreview(url);
    });
    setError(null);
    if (!name) setName(slugifyEmojiName(file.name));
    try {
      const result = await upload.mutateAsync({ file, scope: { type: "emoji", id: groupId } });
      if (seq !== pickSeq.current) return;
      setUploadId(result.id);
      // Set with the upload it describes, so a later failed pick or upload can't relabel it.
      fromBeads.current = beads;
    } catch {
      if (seq !== pickSeq.current) return;
      setPreview(null);
      setError(t.uploadFailed);
    }
  };

  const reuse = (emoji: OwnEmoji) => {
    pickSeq.current++;
    fromBeads.current = false;
    setError(null);
    setUploadId(null);
    setFromEmojiId(emoji.id);
    setPreview(emoji.url);
    setName(emoji.shortcode);
  };

  const source = fromEmojiId != null ? { fromEmojiId } : uploadId != null ? { uploadId } : null;
  const handleSubmit = async () => {
    if (!source || !name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await createCustomEmoji(groupId, { ...source, shortcode: name.trim() });
      if (fromBeads.current) clearPerlerDraft();
      onDone();
    } catch {
      setError(t.createFailed);
      setSubmitting(false);
    }
  };

  return (
    <div className="p-3">
      <p className="text-xs font-medium text-foreground mb-3">{t.addEmoji}</p>
      <div className="flex items-center gap-2 mb-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="w-10 h-10 shrink-0 rounded-lg border-2 border-dashed border-border-strong hover:border-violet-400 flex items-center justify-center overflow-hidden transition-colors"
        >
          {preview ? (
            <img src={preview} alt="" className="w-full h-full object-contain" />
          ) : upload.isPending ? (
            <div className="w-4 h-4 border-2 border-gray-300 border-t-gray-500 rounded-full animate-spin" />
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-subtle-foreground">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          )}
        </button>
        <input ref={fileInputRef} type="file" className="hidden" accept="image/*" onChange={handleFile} />
        <div className="flex items-center gap-0.5 flex-1 min-w-0 bg-surface-2 border border-border rounded px-2 py-1.5">
          <span className="text-xs text-subtle-foreground">:</span>
          <Input
            type="text"
            value={name}
            onChange={(e) => setName(sanitizeEmojiName(e.target.value))}
            aria-label={t.nameLabel}
            placeholder={t.namePlaceholder}
            className="flex-1 min-w-0 text-xs bg-transparent text-foreground placeholder:text-subtle-foreground focus:outline-none"
          />
          <span className="text-xs text-subtle-foreground">:</span>
        </div>
      </div>
      <OwnEmojiRow compact groupId={groupId} onPick={reuse} />
      <button
        type="button"
        onClick={() => onBeadsOpenChange(true)}
        className="mb-2 text-xs font-medium text-primary hover:underline"
      >
        {tp.makeWithBeads}
      </button>
      <PerlerDialog
        open={beadsOpen}
        onClose={() => onBeadsOpenChange(false)}
        onUse={(file) => {
          void acceptFile(file, true);
        }}
      />
      {error && <p className="text-xs text-destructive mb-2">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!source || !name.trim() || submitting}
          className={`flex-1 text-xs font-medium py-1.5 rounded-lg bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:bg-muted disabled:text-subtle-foreground disabled:opacity-60 disabled:cursor-not-allowed transition-colors`}
        >
          {submitting ? t.creatingDots : tc.add}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs text-muted-foreground hover:text-gray-700 dark:hover:text-gray-200 px-3 py-1.5 rounded-lg hover:bg-muted transition-colors"
        >
          {t.cancel}
        </button>
      </div>
    </div>
  );
}
