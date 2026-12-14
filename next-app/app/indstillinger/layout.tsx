"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SettingsFrame, SettingsPageLoading, isSettingsPath } from "@/components/SettingsSidebar";
import { PendingTabProvider, usePendingTab } from "@/components/PendingTab";
import { PendingOutlet } from "@/components/NavigationPending";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { useScrollFloor } from "@/lib/hooks/useScrollFloor";
import { SETUP_PATH } from "@/lib/twoStep";

export default function IndstillingerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  /**
   * SIGNED OUT GOES TO /login, EVEN WITH A COOKIE (OSO-923). The middleware
   * only asks whether `_t` exists, so a revoked session's cookie — or the
   * service worker's cached page — still lands here, and every page below drew
   * controls that could not save. `/me` answering null is the real answer;
   * `undefined` (not answered yet, or failed) leaves the page alone.
   */
  const signedIn = useSignedIn();
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (signedIn === false) // A bounce, not a "Log ind" pressed: the welcome screen, as `middleware.ts` does.
      router.replace(`/login?redirect=${encodeURIComponent(pathname)}`);
  }, [signedIn, pathname, router]);
  if (signedIn === false) return null;
  // Turning two-step on is the sign-in steps' frame, alone on the page.
  if (pathname.startsWith(SETUP_PATH)) return children;

  return (
    <PendingTabProvider>
      <SettingsFrame>
        <SettingsPage>{children}</SettingsPage>
      </SettingsFrame>
    </PendingTabProvider>
  );
}

const settingsPlaceholder = (path: string) => <SettingsPageLoading path={path} />;

/**
 * The settings page — or, from the tap on a tab (`PendingTab`) or a row of the
 * menu (`NavigationPending`) until it arrives, its heading and the loader
 * (`SettingsPageLoading`).
 */
function SettingsPage({ children }: { children: ReactNode }) {
  const pending = usePendingTab();
  // A tab change never shortens the page under the reader (`useScrollFloor`).
  const floor = useScrollFloor<HTMLDivElement>();
  return (
    <div ref={floor}>
      <PendingOutlet claims={isSettingsPath} placeholder={settingsPlaceholder}>
        {pending ? <SettingsPageLoading path={pending.href} /> : children}
      </PendingOutlet>
    </div>
  );
}
