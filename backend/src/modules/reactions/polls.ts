import { createHash } from "node:crypto";
import { renderMarkdown } from "../../lib/markdown.ts";

/**
 * POLLS — native, instead of discourse-poll
 *
 * WHAT THE OLD SYSTEM DID. `next-app/components/PollBuilder.tsx#pollToMarkdown`
 * turned the builder's state into a `[poll name="…" type="multiple"
 * public="true"] * option …[/poll]` block, appended it to the post body, and
 * let the discourse-poll plugin re-parse that markdown into its `polls` /
 * `poll_options` / `poll_votes` tables on every save. The definition therefore
 * lived twice, and the two could disagree — and `pollToMarkdown` carries a
 * comment about replacing a straight `"` in the question with a typographic
 * one, because a quote inside the attribute terminated it early and the whole
 * block silently vanished. THE ROWS ARE THE ONLY COPY NOW; nothing parses a
 * body to find a poll, so there is nothing to escape.
 *
 * WHAT STAYS. Everything the wire format says. `poll.name` really is the
 * question — `PollDisplay.tsx` renders it as the heading — and an option's
 * public id is its `digest`. `public: true` means "ikke anonym", i.e. voters
 * are visible; the builder inverts it (`if (!poll.anonymous) attrs.push(
 * 'public="true"')`), and OSO-379 is the bug where losing that flag made a
 * public poll render identically to a secret one.
 */

/** What `PollDisplay.tsx` renders per option; also the max the builder allows. */
/**
 * IS THIS POLL CLOSED? — ONE ANSWER, DERIVED, NOT STORED (OSO-462)
 *
 * `polls.status` is `open | closed`, and **nothing in this codebase has ever
 * written `closed`.** Only `requirePoll` read it and only a test set it by
 * hand. `polls.close_at` has been on the row and carried on `PollRow` the
 * whole time, and nothing acted on it.
 *
 * The consequence was a feature that read as permanently broken rather than
 * unbuilt: a poll with `results: on_close` whose close time passed last month
 * stayed `open` forever, so its voters were never revealed — the arm had no
 * reachable true branch at all. Voting never stopped either.
 *
 * DERIVED AT THE READ, NOT WRITTEN BY A SWEEP. A job that stamps `status`
 * would need a schedule, would lag by its interval, and would be a second
 * copy of "is it closed" that can drift from the column that decides it. A
 * check at the read cannot drift and needs no scheduler. `status` is still
 * honoured, so an explicit close — whenever something is built that performs
 * one — wins immediately.
 *
 * IT FAILS TOWARD CLOSED-IS-FALSE, which is the safe direction in both of the
 * places this is asked. A poll with NO `close_at` is open forever: voting
 * stays possible, and an `on_close` ballot stays hidden. Nothing about this
 * change can reveal a voter earlier than the moment the author chose.
 *
 * THE THREE CALLERS HAVE TO AGREE, and before this they could not:
 *
 *   - `pollCapabilities.vote` — the client draws the ballot from it;
 *   - `requirePoll` — the vote endpoint's own refusal;
 *   - `pollVotersVisibleTo`'s `on_close` arm.
 *
 * `schemas/posts.ts` already recorded that `PollDisplay.tsx` "does today in
 * two places that disagree about a poll whose `close_at` has passed". Splitting
 * the derivation across the three again would rebuild that disagreement on the
 * server, where it decides who may see a name.
 */
export function pollIsClosed(
  poll: { status: string; closeAt: Date | null },
  now: Date = new Date(),
): boolean {
  if (poll.status === "closed") return true;
  return poll.closeAt != null && poll.closeAt.getTime() <= now.getTime();
}

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 20;

/**
 * An option's stable public id. sha1 of the option's text, which is what
 * discourse-poll used — so a poll migrated from the old tables keeps the same
 * digests and an in-flight client's `current_user_votes` still match.
 */
export function optionDigest(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/**
 * An option's rendered HTML. `PollDisplay.tsx` puts it through
 * `dangerouslySetInnerHTML`, so it must be sanitised — `renderMarkdown` is the
 * one place that happens. An option is a single line, so the wrapping
 * paragraph markdown-it adds is unwrapped: a `<p>` inside the option row makes
 * it a block and breaks the bar layout.
 */
export function renderOption(text: string): string {
  const html = renderMarkdown(text, { imagesAsWords: true });
  const single = /^<p>([\s\S]*)<\/p>$/.exec(html);
  return single && !single[1]!.includes("<p>") ? single[1]! : html;
}
