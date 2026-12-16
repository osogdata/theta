"use client";

import { useState } from "react";
import { infiniteQueryOptions, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { addBannedWord, getBannedWords, removeBannedWord } from "@/lib/api/moderation";
import { useInfiniteScrollRef } from "@/lib/hooks/useInfiniteScrollRef";
import { Input } from "./ui/Input";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cWordlist";
import common from "@/lib/i18n/messages/common";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Loader, useLoadGate } from "./ui/Loading";
import { cn } from "./ui/cn";

/**
 * The group's banned-word list, on `/groups/{ref}/banned-words`.
 *
 * CURSOR-PAGED EVEN THOUGH IT IS USUALLY TWELVE ROWS (D4 admits no exception
 * for size), so this reads every page rather than stopping at the first — a
 * list that silently ends at page one is how a moderator comes to believe a
 * word was never added.
 *
 * `ref` is an id OR a slug (D8), so the caller does not have to resolve one.
 */
/** The group's banned words, as read here and by the page that waits for them (`ModerationBody`). */
export function bannedWordsQuery(groupRef: string | number) {
  return infiniteQueryOptions({
    queryKey: ["v1", "banned-words", String(groupRef)],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => getBannedWords(groupRef, pageParam),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    // A non-moderator gets a 404 here, byte-identical to a group with no list
    // (D7) — a real answer, not something to retry.
    retry: retryUnlessRefused,
  });
}

export function WordlistManager({ groupRef }: { groupRef: string | number }) {
  const t = useT(m);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [newWord, setNewWord] = useState("");
  const wordsQuery = bannedWordsQuery(groupRef);
  const key = wordsQuery.queryKey;
  const query = useInfiniteQuery(wordsQuery);
  const gate = useLoadGate(!query.isLoading);

  const sentinelRef = useInfiniteScrollRef(
    query.hasNextPage,
    query.isFetchingNextPage,
    query.fetchNextPage,
  );

  const add = useMutation({
    mutationFn: (word: string) => addBannedWord(groupRef, word),
    onSuccess: () => {
      setNewWord("");
      queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const remove = useMutation({
    mutationFn: (wordId: number) => removeBannedWord(groupRef, wordId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const words = query.data ? query.data.pages.flatMap((p) => p.items) : [];

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {t.intro}
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = newWord.trim();
          if (trimmed) add.mutate(trimmed);
        }}
        className="flex gap-2"
      >
        <Input
          type="text"
          value={newWord}
          onChange={(e) => setNewWord(e.target.value)}
          aria-label={t.addWordLabel}
          placeholder={t.addWordPlaceholder}
          className="flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
        />
        <button
          type="submit"
          disabled={add.isPending || !newWord.trim()}
          className={`rounded-lg bg-primary-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-primary-solid-foreground hover:bg-primary-solid-hover disabled:opacity-50 transition-colors whitespace-nowrap`}
        >
          {tc.add}
        </button>
      </form>

      {/* A duplicate is `409 conflict` — a specific answer, so it gets a
          specific sentence instead of "det findes muligvis allerede". */}
      {add.isError && (
        <p className="text-xs text-destructive">
          {isThetaError(add.error, "conflict")
            ? t.alreadyListed
            : t.addFailed}
        </p>
      )}

      {!gate.show ? (
        // In the card's own room, not stretched to the window's bottom.
        <Loader fill={false} />
      ) : words.length === 0 ? (
        <div className={cn("text-center text-subtle-foreground text-sm py-4", gate.fade && "animate-arrive")}>
          {t.empty}
        </div>
      ) : (
        <div className={cn("flex flex-wrap gap-2", gate.fade && "animate-arrive")}>
          {words.map((w) => (
            <span
              key={w.id}
              className="inline-flex items-center gap-1 bg-muted text-foreground text-sm px-3 py-1.5 rounded-full"
            >
              {w.word}
              <button
                onClick={() => remove.mutate(w.id)}
                disabled={remove.isPending || !w.can.delete}
                className="text-subtle-foreground hover:text-red-500 dark:hover:text-red-400 transition-colors ml-0.5 disabled:opacity-40"
                aria-label={t.removeWord(w.word)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={sentinelRef} className="h-1" />
    </div>
  );
}
