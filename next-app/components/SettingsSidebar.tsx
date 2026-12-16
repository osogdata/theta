"use client";

import type { ReactNode } from "react";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useMyOrganisations } from "@/lib/hooks/useMyOrganisations";
import { useConnectedApps } from "@/lib/hooks/useConnectedApps";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cSettingsSidebar";
import { SectionFrame, SectionMobileNav, SectionSidebar, type SectionItem } from "@/components/SectionMenu";
import { SectionPageTitle } from "@/components/SectionPageTitle";
import { LoadGate } from "@/components/ui/Loading";

type NavItem = {
  label: Exclude<keyof (typeof m)["da"], "settings">;
  href: string;
  icon: React.ReactNode;
};

const NAV_ITEMS: NavItem[] = [
  {
    label: "account",
    href: "/indstillinger/konto",
    icon: (
      <>
        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
        <circle cx="12" cy="7" r="4" />
      </>
    ),
  },
  {
    label: "notifications",
    href: "/indstillinger/notifikationer",
    icon: (
      <>
        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </>
    ),
  },
  {
    label: "appearance",
    href: "/indstillinger/udseende",
    icon: (
      <>
        <circle cx="12" cy="12" r="5" />
        <line x1="12" y1="1" x2="12" y2="3" />
        <line x1="12" y1="21" x2="12" y2="23" />
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
        <line x1="1" y1="12" x2="3" y2="12" />
        <line x1="21" y1="12" x2="23" y2="12" />
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
      </>
    ),
  },
  {
    label: "privacy",
    href: "/indstillinger/privatliv",
    icon: (
      <>
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </>
    ),
  },
  {
    label: "verification",
    href: "/indstillinger/verificering",
    icon: (
      <>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <polyline points="9 12 11 14 15 10" />
      </>
    ),
  },
  {
    // Organisationskonti (drizzle/0216): only for who has some (`useNavItems`).
    label: "organisations",
    href: "/indstillinger/organisationer",
    icon: (
      <>
        <path d="M3 21h18" />
        <path d="M5 21V7l7-4 7 4v14" />
        <path d="M9 21v-6h6v6" />
      </>
    ),
  },
  {
    // Contracts §4: only where connected apps exist (`useNavItems`).
    label: "connectedApps",
    href: "/indstillinger/forbundne-apps",
    icon: (
      <>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </>
    ),
  },
  {
    label: "experimental",
    href: "/indstillinger/eksperimentelt",
    icon: (
      <>
        <path d="M9 2h6" />
        <path d="M10 2v6.5L4.5 18a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 8.5V2" />
        <line x1="7" y1="14" x2="17" y2="14" />
      </>
    ),
  },
];

/**
 * "Eksperimentelt" only for somebody a site admin has granted an experiment
 * (OSO-856) — for everybody else the page would be one sentence saying there
 * is nothing there.
 */
function useNavItems(): NavItem[] {
  const { data: me } = useMe();
  // A `/me` from a backend older than OSO-856 has no `experiments`: no grants.
  // `organisations` is a grant, not an experiment: it opens its own page.
  const hasExperiments = (me?.experiments ?? []).some((f) => f !== "organisations");
  /**
   * ORGANISATIONER for an organisation's own account, for whoever was granted
   * making one, and for an owner or somebody offered ownership (the list).
   */
  const organisations = useMyOrganisations({ enabled: !!me && !me.organisation });
  const hasOrganisations =
    !!me?.organisation ||
    (me?.experiments ?? []).includes("organisations") ||
    (organisations.data?.organisations.length ?? 0) > 0 ||
    // "Kan verificere" held or offered (drizzle/0217).
    (me?.vouching?.length ?? 0) > 0 ||
    (me?.vouchingOffers?.length ?? 0) > 0;
  // An organisation has no MitID of its own: nothing to verify.
  const isOrganisation = !!me?.organisation;
  /**
   * "Forbundne apps" only on an instance with connected apps (contracts §4):
   * with the feature off the list is a 404, which the hook reads as `null`.
   */
  const apps = useConnectedApps({ enabled: !!me });
  const hasConnectedApps = apps.data != null;
  return NAV_ITEMS.filter(
    (item) =>
      (item.label !== "experimental" || hasExperiments) &&
      (item.label !== "organisations" || hasOrganisations) &&
      (item.label !== "verification" || !isOrganisation) &&
      (item.label !== "connectedApps" || hasConnectedApps),
  );
}

/** The settings' pages, named, for the section frame (`SectionMenu`). */
function useSettingsItems(): SectionItem[] {
  const t = useT(m);
  return useNavItems().map((item) => ({ href: item.href, label: t[item.label], icon: item.icon }));
}

/** THE SETTINGS MENU ON A COMPUTER (`SectionMenu`). */
export function SettingsSidebar() {
  const t = useT(m);
  return <SectionSidebar id="settings-menu-heading" heading={t.settings} items={useSettingsItems()} />;
}

/**
 * THE SETTINGS PAGES' FRAME — the layout's, and what a link into the settings
 * draws at once (`NavigationPending`): the section frame every section with
 * its own pages uses (`SectionMenu`).
 */
export function SettingsFrame({ children }: { children: ReactNode }) {
  const t = useT(m);
  return (
    <SectionFrame id="settings-menu-heading" heading={t.settings} items={useSettingsItems()}>
      {children}
    </SectionFrame>
  );
}

/** Whether `path` is one of the settings pages. */
export function isSettingsPath(path: string): boolean {
  return /^\/indstillinger(\/|$|\?)/.test(path);
}

/**
 * A SETTINGS PAGE (2026-10-23): its heading — the menu's name for it, so the
 * page and what stands in for it while it is on its way say the same — is
 * its frame, there at once; under it nothing for a second, then the loader,
 * then the page, fading in once `ready` (Thea: "make it simple").
 */
export function SettingsPage({
  path,
  ready = true,
  children,
}: {
  path: string;
  ready?: boolean;
  children?: ReactNode;
}) {
  const t = useT(m);
  const pathname = path.split("?")[0];
  const item = NAV_ITEMS.find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  return (
    <div className="space-y-4">
      {/* `/indstillinger` itself opens on Konto. */}
      <SectionPageTitle>{t[item?.label ?? "account"]}</SectionPageTitle>
      <LoadGate ready={ready} once className="space-y-4">
        {children}
      </LoadGate>
    </div>
  );
}

/** A settings page on its way: its heading, and the loader under it. */
export function SettingsPageLoading({ path }: { path: string }) {
  return <SettingsPage path={path} ready={false} />;
}

export function SettingsMobileNav() {
  const t = useT(m);
  return <SectionMobileNav heading={t.settings} items={useSettingsItems()} />;
}
