"use client";

import { useState, useSyncExternalStore } from "react";
import { isThetaError } from "@theta/api-client";
import { BackLink } from "@/components/BackLink";
import { SettingsPage } from "@/components/SettingsSidebar";
import { PasskeySetupDialog, RecoveryCodesDialog, TotpSetupDialog } from "@/components/TwoStepSetup";
import { passkeysSupported } from "@/lib/webauthn";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import type { TwoStepFactor } from "@/lib/api/twoStep";
import { formatDate } from "@/lib/dates";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import {
  focusSoon,
  useOneAtATime,
  useNewRecoveryCodes,
  useRemoveFactor,
  useRenameFactor,
  useTurnOffTwoStep,
  useTwoStep,
} from "@/lib/hooks/useTwoStep";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStepSettings";
import common from "@/lib/i18n/messages/common";
import nav from "@/lib/i18n/messages/cSettingsSidebar";

const CARD = "bg-surface rounded-2xl border border-border p-6 shadow-sm";
const CARD_HEADING = "text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4 outline-none";
/** Where the focus goes after an act that took away what had it (D, click-through 2026-12-09). */
const PAGE_HEADING_ID = "two-step-heading";
const RECOVERY_HEADING_ID = "two-step-recovery";

/** A refusal's sentence, or the general one. */
function errorOf(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return isThetaError(error) ? error.message : fallback;
}

/**
 * `/indstillinger/konto/totrinsbekraeftelse` (OSO-2225, spec D2/D6/D9): turn
 * Totrinsbekræftelse on with an authenticator app, see and rename the
 * methods, remove one, make new recovery codes, turn it off. Every act that
 * changes the factors on an account that has two-step asks for a step-up
 * first (the transport opens the sheet), and the server mails the account.
 *
 * Adgangsnøgler too, where the browser can make one (OSO-2224).
 */
const noSubscription = () => () => {};
export default function TwoStepSettingsPage() {
  const t = useT(m);
  const tc = useT(common);
  const tn = useT(nav);
  useTitle(t.title);
  const { data: me } = useMe();
  const twoStep = useTwoStep();
  const data = twoStep.data;
  const [setup, setSetup] = useState<"app" | "passkey" | null>(null);
  const canPasskey = useSyncExternalStore(noSubscription, passkeysSupported, () => false);
  const [codes, setCodes] = useState<{ list: string[]; after: "enabled" | "newCodes" } | null>(null);
  const once = useOneAtATime();
  const [asking, setAsking] = useState<"newCodes" | "turnOff" | null>(null);
  const newCodes = useNewRecoveryCodes();
  const turnOff = useTurnOffTwoStep();

  const enabled = data?.enabled ?? false;
  const hasApp = data?.factors.some((f) => f.kind === "totp") ?? false;

  return (
    <SettingsPage path="/indstillinger/konto" ready={!twoStep.isPending}>
      <div>
        <BackLink href="/indstillinger/konto">{tn.account}</BackLink>
      </div>
      <div className={CARD}>
        <h2 id={PAGE_HEADING_ID} tabIndex={-1} className="text-lg font-semibold text-foreground outline-none">
          {t.heading}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">{t.intro}</p>
        {twoStep.isError ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {tc.somethingWentWrongTryAgain}
          </p>
        ) : data && !enabled && !data.mayEnrol ? (
          <p className="mt-4 text-sm text-foreground">{t.notOpen}</p>
        ) : (
          data && (
            <>
              <p className="mt-4 text-sm font-medium text-foreground">{enabled ? t.statusOn : t.statusOff}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t.mailNote}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {canPasskey && (
                  <Button type="button" onClick={() => setSetup("passkey")}>
                    {enabled ? t.addPasskey : t.turnOnPasskey}
                  </Button>
                )}
                {!hasApp && (
                  <Button type="button" variant={canPasskey ? "secondary" : "primary"} onClick={() => setSetup("app")}>
                    {enabled ? t.addApp : t.turnOn}
                  </Button>
                )}
              </div>
            </>
          )
        )}
      </div>

      {data && enabled && (
        <>
          <section className={CARD} aria-labelledby="two-step-methods">
            <h3 id="two-step-methods" className={CARD_HEADING}>
              {t.methodsHeading}
            </h3>
            <ul className="divide-y divide-border">
              {data.factors.map((factor) => (
                <FactorRow
                  key={factor.id}
                  factor={factor}
                  last={data.factors.length === 1}
                  // Its row is gone: on to the page heading.
                  onRemoved={() => focusSoon(PAGE_HEADING_ID)}
                />
              ))}
            </ul>
          </section>

          <section className={CARD} aria-labelledby="two-step-recovery">
            <h3 id={RECOVERY_HEADING_ID} tabIndex={-1} className={CARD_HEADING}>
              {t.recoveryHeading}
            </h3>
            <p className="text-sm text-foreground">
              {data.recoveryCodesLeft ? t.recoveryLeft(data.recoveryCodesLeft) : t.recoveryNone}
            </p>
            <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={() => setAsking("newCodes")}>
              {t.newCodes}
            </Button>
          </section>

          <section className={CARD}>
            <Button type="button" variant="destructive" size="sm" onClick={() => setAsking("turnOff")}>
              {t.turnOff}
            </Button>
          </section>
        </>
      )}

      {setup && me && (
        <SetupDialog
          kind={setup}
          first={!enabled}
          hasPassword={me.hasPassword !== false}
          email={me.email}
          onClose={() => setSetup(null)}
          onEnabled={(fresh) => {
            setSetup(null);
            setCodes({ list: fresh, after: "enabled" });
          }}
        />
      )}
      {codes && me && (
        <RecoveryCodesDialog
          codes={codes.list}
          email={me.email}
          onClose={() => {
            setCodes(null);
            focusSoon(codes.after === "newCodes" ? RECOVERY_HEADING_ID : PAGE_HEADING_ID);
          }}
        />
      )}

      <ConfirmDialog
        open={asking === "newCodes"}
        title={t.newCodesTitle}
        description={t.newCodesBody}
        confirmLabel={t.newCodesConfirm}
        variant="primary"
        pending={newCodes.isPending}
        onCancel={() => {
          setAsking(null);
          newCodes.reset();
        }}
        onConfirm={() =>
          once((done) =>
            newCodes.mutate(undefined, {
              onSuccess: (fresh) => {
                setAsking(null);
                setCodes({ list: fresh, after: "newCodes" });
              },
              onSettled: done,
            }),
          )
        }
      >
        {newCodes.error && (
          <p role="alert" className="text-sm text-destructive">
            {errorOf(newCodes.error, tc.somethingWentWrongTryAgain)}
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "turnOff"}
        title={t.turnOffTitle}
        description={t.turnOffBody}
        confirmLabel={t.turnOffConfirm}
        pending={turnOff.isPending}
        onCancel={() => {
          setAsking(null);
          turnOff.reset();
        }}
        onConfirm={() =>
          once((done) =>
            turnOff.mutate(undefined, {
              onSuccess: () => {
                setAsking(null);
                focusSoon(PAGE_HEADING_ID);
              },
              onSettled: done,
            }),
          )
        }
      >
        {turnOff.error && (
          <p role="alert" className="text-sm text-destructive">
            {errorOf(turnOff.error, tc.somethingWentWrongTryAgain)}
          </p>
        )}
      </ConfirmDialog>
    </SettingsPage>
  );
}

/** The setup for the method chosen: an authenticator app, or a passkey. */
function SetupDialog({ kind, ...props }: { kind: "app" | "passkey" } & Parameters<typeof TotpSetupDialog>[0]) {
  return kind === "app" ? <TotpSetupDialog {...props} /> : <PasskeySetupDialog {...props} />;
}

/** One method: what it is, when added and last used; Omdøb and Fjern. */
function FactorRow({ factor, last, onRemoved }: { factor: TwoStepFactor; last: boolean; onRemoved: () => void }) {
  const t = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [name, setName] = useState(factor.name);
  const rename = useRenameFactor();
  const remove = useRemoveFactor();
  const once = useOneAtATime();
  const kind = factor.kind === "totp" ? t.kindTotp : t.kindPasskey;

  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{factor.name}</p>
        <p className="text-xs text-muted-foreground">
          {factor.name === kind ? "" : `${kind} · `}
          {t.added(formatDate(factor.createdAt, locale))} ·{" "}
          {factor.lastUsedAt ? t.lastUsed(formatDate(factor.lastUsedAt, locale)) : t.neverUsed}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={t.renameLabel(factor.name)}
          onClick={() => {
            setName(factor.name);
            rename.reset();
            setRenaming(true);
          }}
        >
          {t.rename}
        </Button>
        <Button type="button" variant="outline" size="sm" aria-label={t.removeLabel(factor.name)} onClick={() => setRemoving(true)}>
          {tc.remove}
        </Button>
      </div>

      {renaming && (
        <Dialog open onClose={rename.isPending ? undefined : () => setRenaming(false)} className="max-w-sm">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!rename.isPending && name.trim())
                once((done) =>
                  rename.mutate({ id: factor.id, name: name.trim() }, { onSuccess: () => setRenaming(false), onSettled: done }),
                );
            }}
          >
            <DialogHeader onClose={() => setRenaming(false)} closeDisabled={rename.isPending}>
              <DialogTitle>{t.renameTitle}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <Field label={t.nameLabel} error={errorOf(rename.error, tc.somethingWentWrongTryAgain) ?? undefined}>
                {(f) => (
                  <Input {...f} value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required autoFocus />
                )}
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button type="submit" disabled={rename.isPending || !name.trim()}>
                {rename.isPending ? tc.saving : tc.save}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
      <ConfirmDialog
        open={removing}
        title={t.removeTitle(factor.name)}
        description={last ? t.removeLastBody : t.removeBody}
        confirmLabel={tc.remove}
        pending={remove.isPending}
        onCancel={() => {
          setRemoving(false);
          remove.reset();
        }}
        onConfirm={() =>
          once((done) =>
            remove.mutate(factor.id, {
              onSuccess: () => {
                setRemoving(false);
                onRemoved();
              },
              onSettled: done,
            }),
          )
        }
      >
        {remove.error && (
          <p role="alert" className="text-sm text-destructive">
            {errorOf(remove.error, tc.somethingWentWrongTryAgain)}
          </p>
        )}
      </ConfirmDialog>
    </li>
  );
}
