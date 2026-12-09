"use client";

import { Card } from "@/components/ui/Card";
import { Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTitle } from "@/lib/hooks/useTitle";
import type { EntityId, Group } from "@theta/api-client";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useCreateGroup } from "@/lib/hooks/useGroups";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { useUpload } from "@/lib/hooks/useUpload";
import { ImageCropper, croppedFile } from "@/components/ImageCropper";
import { COVER_ASPECT } from "@/lib/coverAspect";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupCreate";
import common from "@/lib/i18n/messages/common";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PAGE_HEADER_ACTION_CLASS } from "@/components/ui/PageHeader";
import { CreateGroupPlaceholder } from "./CreateGroupPlaceholder";
import { LoadGate } from "@/components/ui/Loading";
import {
  CREATE_DEFAULTS,
  KIND_TEXT,
  WIZARD_STEPS,
  createGroupBody,
  kindFields,
  stepOf,
  type CreateFields,
  type KindChoice,
} from "@/lib/groupKinds";
import { errorText, pinProblem } from "@/lib/errors";
import { CoverDropZone, PageTitle, TOP_WIDTH, type Answers, type Rule } from "./parts";
import { StartChoice, pathOf, type Path } from "./StartChoice";
import { QuickForm } from "./QuickForm";
import { Wizard } from "./Wizard";
import { WhoChoice } from "@/components/WhoChoice";
import { WHO_CHOICES, WHO_PAIRS, type Who } from "@/lib/subGroupWho";
import { VerificationWall } from "@/components/VerificationSheet";
import Link from "next/link";
import { useVerificationGate } from "@/lib/hooks/useVerification";

/** Nothing picked yet, or one of the two ways in. */
type View = "choice" | Path;

const TOTAL = WIZARD_STEPS.length;

/**
 * THE URL IS WHERE THE PAGE IS (`?start=hurtig`, `?start=trin&trin=3`, and
 * `?oprettet=<slug>` for the invite step), read through `useSearchParams`, and
 * every move is a `history.pushState`, so the browser's Back walks back
 * through the wizard and to the start choice before it leaves the page. The
 * answers live in memory only: a reload starts the wizard over (accepted),
 * and a step past the furthest one reached shows as that one.
 *
 * Each entry we push carries how many there are above the page's arrival
 * (`DEPTH`), so that after "Opret gruppe" the page can go back down to its
 * arrival and put the invite step there: Back from it then leaves the page,
 * instead of walking through steps of a group that now exists. The arrival
 * is rebased to 0 on every load, so a count from before a reload never sends
 * the page back into the previous document.
 */
const DEPTH = "createGroupDepth";
const depthHere = (): number => (window.history.state?.[DEPTH] as number | undefined) ?? 0;

function viewOf(start: string | null): View {
  return pathOf(start) ?? "choice";
}

function urlFor(view: View, step: number): string {
  const url = new URL(window.location.href);
  url.searchParams.delete("oprettet");
  if (view === "choice") url.searchParams.delete("start");
  else url.searchParams.set("start", view === "form" ? "hurtig" : "trin");
  if (view === "wizard") url.searchParams.set("trin", String(step));
  else url.searchParams.delete("trin");
  return url.pathname + url.search;
}

function inviteUrl(slug: string): string {
  const url = new URL(window.location.href);
  url.search = new URLSearchParams({ oprettet: slug }).toString();
  return url.pathname + url.search;
}

export default function OpretGruppePage() {
  return (
    <Suspense fallback={<CreateGroupPlaceholder />}>
      <OpretGruppeContent />
    </Suspense>
  );
}

/**
 * The group made in the wizard, and the visit it belongs to. Next keeps this
 * page mounted across a search-param-only navigation (the side menu's "Opret
 * gruppe" while on it), so a URL that no longer names the made group starts a
 * new visit: `CreateFlow` is keyed by it and starts over with empty answers.
 */
function OpretGruppeContent() {
  const searchParams = useSearchParams();
  const isSubGroup = !!searchParams.get("parent_group_id");
  const oprettet = searchParams.get("oprettet");
  const [created, setCreated] = useState<Group | null>(null);
  /** Between "Opret gruppe" and the URL naming the group: no starting over meanwhile. */
  const [arriving, setArriving] = useState(false);
  const [visit, setVisit] = useState(0);
  if (created && arriving && oprettet === created.slug) setArriving(false);
  if (created && !arriving && oprettet !== created.slug) {
    setCreated(null);
    setVisit((v) => v + 1);
  }

  // This load's entry is the arrival, whatever an earlier document left in
  // it; and the URL says the step that shows (a deep `?trin=5` shows step 1).
  // It must run after Next has patched `history` (its Router's mount effect),
  // or the entry loses Next's `__NA` and the rewind after Opret reloads the
  // page. The `<Suspense>` above is what makes this page hydrate later than
  // the Router; keep it.
  useEffect(() => {
    if (isSubGroup) return;
    const view = viewOf(new URLSearchParams(window.location.search).get("start"));
    window.history.replaceState({ [DEPTH]: 0 }, "", urlFor(view, 1));
  }, [isSubGroup]);

  const onCreated = (group: Group) => {
    setCreated(group);
    setArriving(true);
    const depth = depthHere();
    const atArrival = () => window.history.replaceState({ [DEPTH]: 0 }, "", inviteUrl(group.slug));
    if (depth > 0) {
      window.addEventListener("popstate", atArrival, { once: true });
      window.history.go(-depth);
    } else {
      atArrival();
    }
  };

  // "Ryd alt og start forfra": a new visit, with empty answers, at the start choice.
  return <CreateFlow key={visit} created={created} onCreated={onCreated} onStartOver={() => setVisit((v) => v + 1)} />;
}

/**
 * "OPRET GRUPPE" (OSO-1174): first a choice between Hurtig oprettelse (the
 * form) and Trin for trin (the wizard), then that, with the choice shrunk to
 * two cards above it to switch by. Both edit the same answers, so switching
 * keeps everything. Sub-groups (`?parent_group_id`) get the form directly:
 * no choice, no wizard, and no sub-group of their own.
 */
function CreateFlow({
  created,
  onCreated,
  onStartOver,
}: {
  created: Group | null;
  onCreated: (group: Group) => void;
  onStartOver: () => void;
}) {
  const searchParams = useSearchParams();
  const parentGroupId = searchParams.get("parent_group_id");
  // The parent's own name, read from the server: "Medlemmer af …" and
  // "Undergruppe af …" name it even when the URL carries no `parent_name`.
  const parentGroup = useV1Group(parentGroupId ?? "").data;
  const parentGroupName = parentGroup?.name ?? searchParams.get("parent_name");
  const isSubGroup = !!parentGroupId;
  const t = useT(m);
  const tc = useT(common);
  const [askStartOver, setAskStartOver] = useState(false);
  const { readOnly } = useVerificationGate();
  // Called up here, not in the JSX: a call on `t` below `handleCroppedCover`
  // makes the React Compiler give up on that callback's memoization.
  const subGroupLine = parentGroupName ? t.subGroupOf(parentGroupName) : null;
  useTitle(isSubGroup ? t.createSubGroup : t.createGroup);
  const router = useRouter();
  const { isLoading: userLoading } = useCurrentUser();
  const upload = useUpload();
  const createGroup = useCreateGroup();
  // A double click on Opret would make two groups: the lock holds from the first click.
  const lock = useSubmitLock();
  const ids = useId();
  const nameId = `${ids}-name`;

  /** Until the page's first move, the URL's step is not believed: a deep `?trin=5` shows step 1. */
  const [moved, setMoved] = useState(false);
  /** The wizard's step when it was last on screen: where Trin for trin picks up again. */
  const [lastStep, setLastStep] = useState(1);
  /** The field to focus when the wizard arrives at the step it was sent to. */
  const pendingFocusRef = useRef<string | null>(null);

  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [place, setPlace] = useState<Answers["place"]>({ baseLocation: null, point: null });
  const [coverImageUploadId, setCoverImageUploadId] = useState<EntityId<"upload"> | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [cropperImage, setCropperImage] = useState<File | null>(null);
  // No rows until "+ Tilføj …"; empty rows are not sent.
  const [rules, setRules] = useState<Rule[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  // A sub-group's level is its answer to "Hvem kan finde og blive medlem?" (D17), first answer first.
  const [fields, setFields] = useState<CreateFields>(() =>
    isSubGroup ? { ...CREATE_DEFAULTS, privacyLevel: WHO_PAIRS[WHO_CHOICES[0]].privacyLevel } : CREATE_DEFAULTS,
  );
  const [kind, setKind] = useState<KindChoice | null>(null);
  // A new sub-group is for the parent's members unless chosen otherwise (D5,
  // D17): one question, whose answer is the audience and the level.
  const [who, setWho] = useState<Who>(WHO_CHOICES[0]);
  const chooseWho = (next: Who) => {
    setWho(next);
    setFields((f) => ({ ...f, privacyLevel: WHO_PAIRS[next].privacyLevel }));
  };
  // The form offers Undergrupper once the wizard has made one (decision #12),
  // and keeps it, so it doesn't vanish under the pointer when the last goes.
  const [subGroupSeen, setSubGroupSeen] = useState(false);
  if (fields.subGroups.length > 0 && !subGroupSeen) setSubGroupSeen(true);
  // Opret stays pressable in the form: without a name it says so above it and under the field.
  const [nameTried, setNameTried] = useState(false);
  /** The form's own Opret was pressed: its warning is for that, not for the wizard's way to the name. */
  const [formOpretTried, setFormOpretTried] = useState(false);

  const names = { board: t.subBoard, organisers: t.subOrganisers };
  const view: View = isSubGroup ? "form" : created ? "wizard" : viewOf(searchParams.get("start"));
  const step = created ? TOTAL : moved ? Math.min(Math.max(Number(searchParams.get("trin")) || 1, 1), TOTAL) : 1;
  if (view === "wizard" && !created && step !== lastStep) setLastStep(step);
  const busy = createGroup.isPending;
  // Sent to a step by the summary's Ændr: "Tilbage til opsummeringen" until it
  // is back there, by any way. "sent" until the step has left the summary: the
  // URL's step arrives after the press (Next applies it in a transition).
  const [fromSummary, setFromSummary] = useState<"sent" | "away" | null>(null);
  const atSummary = view === "wizard" && step === stepOf("review");
  if (fromSummary === "sent" && !atSummary) setFromSummary("away");
  if (fromSummary === "away" && atSummary) setFromSummary(null);

  const go = (next: View, nextStep: number) => {
    setMoved(true);
    // A failed create belongs to the press that failed: moving on clears it.
    createGroup.reset();
    const url = urlFor(next, nextStep);
    // A double click builds the same URL twice from one render: one entry, or Back seems dead.
    if (url === window.location.pathname + window.location.search) return;
    window.history.pushState({ [DEPTH]: depthHere() + 1 }, "", url);
  };

  // Back into the wizard where it was left.
  const choose = (path: Path) => go(path, lastStep);

  /** `null`: the chosen kind clicked again, un-chosen; what it set up stays. */
  const pickKind = (next: KindChoice | null) => {
    setKind(next);
    if (next) setFields(kindFields(next, names));
  };

  const answers: Answers = {
    fields,
    setFields,
    name,
    setName,
    about,
    setAbout,
    place,
    setPlace,
    rules,
    setRules,
    questions,
    setQuestions,
  };

  // Both ways in send every answer: one picked in the wizard is kept after a switch to Hurtig.
  const body = () =>
    createGroupBody(fields, {
      name,
      description: about,
      coverImageUploadId,
      baseLocation: place.baseLocation,
      point: place.point,
      rules,
      questions,
      parentGroupId: parentGroupId ? (Number(parentGroupId) as Group["id"]) : null,
      audience: WHO_PAIRS[who].audience,
    });

  /** A field that stops Opret or Næste: flagged, with where it is. */
  const nameStop = () => {
    if (name.trim()) return null;
    setNameTried(true);
    return { field: nameId, step: stepOf("name") };
  };
  function submitForm() {
    setFormOpretTried(true);
    if (nameStop()) return;
    // The mutation owns the invalidation; the response is the GROUP itself.
    lock(() => createGroup.mutateAsync(body(), { onSuccess: (group) => router.push(`/grupper/${group.slug}`) }));
  }

  /** The summary's "Giv gruppen et navn": to the name, flagged, with the cursor in it. */
  const toName = () => {
    nameStop();
    pendingFocusRef.current = nameId;
    go("wizard", stepOf("name"));
  };

  function createFromWizard() {
    const stop = nameStop();
    if (stop) {
      pendingFocusRef.current = stop.field;
      return go("wizard", stop.step);
    }
    lock(() => createGroup.mutateAsync(body(), { onSuccess: onCreated }));
  }

  const pickCover = (file: File) => setCropperImage(file);

  const handleCroppedCover = useCallback(
    async (blob: Blob, squareAt?: number) => {
      setCropperImage(null);
      const localUrl = URL.createObjectURL(blob);
      setCoverPreviewUrl(localUrl);
      try {
        const file = croppedFile(blob, "cover");
        // TODO(scope): the cover is uploaded before the group exists, and
        // `{type:"cover", id}` needs a group id. `UploadScope` has no variant
        // for a not-yet-created group; see `blockedOn`.
        const result = await upload.mutateAsync({ file, scope: { type: "avatar" }, squareAt });
        setCoverImageUploadId(result.id);
        setCoverPreviewUrl(result.url);
      } catch {
        setCoverPreviewUrl(null);
        setCoverImageUploadId(null);
      }
    },
    [upload],
  );

  if (userLoading) return <CreateGroupPlaceholder subGroup={isSubGroup} start={searchParams.get("start")} />;
  // OSO-1577: read-only until verified. Said in the form's place, with the way
  // back: a form whose every control opened a sheet had no way out of it.
  if (readOnly) {
    return (
      <VerificationWall>
        <p>
          <Link href="/grupper" className="text-sm font-medium text-primary hover:underline">
            {t.startExploreLink}
          </Link>
        </p>
      </VerificationWall>
    );
  }
  const showChoice = !isSubGroup && !created;

  const cover = (
    <CoverDropZone
      previewUrl={coverPreviewUrl}
      busy={upload.isPending}
      onFile={pickCover}
      label={upload.isPending ? t.uploading : coverPreviewUrl ? t.changeImage : null}
      dropLabel={t.coverDrop}
      tapLabel={t.chooseImage}
      previewAlt={t.coverPreviewAlt}
    />
  );

  return (
    // No padding of its own: the layout's 16px, as a group's admin pages (and their 672px column).
    <div className={`mx-auto ${view === "wizard" ? "max-w-[55.5rem]" : "max-w-2xl"}`}>
      {/* In the app the native header names the page (mobile WebScreen). */}
      <PageTitle title={isSubGroup ? t.createSubGroup : t.createNewGroup} line={subGroupLine}>
        {/* Once a way in is chosen, on the title's line, so nothing moves when it comes. */}
        {showChoice && view !== "choice" && (
          <button type="button" aria-label={t.startOver} onClick={() => setAskStartOver(true)} disabled={busy} className={PAGE_HEADER_ACTION_CLASS}>
            <span className="sm:hidden">{t.startOverShort}</span>
            <span className="hidden sm:inline">{t.startOver}</span>
          </button>
        )}
      </PageTitle>
      {/* Once the group exists there is no going back to a form for it. */}
      {showChoice && (
        <Card className={`${TOP_WIDTH} mb-4`}>
          <StartChoice chosen={view === "choice" ? null : view} onChoose={choose} disabled={busy} />
        </Card>
      )}

      <LoadGate ready className="flex flex-col gap-4">

        {view === "form" && (
          <QuickForm
            answers={answers}
            namePlaceholder={t[KIND_TEXT[kind ?? "andet"].name]}
            aboutPlaceholder={t[KIND_TEXT[kind ?? "andet"].about]}
            showSubGroup={subGroupSeen && !isSubGroup}
            who={isSubGroup ? <WhoChoice value={who} onChange={chooseWho} parentName={parentGroupName} /> : undefined}
            cover={cover}
            nameId={nameId}
            nameError={nameTried}
            nameWarning={formOpretTried && !name.trim()}
            autoFocusName={isSubGroup}
            submitLabel={isSubGroup ? t.createSubGroup : t.createGroup}
            // Through the navigation to the new group too: a second press would make a second one.
            creating={busy || createGroup.isSuccess}
            createFailed={createGroup.isError}
            // The server's own sentence where it has one: "Grupper kan højst
            // ligge i 3 niveauer." under a bottom-level parent, which no retry fixes.
            createFailedText={errorText(createGroup.error, t.createGroupFailed)}
            pinProblem={pinProblem(createGroup.error)}
            onSubmit={submitForm}
          />
        )}
        {view === "wizard" && (
          <Wizard
            step={step}
            created={created}
            kind={kind}
            onPickKind={pickKind}
            answers={answers}
            names={names}
            cover={cover}
            hasCover={coverImageUploadId !== null}
            nameError={nameTried}
            onGo={(n) => go("wizard", n)}
            onChangeFromSummary={(n) => {
              setFromSummary("sent");
              go("wizard", n);
            }}
            backToSummary={fromSummary !== null}
            onNext={(toSummary) => go("wizard", toSummary ? stepOf("review") : step + 1)}
            onToName={toName}
            onCreate={createFromWizard}
            creating={busy}
            createFailed={createGroup.isError}
            pinProblem={pinProblem(createGroup.error)}
            nameId={nameId}
            pendingFocusRef={pendingFocusRef}
          />
        )}
      </LoadGate>

      <ConfirmDialog
        open={askStartOver}
        title={t.startOverTitle}
        description={t.startOverText}
        cancelLabel={tc.cancel}
        confirmLabel={t.startOverConfirm}
        onCancel={() => setAskStartOver(false)}
        onConfirm={() => {
          setAskStartOver(false);
          go("choice", 1);
          onStartOver();
        }}
      />

      {cropperImage && (
        <ImageCropper
          src={cropperImage}
          aspect={COVER_ASPECT}
          square={{ name }}
          onCrop={handleCroppedCover}
          onCancel={() => setCropperImage(null)}
        />
      )}
    </div>
  );
}
