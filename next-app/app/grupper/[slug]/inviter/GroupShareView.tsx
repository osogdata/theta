"use client";

import { useId, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { Group } from "@theta/api-client";
import { GroupCard } from "@/components/GroupCard";
import { ShareButton } from "@/components/ShareButton";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useMe } from "@/lib/hooks/useConversations";
import { useCreateGroupInviteLink, useGroupInviteLink, useGroupInviteLinkUrl } from "@/lib/hooks/useInvites";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupShare";

// Only drawn when asked for: the encoder stays out of the page's bundle.
const QrDialog = dynamic(() => import("@/components/QrDialog").then((mod) => mod.QrDialog), { ssr: false });

/**
 * A GROUP'S SHARE VIEW (OSO-1555), `/grupper/<slug>/inviter`: the group's
 * card, its open invite link and every way to pass it on, on one phone
 * screen. Where the launch page (OSO-1554) lands a new group, and what the
 * group page's "Inviter folk" card opens. Admins only: the link is theirs.
 *
 * Inviting is the creator's own act now (Niels, 2026-11-18): Theta mails
 * nobody, so the page leads with the big "Del linket" (the phone's share
 * sheet, the clipboard on a desktop), then the link and a ready message to
 * copy, the QR code for a poster, and three tips.
 *
 * A group from the launch page has its link from birth. One without (an
 * older group, or an admin revoked it) gets a button to make one, not a link
 * made behind their back: revoking was somebody's decision.
 *
 * The message follows the link until the admin types in it; from then on it
 * is theirs (`edited`).
 */
export function GroupShareView({ group }: { group: Group }) {
  const t = useT(m);
  useTitle(t.title);

  return (
    <main className="min-h-dvh bg-ground">
      <div className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pt-8 pb-10">
        <header className="flex flex-col gap-1.5 px-1 text-center">
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight text-foreground">{t.title}</h1>
          <p className="text-foreground">{t.why}</p>
        </header>

        <GroupCard group={group} wrapName />

        {group.can.administer ? (
          <ShareTools group={group} />
        ) : (
          <p className="rounded-card border border-border bg-surface p-4 text-sm text-muted-foreground">{t.onlyAdmins}</p>
        )}

        {group.can.administer && <Tips />}

        <Button asChild variant="outline" size="lg" fullWidth>
          <Link href={`/grupper/${group.slug}`}>{t.goToGroup}</Link>
        </Button>
      </div>
    </main>
  );
}

function ShareTools({ group }: { group: Group }) {
  const t = useT(m);
  const ids = useId();
  const link = useGroupInviteLink(group.slug);
  const create = useCreateGroupInviteLink(group.slug);
  const minted = useGroupInviteLinkUrl(link.data?.id ?? null);
  const { statusOf, copy } = useCopyToClipboard();
  const [edited, setEdited] = useState<string | null>(null);
  const [showingQr, setShowingQr] = useState(false);
  const me = useMe().data;
  // Signed with the first name, as the old invitation mail was ("Mette Hansen" -> "Mette").
  const signer = (me?.firstName || me?.name || "").trim().split(/\s+/)[0] ?? "";

  const url = minted.data?.url ?? null;
  const failed = link.isError || create.isError || minted.isError;
  const missing = link.isSuccess && link.data === null;
  const text = edited ?? (url ? t.draft(group.name, url, signer) : "");

  const copyLabel = (key: string) =>
    statusOf(key) === "copied" ? t.copied : t.copy;

  if (missing) {
    return (
      <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <p className="text-sm text-foreground">{t.noLink}</p>
        {create.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t.linkFailed}
          </p>
        )}
        <Button type="button" size="lg" fullWidth disabled={create.isPending} onClick={() => create.mutate()}>
          {t.makeLink}
        </Button>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4">
      {url ? (
        <ShareButton label={t.share} title={group.name} url={url} variant="primary" size="lg" fullWidth />
      ) : (
        <Button type="button" size="lg" fullWidth disabled>
          {failed ? t.share : t.fetchingLink}
        </Button>
      )}
      {failed && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">
            {t.linkFailed}
          </p>
          {/* Both reads are `retry: false`, so nothing tries again by itself. */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => void (link.isError ? link.refetch() : minted.refetch())}
          >
            {t.retry}
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-link`} className="text-sm font-medium text-foreground">
          {t.linkLabel}
        </label>
        <div className="flex gap-2">
          <Input
            id={`${ids}-link`}
            readOnly
            value={url ?? ""}
            placeholder={failed ? "" : t.fetchingLink}
            onFocus={(e) => e.currentTarget.select()}
            className="h-11 min-w-0 flex-1 font-mono text-sm"
          />
          <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={!url} onClick={() => url && void copy(url, "link")}>
            {copyLabel("link")}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-text`} className="text-sm font-medium text-foreground">
          {t.textLabel}
        </label>
        <Textarea
          id={`${ids}-text`}
          rows={12}
          value={text}
          disabled={!url && edited == null}
          onChange={(e) => setEdited(e.target.value)}
          // 16px on a phone: a smaller field makes the browser zoom in.
          className="text-base sm:text-sm"
        />
        <Button type="button" variant="outline" className="min-h-11 self-start" disabled={!text.trim()} onClick={() => void copy(text, "text")}>
          {copyLabel("text")}
        </Button>
      </div>

      {(statusOf("link") === "failed" || statusOf("text") === "failed") && (
        <p role="alert" className="text-sm text-destructive">
          {t.copyFailed}
        </p>
      )}

      <Button type="button" variant="outline" size="lg" fullWidth disabled={!url} onClick={() => setShowingQr(true)}>
        <QrIcon />
        {t.qr}
      </Button>
      {url && showingQr && <QrDialog url={url} name={group.name} onClose={() => setShowingQr(false)} />}
    </section>
  );
}

function Tips() {
  const t = useT(m);
  const heading = useId();
  const tips = [
    [t.tip1Title, t.tip1],
    [t.tip2Title, t.tip2],
    [t.tip3Title, t.tip3],
  ] as const;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <h2 id={heading} className="text-[1.0625rem] font-semibold text-foreground">
        {t.tipsTitle}
      </h2>
      <ol className="flex flex-col gap-3">
        {tips.map(([title, body], i) => (
          <li key={title} className="flex gap-3">
            <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-muted text-sm font-semibold text-primary [.dark.high-contrast_&]:text-primary-muted-foreground">
              {i + 1}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold text-foreground">{title}</span>
              <span className="text-sm text-muted-foreground">{body}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function QrIcon() {
  return (
    <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3" />
    </svg>
  );
}
