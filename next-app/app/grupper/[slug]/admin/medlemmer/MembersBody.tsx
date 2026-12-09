"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useRouter, useSearchParams } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { useV1Members, useMemberActions, flatMembers, type Membership } from "@/lib/hooks/useMembers";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { memberCountLabel } from "@/lib/counts";
import { Input } from "@/components/ui/Input";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/groupsAdmin2";
import people from "@/lib/i18n/messages/dms";
import { AdminCard } from "@/components/GroupAdminFrame";
import { Loader, useLoadGate } from "@/components/ui/Loading";
import { MemberActionMenu, MemberSanctionDialog, canSanction, type MemberAction } from "@/components/MemberSanctions";

/**
 * EVERY CONTROL ON THIS PAGE IS A `can`, PER ROW
 *
 * The old page drew the role select and the sanction menu for everybody except
 * the viewer, and let the server refuse. `Membership.can` carries `changeRole`,
 * `ban` and `expel` from the predicates the four routes enforce (D11) — which
 * is stricter and truer in three places at once: a MODERATOR may not change
 * roles at all (§2.4 withholds it, and drizzle/0017's policy agrees), an
 * inherited parent admin has NO ROW so there is nothing to act on, and self is
 * false by construction rather than by an `isSelf` comparison here.
 *
 * A REASON IS NOW REQUIRED on both expel and ban. The legacy body had it
 * optional; §2.4 makes it mandatory because an expulsion with no stated reason
 * is the support ticket nobody can answer, so the field below is not
 * "(valgfrit)" any more and the confirm button waits for it.
 */

/**
 * `?status=all` IS FIVE POPULATIONS, AND THE LIST NOW SAYS SO — OSO-557
 *
 * The page asks for every status because an admin has to be able to see the
 * person they banned. It then drew all five in one undivided list, so an
 * invitation nobody had accepted sat between two members looking exactly like
 * one — and the total underneath, `group.memberCount`, counts `active` rows
 * and nothing else, which is why a list of five people could end on "3
 * medlemmer i alt".
 *
 * Three sections, and the count moves up beside the heading it counts. The
 * number itself is unchanged and still the group document's — the header, the
 * cards and `?sort=largest` all show that same figure, and a second count
 * derived here from the loaded rows would be a different one the moment a page
 * is still unfetched. It is HIDDEN WHILE SEARCHING, because a group total
 * against a filtered list is the same disagreement one screen further along.
 *
 * PENDING sits with INVITED. Neither is a member yet; the difference is who is
 * waiting for whom, which the chip says. Acting on an application is still the
 * queue's job (`../anmodninger`) — this list shows the applicant exists.
 */
const MEMBER_SECTIONS = [
  { key: "active", title: "activeMembers" },
  { key: "waiting", title: "sectionWaiting" },
  { key: "removed", title: "sectionRemoved" },
] as const satisfies readonly { key: string; title: keyof (typeof m)["da"] }[];

type SectionKey = (typeof MEMBER_SECTIONS)[number]["key"];

/**
 * Anything unrecognised counts as a member rather than vanishing: a row the
 * server sent and no section claimed would otherwise be dropped from a screen
 * whose whole job is showing every row.
 */
function sectionOf(member: Membership): SectionKey {
  if (member.status === "invited" || member.status === "pending") return "waiting";
  if (member.status === "banned" || member.status === "expelled") return "removed";
  return "active";
}

/**
 * The chip a NON-ACTIVE row wears in place of its role. A banned member's role
 * grants nothing (`canChangeRole` is false for them, server-side), so the slot
 * is better spent on the fact that explains why they are in the list at all.
 */
function statusBadge(
  member: Membership,
  t: (typeof m)["da"],
): { label: string; tone: "primary" | "warning" | "destructive" } | null {
  switch (member.status) {
    case "invited":
      return { label: t.statusInvited, tone: "primary" };
    case "pending":
      return { label: t.statusPending, tone: "warning" };
    case "expelled":
      return { label: t.statusExpelled, tone: "warning" };
    case "banned":
      return member.bannedUntil
        ? { label: t.statusSuspended, tone: "warning" }
        : { label: t.statusBanned, tone: "destructive" };
    case "active":
      // OSO-1105: still a member, so still in this section — the chip is
      // what says why they cannot be given a role right now.
      return member.suspendedUntil ? { label: t.statusSuspended, tone: "warning" } : null;
    default:
      // A status the enum grows later, spelled out raw. `sectionOf` files an
      // unknown one under Medlemmer so no row is ever dropped, and without
      // this it would sit there wearing an ordinary role chip — which is the
      // bug this screen was fixing, reintroduced silently.
      return { label: member.status, tone: "warning" };
  }
}


const ROLE_LABELS = {
  admin: "roleAdmin",
  moderator: "roleModerator",
  member: "roleMember",
} as const satisfies Record<Membership["role"], keyof (typeof m)["da"]>;

export function MembersBody({ slug }: { slug: string }) {
  const locale = useLocale();
  const t = useT(m);
  const searchParams = useSearchParams();
  const { data: group, isLoading } = useV1Group(slug);
  const router = useRouter();
  useTitle(group ? t.membersTitle(group.name) : undefined);

  // Seeded from ?search= so "Se medlem" in the spam queue lands on the
  // reported account instead of an unfiltered list.
  const [memberSearch, setMemberSearch] = useState(
    () => searchParams.get("search") ?? ""
  );
  const q = useDebounced(memberSearch.trim(), 250);
  // `?status=all` is MODERATOR-gated and 404s below that (D7) — which is why
  // this page is behind `can.moderate` and the public member grid is not.
  const membersQuery = useV1Members(slug, { q: q || undefined, status: "all", bots: "include" });
  const members = flatMembers(membersQuery.data);

  const [actionTarget, setActionTarget] = useState<{ member: Membership; action: MemberAction } | null>(null);

  const isAdmin = group?.can.moderate ?? false;

  useEffect(() => {
    if (!isLoading && group && !isAdmin) {
      router.replace(`/grupper/${slug}`);
    }
  }, [isLoading, group, isAdmin, router, slug]);

  const { changeRole } = useMemberActions(slug);

  // The card, its search and its export come with the first rows
  // (`AdminCard`); a search after that reloads only the rows, under their own
  // wait in the card.
  const rowsGate = useLoadGate(!membersQuery.isLoading);

  if (isLoading || !group) return null;
  if (!isAdmin) return null;

  return (
    <AdminCard title={t.membersAndRoles} ready={!membersQuery.isLoading}>
      <div className="p-4">
        <div className="flex items-center gap-2 mb-4">
          <Input
            value={memberSearch}
            onChange={(e) => setMemberSearch(e.target.value)}
            aria-label={t.searchMembersLabel}
            placeholder={t.searchMembers}
            className="w-full border border-border bg-surface rounded-lg px-4 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
          />
          {group.can.administer && (
            /* `text/csv`, ADMINS only, and the one collection in the surface
               that is not cursor-paged — half a spreadsheet is not a document. */
            <a
              href={`/api/v1/groups/${encodeURIComponent(slug)}/members/export`}
              download
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-foreground bg-muted rounded-lg hover:bg-surface-2 transition-colors shrink-0"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              {t.exportCsv}
            </a>
          )}
        </div>
        {!rowsGate.show && <Loader fill={false} />}
        <div className={rowsGate.fade ? "animate-arrive" : undefined}>
          {rowsGate.show &&
            MEMBER_SECTIONS.map((section) => {
            const rows = members.filter((member) => sectionOf(member) === section.key);
            /**
             * MEDLEMMER ALWAYS STANDS: it carries the count, which may not
             * disappear because a page happened to load no active row, and an
             * empty list has to be able to say it is empty rather than leaving
             * the screen blank under the search box.
             *
             * The other two stand while a further page could still bring
             * somebody. Non-active rows sort to the tail (`joined_at` is null
             * for an invitation, an application and an expulsion), so on a
             * long list they arrive LAST — and a missing heading would read as
             * "nobody is waiting", which is a claim the list cannot make until
             * it has been fetched to the end.
             */
            if (rows.length === 0 && section.key !== "active" && !membersQuery.hasNextPage) {
              return null;
            }
            return (
              <section key={section.key} className="mt-6 first-of-type:mt-0">
                <div className="flex items-baseline justify-between gap-3 mb-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                    {t[section.title]}
                  </h2>
                  {/* The group document's own count, beside the only section it
                      counts (D4 leaves a cursor-paged collection no `total`). */}
                  {section.key === "active" && q === "" && (
                    <span className="text-xs text-subtle-foreground">
                      {memberCountLabel(group.memberCount, locale)}
                    </span>
                  )}
                </div>
                <div className="divide-y divide-muted border-t border-muted">
                  {rows.length === 0 ? (
                    <p className="py-3 text-sm text-subtle-foreground">
                      {section.key !== "active"
                        ? t.showMoreForRest
                        : q === ""
                          ? t.noMembersYet
                          : t.noMembersMatch}
                    </p>
                  ) : (
                    rows.map((member) => (
                      <MemberRow
                        key={`${member.user.id}-${member.id ?? "inherited"}`}
                        member={member}
                        roleChangePending={changeRole.isPending}
                        onChangeRole={(role) =>
                          changeRole.mutate({ userId: member.user.id, role })
                        }
                        onAction={(action) => setActionTarget({ member, action })}
                      />
                    ))
                  )}
                </div>
              </section>
            );
          })}
          {membersQuery.hasNextPage && (
            <button
              type="button"
              onClick={() => membersQuery.fetchNextPage()}
              disabled={membersQuery.isFetchingNextPage}
              className="w-full py-3 text-sm text-primary hover:underline disabled:opacity-50"
            >
              {membersQuery.isFetchingNextPage ? t.loading : t.showMore}
            </button>
          )}
        </div>
      </div>

      {actionTarget && (
        <MemberSanctionDialog
          slug={slug}
          member={actionTarget.member}
          action={actionTarget.action}
          onClose={() => setActionTarget(null)}
        />
      )}
    </AdminCard>
  );
}

function MemberRow({
  member,
  roleChangePending,
  onChangeRole,
  onAction,
}: {
  member: Membership;
  roleChangePending: boolean;
  onChangeRole: (role: Membership["role"]) => void;
  onAction: (action: MemberAction) => void;
}) {
  const locale = useLocale();
  const t = useT(m);
  const tp = useT(people);
  // A member without a name still has one to read out: "Rolle for Ukendt", never "Rolle for ".
  const name = member.user.name ?? tp.unknownPerson;
  const status = statusBadge(member, t);
  const until = member.suspendedUntil ?? member.bannedUntil;
  const note = member.suspensionReason ?? member.banReason;

  return (
    <div className="py-3">
      <div className="flex items-center gap-3">
        <Link href={`/profil/${member.user.id}`}>
          <Avatar url={member.user.avatar.medium} name={member.user.name ?? ""} />
        </Link>
        <div className="flex-1 min-w-0">
          <Link
            href={`/profil/${member.user.id}`}
            className="font-medium text-sm text-foreground truncate hover:underline block"
          >
            {name}
          </Link>
          {/* The chip says WHAT happened; this line says until when — the one
              thing about a suspension the chip cannot carry. */}
          {until && (
            <p className="text-xs text-warning-muted-foreground">
              {t.bannedUntil(new Date(until).toLocaleDateString(INTL_TAG[locale]))}
            </p>
          )}
          {/* OSO-1495: a sub-group's invitation brought them in, past this
              group's own gate. The server sends it to moderators only. */}
          {member.joinedVia && (
            <p className="text-xs text-muted-foreground truncate">
              {t.joinedVia(member.joinedVia.group.name, member.joinedVia.invitedBy?.name ?? null)}
            </p>
          )}
          {/* Only somebody who may act on the row is shown the note a
              moderator wrote on it. */}
          {note && <p className="text-xs text-subtle-foreground truncate">{note}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* NO ROLE CONTROL FOR THE BOT, and this is the complaint that had
              the bot hidden from the member list entirely (drizzle/0045,
              reversed by 0047). A bot's role is not a thing to change here —
              it is enable/disable/persona on the group's bot page — so
              offering the dropdown was offering a change that is not made
              here. It is listed, with its badge, and the control is simply not
              drawn. */}
          {member.user.isBot ? (
            <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
              {t.bot}
            </span>
          ) : member.can.changeRole ? (
            <select
              value={member.role}
              onChange={(e) => onChangeRole(e.target.value as Membership["role"])}
              aria-label={t.roleFor(name)}
              disabled={roleChangePending}
              className="text-sm rounded-lg border border-border-strong bg-surface px-2 py-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent disabled:opacity-50"
            >
              <option value="member">{t.roleMember}</option>
              <option value="moderator">{t.roleModerator}</option>
              <option value="admin">{t.roleAdmin}</option>
            </select>
          ) : (
            <Badge tone={status ? status.tone : "neutral"}>
              {status ? status.label : t[ROLE_LABELS[member.role]]}
            </Badge>
          )}
          {canSanction(member.can) && (
            <MemberActionMenu name={name} can={member.can} onAction={onAction} />
          )}
        </div>
      </div>
    </div>
  );
}

