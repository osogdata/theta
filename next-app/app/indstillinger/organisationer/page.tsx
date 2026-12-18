"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type EntityId, type Me } from "@theta/api-client";
import { SettingsPage } from "@/components/SettingsSidebar";
import { Button } from "@/components/ui/Button";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { copyToClipboard } from "@/lib/clipboard";
import { formatFullDate } from "@/lib/dates";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisations";
import vm from "@/lib/i18n/messages/organisationVouches";
import { acceptVoucher, removeVoucher, vouchingPath } from "@/lib/api/organisationVouches";
import {
  ERHVERV_PURPOSE,
  MY_ORGANISATIONS_KEY,
  MY_ORGANISATION_INVITES_KEY,
  ORGANISATIONS_PATH,
  acceptOrganisationInvite,
  acceptOwnership,
  cancelErhvervRequest,
  createErhvervRequest,
  createOrganisation,
  declineOrganisationInvite,
  fetchMyOrganisationInvites,
  fetchMyOrganisations,
  offerOwnership,
  renewErhvervRequestLink,
  resendActivation,
  resetOrganisationTwoStep,
  takeErhvervLogin,
  takeOverOrganisation,
  withdrawOwnerOffer,
  type ErhvervLogin,
  type ErhvervRequest,
  type OwnedOrganisation,
} from "@/lib/api/organisations";

const CARD = "bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3";
const TWO_STEP_SETTINGS = "/indstillinger/konto/totrinsbekraeftelse";

/** The server's sentence when it gave one (they say why), else ours. */
const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/**
 * INDSTILLINGER → ORGANISATIONER (backend drizzle/0216). Two pages in one:
 * the person who stands behind organisation accounts manages them here, and
 * an organisation signed in as itself sees its state and the groups asking it.
 */
export default function OrganisationerPage() {
  const t = useT(m);
  useTitle(t.title);
  const { data: me, isLoading } = useMe();
  return (
    <SettingsPage path={ORGANISATIONS_PATH} ready={!isLoading}>
      {me?.organisation ? <AsOrganisation me={me} organisation={me.organisation} /> : me ? <Owner me={me} /> : null}
    </SettingsPage>
  );
}

/* THE PERSON BEHIND THEM */

function Owner({ me }: { me: Me }) {
  const t = useT(m);
  const mine = useQuery({ queryKey: MY_ORGANISATIONS_KEY, queryFn: fetchMyOrganisations });
  /**
   * BACK FROM MITID ERHVERV: `/verificer` kept the login's answer for this
   * tab. Read once after hydration (storage is not there on the server).
   */
  const [login, setLogin] = useState<ErhvervLogin | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLogin(takeErhvervLogin());
  }, []);

  const organisations = mine.data?.organisations ?? [];
  const requests = mine.data?.requests ?? [];
  const offers = organisations.filter((o) => o.pendingOwner?.id === me.id && o.owner?.id !== me.id);
  const owned = organisations.filter((o) => o.owner?.id === me.id);

  return (
    <div className="space-y-4">
      <Vouching me={me} />
      <p className="text-sm text-muted-foreground">{t.intro}</p>
      {login && <AfterErhverv login={login} onDone={() => setLogin(null)} />}
      {offers.map((o) => (
        <OfferCard key={o.id} organisation={o} />
      ))}
      {mine.isError && <Notice tone="destructive">{t.loadFailed}</Notice>}
      {owned.map((o) => (
        <OrganisationCard key={o.id} organisation={o} />
      ))}
      {mine.isSuccess && owned.length === 0 && !login && <p className="text-sm text-muted-foreground">{t.noneYet}</p>}
      {!login && requests.length > 0 && <Requests requests={requests} onContinue={setLogin} />}
      {mine.data?.canCreate && !login && (
        <div className={CARD}>
          <p className="text-sm text-muted-foreground">{t.createHint}</p>
          <p className="text-sm text-muted-foreground">{t.cprNote}</p>
          <ButtonLink
            href={`/verificer?formaal=${ERHVERV_PURPOSE}&return=${encodeURIComponent(ORGANISATIONS_PATH)}`}
            variant="primary"
          >
            {t.create}
          </ButtonLink>
        </div>
      )}
      {mine.data?.canCreate && !login && <AskOther />}
    </div>
  );
}

/** MitID Erhverv answered: name the new account, or take over the one the CVR has. */
function AfterErhverv({ login, onDone }: { login: ErhvervLogin; onDone: () => void }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [name, setName] = useState(login.officialName.slice(0, 80));
  const [email, setEmail] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: MY_ORGANISATIONS_KEY });

  const create = useMutation({
    mutationFn: () => createOrganisation({ claim: login.claim, name: name.trim(), email: email.trim() }),
    onSuccess: (org) => {
      setDone(t.created(org.email));
      void refresh();
    },
  });
  const takeOver = useMutation({
    mutationFn: () => takeOverOrganisation(login.existing!.id, login.claim),
    onSuccess: () => {
      setDone(t.takenOver);
      void refresh();
    },
  });

  if (done) {
    return (
      <div className={CARD}>
        <Notice tone="success" role="status">{done}</Notice>
        <Button variant="secondary" onClick={onDone}>{t.done}</Button>
      </div>
    );
  }

  if (login.existing) {
    return (
      <div className={CARD}>
        <h3 className="text-base font-semibold text-foreground">{t.existing(login.officialName)}</h3>
        <p className="text-sm text-muted-foreground">{login.existing.canTakeOver ? t.existingTakeOver : t.existingAsk}</p>
        {takeOver.isError && <Notice tone="destructive" role="alert">{reasonOf(takeOver.error, t.failed)}</Notice>}
        <div className="flex flex-wrap gap-2">
          {login.existing.canTakeOver && (
            <Button variant="primary" disabled={takeOver.isPending} onClick={() => takeOver.mutate()}>
              {t.takeOver}
            </Button>
          )}
          <Button variant="secondary" onClick={onDone}>{t.cancel}</Button>
        </div>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!create.isPending) create.mutate();
  };
  return (
    <form className={CARD} onSubmit={submit}>
      <h3 className="text-base font-semibold text-foreground">{t.createTitle(login.officialName)}</h3>
      <p className="text-sm text-muted-foreground">{t.createIntro(login.cvr)}</p>
      <Field label={t.nameLabel}>
        {(input) => (
          <Input {...input} value={name} onChange={(e) => { setName(e.target.value); if (create.isError) create.reset(); }} required minLength={2} maxLength={80} />
        )}
      </Field>
      <p className="text-xs text-muted-foreground">{t.nameHint}</p>
      <Field label={t.emailLabel}>
        {(input) => (
          <Input {...input} type="email" autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); if (create.isError) create.reset(); }} required maxLength={254} />
        )}
      </Field>
      <p className="rounded-lg bg-muted px-3 py-2 text-sm text-foreground">{t.emailHint}</p>
      {create.isError && <Notice tone="destructive" role="alert">{reasonOf(create.error, t.failed)}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? t.creating : t.submit}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>{t.cancel}</Button>
      </div>
    </form>
  );
}

/**
 * SOMEBODY ELSE'S MITID ERHVERV (backend drizzle/0220): a link for whoever
 * holds the organisation's business login. Its address is shown once, here,
 * after it is made; only its hash is kept.
 */
function AskOther() {
  const t = useT(m);
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: createErhvervRequest,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: MY_ORGANISATIONS_KEY }),
  });
  return (
    <section className={CARD} aria-labelledby="ask-other-title">
      <h3 id="ask-other-title" className="text-base font-semibold text-foreground">{t.askOtherTitle}</h3>
      <p className="text-sm text-muted-foreground">{t.askOtherHint}</p>
      {make.isError && <Notice tone="destructive" role="alert">{reasonOf(make.error, t.failed)}</Notice>}
      {make.data?.url ? (
        <NewLink url={make.data.url} />
      ) : (
        <Button variant="secondary" disabled={make.isPending} onClick={() => make.mutate()}>
          {t.askOther}
        </Button>
      )}
    </section>
  );
}

function NewLink({ url }: { url: string }) {
  const t = useT(m);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <Field label={t.requestLinkLabel}>
        {(input) => <Input {...input} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />}
      </Field>
      <p className="text-xs text-muted-foreground">{t.requestLinkHint}</p>
      <Button
        variant="primary"
        onClick={() => void copyToClipboard(url).then((ok) => setCopied(ok))}
      >
        {copied ? t.copied : t.copy}
      </Button>
    </div>
  );
}

/** Open requests: waiting for an answer, or answered and ready to go on with. */
function Requests({ requests, onContinue }: { requests: ErhvervRequest[]; onContinue: (login: ErhvervLogin) => void }) {
  const t = useT(m);
  const locale = useLocale();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: MY_ORGANISATIONS_KEY });
  const [fresh, setFresh] = useState<{ id: ErhvervRequest["id"]; url: string } | null>(null);
  const renew = useMutation({
    mutationFn: renewErhvervRequestLink,
    onSuccess: (r) => {
      if (r.url) setFresh({ id: r.id, url: r.url });
      refresh();
    },
  });
  const cancel = useMutation({ mutationFn: cancelErhvervRequest, onSuccess: refresh });
  const failure = renew.error ?? cancel.error;
  return (
    <section className={CARD} aria-labelledby="requests-title">
      <h3 id="requests-title" className="text-base font-semibold text-foreground">{t.requestsTitle}</h3>
      {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
      <ul className="space-y-4">
        {requests.map((r) => (
          <li key={r.id} className="space-y-2">
            {r.confirmed ? (
              <>
                <p className="text-sm text-foreground">{t.requestConfirmed(r.confirmed.officialName, r.confirmed.cvr)}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    onClick={() => {
                      const { claim, cvr, officialName, role, existing } = r.confirmed!;
                      onContinue({ claim, cvr, officialName, role, existing });
                    }}
                  >
                    {t.requestContinue}
                  </Button>
                  <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                    {t.requestCancel}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{t.requestWaiting(formatFullDate(r.expiresAt, locale))}</p>
                {fresh?.id === r.id && <NewLink url={fresh.url} />}
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={renew.isPending} onClick={() => renew.mutate(r.id)}>
                    {t.requestNewLink}
                  </Button>
                  <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                    {t.requestCancel}
                  </Button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OfferCard({ organisation }: { organisation: OwnedOrganisation }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const accept = useMutation({
    mutationFn: () => acceptOwnership(organisation.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: MY_ORGANISATIONS_KEY }),
  });
  return (
    <div className={CARD}>
      <p className="text-sm text-foreground">{t.offerToYou(organisation.account.name ?? organisation.officialName)}</p>
      {accept.isError && <Notice tone="destructive" role="alert">{reasonOf(accept.error, t.failed)}</Notice>}
      <Button variant="primary" disabled={accept.isPending} onClick={() => accept.mutate()}>
        {t.acceptOffer}
      </Button>
    </div>
  );
}

/** `123`, `/profil/123` or a whole profile link: the profile number in it. */
function profileIdOf(text: string): EntityId<"user"> | null {
  const match = /(?:profil\/)?(\d{1,15})\/?$/.exec(text.trim());
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? (id as EntityId<"user">) : null;
}

function OrganisationCard({ organisation: org }: { organisation: OwnedOrganisation }) {
  const t = useT(m);
  const tv = useT(vm);
  const queryClient = useQueryClient();
  const [confirmReset, setConfirmReset] = useState(false);
  const [handOver, setHandOver] = useState("");
  const [handOverError, setHandOverError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: MY_ORGANISATIONS_KEY });

  const resend = useMutation({ mutationFn: () => resendActivation(org.id), onSuccess: () => setNote(t.activationSent) });
  const reset = useMutation({
    mutationFn: () => resetOrganisationTwoStep(org.id),
    onSuccess: () => {
      setConfirmReset(false);
      setNote(t.resetTwoStepDone);
      void refresh();
    },
  });
  const offer = useMutation({
    mutationFn: (userId: EntityId<"user">) => offerOwnership(org.id, userId),
    onSuccess: () => {
      setHandOver("");
      void refresh();
    },
    onError: (err) => setHandOverError(reasonOf(err, t.failed)),
  });
  const withdraw = useMutation({ mutationFn: () => withdrawOwnerOffer(org.id), onSuccess: () => void refresh() });

  const status = org.closedAt
    ? t.statusClosed
    : !org.activated
      ? t.statusNotActivated
      : !org.hasTwoStep
        ? t.statusNoTwoStep
        : org.verified
          ? t.statusVerified
          : t.statusNoTwoStep;
  const name = org.account.name ?? org.officialName;
  const failure = resend.error ?? reset.error ?? withdraw.error;

  const submitOffer = (e: FormEvent) => {
    e.preventDefault();
    const userId = profileIdOf(handOver);
    if (!userId) return setHandOverError(t.handOverInvalid);
    setHandOverError(null);
    offer.mutate(userId);
  };

  return (
    <div className={CARD}>
      <div>
        <h3 className="text-base font-semibold text-foreground">{name}</h3>
        <p className="text-sm text-muted-foreground">
          {org.officialName}
          {org.cvr && ` · ${t.cvr(org.cvr)}`}
        </p>
        <p className="text-sm text-muted-foreground">{org.email} · {status}</p>
      </div>
      {org.cvrFlaggedAt && <Notice tone="warning">{t.cvrFlagged}</Notice>}
      {note && <Notice tone="success" role="status">{note}</Notice>}
      {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
      {!org.closedAt && (
        <div className="flex flex-wrap gap-2">
          {!org.activated && (
            <Button variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate()}>
              {t.resendActivation}
            </Button>
          )}
          {org.hasTwoStep && (
            <Button variant="secondary" onClick={() => setConfirmReset(true)}>
              {t.resetTwoStep}
            </Button>
          )}
        </div>
      )}
      {!org.closedAt && (
        <ButtonLink href={vouchingPath(org.id)} variant="secondary">
          {tv.manageVouchers}
        </ButtonLink>
      )}
      {!org.closedAt &&
        (org.pendingOwner ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{t.offeredTo(org.pendingOwner.name ?? "")}</p>
            <Button variant="secondary" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
              {t.withdrawOffer}
            </Button>
          </div>
        ) : (
          <form className="space-y-2" onSubmit={submitOffer}>
            <h4 className="text-sm font-semibold text-foreground">{t.handOver}</h4>
            <Field label={t.handOverLabel} error={handOverError}>
              {(input) => <Input {...input} value={handOver} onChange={(e) => setHandOver(e.target.value)} />}
            </Field>
            <p className="text-xs text-muted-foreground">{t.handOverHint}</p>
            <Button type="submit" variant="secondary" disabled={offer.isPending || handOver.trim() === ""}>
              {t.handOverSubmit}
            </Button>
          </form>
        ))}
      <ConfirmDialog
        open={confirmReset}
        title={t.resetTwoStepTitle(name)}
        description={t.resetTwoStepBody}
        confirmLabel={t.resetTwoStepConfirm}
        cancelLabel={t.cancel}
        pending={reset.isPending}
        onConfirm={() => reset.mutate()}
        onCancel={() => setConfirmReset(false)}
      />
    </div>
  );
}

/**
 * "KAN VERIFICERE" (backend drizzle/0217): the organisations this person
 * verifies for (each a link to its page), and the ones asking them to.
 */
function Vouching({ me }: { me: Me }) {
  const t = useT(vm);
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["v1", "me"] });
  const accept = useMutation({ mutationFn: acceptVoucher, onSuccess: refresh });
  const decline = useMutation({ mutationFn: (id: EntityId<"organisation">) => removeVoucher(id, me.id), onSuccess: refresh });
  const vouching = me.vouching ?? [];
  const offers = me.vouchingOffers ?? [];
  if (vouching.length === 0 && offers.length === 0) return null;
  const failure = accept.error ?? decline.error;
  return (
    <section className={CARD} aria-labelledby="vouching-title">
      <h3 id="vouching-title" className="text-base font-semibold text-foreground">{t.sectionTitle}</h3>
      <p className="text-sm text-muted-foreground">{t.sectionIntro}</p>
      {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
      <ul className="space-y-3">
        {offers.map((o) => (
          <li key={`offer-${o.organisationId}`} className="space-y-2">
            <p className="text-sm text-foreground">{t.offerToYou(o.name)}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={accept.isPending} onClick={() => accept.mutate(o.organisationId)}>
                {t.acceptOffer}
              </Button>
              <Button variant="secondary" disabled={decline.isPending} onClick={() => decline.mutate(o.organisationId)}>
                {t.declineOffer}
              </Button>
            </div>
          </li>
        ))}
        {vouching.map((o) => (
          <li key={o.organisationId} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-foreground">{o.name}</span>
            <ButtonLink href={vouchingPath(o.organisationId)} variant="secondary">
              {t.open}
            </ButtonLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* SIGNED IN AS THE ORGANISATION */

function AsOrganisation({ me, organisation }: { me: Me; organisation: NonNullable<Me["organisation"]> }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const invites = useQuery({ queryKey: MY_ORGANISATION_INVITES_KEY, queryFn: fetchMyOrganisationInvites });
  const settle = () => {
    void queryClient.invalidateQueries({ queryKey: MY_ORGANISATION_INVITES_KEY });
    void queryClient.invalidateQueries({ queryKey: ["v1", "group"] });
  };
  const accept = useMutation({ mutationFn: acceptOrganisationInvite, onSuccess: settle });
  const decline = useMutation({ mutationFn: declineOrganisationInvite, onSuccess: settle });
  const failure = accept.error ?? decline.error;

  return (
    <div className="space-y-4">
      <div className={CARD}>
        <h3 className="text-base font-semibold text-foreground">{t.asOrgTitle(me.name ?? organisation.officialName)}</h3>
        <p className="text-sm text-muted-foreground">
          {organisation.officialName}
          {organisation.cvr && ` · ${t.cvr(organisation.cvr)}`}
        </p>
        <p className="text-sm text-muted-foreground">{t.asOrgIntro}</p>
        {organisation.needsTwoStep && (
          <>
            <Notice tone="warning">{t.needsTwoStep}</Notice>
            <ButtonLink href={TWO_STEP_SETTINGS} variant="primary">{t.setUpTwoStep}</ButtonLink>
          </>
        )}
        {!organisation.needsTwoStep && !organisation.ownerActive && <Notice tone="warning">{t.ownerInactive}</Notice>}
      </div>
      <div className={CARD}>
        <h3 className="text-base font-semibold text-foreground">{t.invitesTitle}</h3>
        {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
        {invites.isSuccess && invites.data.length === 0 && <p className="text-sm text-muted-foreground">{t.invitesNone}</p>}
        <ul className="space-y-3">
          {invites.data?.map((invite) => (
            <li key={invite.id} className="space-y-2">
              <p className="text-sm text-foreground">{t.inviteFrom(invite.group.name)}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" disabled={accept.isPending} onClick={() => accept.mutate(invite.id)}>
                  {t.accept}
                </Button>
                <Button variant="secondary" disabled={decline.isPending} onClick={() => decline.mutate(invite.id)}>
                  {t.decline}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
