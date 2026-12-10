"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { isThetaError, ThetaError } from "@theta/api-client";
import { AdminCard as Card, AdminUsersLoading } from "@/components/AdminSection";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { LoadGate, Loader } from "@/components/ui/Loading";
import { Notice } from "@/components/ui/Notice";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { useUserLookup, type AdminUserLookup } from "@/experiments/useUserFeatures";
import {
  useDeleteUser,
  useLiftSuspension,
  useSuspendUser,
  useUserDeletionPreview,
  type SuspensionLength,
} from "@/lib/hooks/useAdminUserActions";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { formatShortDateTime, THETA_TIME_ZONE } from "@/lib/dates";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/admin";
import common from "@/lib/i18n/messages/common";

/**
 * `/admin/brugere`: a platform admin looks a person up by email or id and
 * suspends or deletes their account. `?id=` looks the person up at once: a
 * reported group's admin on /admin/reports links here so. Never a platform admin's, never your own:
 * the server refuses both (409), and the page does not offer them.
 */
export default function AdminUsersPage() {
  const t = useT(m);
  useTitle(t.usersPageTitle);
  const { data: me, isLoading } = useMe();

  if (isLoading) return <AdminUsersLoading />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }
  return (
    <div className="pb-6 max-w-2xl">
      <PageHeader title={t.navUsers} as="h2" className={PHONE_HIDDEN_TITLE} />
      <UserAccount myId={me.id} />
    </div>
  );
}

function UserAccount({ myId }: { myId: number }) {
  const t = useT(m);
  const tc = useT(common);
  const fromUrl = useSearchParams()?.get("id")?.trim() ?? "";
  const [input, setInput] = useState(fromUrl);
  const [query, setQuery] = useState(fromUrl);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const lookup = useUserLookup(query);
  const user = lookup.data;

  return (
    <Card title={t.usersTitle} subtitle={t.usersIntro}>
      <form
        className="flex gap-2 items-end flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          setDeletedName(null);
          setQuery(input.trim());
        }}
      >
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs text-muted-foreground mb-1" htmlFor="admin-user">
            {t.userRefLabel}
          </label>
          <Input
            id="admin-user"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t.userRefPlaceholder}
          />
        </div>
        <Button type="submit" disabled={input.trim().length === 0}>
          {t.lookUp}
        </Button>
      </form>

      {deletedName != null && (
        <Notice tone="success" role="status" className="mt-4">
          {t.deleted(deletedName)}
        </Notice>
      )}

      {query && deletedName == null && (
        <LoadGate ready={!lookup.isLoading} fill={false}>
          {() => (
            <>
              {lookup.isLoadingError && (
                <p className="text-sm text-destructive mt-4" role="alert">
                  {lookup.error instanceof ThetaError && lookup.error.status === 404
                    ? t.noSuchUser
                    : tc.somethingWentWrong}
                </p>
              )}
              {user && (
                <PersonCard
                  user={user}
                  isMe={user.id === myId}
                  onDeleted={() => {
                    setDeletedName(user.name);
                    setQuery("");
                  }}
                />
              )}
            </>
          )}
        </LoadGate>
      )}
    </Card>
  );
}

function PersonCard({
  user,
  isMe,
  onDeleted,
}: {
  user: AdminUserLookup;
  isMe: boolean;
  onDeleted: () => void;
}) {
  const t = useT(m);
  const locale = useLocale();
  const status =
    user.suspension == null
      ? t.userActive
      : user.suspension.until == null
        ? t.userSuspendedUntilLifted
        : t.userSuspendedUntil(formatShortDateTime(user.suspension.until, locale, THETA_TIME_ZONE));
  const actionable = !user.siteAdmin && !isMe;

  return (
    <div className="mt-4 border-t border-border pt-4 space-y-4">
      <div>
        <p className="text-sm text-foreground">
          <span className="font-medium">{user.name}</span>{" "}
          <span className="text-muted-foreground">{user.email}</span>
        </p>
        <p className="text-sm text-foreground mt-1">
          <span className="text-muted-foreground">{t.userStatus}: </span>
          {status}
        </p>
      </div>
      {isMe ? (
        <p className="text-sm text-muted-foreground">{t.userIsYou}</p>
      ) : user.siteAdmin ? (
        <p className="text-sm text-muted-foreground">{t.userIsSiteAdmin}</p>
      ) : null}
      {actionable && (
        <>
          <Suspension user={user} />
          <Deletion user={user} onDeleted={onDeleted} />
        </>
      )}
    </div>
  );
}

const LENGTHS = [
  { value: "7d", label: "suspend7d" },
  { value: "30d", label: "suspend30d" },
  { value: "untilLifted", label: "suspendUntilLifted" },
] as const satisfies readonly { value: SuspensionLength; label: keyof (typeof m)["da"] }[];

function Suspension({ user }: { user: AdminUserLookup }) {
  const t = useT(m);
  const tc = useT(common);
  const [length, setLength] = useState<SuspensionLength>("7d");
  const suspend = useSuspendUser(user.id);
  const lift = useLiftSuspension(user.id);
  const error = suspend.error ?? lift.error;
  const done = suspend.isSuccess ? t.suspended : lift.isSuccess ? t.lifted : null;

  return (
    <section className="space-y-2" aria-labelledby="admin-user-suspend">
      <h4 id="admin-user-suspend" className="text-sm font-semibold text-foreground">
        {t.suspendHeading}
      </h4>
      <p className="text-xs text-muted-foreground">{t.suspendHint}</p>
      <form
        className="flex gap-2 items-end flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          lift.reset();
          suspend.mutate(length);
        }}
      >
        <div className="min-w-[180px]">
          <label className="block text-xs text-muted-foreground mb-1" htmlFor="admin-user-length">
            {t.suspendLength}
          </label>
          <Select
            id="admin-user-length"
            value={length}
            onChange={(e) => setLength(e.target.value as SuspensionLength)}
          >
            {LENGTHS.map(({ value, label }) => (
              <option key={value} value={value}>
                {t[label]}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="destructive" disabled={suspend.isPending || lift.isPending}>
          {t.suspendButton}
        </Button>
        {user.suspension != null && (
          <Button
            type="button"
            variant="outline"
            disabled={suspend.isPending || lift.isPending}
            onClick={() => {
              suspend.reset();
              lift.mutate();
            }}
          >
            {t.liftSuspension}
          </Button>
        )}
      </form>
      {done && (
        <Notice tone="success" role="status">
          {done}
        </Notice>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {isThetaError(error) ? error.message : tc.somethingWentWrong}
        </p>
      )}
    </section>
  );
}

function Deletion({ user, onDeleted }: { user: AdminUserLookup; onDeleted: () => void }) {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-2" aria-labelledby="admin-user-delete">
      <h4 id="admin-user-delete" className="text-sm font-semibold text-foreground">
        {t.deleteHeading}
      </h4>
      <p className="text-xs text-muted-foreground">{t.deleteHint}</p>
      <Button type="button" variant="destructive" onClick={() => setOpen(true)}>
        {t.deleteOpen}
      </Button>
      {open && <DeleteUserDialog user={user} onClose={() => setOpen(false)} onDeleted={onDeleted} />}
    </section>
  );
}

/**
 * THE CONFIRMATION: what goes, from `GET /admin/users/{id}/deletion-preview`,
 * and the person's name typed out before the button wakes. A sole group admin
 * is refused up front, as the server would refuse it (409 lastAdmin).
 */
function DeleteUserDialog({
  user,
  onClose,
  onDeleted,
}: {
  user: AdminUserLookup;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const preview = useUserDeletionPreview(user.id);
  const remove = useDeleteUser(user.id);
  const [typed, setTyped] = useState("");
  const data = preview.data;
  const blocked = !!data && data.soleAdminGroups.length > 0;
  const nameMatches = typed.trim().toLocaleLowerCase() === user.name.trim().toLocaleLowerCase();
  const canDelete = !!data && !blocked && nameMatches && !remove.isPending;

  return (
    <Dialog open onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.deleteTitle(user.name)}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4 text-sm text-foreground">
        {preview.isLoading && <Loader fill={false} className="py-6" />}
        {preview.isError && (
          <p className="text-destructive" role="alert">
            {t.deletePreviewFailed}
          </p>
        )}
        {data && blocked && (
          <div className="px-4 py-3 rounded-control bg-destructive-muted border border-destructive/30 text-destructive-muted-foreground space-y-2">
            <p>{t.deleteBlocked}</p>
            <ul className="list-disc pl-5">
              {data.soleAdminGroups.map((g) => (
                <li key={g.id}>{g.name}</li>
              ))}
            </ul>
          </div>
        )}
        {data && !blocked && (
          <>
            <p className="font-medium">{t.deleteImmediate}</p>
            <ul className="list-disc pl-5 space-y-1 text-muted-foreground">
              <li>{t.deletePostsAndMessages(data.posts, data.messages)}</li>
              <li>{t.deleteDocumentsAndEvents(data.documents, data.events)}</li>
            </ul>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1" htmlFor="admin-user-confirm-name">
                {t.deleteTypeName(user.name)}
              </label>
              <Input
                id="admin-user-confirm-name"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
          </>
        )}
        {remove.error && (
          <p className="text-destructive" role="alert">
            {isThetaError(remove.error) ? remove.error.message : tc.somethingWentWrong}
          </p>
        )}
      </DialogBody>
      {!blocked && (
        <DialogFooter>
          <Button
            variant="destructive"
            disabled={!canDelete}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: () => {
                  onClose();
                  onDeleted();
                },
              })
            }
          >
            {remove.isPending ? t.deleting : t.deleteConfirm}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}
