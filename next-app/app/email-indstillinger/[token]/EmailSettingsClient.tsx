"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { isThetaError } from "@theta/api-client";
import { CenteredCard } from "@/components/CenteredCard";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import {
  useEmailPreferences,
  useUnsubscribeAllEmails,
  useUpdateEmailPreferences,
  type EmailPreferences,
} from "@/lib/hooks/useEmailPreferences";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsNotifications";
import mc from "@/lib/i18n/messages/common";
import { Loader } from "@/components/ui/Loading";

type T = (typeof m)["da"];

/** The email column of `/indstillinger/notifikationer`, in its order and words. */
const ROWS: [keyof EmailPreferences, keyof T, keyof T | null][] = [
  ["emailActivity", "activity", "activityHint"],
  ["emailReactions", "reactions", "reactionsHint"],
  ["emailMentions", "mentions", "mentionsHint"],
  ["emailMessages", "messages", "messagesHint"],
  ["emailPosts", "posts", "postsHint"],
  ["emailGroups", "groups", "groupsHint"],
  // Its hint points at the per-group settings, which this page does not have.
  ["emailEvents", "events", null],
  ["emailModeration", "moderation", "moderationHint"],
  ["emailInvites", "invites", "invitesHint"],
  ["dailyDigest", "digestHeading", "digestHint"],
  ["emailNews", "newsToggle", "newsHint"],
];

/**
 * THE SIGNED LINK FROM A NOTIFICATION MAIL (OSO-924): the member's email
 * switches without a login, and a button that turns them all off. The token
 * in the path is the credential and opens nothing else — no name, no address,
 * no push settings — so the page shows nothing else either.
 */
export default function EmailSettingsClient() {
  const t = useT(m);
  const tc = useT(mc);
  const { token } = useParams<{ token: string }>();
  useTitle(t.emailNotifications);

  const prefs = useEmailPreferences(token);
  const update = useUpdateEmailPreferences(token);
  const allOff = useUnsubscribeAllEmails(token);

  // Only a 404 means the link itself is bad; anything else is worth a retry.
  if (prefs.isLoadingError && !isThetaError(prefs.error, "notFound")) {
    return (
      <CenteredCard title={t.emailNotifications}>
        {tc.somethingWentWrongTryAgain}
      </CenteredCard>
    );
  }
  if (prefs.isLoadingError) {
    return (
      <CenteredCard title={t.emailNotifications}>
        <p className="text-sm text-foreground mb-4">{t.linkInvalid}</p>
        <Link
          href="/login?redirect=/indstillinger/notifikationer"
          className="text-sm font-medium text-primary underline underline-offset-2"
        >
          {tc.signIn}
        </Link>
      </CenteredCard>
    );
  }

  if (!prefs.data) return <CenteredCard title={t.emailNotifications}><Loader fill={false} /></CenteredCard>;
  const data = prefs.data;

  return (
    <CenteredCard>
      <h1 className="text-xl font-semibold text-foreground mb-4">{t.emailNotifications}</h1>
      <div className="divide-y divide-muted">
        {ROWS.map(([field, title, hint]) => (
          <div key={field} className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <p id={`${field}-label`} className="text-sm font-medium text-foreground">
                {t[title] as string}
              </p>
              {hint && (
                <p id={`${field}-hint`} className="text-xs text-muted-foreground">
                  {t[hint] as string}
                </p>
              )}
            </div>
            <Switch
              checked={data[field]}
              onChange={(v) => update.mutate({ [field]: v })}
              // News mail is consent, and this link can be forwarded: it may
              // turn it off (the API refuses `true` here), not on.
              disabled={field === "emailNews" && !data[field]}
              aria-labelledby={`${field}-label`}
              aria-describedby={hint ? `${field}-hint` : undefined}
            />
          </div>
        ))}
      </div>

      <Button
        variant="outline"
        className="w-full mt-6"
        onClick={() => allOff.mutate()}
      >
        {t.allEmailsOff}
      </Button>
      <p role="status" className="text-sm text-foreground mt-3">
        {/* Until a toggle is touched after it. */}
        {allOff.isSuccess && allOff.submittedAt > update.submittedAt ? t.allEmailsOffDone : ""}
      </p>
      {(update.isError || allOff.isError) && (
        <p role="alert" className="text-sm text-destructive mt-3">
          {tc.somethingWentWrongTryAgain}
        </p>
      )}
      <p className="text-xs text-muted-foreground mt-4">{t.accountMailNote}</p>
    </CenteredCard>
  );
}
