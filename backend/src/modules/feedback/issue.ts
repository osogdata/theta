import { config } from "../../config.ts";
import { readStoredFile } from "./attachments.ts";
import type { LinearClient } from "./linear.ts";

/**
 * WHAT A FEEDBACK SUBMISSION LOOKS LIKE AS A LINEAR ISSUE
 *
 * A port of `buildDescription` / `copyToLinear` / `danishDateTime` out of
 * `src/routes/admin-feedback.ts`, unchanged in behaviour except where ruling
 * O-21 forced a change (see below). It takes ALREADY RESOLVED attachment
 * sources rather than a database row, so nothing here reads a table and the
 * route stays the only place that does.
 *
 * WHY ATTACHMENTS ARE COPIED RATHER THAN LINKED
 * `modules/feedback/linear.ts` argues it in full: a Theta media URL needs a
 * Theta session, and a feedback attachment is PROTECTED tier (its reference is
 * not a group), so an issue whose screenshots 404 for whoever picks it up is
 * an issue without screenshots. The bytes go to Linear's own asset store.
 *
 * An attachment that will not copy DEGRADES to naming its url instead of
 * failing the issue: `uploadFile` already returns null rather than throwing,
 * and an issue with one broken image link is still worth having. That is the
 * one place in this file where a failure is swallowed, and it is deliberate.
 *
 * `@username` IS GONE FROM THE BODY — RULING O-21/O-22
 * The plugin wrote `**Fra:** Navn (@handle)` and titled the issue
 * `Feedback fra @handle`. `users.username` left the wire, left the login
 * path and is now DROPPED from the database (drizzle/0023), so a Linear
 * description built from it would name a column that does not exist — and the
 * handle was an opaque generated number for every real account anyway
 * (`10177`, `10180`).
 *
 * The replacement is the DISPLAY NAME and the USER ID, which is what every
 * other v1 surface addresses a person by and what an engineer picking the
 * issue up can paste into `/profil/{id}`.
 */

/** Danish long date in Copenhagen time, as the plugin's `strftime` produced. */
export function danishDateTime(at: Date): string {
  const zone = config().THETA_LOCAL_TIME_ZONE;
  const date = new Intl.DateTimeFormat("da-DK", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: zone,
  }).format(at);
  const time = new Intl.DateTimeFormat("da-DK", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: zone,
  }).format(at);
  return `${date} kl. ${time}`;
}

/** One attachment, already resolved to a storage url by the route. */
export interface AttachmentSource {
  /** `/uploads/…`. `readStoredFile` refuses anything else. */
  url: string;
  filename: string | null;
  contentType: string | null;
}

export interface FeedbackIssueSource {
  /** `users.name`, or `null` when the account has been erased. */
  authorName: string | null;
  /** `feedbacks.user_id`. Account deletion removes the feedback (0210); `null` only on rows from before that. */
  authorId: number | null;
  createdAt: Date;
  message: string | null;
  transcript: string | null;
  /** What the member consented to send about their client (OSO-794). */
  clientInfo: string | null;
  /** In the order they were attached. */
  images: AttachmentSource[];
  voice: AttachmentSource | null;
}

/**
 * How the submitter is named in the issue.
 *
 * `Bruger {id}` is the same last-resort `displayName()` uses for a row with no
 * name, so one person is labelled identically in the product and in the
 * tracker. `ukendt` is reserved for the row whose author is genuinely gone.
 */
function who(source: FeedbackIssueSource): string {
  const name = source.authorName?.trim();
  if (name) return name;
  if (source.authorId != null) return `Bruger ${source.authorId}`;
  return "ukendt";
}

export function issueTitle(source: FeedbackIssueSource): string {
  return `Feedback fra ${who(source)}`;
}

export async function buildIssueDescription(
  source: FeedbackIssueSource,
  client: LinearClient,
): Promise<string> {
  const lines: string[] = [
    source.authorId == null
      ? `**Fra:** ${who(source)}`
      : `**Fra:** ${who(source)} (bruger ${source.authorId})`,
    `**Sendt:** ${danishDateTime(source.createdAt)}`,
    ...(source.clientInfo ? [`**Enhed:** ${source.clientInfo}`] : []),
    "",
  ];

  if (source.message) lines.push(source.message);

  let index = 0;
  for (const image of source.images) {
    index += 1;
    const label = `billede-${index}`;
    const asset = await copyToLinear(image, client, label);
    lines.push("", asset ? `![${label}](${asset})` : `Billede: ${image.url}`);
  }

  if (source.voice) {
    const asset = await copyToLinear(source.voice, client, "stemmebesked");
    lines.push("", `🎙️ Stemmebesked: ${asset ?? source.voice.url}`);

    /**
     * The only part of a voice memo a reader can search or skim. Without it
     * the issue is an audio link and nothing else — which is why
     * `POST …/transcribe` is worth running BEFORE `POST …/linear-issue`, and
     * why the two operations are ordered that way on the triage screen.
     */
    if (source.transcript) {
      lines.push("", "**Transskribering:**", "", source.transcript);
    }
  }

  return lines.join("\n");
}

async function copyToLinear(
  attachment: AttachmentSource,
  client: LinearClient,
  fallbackName: string,
): Promise<string | null> {
  const file = await readStoredFile(attachment);
  if (!file) return null;
  return client.uploadFile({
    filename: file.filename || fallbackName,
    contentType: file.contentType ?? "application/octet-stream",
    data: file.data,
  });
}
