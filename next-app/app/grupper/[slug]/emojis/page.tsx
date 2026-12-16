"use client";

import { use, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { customEmojisKey, invalidateCustomEmojis, useV1Group } from "@/lib/hooks/useGroupPage";
import { useTitle } from "@/lib/hooks/useTitle";
import { getCustomEmojis, deleteCustomEmoji } from "@/lib/api/emojis";
import type { CustomEmoji } from "@/lib/api/emojis";
import { Input } from "@/components/ui/Input";
import { UploadEmojiForm } from "@/components/GroupEmojiSettings";
import { emojiPermissions } from "@/lib/emoji/permissions";
import { Emoji } from "@/components/ui/Emoji";
import { Card } from "@/components/ui/Card";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupEmojis";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Loader, useLoadGate } from "@/components/ui/Loading";

export default function EmojisPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const t = useT(m);
  const { slug } = use(params);
  const { data: group } = useV1Group(slug);
  useTitle(group ? t.title(group.name) : undefined);
  const [search, setSearch] = useState("");

  const { isAdmin, emojisEnabled, canAdd } = emojiPermissions(group);

  const emojisQuery = useQuery({
    queryKey: customEmojisKey(group?.id),
    queryFn: () => getCustomEmojis(group!.id),
    enabled: !!group,
  });

  const emojis = emojisQuery.data?.items ?? [];
  const filtered = search
    ? emojis.filter((e) => e.shortcode.includes(search.toLowerCase()))
    : emojis;
  // The tab, its upload form included, comes with its emojis.
  const arrival = useLoadGate(!!group && !emojisQuery.isLoading, { once: true });

  if (!arrival.show) return <Loader />;

  return (
    <div className={`space-y-4${arrival.fade ? " animate-arrive" : ""}`}>
      <Card className="overflow-hidden">
        <div className="p-4 border-b border-border">
          <h2 className="font-bold text-foreground">
            {t.customEmojis}
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t.intro}
          </p>
        </div>

        {canAdd && group && (
          <UploadEmojiForm groupId={group.id} />
        )}

        {!emojisEnabled && (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {t.disabled}
          </div>
        )}

        {emojisEnabled && emojis.length > 5 && (
          <div className="p-3 border-b border-border">
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t.searchLabel}
              placeholder={t.searchPlaceholder}
              className="w-full border border-border bg-surface rounded-lg px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
            />
          </div>
        )}

        {emojisEnabled && (
          filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">
              {emojis.length === 0
                ? (canAdd ? t.noneYetUploadFirst : t.noneYet)
                : t.noMatch}
            </div>
          ) : (
            <div className="divide-y divide-muted">
              {filtered.map((emoji) => (
                <EmojiRow
                  key={emoji.id}
                  emoji={emoji}
                  groupId={group!.id}
                  isAdmin={!!isAdmin}
                />
              ))}
            </div>
          )
        )}
      </Card>
    </div>
  );
}

function EmojiRow({
  emoji,
  groupId,
  isAdmin,
}: {
  emoji: CustomEmoji;
  groupId: number;
  isAdmin: boolean;
}) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);

  const deleteMutation = useMutation({
    // Addressed by shortcode — what makes it unique within the group.
    mutationFn: () => deleteCustomEmoji(groupId, emoji.shortcode),
    onSuccess: () => {
      invalidateCustomEmojis(queryClient, groupId);
    },
  });

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Emoji emoji={emoji.shortcode} url={emoji.url} size="xl" className="object-contain shrink-0" />

      <div className="flex-1 min-w-0">
        <span className="text-sm font-medium text-foreground">
          :{emoji.shortcode}:
        </span>
        <p className="text-xs text-muted-foreground truncate">
          {t.addedBy(emoji.createdBy?.name ?? t.unknown)}
        </p>
      </div>

      {isAdmin && (
        confirming ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
              className={`px-2.5 py-1 rounded text-xs font-medium bg-destructive-solid ${BUTTON_EDGE} text-destructive-foreground hover:bg-destructive-solid-hover disabled:opacity-50 transition-colors`}
            >
              {deleteMutation.isPending ? t.deleting : t.delete}
            </button>
            <button
              onClick={() => setConfirming(false)}
              className="px-2.5 py-1 rounded text-xs font-medium text-muted-foreground hover:bg-muted transition-colors"
            >
              {t.cancel}
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirming(true)}
            className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-subtle-foreground hover:text-red-500 transition-colors shrink-0"
            title={t.deleteEmoji}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        )
      )}
    </div>
  );
}
