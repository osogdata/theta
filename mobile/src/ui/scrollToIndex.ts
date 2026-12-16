import type { FlatList } from "react-native";

/**
 * `scrollToIndex`, only while the index is still in the list. FlatList throws
 * for one past its end (an Invariant Violation, fatal in a release build), and
 * a jump retried on a timer can outlive the rows it was aimed at: the thread
 * or the comments are shorter by then (Sentry THETA-MOBILE-6H/6J).
 */
export function scrollToIndexIfThere<T>(
  list: FlatList<T> | null,
  params: Parameters<FlatList<T>["scrollToIndex"]>[0],
): void {
  const count = list?.props.data?.length ?? 0;
  if (params.index < 0 || params.index >= count) return;
  list?.scrollToIndex(params);
}
