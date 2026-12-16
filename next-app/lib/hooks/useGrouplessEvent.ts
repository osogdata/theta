"use client";

import { createContext, useContext } from "react";
import type { PostCard, UploadScope } from "@theta/api-client";

/**
 * THE DISCUSSION OF AN EVENT WITH NO GROUP (OSO-1643). Its posts are filed
 * under one hidden host group nobody can read: on its cards `post.group` is
 * the event's title over that group's id, and every read of the group (the
 * group itself, its members, emoji, rules) is a 404. The event surfaces that
 * draw such a discussion put the event's id here, and the parts beneath them
 * ask the event instead (mentions, the upload scope) or ask nothing at all.
 */
export const GrouplessEventContext = createContext<number | null>(null);

/** The groupless event whose discussion this is, or `null` anywhere else. */
export function useGrouplessEventId(): number | null {
  return useContext(GrouplessEventContext);
}

/**
 * A "NYHEDER FRA THETA" ARTICLE (OSO-2326), set by its page and a site
 * admin's tools under it. Articles are filed under the blog's hidden system
 * group, which nobody is a member of and whose reads answer nothing: like a
 * groupless event's discussion, the parts beneath ask no group (Del's group
 * read, the editor's mentions), and files go up under the blog's own scope.
 */
export const ThetaNewsContext = createContext(false);

/**
 * Is the group a card names a hidden one (a groupless event's host, or the
 * blog's), so nothing beneath may ask it anything? Both contexts are read
 * every time: a hook is never behind a `||`.
 */
export function useHiddenGroup(): boolean {
  const eventId = useContext(GrouplessEventContext);
  const thetaNews = useContext(ThetaNewsContext);
  return eventId != null || thetaNews;
}

/**
 * The groupless event a post's discussion belongs to, as the post itself
 * says (`discussionEvent`, on every post whose container is an event), so a
 * card drawn anywhere (the moderation queue, its own page) knows.
 */
export function grouplessEventOf(post: Pick<PostCard, "discussionEvent">): number | null {
  // Group events' posts carry it too, with `groupless: false`.
  return post.discussionEvent?.groupless === true ? post.discussionEvent.id : null;
}

/** Where a post's or comment's files are uploaded: the event in a groupless discussion, the blog's scope under a Nyt post, else the group. */
export function useContentUploadScope(groupId: number | null | undefined): UploadScope {
  const eventId = useGrouplessEventId();
  const thetaNews = useContext(ThetaNewsContext);
  if (eventId != null) return { type: "event", id: eventId };
  if (thetaNews) return { type: "theta_news" };
  return groupId ? { type: "group", id: groupId } : { type: "avatar" };
}
