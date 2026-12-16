"use client";

import { useId, useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateCustomEmojis } from "@/lib/hooks/useGroupPage";
import { useUpload } from "@/lib/hooks/useUpload";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { createCustomEmoji, checkShortcode, type OwnEmoji } from "@/lib/api/emojis";
import { Input } from "@/components/ui/Input";
import { emojiFileError, sanitizeEmojiName, slugifyEmojiName } from "@/lib/emoji/upload";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupEmojis";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { PerlerDialog, clearPerlerDraft } from "@/components/perler/PerlerDialog";
import perler from "@/lib/i18n/messages/cPerler";
import { OwnEmojiRow } from "@/components/OwnEmojiRow";
import { Notice } from "./ui/Notice";

/**
 * The Emojis tab's upload form. Whether the group has its own emoji, and who
 * may add them, are set on the admin's Faner page (OSO-1420).
 */

/**
 * `conflict` is a CLOSED vocabulary — `standard`, `group`, `invalid` — rather
 * than the free-form `reason` string the old check answered, so this is a
 * total map from a union and not a `Record<string, string>` with a fallback
 * for whatever the server happened to say.
 */
const SHORTCODE_CONFLICT = {
  standard: "conflictStandard",
  group: "conflictGroup",
  invalid: "conflictInvalid",
} as const satisfies Record<"standard" | "group" | "invalid", keyof (typeof m)["da"]>;

export function UploadEmojiForm({ groupId }: { groupId: number }) {
  const t = useT(m);
  const tp = useT(perler);
  const [beadsOpen, setBeadsOpen] = useState(false);
  // Whether the picture on its way in came off the perleplade, whose draft is
  // forgotten once the emoji exists (and not before, see `clearPerlerDraft`).
  const fromBeads = useRef(false);
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const ids = useId();
  const [preview, setPreview] = useState<string | null>(null);
  const [uploadId, setUploadId] = useState<number | null>(null);
  // OSO-1530: one of your own emoji from another group, copied by the server.
  const [fromEmojiId, setFromEmojiId] = useState<number | null>(null);
  // The latest pick: an upload that finishes after a newer pick is dropped,
  // so the picture and the name always belong together.
  const pickSeq = useRef(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const locale = useLocale();

  const debouncedName = useDebounced(name.trim(), 300);
  const shortcodeCheck = useQuery({
    queryKey: ["check-shortcode", groupId, debouncedName],
    queryFn: () => checkShortcode(groupId, debouncedName),
    enabled: debouncedName.length >= 2,
    staleTime: 10_000,
  });
  const shortcodeUnavailable =
    debouncedName === name.trim() && shortcodeCheck.data && !shortcodeCheck.data.available
      ? (shortcodeCheck.data.conflict
          ? t[SHORTCODE_CONFLICT[shortcodeCheck.data.conflict]]
          : t.unavailable)
      : null;

  const createMutation = useMutation({
    mutationFn: (data: Parameters<typeof createCustomEmoji>[1]) =>
      createCustomEmoji(groupId, data),
    onSuccess: () => {
      invalidateCustomEmojis(queryClient, groupId);
      if (fromBeads.current) clearPerlerDraft();
      fromBeads.current = false;
      setName("");
      setPreview(null);
      setUploadId(null);
      setFromEmojiId(null);
    },
  });

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    void acceptFile(file, false);
  };

  const acceptFile = async (file: File, beads: boolean) => {
    // Images only, max 2 MB — checked client-side so a bad file fails
    // instantly instead of after a round-trip upload.
    const fileError = emojiFileError(file, locale);
    if (fileError) {
      setFileError(fileError);
      return;
    }
    setFileError(null);
    const seq = ++pickSeq.current;
    setFromEmojiId(null);
    setUploadId(null);

    setPreview(URL.createObjectURL(file));

    if (!name) setName(slugifyEmojiName(file.name));

    try {
      const result = await upload.mutateAsync({ file, scope: { type: "emoji", id: groupId } });
      if (seq !== pickSeq.current) return;
      setUploadId(result.id);
      // Set with the upload it describes, so a later failed pick or upload can't relabel it.
      fromBeads.current = beads;
    } catch {
      if (seq === pickSeq.current) setPreview(null);
    }
  };

  /** One of your own emoji from another group: its picture and its name. */
  const reuse = (emoji: OwnEmoji) => {
    pickSeq.current++;
    fromBeads.current = false;
    setFileError(null);
    setUploadId(null);
    setFromEmojiId(emoji.id);
    setPreview(emoji.url);
    setName(emoji.shortcode);
  };

  const source = fromEmojiId != null ? { fromEmojiId } : uploadId != null ? { uploadId } : null;
  const handleSubmit = () => {
    if (!source || !name.trim() || shortcodeUnavailable) return;
    createMutation.mutate({ ...source, shortcode: name.trim() });
  };

  const canSubmit =
    !!source && !!name.trim() && !upload.isPending && !createMutation.isPending && !shortcodeUnavailable;

  return (
    <div className="p-4 border-b border-border bg-surface-2/50">
      <div className="flex items-end gap-3">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="w-14 h-14 rounded-lg border-2 border-dashed border-border-strong hover:border-violet-400 dark:hover:border-violet-500 flex items-center justify-center overflow-hidden transition-colors shrink-0"
        >
          {preview ? (
            <img src={preview} alt="" className="w-full h-full object-contain" />
          ) : upload.isPending ? (
            <div className="w-5 h-5 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
          ) : (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-subtle-foreground"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          )}
        </button>
        <input
          type="file"
          ref={fileInputRef}
          className="hidden"
          accept="image/png,image/jpeg,image/gif,image/webp"
          onChange={handleFileSelect}
        />

        <div className="flex-1 min-w-0">
          <label htmlFor={`${ids}-name`} className="text-xs font-medium text-muted-foreground block mb-1">
            {t.shortcode}
          </label>
          <div className="flex items-center gap-1">
            <span className="text-sm text-subtle-foreground">:</span>
            <Input
              id={`${ids}-name`}
              aria-describedby={`${ids}-name-help`}
              type="text"
              value={name}
              onChange={(e) => setName(sanitizeEmojiName(e.target.value))}
              placeholder={t.shortcodePlaceholder}
              className="flex-1 min-w-0 text-sm bg-surface border border-border px-2 py-1.5 text-foreground placeholder:text-subtle-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-violet-500"
            />
            <span className="text-sm text-subtle-foreground">:</span>
          </div>
          <p id={`${ids}-name-help`} className="text-xs text-subtle-foreground mt-1">
            {t.shortcodeHelp}
          </p>
        </div>

        <button
          type="button"
          onClick={handleSubmit}
          disabled={!canSubmit}
          className={`px-4 py-1.5 rounded-lg text-sm font-medium bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground hover:bg-primary-solid-hover disabled:bg-gray-200 dark:disabled:bg-gray-700 disabled:text-subtle-foreground disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0`}
        >
          {createMutation.isPending ? t.creating : t.add}
        </button>
      </div>

      <OwnEmojiRow groupId={groupId} onPick={reuse} />

      <button
        type="button"
        onClick={() => setBeadsOpen(true)}
        className="mt-2 text-xs font-medium text-primary hover:underline"
      >
        {tp.makeWithBeads}
      </button>
      <PerlerDialog
        open={beadsOpen}
        onClose={() => setBeadsOpen(false)}
        onUse={(file) => {
          void acceptFile(file, true);
        }}
      />

      {fileError && (
        <p className="text-sm text-destructive mt-2">{fileError}</p>
      )}
      {!fileError && shortcodeUnavailable && (
        <Notice tone="warning" className="mt-2">{shortcodeUnavailable}</Notice>
      )}
      {createMutation.isError && (
        <p className="text-sm text-destructive mt-2">
          {t.createFailed}
        </p>
      )}
    </div>
  );
}
