"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { GroupDescription } from "@/components/GroupDescription";
import { GroupInitial } from "@/components/GroupInitial";
import { Button } from "@/components/ui/Button";
import { MessagesIcon } from "@/components/HeaderIcons";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/invitations";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * THE GROUP INVITATION PAGES, UNDER THE SITE'S TOP BAR (2026-12-02).
 *
 * With open sign-up the two group invitations — a personal one,
 * `/invitationer/[token]`, and the open link, `/invitationer/link/[token]` —
 * stand under the ordinary header, which says who you are signed in as (or
 * offers "Opret konto" and "Log ind"), so the page no longer does. No card and
 * no ident: the header carries the mark. Figma: "Theta — Updates", 427:15814 …
 * 427:16115.
 *
 * `InvitationShell` is the page's column, for every state of both pages, so a
 * loading page and the loaded one are the same element and nothing jumps.
 */
export function InvitationShell({ children, title }: { children: ReactNode; title?: string }) {
  return (
    // The header is 4rem; the column centres in what is left of the screen.
    <div className="min-h-[calc(100dvh-4rem)] flex flex-col items-center justify-center px-8 pt-10 pb-16 bg-background">
      <div className="w-full max-w-[338px] md:max-w-[400px] flex flex-col gap-8">
        {title && <h1 className="sr-only">{title}</h1>}
        {children}
      </div>
    </div>
  );
}

/** A state of the page that is a heading and a sentence: welcome, declined, already in, a dead link. */
export function InvitationMessage({ heading, children }: { heading: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 text-center">
      <h1 className={PAGE_TITLE}>{heading}</h1>
      {children && <p className="text-sm text-muted-foreground">{children}</p>}
    </div>
  );
}

/**
 * The group, as the invitation shows it: its square picture, "Du er blevet
 * inviteret til {gruppe}", who invited you, and what the group says about
 * itself (OSO-1233). `groupId` is the slug's number (OSO-883), for the tile a
 * group without a picture gets.
 */
export function InvitationHero({
  groupId,
  groupName,
  coverUrl,
  inviter,
  descriptionHtml,
  children,
}: {
  groupId: number;
  groupName: string;
  coverUrl: string | null | undefined;
  inviter: Inviter | null | undefined;
  descriptionHtml: string | null | undefined;
  /** Said under the description: the parents joining also joins (OSO-1495). */
  children?: ReactNode;
}) {
  const t = useT(m);
  return (
    <div className="flex flex-col items-center gap-4">
      {coverUrl ? (
        <img src={coverUrl} alt="" className="size-16 shrink-0 rounded-xl border border-border object-cover" />
      ) : (
        <GroupInitial id={Number.isFinite(groupId) ? groupId : 0} name={groupName} cover className="size-16 rounded-xl text-xl font-bold" />
      )}
      <div className="w-full flex flex-col gap-4">
        <InvitedTo name={groupName} inviter={inviter} />
        {descriptionHtml && (
          <GroupDescription name={groupName} html={descriptionHtml} className="text-sm font-normal text-foreground" />
        )}
        {children}
      </div>
    </div>
  );
}

/** "Du er blevet inviteret til {navn}" and who invited: the words of both heroes. */
function InvitedTo({ name, inviter }: { name: string; inviter: Inviter | null | undefined }) {
  const t = useT(m);
  return (
    <>
      <h1 className={`${PAGE_TITLE} text-center`}>
        {t.youAreInvitedTo}{" "}
        <br />
        {name}
      </h1>
      {inviter && (
        <p className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
          {t.invitedBy}{" "}
          <span className="inline-flex items-center gap-0.5 font-semibold text-foreground">
            <img src={inviter.avatar.small} alt="" className="size-4 rounded-full object-cover" />
            {inviter.name}
          </span>
        </p>
      )}
    </>
  );
}

type Inviter = { name: string; avatar: { small: string } };

/**
 * A GROUP CONVERSATION, as its invitation link shows it (OSO-1713): the
 * group's hero without the group's things: the Beskeder bubbles in the
 * picture's place and no description (a chat has neither to show a stranger,
 * D9), and the page says how many are in it as `children`.
 */
export function InvitationChatHero({
  chatName,
  inviter,
  children,
}: {
  /** "gruppesamtalen {navn}", or "en gruppesamtale" for one without. */
  chatName: string;
  inviter: Inviter | null | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-4">
      {/* Where a group shows its picture, a chat shows the speech bubbles of Beskeder: at a
          glance this is a group conversation, not a group (Niels). */}
      <div aria-hidden className="size-16 shrink-0 rounded-xl border border-border bg-muted flex items-center justify-center text-foreground">
        <MessagesIcon size={32} strokeWidth={1.75} />
      </div>
      <div className="w-full flex flex-col gap-4">
        <InvitedTo name={chatName} inviter={inviter} />
        {children}
      </div>
    </div>
  );
}

/**
 * "Gruppen kræver du er verificeret": shown to a signed-in reader who is not
 * verified while verification is required (OSO-1577). Accepting still works —
 * the join is kept until they are verified — this says so before they press.
 * The MitID chip goes to `/verificer` and back here.
 */
export function InvitationMitidAsk({ title }: { /** In place of "Gruppen kræver …": a chat's page says "Samtalen". */ title?: string }) {
  const t = useT(m);
  const here = usePathname();
  return (
    <div className="flex items-center gap-3 rounded-xl bg-highlight-muted pt-4 pr-3 pb-4 pl-4">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-foreground">{title ?? t.mitidRequiredTitle}</p>
        <p className="text-sm font-normal text-muted-foreground">{t.mitidRequiredBody}</p>
      </div>
      <Link
        href={`/verificer?return=${encodeURIComponent(here)}`}
        aria-label={t.mitidRequiredBody}
        className="shrink-0 flex items-center justify-center rounded-lg bg-background px-4 py-2 forced-colors:border forced-colors:border-[color:ButtonText]"
      >
        {/* MitID's own blue (#0060e6, as `MitidButton`): a brand colour, no token. */}
        <span
          aria-hidden
          className="block h-3 aspect-[606/159] bg-[#0060e6] [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:ButtonText]"
        />
      </Link>
    </div>
  );
}

/** The two ways in for a guest: sign in and come back, or make an account. */
export function InvitationGuestActions({ signInHref, signUpHref }: { signInHref: string; signUpHref: string }) {
  const t = useT(m);
  return (
    <div className="flex flex-col gap-4">
      <Button asChild size="lg" className={ACTION}>
        <Link href={signInHref}>{t.signInToTheta}</Link>
      </Button>
      <Button asChild size="lg" variant="secondary" className={ACTION}>
        <Link href={signUpHref}>{t.newToTheta}</Link>
      </Button>
    </div>
  );
}

/** Figma's Button/Medium: 44px, the width of the column, 14px. */
export const ACTION = "w-full text-sm";
