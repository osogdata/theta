/**
 * What "Send som besked" sends (OSO-972): the sender's note, then the shared
 * link, in one message. A blank note sends the bare link.
 *
 * THE NOTE FIRST, a trade-off. Every summary of a message shows its start:
 * both inboxes' rows and the push. Link first, each of them led with a raw
 * URL and cut the note off, on every share that has one. The price is the
 * rarer case: a DM previews its FIRST link (the web's `findFirstLinkInHtml`,
 * the app's `previewLink`), so a URL inside the note takes the card from the
 * shared item.
 *
 * One rule for both clients: a post's "Skriv til deltagerne" on the web and in
 * the app import it from here. "Send opslag som besked" (both apps, OSO-1311)
 * writes the link INTO the message to be edited instead (`draftWithLink`), so
 * the writer sets the order there.
 */
export function shareMessage(link: string, note: string): string {
  const text = note.trim();
  return text ? `${text}\n\n${link}` : link;
}

/**
 * "Send som besked" ON A PHONE (OSO-1532): writing is a task, so it is a page
 * of its own rather than a dialog (`app/beskeder/send`), as Native's "Send
 * opslag som besked" — the dialog's form, the shared address already in the
 * message. `members` narrows who is offered to the group (`&blandt=`), as the
 * dialog does for a post only its group can see.
 */
export function sendAsMessageHref(path: string, members?: { slug: string }): string {
  const del = `del=${encodeURIComponent(path)}`;
  return `/beskeder/send?${del}${members ? `&blandt=${encodeURIComponent(members.slug)}` : ""}`;
}

/**
 * A post's own address, as "Del i en gruppe" and "Send som besked" hand it on:
 * `/opslag/123`, or an article from Theta's `/om/nyheder/123` (OSO-2326).
 */
export const SHARED_POST_PATH = /^\/(?:opslag|om\/nyheder)\/\d+$/;

/**
 * What `?del=` may carry: one of our own posts' or groups' addresses, and
 * nothing else — a hand-made link must not put somebody's URL into a message
 * under the reader's name.
 */
export function sharedPathFrom(raw: string | null): string | null {
  return raw && (SHARED_POST_PATH.test(raw) || /^\/grupper\/[^/?#\s]+$/.test(raw)) ? raw : null;
}

/**
 * A shared link added to a half-written draft (Native's `addToDraft`, and the
 * web's "Send som besked" form, whose draft starts empty):
 * after what is written, a blank line between, and not twice — found as a
 * word of its own, so `/opslag/1` is not in a draft holding `/opslag/12`. A
 * space after it, so what is typed next is not glued onto the address.
 * `null`: it is there already.
 */
export function draftWithLink(draft: string, link: string): string | null {
  if (draft.split(/\s+/).includes(link)) return null;
  return draft.trim() ? `${draft.trimEnd()}\n\n${link} ` : `${link} `;
}
