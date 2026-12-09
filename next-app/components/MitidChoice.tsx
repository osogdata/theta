"use client";

import { useId } from "react";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMitid";
import { MitidButton } from "./MitidButton";

/**
 * "VERIFICÉR MED NAVN" OR "UDEN NAVN": one MitID either way. With the name,
 * `/verificer` asks for MitID's name in the same go and the person picks which
 * words are shown right after; without it, MitID's name is not used. Each
 * button is described by the sentence under it.
 */
export function MitidChoice({ returnTo }: { returnTo?: string }) {
  const t = useT(m);
  const withId = useId();
  const withoutId = useId();
  return (
    <div className="space-y-4 text-left">
      <div className="space-y-1.5">
        <MitidButton returnTo={returnTo} withName describedBy={withId} />
        <p id={withId} className="text-xs text-muted-foreground">
          {t.withNameExplain}
        </p>
      </div>
      <div className="space-y-1.5">
        <MitidButton returnTo={returnTo} withName={false} describedBy={withoutId} />
        <p id={withoutId} className="text-xs text-muted-foreground">
          {t.withoutNameExplain}
        </p>
      </div>
    </div>
  );
}
