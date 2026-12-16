"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useT } from "@/lib/i18n/client";
import { Button } from "@/components/ui/Button";
import { browserFor, osFor } from "./browser";
import { CallLayer } from "./CallLayer";
import type { Denied } from "./media";
import messages from "./messages";

/** A step as text, with the host name in bold and `commands` in code. */
function renderStep(step: string, host: string): ReactNode {
  return step.split("`").map((part, i) => {
    if (i % 2 === 1) return <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{part}</code>;
    if (!host || !part.includes(host)) return part;
    const [before, ...rest] = part.split(host);
    return (
      <span key={i}>
        {before}
        <strong>{host}</strong>
        {rest.join(host)}
      </span>
    );
  });
}

/**
 * F13: the microphone or camera cannot be used, so no call was made. Says why (blocked, closed prompt,
 * the system, no device, busy), what to do, and offers to try again. Where the browser reports permission
 * changes, the sheet notices when access is given.
 */
export function PermissionSheet({ denied, onClose, onRetry }: { denied: Denied; onClose(): void; onRetry(): void }) {
  const t = useT(messages);
  const { device, reason } = denied;
  const [granted, setGranted] = useState(false);

  useEffect(() => {
    let status: PermissionStatus | null = null;
    let live = true;
    try {
      navigator.permissions
        ?.query({ name: device } as unknown as PermissionDescriptor)
        .then((s) => {
          if (!live) return;
          status = s;
          s.onchange = () => {
            if (s.state === "granted") setGranted(true);
          };
        })
        .catch(() => {});
    } catch {
      // Not every browser knows every permission name.
    }
    return () => {
      live = false;
      if (status) status.onchange = null;
    };
  }, [device]);

  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const host = typeof location === "undefined" ? "" : location.host;
  const browser = browserFor(ua);
  const os = osFor(ua);
  const mic = device === "microphone";
  const title = {
    blocked: mic ? t.micDeniedTitle : t.cameraDeniedTitle,
    dismissed: mic ? t.micDeniedTitle : t.cameraDeniedTitle,
    missing: mic ? t.micMissingTitle : t.cameraMissingTitle,
    busy: mic ? t.micBusyTitle : t.cameraBusyTitle,
    system: mic ? t.micSystemTitle : t.cameraSystemTitle,
  }[reason];

  let steps: string[] = [];
  let body: ReactNode = null;
  let hint: string | null = null;
  // "Granted" only means something where the permission was the problem: not for a missing or busy device.
  const grantable = reason === "blocked" || reason === "dismissed" || reason === "system";
  if (granted && grantable) body = t.grantedBody;
  else if (reason === "dismissed") body = t.dismissedBody;
  else if (reason === "missing") body = t.missingBody(device);
  else if (reason === "busy") body = denied.errorName === "NotReadableError" && os === "linux" ? `${t.busyBody} ${t.busyLinux}` : t.busyBody;
  else if (reason === "system") steps = t.systemSteps(os, browser, device);
  else if (browser === "other") body = t.deniedBody;
  else {
    steps = t.blockedSteps(browser, device, host);
    if (browser !== "safari-ios" && browser !== "chrome-android") hint = t.osHint(device);
  }
  const technical = denied.errorName ? [denied.errorName, denied.errorMessage].filter(Boolean).join(" · ") : null;
  const single = steps.length === 1;

  return (
    <CallLayer label={title} onClose={onClose} className="flex items-end justify-center bg-black/60 p-4 sm:items-center">
      <div className="w-full max-w-sm rounded-card bg-surface p-5 text-foreground shadow-xl">
        <h2 className="text-base font-semibold">{title}</h2>
        {body ? <p className="mt-2 text-sm text-muted-foreground">{body}</p> : null}
        {steps.length > 0 ? (
          single ? (
            <p className="mt-2 text-sm text-muted-foreground">{steps[0]}</p>
          ) : (
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              {steps.map((step) => (
                <li key={step}>{renderStep(step, host)}</li>
              ))}
            </ol>
          )
        ) : null}
        {hint && !(granted && grantable) ? <p className="mt-2 text-xs text-muted-foreground">{hint}</p> : null}
        <Button className="mt-4" fullWidth onClick={onRetry}>
          {t.retry}
        </Button>
        <Button className="mt-2" fullWidth variant="secondary" onClick={onClose}>
          {t.close}
        </Button>
        {technical ? (
          <p className="mt-3 break-words text-xs text-muted-foreground/70">
            {t.technical} {technical}
          </p>
        ) : null}
      </div>
    </CallLayer>
  );
}
