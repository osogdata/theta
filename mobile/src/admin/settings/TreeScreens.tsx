import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, useNavigation } from "expo-router";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

import { serverMessage } from "../../comments/hooks";
import { useApi } from "../../dm/hooks";
import { ApiError } from "../../dm/transport";
import { groupKey } from "../../group/hooks";
import { ancestorsOf, directParent, flipSummary, groupPath, isSubGroup, spokenPath } from "../../group/subgroups";
import { useDebounced } from "../../group/ui";
import { GroupTile, ROW_TILE_SIZE } from "../../groups/GroupTile";
import { myGroupsKey } from "../../groups/hooks";
import type { Group } from "../../post/types";
import { useShell } from "../../shell/Shell";
import { ButtonRow, ChoiceRow, ListScreen, Section, ValueRow } from "../../ui/List";
import { useConfirm } from "../../ui/confirm";
import { Loader } from "../../ui/Loading";
import { SearchField } from "../../ui/SearchField";
import { useToast } from "../../ui/Toast";
import { useT } from "../../i18n";
import m from "../../i18n/messages/adminSettings";
import tree from "../../i18n/messages/subgroups";
import { refreshGroups, useAdminGroup } from "../hooks";
import { subGroupsKey, useUpdateGroup } from "./hooks";
import { PRIVACY_LEVELS, type PrivacyLevel } from "./logic";
import { Waiting } from "./parts";
import { WHO_CHOICES, flipPatch, whoOf, whoPatch, type Who, type WhoPatch } from "../../../../next-app/lib/subGroupWho";

/*
 * THE GROUP TREE's admin screens (OSO-1452 D5/D17, OSO-1361 D13), the web's
 * dialogs as pushed screens, as Slet gruppe is (§0.3): "Hvem kan finde og
 * blive medlem?", the switch's review when it removes people, and Flyt
 * (detach / attach).
 * Each confirms from the server's dry run, never from a guess of its own.
 */

export type Audience = "open" | "members_only";

/** The D5 preview, put in the cache by the settings screen before it pushes the review. */
export const audiencePreviewKey = (slug: string) => [...groupKey(slug), "audience-preview"];

/** An answer's label and help line, the web's `whoText` (components/WhoChoice.tsx). */
export function whoText(tt: (typeof tree)["da"], who: Who, parent: string | null) {
  switch (who) {
    case "members":
      return { label: tt.whoMembers(parent), help: tt.whoMembersHelp };
    case "membersApproval":
      return { label: tt.whoMembersApproval(parent), help: tt.whoMembersApprovalHelp };
    case "everyone":
      return { label: tt.whoEveryone, help: tt.whoEveryoneHelp };
    case "everyoneApproval":
      return { label: tt.whoEveryoneApproval, help: tt.whoEveryoneApprovalHelp };
    case "invited":
      return { label: tt.whoInvited, help: tt.whoInvitedHelp };
  }
}

/**
 * "Hvem kan finde og blive medlem?" (D17, Niels 2026-11-09): a sub-group's
 * one question in place of "Hvem er gruppen for?" + Synlighed, in the create
 * form and in settings. Each answer is an audience + level pair
 * (next-app/lib/subGroupWho.ts, which the web reads too). `parent` is the
 * direct parent's name, null when the reader may not see it ("overgruppen").
 */
export function WhoSection({ parent, value, onChange, disabled }: { parent: string | null; value: Who; onChange: (next: Who) => void; disabled?: boolean }) {
  const tt = useT(tree);
  return (
    <Section title={tt.whoLegend}>
      {WHO_CHOICES.map((who) => {
        const { label, help } = whoText(tt, who, parent);
        return <ChoiceRow key={who} label={label} hint={help} selected={value === who} disabled={disabled} onPress={() => onChange(who)} />;
      })}
    </Section>
  );
}

/** The sentence a level change asks with, the web's: a members-only sub-group is Offentlig for its parent's members (D4). */
function levelSentence(level: PrivacyLevel, audience: Audience, parent: string | null, tt: (typeof tree)["da"], tm: (typeof m)["da"]) {
  return level === "public_group" && audience === "members_only" ? tt.privacyWarningPublicMembersOnly(parent) : tm.privacyWarning(level);
}

const isLevel = (v: unknown): v is PrivacyLevel => PRIVACY_LEVELS.some((l) => l.value === v);

/** After a change to where the group sits or who it is for: every list that shows it, and its parent's. */
function refreshTree(qc: ReturnType<typeof useQueryClient>, parentSlugs: (string | undefined)[]) {
  void refreshGroups(qc);
  void qc.invalidateQueries({ queryKey: ["groups"] });
  void qc.invalidateQueries({ queryKey: myGroupsKey });
  for (const slug of parentSlugs) if (slug) void qc.invalidateQueries({ queryKey: subGroupsKey(slug) });
}

/**
 * Settings' half of the question (W2's flow), as the web's AudienceSetting:
 * only the fields that change, in one PATCH, and ONE question first. To
 * members-only reads the dry run: somebody would go -> the review screen,
 * which also says the new level; nobody -> the privacy warning when the level
 * changes, else saved at once. A level change asks with the privacy warning.
 * Only back to `open` saves at once. A 409 (someone joined since) pushes the
 * review.
 */
export function useWhoSwitch(group: Group | undefined, ref: string, push: (screen: string) => void) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const tt = useT(tree);
  const tm = useT(m);
  const update = useUpdateGroup(ref);
  const [checking, setChecking] = useState(false);
  const parent = group ? directParent(group) : null;
  const set = (next: Who) => {
    if (!group || checking) return;
    const patch = whoPatch({ audience: group.audience, privacyLevel: group.privacyLevel as PrivacyLevel, requiresApproval: group.requiresApproval }, next);
    if (!patch.audience && !patch.privacyLevel) return;
    // The review screen is told the new level, so it can say it and send it.
    const review = () => {
      void qc.invalidateQueries({ queryKey: audiencePreviewKey(ref) });
      push(flipScreen(patch));
    };
    const write = () =>
      update(patch).then(
        () => {
          refreshTree(qc, [parent?.slug]);
          toast(tt.whoSaved(whoText(tt, next, parent?.name ?? null).label));
        },
        (e) => (e instanceof ApiError && e.status === 409 ? review() : toast(serverMessage(e, tm.changeNotSaved))),
      );
    const askLevel = (level: PrivacyLevel) =>
      confirm(tm.changePrivacy, levelSentence(level, patch.audience ?? group.audience ?? "open", parent?.name ?? null, tt, tm), tm.changePrivacy, () => void write());
    if (patch.audience !== "members_only") {
      if (patch.privacyLevel) askLevel(patch.privacyLevel);
      else void write();
      return;
    }
    setChecking(true);
    api
      .audiencePreview(ref)
      .then(async (res) => {
        const preview = res.data!;
        if (!flipSummary(preview).empty) {
          qc.setQueryData(audiencePreviewKey(ref), preview);
          push(flipScreen(patch));
        } else if (patch.privacyLevel) askLevel(patch.privacyLevel);
        else await write();
      })
      .catch((e) => toast(serverMessage(e, tt.previewFailed)))
      .finally(() => setChecking(false));
  };
  return { set, checking };
}

/** The review screen's address, with the level the answer also sets. */
const flipScreen = (patch: WhoPatch) => `indstillinger-maalgruppe${patch.privacyLevel ? `?niveau=${patch.privacyLevel}` : ""}`;

/**
 * Skift til kun medlemmer af <overgruppe>? (D5): who is not in the parent
 * and goes, by name; applications and invitations counted; the rows the
 * cascade takes below (D8). The acting admin outside the parent gets P16's
 * sentence and no button. Confirming sends `confirmRemovals`; a 409 (the
 * list changed meanwhile) reads the preview again.
 */
export function AudienceFlipScreen({ slug, level: asked }: { slug: string; level?: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const tt = useT(tree);
  const tm = useT(m);
  const { group, ref, wait } = useAdminGroup(slug, (g) => g.can.administer && isSubGroup(g));
  const update = useUpdateGroup(ref);
  const parent = group ? directParent(group) : null;
  // The answer may change the level too: this one screen says it and sends it.
  const level = isLevel(asked) && asked !== group?.privacyLevel ? asked : null;
  const preview = useQuery({
    queryKey: audiencePreviewKey(ref),
    queryFn: async () => (await api.audiencePreview(ref)).data!,
    enabled: !!group,
    staleTime: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = tt.flipTitle(parent?.name ?? null);
  // Said once it is on screen: what the switch would do, or, under P16, why it is refused, the screen's only content (CONVENTIONS.md "Accessibility": dialogs are announced).
  const said = preview.data ? (preview.data.actorRemoved ? tt.notParentMember(parent?.name ?? null) : title) : null;
  useEffect(() => {
    if (said) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  if (!group) return <Waiting title={title} {...wait} />;
  if (!preview.data) return preview.isError ? <Waiting title={title} error retry={() => void preview.refetch()} /> : <ListScreen dockSpace={dockSpace}><Stack.Screen options={{ title }} /><Loader /></ListScreen>;

  const s = flipSummary(preview.data);
  const confirm = () => {
    setBusy(true);
    setError(null);
    update({ ...flipPatch({ audience: group.audience, privacyLevel: group.privacyLevel as PrivacyLevel, requiresApproval: group.requiresApproval }, level), confirmRemovals: true })
      .then(() => {
        const answer = whoOf("members_only", level ?? (group.privacyLevel as PrivacyLevel));
        toast(tt.whoSaved(whoText(tt, answer, parent?.name ?? null).label));
        navigation.goBack();
        refreshTree(qc, [parent?.slug]);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 409) void preview.refetch();
        const said = serverMessage(e, tt.previewFailed);
        setError(said);
        AccessibilityInfo.announceForAccessibility(said);
      })
      .finally(() => setBusy(false));
  };
  const counts = [
    s.applications + s.invitations > 0 ? tt.withdrawn(s.applications, s.invitations) : null,
    s.descendants > 0 ? tt.descendants(s.descendants) : null,
  ].filter(Boolean).join(" ");

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title }} />
      {s.actorRemoved ? (
        // P16: the admin is not in the parent; the server would refuse (403), so no button.
        <Section footer={tt.notParentMember(parent?.name ?? null)}>{null}</Section>
      ) : (
        <>
          {/* The rest past the preview's cap ("og N flere") only under named people, as the web's dialog. */}
          {s.active.length > 0 && (
            <>
              {/* The sentence above the names, as Slet gruppe's warning: a footer, not an all-caps title. */}
              <Section footer={tt.flipBody(parent?.name ?? null)}>{null}</Section>
              <Section footer={counts || undefined}>
                {s.active.map((name, i) => (
                  <ValueRow key={`${name}#${i}`} label={name} />
                ))}
                {s.unnamed > 0 && <ValueRow label={tt.unnamed(s.unnamed)} />}
              </Section>
            </>
          )}
          {s.active.length === 0 && counts !== "" && <Section footer={counts}>{null}</Section>}
          {level && <Section footer={levelSentence(level, "members_only", parent?.name ?? null, tt, tm)}>{null}</Section>}
          <Section footer={error ?? undefined}>
            <ButtonRow label={tt.flipConfirm(preview.data.removedCount)} destructive busy={busy} onPress={confirm} />
          </Section>
        </>
      )}
    </ListScreen>
  );
}

/** One line per thing the move preview found: the D13 audience outcome, then what it removes. */
function movePreviewLines(
  p: { audience: Audience | null; removedCount: number; actorRemoved: boolean } | undefined,
  target: string | null,
  tt: (typeof tree)["da"],
  /** The group is members-only today, so an `open` outcome widens it rather than keeps it. */
  wasMembersOnly = false,
) {
  if (!p) return [];
  return [
    target && p.audience === "members_only" ? tt.willBeMembersOnly(target) : null,
    target && p.audience === "open" ? (wasMembersOnly ? tt.becomesOpen : tt.staysOpen) : null,
    p.removedCount > 0 ? tt.moveRemoves(p.removedCount) : null,
    p.actorRemoved ? tt.moveRemovesYou : null,
  ].filter((x): x is string => !!x);
}

/**
 * Says the move preview's lines when they change (CONVENTIONS.md "Accessibility":
 * errors are announced): a refusal (groupTooDeep, the both-admins 403) dims
 * the button, and the D13 outcome is only in a footer otherwise.
 */
function useAnnounced(lines: string) {
  useEffect(() => {
    if (lines) AccessibilityInfo.announceForAccessibility(lines);
  }, [lines]);
}

/** A move's write, the same for both screens: after it, back to settings and every list re-read. */
function useMove(ref: string, oldParent: string | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigation = useNavigation();
  const tt = useT(tree);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (body: { parentGroupId: Group["id"] | null; privacyLevel?: PrivacyLevel }, done: string, newParent?: string) => {
    setBusy(true);
    setError(null);
    api
      .moveGroup(ref, body)
      .then(() => {
        toast(done);
        // Back first: an ancestor's admin who detached no longer administers
        // the group, and the re-read would otherwise send this screen away too.
        navigation.goBack();
        refreshTree(qc, [oldParent, newParent]);
      })
      .catch((e) => {
        // The server's reason: groupTooDeep, groupCycle, "Du skal være administrator af begge grupper."
        const said = serverMessage(e, tt.moveFailed);
        setError(said);
        AccessibilityInfo.announceForAccessibility(said);
      })
      .finally(() => setBusy(false));
  };
  return { run, busy, error };
}

/**
 * Gør til selvstændig gruppe (D13): the level it gets as a top-level group,
 * prefilled with today's, "Gruppen bliver synlig for alle" on Offentlig, and
 * what the move preview says it removes.
 */
export function DetachGroupScreen({ slug }: { slug: string }) {
  const api = useApi();
  const { dockSpace } = useShell();
  const tt = useT(tree);
  const tm = useT(m);
  const { group, ref, wait } = useAdminGroup(slug, (g) => g.can.move && isSubGroup(g));
  const [privacy, setPrivacy] = useState<PrivacyLevel | null>(null);
  const chosen = privacy ?? (group?.privacyLevel as PrivacyLevel | undefined) ?? "private_group";
  const preview = useQuery({
    queryKey: [...groupKey(ref), "move-preview", null, chosen],
    queryFn: async () => (await api.movePreview(ref, { parentGroupId: null, privacyLevel: chosen })).data!,
    enabled: !!group,
    retry: false,
  });
  const move = useMove(ref, group ? directParent(group)?.slug : undefined);
  const refused = preview.isError ? serverMessage(preview.error, tt.moveFailed) : null;
  const lines = [chosen === "public_group" ? tt.visibleToAll : null, ...movePreviewLines(preview.data, null, tt), refused].filter(Boolean).join("\n");
  useAnnounced(group ? lines : "");
  if (!group) return <Waiting title={tt.detach} {...wait} />;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tt.detach }} />
      <Section title={tm.visibility} footer={lines || undefined}>
        {PRIVACY_LEVELS.map((l) => (
          <ChoiceRow key={l.value} label={tm.privacy(l.value)} selected={l.value === chosen} onPress={() => setPrivacy(l.value)} />
        ))}
      </Section>
      <Section footer={move.error ?? undefined}>
        <ButtonRow
          label={tt.detach}
          busy={move.busy || preview.isFetching}
          disabled={!preview.data}
          onPress={() => move.run({ parentGroupId: null, privacyLevel: chosen }, tt.detached)}
        />
      </Section>
    </ListScreen>
  );
}

/**
 * Flyt under en anden gruppe (D13): the groups this one may go under
 * (`move-targets`: only the groups the viewer administers, staff too, each
 * with its path; one too deep for it greyed out with why, OSO-1572), as the
 * app's search field over its group rows (the group's tile, as Mine grupper's),
 * then what the move does (the D13 audience outcome and
 * what it removes) before it is confirmed.
 */
export function AttachGroupScreen({ slug }: { slug: string }) {
  const api = useApi();
  const { dockSpace } = useShell();
  const tt = useT(tree);
  const { group, ref, wait } = useAdminGroup(slug, (g) => g.can.move);
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 250);
  const [target, setTarget] = useState<Group | null>(null);
  const targets = useQuery({
    queryKey: [...groupKey(ref), "move-targets", q],
    queryFn: async () => (await api.moveTargets(ref, q || undefined)).data ?? [],
    enabled: !!group,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const preview = useQuery({
    queryKey: [...groupKey(ref), "move-preview", target?.id ?? null],
    queryFn: async () => (await api.movePreview(ref, { parentGroupId: target!.id })).data!,
    enabled: !!group && !!target,
    retry: false,
  });
  const move = useMove(ref, group ? directParent(group)?.slug : undefined);
  const refused = preview.isError ? serverMessage(preview.error, tt.moveFailed) : null;
  const lines = [...movePreviewLines(preview.data, target?.name ?? null, tt, group?.audience === "members_only"), refused].filter(Boolean).join("\n");
  useAnnounced(group && target ? lines : "");
  if (!group) return <Waiting title={tt.attach} {...wait} />;
  const rows = targets.data ?? [];
  return (
    <ListScreen dockSpace={dockSpace} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: tt.attach }} />
      {/* Why a sibling they do not administer is not there (OSO-1572). */}
      <Section footer={tt.attachAdminOnly}>
        <SearchField value={text} onChangeText={setText} placeholder={tt.searchGroups} />
      </Section>
      <Section
        footer={
          targets.isError ? serverMessage(targets.error, tt.targetsFailed) : targets.isSuccess && rows.length === 0 ? tt.noTargets : undefined
        }
      >
        {rows.map((g) => {
          const why = unavailableText(tt, g.unavailableReason);
          return (
            <ChoiceRow
              key={g.id}
              label={g.name}
              leading={<GroupTile id={g.id} name={g.name} cover={g.coverSquareUrl2x ?? g.coverImageUrl} size={ROW_TILE_SIZE} />}
              // The path the reader may see (D12): which "Udvalg" this is. The reason wraps under it.
              hint={[groupPath(g), why].filter(Boolean).join("\n") || undefined}
              // Read with commas, not "›" (the web's spokenPath).
              spoken={[g.name, ancestorsOf(g).length > 0 ? spokenPath(g) : null, why].filter(Boolean).join(", ")}
              selected={target?.id === g.id}
              disabled={why !== null}
              onPress={() => setTarget(g)}
            />
          );
        })}
      </Section>
      {targets.isLoading && <Loader />}
      {target && (
        <Section footer={[lines, move.error].filter(Boolean).join("\n") || undefined}>
          <ButtonRow
            label={tt.moveConfirm(target.name)}
            busy={move.busy || preview.isFetching}
            disabled={!preview.data}
            onPress={() => move.run({ parentGroupId: target.id }, tt.moved, target.slug)}
          />
        </Section>
      )}
    </ListScreen>
  );
}

/** Why a listed move target cannot be picked; `null` when it can. A reason this build does not know is still a no. */
function unavailableText(tt: (typeof tree)["da"], reason: string | null | undefined): string | null {
  if (!reason) return null;
  if (reason === "tooDeep") return tt.unavailableTooDeep;
  return tt.unavailable;
}
