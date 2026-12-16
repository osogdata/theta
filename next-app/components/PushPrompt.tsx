"use client";

import Link from "next/link";
import { useState, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { isSignInPage, isStandalonePage } from "@/lib/standalonePages";
import { usePushSubscription } from "@/lib/hooks/usePushSubscription";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPush";
import common from "@/lib/i18n/messages/common";
import { CloseButton } from "./ui/CloseButton";

const STORAGE_KEY = "push-prompt-dismissed";

export function PushPrompt() {
  const t = useT(m);
  const tc = useT(common);
  const [visible, setVisible] = useState(false);
  const pathname = usePathname();
  const { data: currentUser } = useCurrentUser();
  const { supported, permission, subscribe, loading, justSubscribed } = usePushSubscription();
  // "Ja tak" unmounts on success; focus follows to the link that replaces it.
  const emailLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (justSubscribed) emailLink.current?.focus();
  }, [justSubscribed]);

  useEffect(() => {
    if (!currentUser) return;
    if (!supported) return;
    if (permission !== "default") return;
    try {
      if (localStorage.getItem(STORAGE_KEY)) return;
    } catch {
      return;
    }
    const timer = setTimeout(() => setVisible(true), 2000);
    return () => clearTimeout(timer);
  }, [currentUser, supported, permission]);

  function handleDismiss() {
    try { localStorage.setItem(STORAGE_KEY, "1"); } catch { /* ignore */ }
    setVisible(false);
  }

  // On success the card stays, pointing at the emails push may now repeat (OSO-925).
  async function handleEnable() {
    const on = await subscribe();
    try { localStorage.setItem(STORAGE_KEY, "1"); } catch { /* ignore */ }
    if (!on) setVisible(false);
  }

  // Not over a page that stands alone (OSO-785): it is read as that one thing.
  if (!visible || isStandalonePage(pathname) || isSignInPage(pathname)) return null;

  return (
    <div className="native:hidden fixed bottom-4 left-4 right-4 z-[45] lg:left-auto lg:right-4 lg:max-w-sm animate-fade-in">
      <div className="bg-surface rounded-2xl border border-border shadow-lg p-4 lg:px-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary-muted/50 flex items-center justify-center shrink-0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-primary">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground">{t.title}</p>
            <p className="text-xs text-muted-foreground mt-0.5" aria-live="polite">
              {justSubscribed ? t.enabledBody : t.body}
            </p>
          </div>
          <CloseButton onClick={handleDismiss} titleType="text-sm" />
        </div>
        <div className="mt-3 flex gap-2">
          <button
            onClick={handleDismiss}
            className="flex-1 py-2 text-sm font-medium text-muted-foreground bg-muted rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
          >
            {justSubscribed ? tc.close : t.notNow}
          </button>
          {justSubscribed ? (
            <Link
              ref={emailLink}
              href="/indstillinger/notifikationer"
              onClick={handleDismiss}
              className="flex-1 py-2 text-center text-sm font-medium text-primary-solid-foreground bg-primary-solid rounded-xl hover:bg-primary-solid-hover transition"
            >
              {t.emailSettings}
            </Link>
          ) : (
            <button
              onClick={handleEnable}
              disabled={loading}
              className="flex-1 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid rounded-xl hover:bg-primary-solid-hover disabled:opacity-50 transition"
            >
              {t.yesPlease}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
