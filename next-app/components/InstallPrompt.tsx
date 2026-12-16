"use client";

import { useState, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { CloseButton } from "./ui/CloseButton";
import { ThetaMark } from "./ThetaMark";
import m from "@/lib/i18n/messages/cInstall";
import invitations from "@/lib/i18n/messages/invitations";
import { APP_STORE_URL, PLAY_STORE_URL } from "@/components/GetTheApp";
import { GET_THE_APP_PATH } from "@/lib/getTheApp";
import { isStandalonePage } from "@/lib/standalonePages";
import { deviceKind } from "@/lib/device";
import Link from "next/link";
import getTheApp from "@/lib/i18n/messages/getTheApp";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// Shown once per browser, ever: any stored value (an old 30-day expiry too)
// means it has been seen.
const STORAGE_KEY = "pwa-install-dismissed";
const NAV_THRESHOLD = 2;

function isSeen() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

function setSeen() {
  try {
    localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** A phone or tablet is sent to its app store, in any browser; a desktop gets null and keeps the PWA offer. */
function storeUrl() {
  const device = deviceKind();
  return device === "ios" ? APP_STORE_URL : device === "android" ? PLAY_STORE_URL : null;
}

/**
 * The login pages, where the app is offered by the card itself —
 * and a page that stands alone (OSO-785), read by people with no account to put an app on.
 * And /hent-appen (OSO-1176), which is the offer in full.
 */
const isSignInScreen = (pathname: string) =>
  pathname.startsWith("/login") ||
  // An old login mail's link (retired 2026-12-01): its card stands alone.
  pathname.startsWith("/adgang") ||
  pathname === GET_THE_APP_PATH ||
  isStandalonePage(pathname);

export function InstallPrompt() {
  const t = useT(m);
  const ti = useT(invitations);
  const tg = useT(getTheApp);
  const pathname = usePathname();
  const navCount = useRef(0);
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [store, setStore] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  // Listen for beforeinstallprompt (Android/Chrome/Edge)
  useEffect(() => {
    if (isStandalone() || isSeen()) return;

    function handlePrompt(e: Event) {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    }

    window.addEventListener("beforeinstallprompt", handlePrompt);
    return () =>
      window.removeEventListener("beforeinstallprompt", handlePrompt);
  }, []);

  // Detect a phone or tablet
  useEffect(() => {
    if (isStandalone() || isSeen()) return;
    // User-agent sniffing touches `navigator`, so it can only run after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStore(storeUrl());
  }, []);

  // Show after N navigations
  useEffect(() => {
    navCount.current++;
    if (
      navCount.current >= NAV_THRESHOLD &&
      (deferredPrompt || store) &&
      !isSignInScreen(pathname)
    ) {
      // Counts real navigations, which is by definition a post-render event.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVisible(true);
      setSeen();
    }
  }, [pathname, deferredPrompt, store]);

  function handleInstall() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(({ outcome }) => {
        if (outcome === "accepted") {
          setVisible(false);
        }
        setDeferredPrompt(null);
      });
    }
  }

  function handleDismiss() {
    setVisible(false);
  }

  // NOT OVER A SIGN-IN SCREEN: it covered the bottom of the card, and
  // installing Theta is an offer for somebody who is already in.
  if (!visible || isSignInScreen(pathname)) return null;

  return (
    // Pinned from the TOP of the screen you can see (`dvh`), not to `bottom`:
    // on a phone with the address bar showing, `bottom` reached under the
    // browser's own bar and the banner's last lines were cut off.
    // `z-[45]`: under every dialog (`z-50`), whose footer it covered on an
    // iPad (OSO-1628), and over the chat dock (`z-40`). PushPrompt likewise.
    <div className="native:hidden fixed top-[calc(100dvh-1rem)] -translate-y-full left-4 right-4 z-[45] lg:left-auto lg:right-4 lg:max-w-sm animate-fade-in">
      <div className="bg-surface rounded-2xl border border-border shadow-lg p-4 lg:px-5">
        <div className="flex items-start gap-3">
          <ThetaMark className="w-10 h-10 rounded-xl shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground">
              {store ? ti.getTheApp : t.title}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {store ? ti.getTheAppIntro : t.addToHomeScreen}
            </p>
          </div>
          <CloseButton onClick={handleDismiss} titleType="text-sm" />
        </div>
        {store ? (
          <a
            href={store}
            onClick={handleDismiss}
            className="mt-3 block w-full py-2 text-center text-sm font-medium text-primary-solid-foreground bg-primary-solid rounded-xl hover:bg-primary-solid-hover transition"
          >
            {store === APP_STORE_URL ? ti.appStore : ti.googlePlay}
          </a>
        ) : deferredPrompt && (
          <button
            onClick={handleInstall}
            className="mt-3 w-full py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid rounded-xl hover:bg-primary-solid-hover transition"
          >
            {t.install}
          </button>
        )}
        {/* The store is not every phone's way in (OSO-1176). */}
        {store && (
          <Link
            href={GET_THE_APP_PATH}
            onClick={handleDismiss}
            className="mt-2 block text-center text-xs text-primary hover:underline"
          >
            {tg.moreWays}
          </Link>
        )}
      </div>
    </div>
  );
}
