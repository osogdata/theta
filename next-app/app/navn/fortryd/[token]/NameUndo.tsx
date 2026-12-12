"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { CenteredCard } from "@/components/CenteredCard";
import { Button } from "@/components/ui/Button";
import { undoNameChange, type NameUndone } from "@/lib/api/session";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import auth from "@/lib/i18n/messages/auth";
import m from "@/lib/i18n/messages/nameUndo";

/**
 * "Fortryd navneskift". A BUTTON, NOT A REDIRECT, as `EventSignupConfirm`: a
 * mail scanner opens every link before the person does, and a page that
 * undid on load would undo on the scanner's behalf.
 *
 * The press puts the previous name and the free name change back and signs every
 * session of the account out, this browser's too if it held one; so the
 * answer says so, with the way to log in again. Undoing a turned-off
 * confirmed name brings back the words, not the blue check, which MitID turns
 * on again for free.
 */
export function NameUndo({ token }: { token: string }) {
  const t = useT(m);
  const a = useT(auth);
  useTitle(t.title);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<NameUndone | null>(null);

  async function undo() {
    setError(null);
    setLoading(true);
    try {
      setDone(await undoNameChange(token, queryClient));
    } catch (err) {
      if (isThetaError(err, "gone")) setGone(true);
      setError(
        isThetaError(err, "gone")
          ? t.linkGone
          : isThetaError(err, "conflict")
            ? err.message
            : isThetaError(err, "rateLimited")
              ? a.rateLimited
              : a.somethingWentWrong,
      );
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    const name = [done.firstName, done.lastName].filter(Boolean).join(" ");
    return (
      <CenteredCard>
        <h1 className="mb-4 text-xl font-semibold text-foreground">{t.doneHeading}</h1>
        <div role="status" className="mb-5 space-y-2 text-sm text-foreground">
          <p>{t.doneName(name)}</p>
          <p>{t.signedOut}</p>
          {done.verifiedNameOff && <p className="text-muted-foreground">{t.verifiedNameOff}</p>}
        </div>
        <Button asChild size="lg" className="w-full">
          <Link href="/login">{t.logIn}</Link>
        </Button>
      </CenteredCard>
    );
  }

  return (
    <CenteredCard>
      <h1 className="mb-4 text-xl font-semibold text-foreground">{t.title}</h1>
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-destructive-muted px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {!gone && (
        <>
          <p className="mb-5 text-sm text-muted-foreground">{t.intro}</p>
          <Button type="button" size="lg" className="w-full" onClick={undo} disabled={loading}>
            {loading ? t.undoing : t.undo}
          </Button>
        </>
      )}
    </CenteredCard>
  );
}
