"use client";

import { useState } from "react";
import { AdminCard as Card, AdminExperimentsLoading } from "@/components/AdminSection";
import { LoadGate } from "@/components/ui/Loading";
import { PageHeader } from "@/components/ui/PageHeader";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useGroupFeatures, useSetGroupFeature } from "@/lib/hooks/useGroupFeatures";
import {
  useSetUserFeature,
  useUserFeatures,
  useUserLookup,
  type AdminUserLookup,
  type UserFeature,
} from "@/experiments/useUserFeatures";
import { useSetCanInvite, useSetDmStrangersRevoked, useSetReviewAccount } from "@/lib/hooks/useAdminUserInvites";
import { useTitle } from "@/lib/hooks/useTitle";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/admin";
import common from "@/lib/i18n/messages/common";
import { ThetaError } from "@theta/api-client";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";

/**
 * `/admin/experiments`: the experiments, per group and per person — their own
 * page in the administration's menu, beside Dashboard and Feedback log.
 */
export default function AdminExperimentsPage() {
  const t = useT(m);
  useTitle(t.experimentsPageTitle);
  const { data: me, isLoading } = useMe();

  if (isLoading) return <AdminExperimentsLoading />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }
  return (
    <div className="pb-6">
      <PageHeader title={t.navExperiments} as="h2" className={PHONE_HIDDEN_TITLE} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <GroupFeatures />
        <UserExperiments />
      </div>
    </div>
  );
}

/** The group experiments, in the order the card lists them. */
const GROUP_FEATURE_TEXT = [
  { feature: "group_bots", label: "groupBots", intro: "groupBotsIntro" },
  // OSO-1016 — see experiments/messenger-import/README.md.
  { feature: "messenger_import", label: "messengerImport", intro: "messengerImportIntro" },
  // Bob, the group's feta: see experiments/bob/README.md.
  { feature: "bob", label: "bobFeature", intro: "bobFeatureIntro" },
] as const;

/**
 * Turn an experiment on for one group.
 *
 * A LOOKUP RATHER THAN A LIST, because the flag is per-group and there are
 * tens of thousands of groups: a page that listed them all to find the three
 * in an experiment would be the wrong shape. You address the group the way
 * every other route does, by id or slug.
 *
 * The read is deliberately not run until a group is submitted — `/admin` opens
 * for every site admin, and firing a lookup for the empty string on every
 * visit would be a round trip earning a 404.
 */
function GroupFeatures() {
  const [input, setInput] = useState("");
  const [ref, setRef] = useState("");
  const { data, isLoading, isError } = useGroupFeatures(ref);
  const setFeature = useSetGroupFeature(ref);
  const t = useT(m);

  const isOn = (feature: string) =>
    data?.features.find((f) => f.feature === feature)?.enabled ?? false;

  return (
    <Card
      title={t.experimentsTitle}
      subtitle={t.experimentsIntro}
    >
      <form
        className="flex gap-2 items-end flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          setRef(input.trim());
        }}
      >
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs text-muted-foreground mb-1" htmlFor="feature-group">
            {t.groupRefLabel}
          </label>
          <Input
            id="feature-group"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t.groupRefPlaceholder}
          />
        </div>
        <Button type="submit" disabled={input.trim().length === 0}>
          {t.lookUp}
        </Button>
      </form>

      {/* What it found fades in when it came after a wait (2026-10-23). */}
      {ref && (
        <LoadGate ready={!isLoading} fill={false}>
          {() => (
            <>
              {isError && (
                <p className="text-sm text-destructive mt-4" role="alert">
                  {t.noSuchGroup}
                </p>
              )}

              {data &&
                GROUP_FEATURE_TEXT.map(({ feature, label, intro }) => (
                  <div key={feature} className="mt-4 flex items-center justify-between gap-4 border-t border-border pt-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{t[label]}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{t[intro]}</p>
                    </div>
                    <Button
                      type="button"
                      variant={isOn(feature) ? "secondary" : "primary"}
                      disabled={setFeature.isPending}
                      onClick={() => setFeature.mutate({ feature, enabled: !isOn(feature) })}
                    >
                      {isOn(feature) ? t.turnOff : t.turnOn}
                    </Button>
                  </div>
                ))}
            </>
          )}
        </LoadGate>
      )}
    </Card>
  );
}

/** Which messages name each experiment. A new `UserFeature` fails `tsc` here. */
const USER_FEATURE_TEXT = {
  news: { label: "newsFeature", intro: "newsFeatureIntro" },
  channels: { label: "channelsFeature", intro: "channelsFeatureIntro" },
  calls: { label: "callsFeature", intro: "callsFeatureIntro" },
  organisations: { label: "organisationsFeature", intro: "organisationsFeatureIntro" },
} as const satisfies Record<UserFeature, { label: keyof (typeof m)["da"]; intro: keyof (typeof m)["da"] }>;

/**
 * Grant an experiment to one person (OSO-856) — `GroupFeatures`' twin, and a
 * lookup for the same reason: the grant is per person, and you address the
 * person by email or id.
 */
function UserExperiments() {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const lookup = useUserLookup(query);
  const user = lookup.data;
  const features = useUserFeatures(user?.id);
  const t = useT(m);
  const tc = useT(common);
  // `isLoadingError`, not `isError`: a failed background refetch keeps the
  // rows on screen, and an error line under them would contradict them.
  const loadError = lookup.isLoadingError
    ? lookup.error
    : features.isLoadingError
      ? features.error
      : null;

  return (
    <Card title={t.userExperimentsTitle} subtitle={t.userExperimentsIntro}>
      <form
        className="flex gap-2 items-end flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs text-muted-foreground mb-1" htmlFor="feature-user">
            {t.userRefLabel}
          </label>
          <Input
            id="feature-user"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t.userRefPlaceholder}
          />
        </div>
        <Button type="submit" disabled={input.trim().length === 0}>
          {t.lookUp}
        </Button>
      </form>

      {query && (
        <LoadGate ready={!lookup.isLoading && !features.isLoading} fill={false}>
          {() => (
            <>
              {loadError != null && (
                <p className="text-sm text-destructive mt-4" role="alert">
                  {/* Only a 404 is "nobody by that email or id". */}
                  {loadError instanceof ThetaError && loadError.status === 404
                    ? t.noSuchUser
                    : tc.somethingWentWrong}
                </p>
              )}

              {user && features.data && (
                <div className="mt-4 border-t border-border pt-4 space-y-4">
                  <p className="text-sm text-foreground">
                    <span className="font-medium">{user.name}</span>{" "}
                    <span className="text-muted-foreground">{user.email}</span>
                  </p>
                  <UserInvites user={user} />
                  <UserReviewAccount user={user} />
                  <UserStrangersRevoked user={user} />
                  <h4 className="text-sm font-semibold text-foreground">{t.experimentsHeading}</h4>
                  {features.data.features.map(({ feature, enabled }) => (
                    <UserFeatureRow key={feature} userId={user.id} feature={feature} enabled={enabled} />
                  ))}
                </div>
              )}
            </>
          )}
        </LoadGate>
      )}
    </Card>
  );
}

/**
 * WHO BROUGHT THEM IN, WHOM THEY BROUGHT, AND THE KILL SWITCH (OSO-454, spec
 * §3.6). Off, every live personal link of theirs stops working at once and
 * they cannot make another; the people already in stay in.
 */
function UserInvites({ user }: { user: AdminUserLookup }) {
  const t = useT(m);
  const setCanInvite = useSetCanInvite(user.id);
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold text-foreground">{t.invitesHeading}</h4>
      <p className="text-sm text-muted-foreground">
        {user.invitedBy ? t.invitedBy(user.invitedBy.name ?? "") : t.notInvited}
        {" · "}
        {t.invitedCount(user.invitedCount)}
      </p>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{t.canInvite}</p>
          <p className="text-xs text-muted-foreground mt-0.5">{t.canInviteHint}</p>
        </div>
        <Button
          type="button"
          variant={user.canInvite ? "secondary" : "primary"}
          // The review account cannot invite (the server says 409).
          disabled={setCanInvite.isPending || user.reviewAccount}
          aria-label={t.canInviteToggle(user.canInvite)}
          onClick={() => setCanInvite.mutate(!user.canInvite)}
        >
          {user.canInvite ? t.turnOff : t.turnOn}
        </Button>
      </div>
    </section>
  );
}

/** The app-store review account stays in the groups it is in (drizzle/0112). */
function UserReviewAccount({ user }: { user: AdminUserLookup }) {
  const t = useT(m);
  const setReviewAccount = useSetReviewAccount(user.id);
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{t.reviewAccount}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{t.reviewAccountHint}</p>
      </div>
      <Button
        type="button"
        variant={user.reviewAccount ? "secondary" : "primary"}
        disabled={setReviewAccount.isPending}
        aria-label={t.reviewAccountToggle(user.reviewAccount)}
        onClick={() => setReviewAccount.mutate(!user.reviewAccount)}
      >
        {user.reviewAccount ? t.turnOff : t.turnOn}
      </Button>
    </div>
  );
}

/** "Må ikke skrive til fremmede" (OSO-1341), also switched from the report queue. */
function UserStrangersRevoked({ user }: { user: AdminUserLookup }) {
  const t = useT(m);
  const setRevoked = useSetDmStrangersRevoked(user.id);
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{t.strangersRevoked}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{t.strangersRevokedHint(user.name)}</p>
      </div>
      <Button
        type="button"
        variant={user.dmStrangersRevoked ? "secondary" : "primary"}
        disabled={setRevoked.isPending}
        aria-label={t.strangersRevokedToggle(user.dmStrangersRevoked)}
        onClick={() => setRevoked.mutate(!user.dmStrangersRevoked)}
      >
        {user.dmStrangersRevoked ? t.turnOff : t.turnOn}
      </Button>
    </div>
  );
}

function UserFeatureRow({
  userId,
  feature,
  enabled,
}: {
  userId: number;
  feature: UserFeature;
  enabled: boolean;
}) {
  const setFeature = useSetUserFeature(userId);
  const t = useT(m);
  const text = USER_FEATURE_TEXT[feature];

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{t[text.label]}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{t[text.intro]}</p>
      </div>
      <Button
        type="button"
        variant={enabled ? "secondary" : "primary"}
        disabled={setFeature.isPending}
        onClick={() => setFeature.mutate({ feature, enabled: !enabled })}
      >
        {enabled ? t.revoke : t.grant}
      </Button>
    </div>
  );
}
