"use client";

import { useState, useSyncExternalStore } from "react";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Loader } from "@/components/ui/Loading";
import { Button } from "@/components/ui/Button";
import { TwoStepChallenge, firstView, type TwoStepView } from "@/components/TwoStepChallenge";
import { useTwoStep } from "@/lib/hooks/useTwoStep";
import { finishStepUp, stepUpOpen, subscribeToStepUp } from "@/lib/twoStep";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStep";
import common from "@/lib/i18n/messages/common";

/**
 * THE STEP-UP SHEET (OSO-2225, spec D6), in the root layout: opened by the
 * transport when an act answers `403 twoStepStepUpRequired`, and by the staff
 * lock's "Bekræft" (`requestStepUp`). Passed, the act is sent again; closed,
 * it fails with the server's sentence.
 */
export function TwoStepStepUpHost() {
  const open = useSyncExternalStore(subscribeToStepUp, stepUpOpen, () => false);
  // Its own component, so each opening starts at the first view.
  return open ? <StepUpSheet /> : null;
}

function StepUpSheet() {
  const t = useT(m);
  const tc = useT(common);
  const twoStep = useTwoStep();
  // The views walked to, so ‹ goes back one at a time, as Back does on the two-step screen.
  const [trail, setTrail] = useState<TwoStepView[]>([]);
  const methods = twoStep.data?.methods;
  const first = methods ? firstView(methods) : null;
  const view = trail.at(-1) ?? first;
  const close = () => finishStepUp(false);

  return (
    <Dialog open onClose={close} className="max-w-md" label={methods ? undefined : t.stepUpTitle}>
      <DialogHeader
        onClose={close}
        onBack={trail.length > 0 ? () => setTrail((walked) => walked.slice(0, -1)) : undefined}
        backLabel={tc.back}
      />
      <DialogBody>
        {methods && view ? (
          <TwoStepChallenge
            methods={methods}
            view={view}
            onView={(next) => setTrail((walked) => [...walked, next])}
            codeHeading={t.stepUpTitle}
            codeIntro={t.stepUpIntro}
            heading={(text, id) => (
              <DialogTitle id={id} tabIndex={-1} className="text-xl leading-7 text-foreground outline-none">
                {text}
              </DialogTitle>
            )}
            onVerified={() => finishStepUp(true)}
          />
        ) : twoStep.isError ? (
          <>
            <p role="alert" className="text-sm text-destructive">
              {tc.somethingWentWrongTryAgain}
            </p>
            <Button type="button" variant="secondary" size="md" className="mt-4" onClick={() => void twoStep.refetch()}>
              {tc.tryAgain}
            </Button>
          </>
        ) : (
          <Loader fill={false} />
        )}
      </DialogBody>
    </Dialog>
  );
}
