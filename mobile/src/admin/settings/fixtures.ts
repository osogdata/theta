import type { EntityId } from "@theta/api-client";

import type { ApiRequest, ApiResponse } from "../../dm/transport";
import type { Group, GroupRule } from "../../post/types";

/** A group's cover and its small copies (s96, s240) together, so a list row never shows another group's. */
function coverOf(seed: string | null): Pick<Group, "coverImageUrl" | "coverThumbUrl" | "coverThumbUrl2x"> {
  if (!seed) return { coverImageUrl: null, coverThumbUrl: null, coverThumbUrl2x: null };
  return {
    coverImageUrl: `https://picsum.photos/seed/${seed}/1200/400`,
    coverThumbUrl: `https://picsum.photos/seed/${seed}/96/32`,
    coverThumbUrl2x: `https://picsum.photos/seed/${seed}/240/80`,
  };
}

/**
 * The fixture server's group-admin settings (src/dm/fixtures.ts asks it
 * first). It answers ONLY what it owns: Klimagruppen Vesterbro and the
 * sub-groups made here, the rules of a group the viewer administers, and the
 * writes of Gruppeindstillinger/Faner (`SETTINGS` below) to such a group. A
 * group another area answers for keeps that area's document — the admin
 * queues' counts, the emoji policy — with what the admin changed here laid
 * over it: `rest` asks the areas after this one. Anything else is null.
 *
 * Klimagruppen is a TOP-LEVEL group Jakob administers. Its listed sub-groups
 * are Fælleshaven and Cykelværkstedet, so a tap on one opens a real fixture
 * group; and since it has sub-groups, deleting it answers the server's 422.
 *
 * The group tree (OSO-1452, N9): a sub-group made here sits at its parent's
 * depth + 1 with its ancestors, so making one under a sub-group made here
 * gives a depth-3 tree; it is members-only unless asked otherwise. Its
 * audience switch, detach and attach answer with fixed dry runs: two people
 * outside the parent (one an applicant) and one row below.
 */

type Rest = (req: ApiRequest) => ApiResponse | null | undefined;

const eid = <E extends string>(n: number) => n as EntityId<E>;
const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: {}, ...extra } });
const notFound = (): ApiResponse => ({ status: 404, body: { error: { code: "notFound", message: "Ikke fundet" } } });
const refused = (message: string): ApiResponse => ({ status: 422, body: { error: { code: "unprocessable", message } } });

const KLIMA = { id: eid<"group">(79), slug: "klimagruppen", name: "Klimagruppen Vesterbro" };
const CHILDREN = ["faelleshaven", "cykelvaerkstedet"];

/** The PATCH fields this file stores; a write with any other (moderationMode, the emoji policy) is another area's. */
const SETTINGS = new Set([
  "name", "description", "privacyLevel", "requiresApproval", "applicationQuestions",
  "allowAnonymousPosts", "allowPublicPosts", "documentsWhoCanUpload", "hiddenTabs", "baseLocation", "coverImageUploadId",
  "audience", "confirmRemovals", "sidebarCards", "whoCanInvite",
]);

const patches = new Map<number, Partial<Group>>();
const deleted = new Set<number>();
const created = new Map<number, Group[]>();
const rules = new Map<number, GroupRule[]>();
let seq = 7400;

const dataOf = <T>(res: ApiResponse | null | undefined): T | null => (res?.status === 200 ? (res.body as { data: T }).data : null);
const isKlima = (raw: string) => raw === KLIMA.slug || raw === String(KLIMA.id);

/**
 * A group's document as the fixtures stand now: null once deleted here,
 * undefined for a group no area knows. `own` says whether this file made it.
 */
function doc(ref: string, rest: Rest): { g: Group | null; own: boolean } | undefined {
  const raw = decodeURIComponent(ref);
  let base: Group | null;
  let own = true;
  if (isKlima(raw)) {
    // Fælleshaven's document (Jakob its admin) under another name.
    const have = dataOf<Group>(rest({ method: "GET", path: "/groups/faelleshaven" }))!;
    base = {
      ...have,
      ...KLIMA,
      description: "Vi mødes hver anden tirsdag og arbejder for et grønnere Vesterbro.",
      ...coverOf("cover-klimagruppen"),
      baseLocation: "kommune:0101",
      parentGroup: null,
      ancestors: [],
      depth: 1,
      audience: null,
      subGroupCount: CHILDREN.length,
      privacyLevel: "public_group",
      requiresApproval: true,
      applicationQuestions: ["Hvor på Vesterbro bor du?", "Hvad vil du gerne arbejde med?"],
      pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    };
  } else {
    base = [...created.values()].flat().find((g) => g.slug === raw || String(g.id) === raw) ?? null;
    if (!base) {
      own = false;
      base = dataOf<Group>(rest({ method: "GET", path: `/groups/${ref}` }));
    }
  }
  if (!base) return undefined;
  if (deleted.has(base.id)) return { g: null, own };
  return { g: { ...base, ...patches.get(base.id) }, own };
}

function rulesOf(g: Group, rest: Rest): GroupRule[] {
  if (!rules.has(g.id)) {
    const seeded = dataOf<GroupRule[]>(rest({ method: "GET", path: `/groups/${g.slug}/rules` })) ?? [];
    rules.set(g.id, seeded.map((r) => ({ ...r, can: { edit: true, delete: true } })));
  }
  return rules.get(g.id)!;
}
const renumber = (list: GroupRule[]) => list.forEach((r, i) => (r.position = i + 1));

/** Top-level groups made here, kept under a parent id no group has. */
const TOP = 0;
const slugOf = (name: string, id: number) => `${name.toLowerCase().replace(/[^a-z0-9æøå]+/g, "-")}-${id}`;

/**
 * `POST /groups` without a parent, as the server does it (OSO-1034): the
 * viewer its admin, the rules in order, the sub-groups at the level asked
 * (D7) and members-only (D5), and a sub-group takes `undergrupper` off the
 * hidden tabs. Fælleshaven's
 * document (Jakob its admin) is the template, as Klimagruppen's is.
 */
function createTopLevel(b: Record<string, unknown>, rest: Rest): ApiResponse | null {
  const base = dataOf<Group>(rest({ method: "GET", path: "/groups/faelleshaven" }));
  if (!base) return null;
  const id = seq++;
  const name = String(b.name);
  const privacyLevel = (b.privacyLevel as Group["privacyLevel"] | undefined) ?? "private_group";
  const subs = (b.subGroups as { name: string; privacyLevel: Group["privacyLevel"] }[] | undefined) ?? [];
  const hidden = ((b.hiddenTabs as string[] | undefined) ?? []).filter((tab) => !(subs.length > 0 && tab === "undergrupper"));
  const g: Group = {
    ...base,
    id: eid<"group">(id),
    slug: slugOf(name, id),
    name,
    description: (b.description as string | null) ?? null,
    privacyLevel,
    requiresApproval: privacyLevel !== "public_group" || !!b.requiresApproval,
    applicationQuestions: (b.applicationQuestions as string[] | undefined) ?? [],
    baseLocation: (b.baseLocation as string | null) ?? null,
    ...coverOf(b.coverImageUploadId ? `upload-${b.coverImageUploadId}` : null),
    documentsWhoCanUpload: (b.documentsWhoCanUpload as Group["documentsWhoCanUpload"] | undefined) ?? "members",
    hiddenTabs: hidden,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: subs.length,
    memberCount: 1,
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
  };
  created.set(TOP, [g, ...(created.get(TOP) ?? [])]);
  created.set(
    id,
    subs.map((s) => {
      const sid = seq++;
      const subPrivacy = s.privacyLevel ?? privacyLevel;
      // The server's sub-group: its own defaults, not the parent's settings.
      return {
        ...g,
        id: eid<"group">(sid),
        slug: slugOf(s.name, sid),
        name: s.name,
        description: null,
        privacyLevel: subPrivacy,
        requiresApproval: subPrivacy !== "public_group",
        applicationQuestions: [],
        documentsWhoCanUpload: "members",
        whoCanInvite: "admins",
        baseLocation: null,
        parentGroup: { id: g.id, slug: g.slug, name },
        ancestors: [{ id: g.id, slug: g.slug, name, depth: 1 }],
        depth: 2,
        audience: "members_only" as const,
        subGroupCount: 0,
        ...coverOf(null),
        hiddenTabs: [],
      };
    }),
  );
  const ruleRows = (b.rules as { title: string; body?: string | null }[] | undefined) ?? [];
  rules.set(
    id,
    ruleRows.map((r, i) => ({ id: eid<"groupRule">(seq++), position: i + 1, title: r.title, body: r.body ?? null, createdAt: new Date().toISOString(), can: { edit: true, delete: true } })),
  );
  return { status: 201, body: { data: g, meta: {} } };
}

export function handleAdminSettingsRequest({ method, path, query, body }: ApiRequest, rest: Rest): ApiResponse | null {
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  // Sub-groups: Klimagruppen's, and those made here in front of the parent's own.
  if (method === "GET" && path === "/groups" && query?.parent) {
    const parent = doc(String(query.parent), rest)?.g;
    if (!parent || (parent.id !== KLIMA.id && !created.has(parent.id))) return null;
    const theirs = parent.id === KLIMA.id ? CHILDREN.map((c) => doc(c, rest)?.g).filter((g): g is Group => !!g) : (dataOf<Group[]>(rest({ method, path, query })) ?? []);
    return ok([...(created.get(parent.id) ?? []), ...theirs], { page: {} });
  }
  if (method === "POST" && path === "/groups" && b.parentGroupId != null) {
    const parent = doc(String(b.parentGroupId), rest)?.g;
    if (!parent?.can.administer) return null;
    const id = seq++;
    const name = String(b.name);
    const g: Group = {
      ...parent,
      id: eid<"group">(id),
      slug: slugOf(name, id),
      name,
      description: (b.description as string | null) ?? null,
      privacyLevel: b.privacyLevel as Group["privacyLevel"],
      parentGroup: { id: parent.id, slug: parent.slug, name: parent.name },
      ancestors: [...parent.ancestors, { id: parent.id, slug: parent.slug, name: parent.name, depth: parent.depth }],
      depth: parent.depth + 1,
      audience: (b.audience as Group["audience"]) ?? "members_only",
      can: { ...parent.can, createSubGroup: parent.depth + 1 < 3 },
      subGroupCount: 0,
      memberCount: 1,
      ...coverOf(null),
    };
    created.set(parent.id, [g, ...(created.get(parent.id) ?? [])]);
    patches.set(parent.id, { ...patches.get(parent.id), subGroupCount: parent.subGroupCount + 1 });
    return { status: 201, body: { data: g, meta: {} } };
  }
  // "Opret gruppe" (OSO-1034): a top-level group, its rules and sub-groups with it.
  if (method === "POST" && path === "/groups") return createTopLevel(b, rest);

  if ((m = path.match(/^\/groups\/([^/]+)$/)) && m[1] !== "near") {
    const found = doc(m[1], rest);
    if (!found) return null;
    const { g, own } = found;
    if (method === "GET") {
      // Another area's group, untouched here: its answer as it is.
      if (!own && g && !patches.has(g.id)) return null;
      return g ? ok(g) : notFound();
    }
    if (!g?.can.administer) return own ? notFound() : null;
    if (method === "PATCH") {
      if (!Object.keys(b).every((k) => SETTINGS.has(k))) return null;
      // D5: a switch to members-only that removes people needs `confirmRemovals` (409 otherwise).
      if (b.audience === "members_only" && g.audience !== "members_only" && b.confirmRemovals !== true) {
        return { status: 409, body: { error: { code: "audienceChangeRemovesMembers", message: "Nogle medlemmer er ikke med i overgruppen. Se hvem, før du ændrer det." } } };
      }
      const { coverImageUploadId, confirmRemovals: _confirm, sidebarCards, ...fields } = b;
      const cover = coverImageUploadId ? coverOf(`upload-${coverImageUploadId}`) : {};
      // The server renders a card's markdown; here each is one plain paragraph.
      const cards = sidebarCards
        ? {
            sidebarCards: (sidebarCards as { title: string; body: string }[]).map((c) => ({
              kind: "text" as const,
              ...c,
              bodyHtml: `<p>${c.body}</p>`,
              bodyBlocks: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: c.body }] }],
            })),
          }
        : {};
      patches.set(g.id, { ...patches.get(g.id), ...(fields as Partial<Group>), ...cover, ...cards });
      return ok(doc(m[1], rest)!.g);
    }
    if (method === "DELETE") {
      if (g.subGroupCount > 0) return refused("Slet eller flyt gruppens undergrupper, før du sletter gruppen.");
      deleted.add(g.id);
      return ok(null);
    }
    return null;
  }

  // The tree's dry runs and the move (OSO-1452 D5, OSO-1361 D13), for this file's groups.
  if ((m = path.match(/^\/groups\/([^/]+)\/(audience-preview|move-targets|move-preview|move)$/))) {
    const found = doc(m[1], rest);
    if (!found?.own || !found.g?.can.administer) return null;
    const g = found.g;
    if (m[2] === "audience-preview") {
      const person = (id: number, name: string) => ({ id: eid<"user">(id), name, avatar: { small: "", medium: "", large: "" }, isBot: false });
      return ok({
        removed: [
          { user: person(9101, "Mette Holm"), status: "active" },
          { user: person(9102, "Ole Bak"), status: "pending" },
        ],
        removedCount: 2,
        descendantRemovedCount: 1,
        withdrawnInviteCount: 0,
        actorRemoved: false,
      });
    }
    // Where it may go: Klimagruppen and the top-level groups made here, never itself or its parent.
    const candidates = () =>
      [doc(KLIMA.slug, rest)?.g, ...(created.get(TOP) ?? []).map((t) => doc(t.slug, rest)?.g)].filter(
        (t): t is Group => !!t && t.id !== g.id && t.id !== g.parentGroup?.id && !t.ancestors.some((a) => a.id === g.id),
      );
    if (m[2] === "move-targets") {
      const q = String(query?.q ?? "").toLowerCase();
      return ok(candidates().filter((t) => t.name.toLowerCase().includes(q)).map((t) => ({ ...t, unavailableReason: null })), { page: {} });
    }
    const parentId = method === "POST" ? (b.parentGroupId as number | null) : query?.parentGroupId ? Number(query.parentGroupId) : null;
    const target = parentId == null ? null : candidates().find((t) => t.id === parentId);
    if (parentId != null && !target) return { status: 422, body: { error: { code: "validationFailed", message: "Gruppen findes ikke.", fields: [{ path: "parentGroupId", code: "notFound", message: "Gruppen findes ikke." }] } } };
    if (m[2] === "move-preview") return ok({ audience: target ? "open" : null, removedCount: 1, actorRemoved: false });
    if (method !== "POST") return null;
    const placed: Partial<Group> = target
      ? {
          parentGroup: { id: target.id, slug: target.slug, name: target.name },
          ancestors: [...target.ancestors, { id: target.id, slug: target.slug, name: target.name, depth: target.depth }],
          depth: target.depth + 1,
          audience: "open",
        }
      : { parentGroup: null, ancestors: [], depth: 1, audience: null, privacyLevel: (b.privacyLevel as Group["privacyLevel"]) ?? g.privacyLevel };
    patches.set(g.id, { ...patches.get(g.id), ...placed });
    return ok(doc(m[1], rest)!.g);
  }

  if ((m = path.match(/^\/groups\/([^/]+)\/rules(?:\/(\d+))?$/))) {
    const g = doc(m[1], rest)?.g;
    // Only an admin's rules are editable; everyone else reads the post fixtures' list.
    if (!g?.can.administer) return null;
    const list = rulesOf(g, rest);
    if (method === "GET" && !m[2]) return ok(list, { page: {} });
    if (method === "POST") {
      if (list.length >= 15) return refused("En gruppe kan højst have 15 regler.");
      const rule: GroupRule = {
        id: eid<"groupRule">(seq++),
        position: list.length + 1,
        title: String(b.title),
        body: (b.body as string | null) ?? null,
        createdAt: new Date().toISOString(),
        can: { edit: true, delete: true },
      };
      list.push(rule);
      return { status: 201, body: { data: rule, meta: {} } };
    }
    const i = list.findIndex((r) => r.id === Number(m![2]));
    if (i < 0) return notFound();
    if (method === "DELETE") {
      list.splice(i, 1);
      renumber(list);
      return ok(null);
    }
    if (method === "PATCH") {
      const rule = list[i];
      if (typeof b.title === "string") rule.title = b.title;
      if (b.body !== undefined) rule.body = b.body as string | null;
      if (typeof b.position === "number") {
        list.splice(i, 1);
        list.splice(Math.max(0, Math.min(list.length, b.position - 1)), 0, rule);
        renumber(list);
      }
      return ok(rule);
    }
  }
  return null;
}
