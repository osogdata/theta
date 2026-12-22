import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError, type UserProfile } from "@theta/api-client";
import ProfileClient from "../[id]/ProfileClient";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/profil/181",
}));

const user = vi.fn<(id: number) => Promise<UserProfile>>();
const userMessaging = vi.fn<(id: number) => Promise<unknown>>(async () => ({
  canMessage: true,
  reason: null,
  conversationId: null,
  isRequest: null,
}));

/**
 * THE WRITE IS `PATCH /me`, AND IT NAMES NOBODY.
 *
 * The three legacy writes this replaces were keyed by a HANDLE, which is what
 * made "whose profile is this?" a question the client had to answer correctly.
 * The spy below records the PATH as well as the body, because "no id appears
 * in the request" is the property that deleted `legacyWriteUsername`.
 */
const patch = vi.fn<(path: string, init: { body: unknown }) => Promise<unknown>>(
  async () => ({
    data: { data: { id: 179, name: "Mig", email: "m@x.dk", avatar: {}, badges: {}, can: {} } },
    response: { ok: true, status: 200 },
  }),
);
/** `GET /me/contacts`, the only read your own profile's Kontakter makes (R7). */
const contactsRead = vi.fn<(path: string) => Promise<unknown>>(async () => ({
  data: { data: { contacts: [], incoming: [], outgoing: [] } },
  response: { ok: true, status: 200 },
}));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: {
    user: (id: number) => user(id),
    userMessaging: (id: number) => userMessaging(id),
    http: {
      PATCH: (path: string, init: { body: unknown }) => patch(path, init),
      GET: (path: string) => contactsRead(path),
    },
  },
  dataOf: (result: { data: { data: unknown } }) => result.data.data,
  // Reached through `useTitle`, which every screen calls and which now puts the
  // unread count in the tab (OSO-709). Nothing here is about badges.
  unreadBadgeTotal: () => 0,
}));

let mockCurrentUser: { id: number; username: string; name: string; avatar_template: string } | null =
  { id: 179, username: "10001", name: "Mig", avatar_template: "" };
const logoutMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => logoutMock }));

const meCan = vi.hoisted(() => ({ invite: false, administerSite: false }));
const meExtra = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: mockCurrentUser }),
  useMe: () => ({ data: mockCurrentUser && { can: meCan, ...meExtra.value } }),
}));

vi.mock("@/lib/hooks/useUpload", () => ({
  useUpload: () => ({ mutateAsync: vi.fn() }),
}));

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 181 as UserProfile["id"],
    name: "Rigtig Bruger",
    firstName: "Rigtig",
    lastName: "Bruger",
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    coverUrl: null,
    bioText: "En kort bio",
    baseLocation: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    mitIdVerifiedAt: null,
    postCount: 3,
    commentCount: 4,
    groups: [],
    hasMoreGroups: false,
    groupCount: 0,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: false, message: false, block: true, unblock: false },
    ...overrides,
  } as UserProfile;
}

function renderProfile(userId: number, initialProfile?: UserProfile) {
  // `retryDelay: 0` is the one that does anything. `retry: false` is inert
  // here — the component sets its own `retry: retryUnlessRefused`, which wins
  // over a client default — so a 5xx IS genuinely attempted three times in
  // these tests, and without the zero delay the error arm lands three seconds
  // late. It stays only because every other test file builds its client this
  // way, and a lone omission would read as deliberate.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return { qc, ...render(
    <QueryClientProvider client={qc}>
      <ProfileClient userId={userId} initialProfile={initialProfile} />
    </QueryClientProvider>,
  ) };
}

/**
 * Wait until the READ has actually failed, rather than until the mock was
 * merely called.
 *
 * The arms that keep a seeded profile on screen are asserted by what does NOT
 * appear, so a test that runs before the rejection has reached the query state
 * passes whatever the component does — which is how the first version of these
 * two passed with the guard removed. The query's own status is the only signal
 * that the case under test has been reached.
 */
async function readFailed(qc: QueryClient, userId: number) {
  await waitFor(() =>
    expect(qc.getQueryState(["v1", "user", userId])?.status).toBe("error"),
  );
}

afterEach(() => {
  meExtra.value = {};
  meCan.invite = false;
  meCan.administerSite = false;
  user.mockReset();
  userMessaging.mockClear();
  patch.mockClear();
  mockCurrentUser = { id: 179, username: "10001", name: "Mig", avatar_template: "" };
});

describe("ProfileClient", () => {
  /**
   * THE READ IS BY ID, AND THE ID IS THE ONE IN THE PATH
   *
   * 181 and "10181" are the same person seen two ways: 181 is the id, "10181"
   * is the username, and 10181 is ALSO a real, different user's id. The page
   * must ask for 181 and nothing else — the whole ruling (O-21a) is that there
   * is no second way to name somebody.
   */
  it("fetches GET /users/{id} with the id from the route", async () => {
    user.mockResolvedValue(makeProfile());
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(user).toHaveBeenCalledWith(181);
    expect(user).not.toHaveBeenCalledWith("10181");
  });

  it("renders the v1 field names, not the legacy ones", async () => {
    user.mockResolvedValue(
      makeProfile({ bioText: "Skriver om cykler", mitIdVerifiedAt: "2025-05-05T00:00:00.000Z" }),
    );
    renderProfile(181);

    expect(await screen.findByText("Skriver om cykler")).toBeDefined();
    // `verified_at` -> `mitIdVerifiedAt` (§1.2: acronyms are words).
    expect(screen.getByText("Bekræftet person")).toBeDefined();
  });

  it("shows the person's badges from external verifications (contracts §6)", async () => {
    user.mockResolvedValue(
      makeProfile({
        verificationBadges: [{ text: "Formand · DN Hjørring", provider: { slug: "dn", shortName: "DN" } }],
      }),
    );
    renderProfile(181);

    expect(await screen.findByText("Formand · DN Hjørring")).toBeDefined();
    expect(screen.getByTitle("Bekræftet af DN")).toBeDefined();
  });

  /**
   * D11 IN BOTH DIRECTIONS: `can.edit` decides, not a client-side comparison
   *
   * `can.edit` is SELF-ONLY on the server — the legacy
   * `PUT /theta/users/:username/profile` let a platform admin edit anybody's
   * profile and no v1 route replaces it. The affordance must follow the
   * capability exactly: true means the button is there and the write behind it
   * would succeed, false means it is not drawn at all.
   */
  it("offers the edit affordances when can.edit is true", async () => {
    // `can.edit` is self-only, so the document's id IS the session's.
    mockCurrentUser = { id: 179, username: "10001", name: "Mig", avatar_template: "" };
    user.mockResolvedValue(
      makeProfile({ id: 179 as UserProfile["id"], can: { edit: true, message: false, block: false, unblock: false } }),
    );
    renderProfile(179);

    expect(await screen.findByRole("button", { name: "Redigér profil" })).toBeDefined();
    expect(screen.getByText("Skift coverbillede")).toBeDefined();
    // Beside Redigér, your own profile only (R8).
    expect(screen.getByRole("button", { name: "Del din profil" })).toBeDefined();
    // Not a profile affordance any more: the password is changed under
    // Indstillinger → Konto, and only there (OSO-757).
    expect(screen.queryByText("Skift adgangskode")).toBeNull();
    // Hidden while editing, as Redigér is.
    fireEvent.click(screen.getByRole("button", { name: "Redigér profil" }));
    expect(screen.queryByRole("button", { name: "Del din profil" })).toBeNull();
  });

  /**
   * THE DISCRIMINATING CASE, and the reason this is `can.edit` rather than
   * `currentUser?.id === userId`.
   *
   * `currentUser` is a SECOND observer of `GET /me` that can still be in
   * flight — or `null`, signed out — while the profile document has already
   * arrived saying, authoritatively, that this is the viewer. An identity
   * comparison renders somebody their own profile as a stranger's for that
   * window; the capability does not, because the server computed it against
   * the session that made the request.
   */
  it("follows can.edit even before the session call has landed", async () => {
    mockCurrentUser = null;
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);

    expect(await screen.findByRole("button", { name: "Redigér profil" })).toBeDefined();
  });

  /**
   * THE WINDOW THAT USED TO BE HERE IS CLOSED — `PATCH /me` HAS NO KEY
   *
   * This assertion was the inverse: the cover and password affordances were
   * WITHHELD until `currentUser` landed, because the three writes behind them
   * were username-keyed and had no key inside that window (the cropper closed
   * and issued nothing; the password modal mounted with `username=""`).
   *
   * `PATCH /me` and `POST /me/password` name nobody. Every affordance follows
   * `can.edit` alone, and the behaviour that is now worth pinning is exactly
   * the one that used to be impossible.
   */
  it("draws every edit affordance from can.edit alone, with no session loaded", async () => {
    mockCurrentUser = null;
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);

    expect(await screen.findByRole("button", { name: "Redigér profil" })).toBeDefined();
    expect(screen.getByText("Skift coverbillede")).toBeDefined();
  });

  /**
   * THE WRITE EDITS THE CALLER, AND NAMES NOBODY
   *
   * The two tests that stood here pinned a guard: the form was seeded from the
   * SUBJECT and submitted against the SESSION's handle, so one of them proved
   * the write REFUSED when the two disagreed and the other proved it used the
   * session's own username when they did not.
   *
   * There is no subject in the request any more. `PATCH /me` edits the caller,
   * §2.14 deliberately does not replace the legacy platform-admin path, and
   * the failure the guard existed to prevent — a moderator pressing "Gem" and
   * overwriting their OWN bio with somebody else's — is unrepresentable. What
   * survives, and is what this now asserts, is that the write goes to `/me`
   * with the form's values and no identifier of any kind.
   */
  it("saves with PATCH /me, carrying no user id or handle", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Asger", avatar_template: "" };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        name: "Asger",
        firstName: "Asger",
        lastName: null,
        bioText: "En kort bio",
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
    fireEvent.click(screen.getByText("Gem"));

    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0][0]).toBe("/me");
    // The body is the form, and only the form — §1.7 partial update.
    expect(patch.mock.calls[0][1].body).toEqual({
      firstName: "Asger",
      lastName: null,
      bioText: "En kort bio",
      baseLocation: null,
    });
    // Not `{id}`, not a handle, not a path segment naming anybody.
    expect(JSON.stringify(patch.mock.calls[0])).not.toContain("10181");
    expect(await screen.findByText("Profilen er gemt.")).toBeDefined();
  });


  /** "Navn bekræftet": the name is words of the legal name, changed in Indstillinger › Verificering. */
  it("locks the name fields while the name is confirmed, links to where it changes, and leaves the name out of the save", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Anna Larsen", avatar_template: "" };
    meExtra.value = { verifiedName: { legalName: "Anna Marie Larsen", source: "mitid" } };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        name: "Anna Larsen",
        firstName: "Anna",
        lastName: "Larsen",
        verifiedName: { source: "mitid" },
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    // The profile's own pill: the promise and the source, never the legal name.
    fireEvent.click(await screen.findByRole("button", { name: "Navn bekræftet" }));
    expect(screen.queryByText(/Anna Marie Larsen/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Redigér profil" }));
    expect(screen.getByLabelText("Fornavn(e)")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Efternavn(e)")).toHaveAttribute("readonly");
    expect(screen.getByRole("link", { name: "Bekræftet navn" })).toHaveAttribute("href", "/indstillinger/verificering");
    fireEvent.click(screen.getByText("Gem"));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0][1].body).not.toHaveProperty("firstName");
    expect(patch.mock.calls[0][1].body).not.toHaveProperty("lastName");
  });

  /**
   * OSO-430 (revision): TWO NAME FIELDS, ONE WIRE FIELD
   *
   * The editor asks for "Fornavn(e)" and "Efternavn(e)" separately — with a
   * muted line recommending a real name — but `PATCH /me` still carries the
   * single `name` the schema has. Split at the first space on seed, joined
   * with one space on save.
   */
  it("seeds Fornavn(e)/Efternavn(e) from the stored halves, and recommends a real name", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Anne", avatar_template: "" };
    meExtra.value = { firstName: "Anne Kathrine", lastName: "Jensen", nameChangesLeft: 1 };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        // A double first name survives verbatim - the halves are stored, never split.
        name: "Anne Kathrine Jensen",
        firstName: "Anne Kathrine",
        lastName: "Jensen",
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));

    expect((screen.getByLabelText("Fornavn(e)") as HTMLInputElement).value).toBe("Anne Kathrine");
    expect((screen.getByLabelText("Efternavn(e)") as HTMLInputElement).value).toBe("Jensen");
    expect(screen.getByText(/^Vi anbefaler at du bruger dit rigtige navn\. Du kan skifte navn én gang\. Vi sender en mail, så du kan fortryde, hvis det ikke var dig\.$/)).toBeDefined();
  });

  // drizzle/0201: one free name change; once used, the fields are read-only.
  it("shows the name read-only, with where to ask, once the free name change is used", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Anne", avatar_template: "" };
    meExtra.value = { firstName: "Anne", lastName: "Jensen", nameChangesLeft: 0 };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        name: "Anne Jensen",
        firstName: "Anne",
        lastName: "Jensen",
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
    expect(screen.getByLabelText("Fornavn(e)")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Efternavn(e)")).toHaveAttribute("readonly");
    expect(
      screen.getByText("Du har brugt dit gratis navneskift. Skriv til support@theta.dk, hvis du har brug for at skifte navn igen."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Gem"));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0][1].body).not.toHaveProperty("firstName");
  });

  it("lets an unnamed account name itself, with no word about the one change", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Asger", avatar_template: "" };
    meExtra.value = { firstName: null, lastName: null, nameChangesLeft: 0 };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        name: "Asger",
        firstName: null,
        lastName: null,
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
    expect(screen.getByLabelText("Fornavn(e)")).not.toHaveAttribute("readonly");
    expect(screen.getByText(/^Vi anbefaler at du bruger dit rigtige navn\.$/)).toBeDefined();
  });

  it("saves the two halves as firstName/lastName - never a joined name", async () => {
    mockCurrentUser = { id: 181, username: "10181", name: "Asger", avatar_template: "" };
    user.mockResolvedValue(
      makeProfile({
        id: 181 as UserProfile["id"],
        name: "Asger",
        firstName: "Asger",
        lastName: null,
        bioText: "En kort bio",
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "  Jensen " } });
    fireEvent.click(screen.getByText("Gem"));

    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0][1].body).toEqual({
      firstName: "Asger",
      lastName: "Jensen",
      bioText: "En kort bio",
      baseLocation: null,
    });
  });

  describe("links (OSO-1290)", () => {
    const own = (links: UserProfile["links"]) =>
      makeProfile({ links, can: { edit: true, message: false, block: false, unblock: false } });

    it("shows each link by its title, or its host and path, opening in a new tab as user content", async () => {
      user.mockResolvedValue(
        makeProfile({
          links: [
            { url: "https://www.eksempel.dk/om-mig/", label: null },
            { url: "https://foreningen.dk/", label: "Foreningen" },
          ],
        }),
      );
      renderProfile(181);

      const list = await screen.findByRole("list", { name: "Links" });
      const anchors = within(list).getAllByRole("link");
      expect(anchors.map((a) => a.textContent)).toEqual(["eksempel.dk/om-mig", "Foreningen"]);
      expect(anchors[0]!.getAttribute("href")).toBe("https://www.eksempel.dk/om-mig/");
      for (const a of anchors) {
        expect(a.getAttribute("target")).toBe("_blank");
        expect(a.getAttribute("rel")).toBe("nofollow ugc noopener noreferrer");
      }
    });

    it("draws no list for a profile without links", async () => {
      user.mockResolvedValue(makeProfile());
      renderProfile(181);
      await screen.findByText("Rigtig Bruger");
      expect(screen.queryByRole("list", { name: "Links" })).toBeNull();
    });

    it("adds and removes links in the editor, and saves them in order without the empty row", async () => {
      user.mockResolvedValue(own([{ url: "https://eksempel.dk/", label: "Min side" }]));
      renderProfile(181);

      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      expect((screen.getByLabelText("Adresse på link 1") as HTMLInputElement).value).toBe("https://eksempel.dk/");
      expect((screen.getByLabelText("Titel på link 1") as HTMLInputElement).value).toBe("Min side");

      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      fireEvent.change(screen.getByLabelText("Adresse på link 2"), { target: { value: " foreningen.dk " } });
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      fireEvent.change(screen.getByLabelText("Adresse på link 4"), { target: { value: "andet.dk" } });
      fireEvent.click(screen.getByRole("button", { name: "Fjern link 1" }));
      fireEvent.click(screen.getByText("Gem"));

      await waitFor(() => expect(patch).toHaveBeenCalled());
      expect((patch.mock.calls[0][1].body as { links: unknown }).links).toEqual([
        { url: "foreningen.dk", label: null },
        { url: "andet.dk", label: null },
      ]);
    });

    it("stops at ten links", async () => {
      user.mockResolvedValue(own(Array.from({ length: 10 }, (_, i) => ({ url: `https://e${i}.dk/`, label: null }))));
      renderProfile(181);
      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      expect((screen.getByRole("button", { name: "+ Tilføj link" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("refuses to save an address that is not a web address, and says so at its row", async () => {
      user.mockResolvedValue(own([]));
      renderProfile(181);

      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      const input = screen.getByLabelText("Adresse på link 1");
      fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(screen.getByText("Gem"));

      expect(screen.getByRole("alert").textContent).toBe("Skriv en webadresse, fx eksempel.dk.");
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(patch).not.toHaveBeenCalled();
    });

    it("marks a title with no address, and an address too long once stored, instead of saving", async () => {
      user.mockResolvedValue(own([]));
      renderProfile(181);

      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      fireEvent.change(screen.getByLabelText("Titel på link 1"), { target: { value: "Min side" } });
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      // 112 characters typed, 620 stored.
      fireEvent.change(screen.getByLabelText("Adresse på link 2"), { target: { value: `eksempel.dk/${"ø".repeat(100)}` } });
      fireEvent.click(screen.getByText("Gem"));

      expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
        "Skriv adressen til linket.",
        "Adressen er for lang.",
      ]);
      expect(patch).not.toHaveBeenCalled();
    });

    it("leaves the stored links out of a save that did not touch them", async () => {
      user.mockResolvedValue(own([{ url: "https://eksempel.dk/", label: "Min side" }]));
      renderProfile(181);

      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      fireEvent.change(screen.getByPlaceholderText("Fortæl lidt om dig selv..."), { target: { value: "Ny bio" } });
      fireEvent.click(screen.getByText("Gem"));

      await waitFor(() => expect(patch).toHaveBeenCalled());
      expect(patch.mock.calls[0][1].body).not.toHaveProperty("links");
      expect(patch.mock.calls[0][1].body).toMatchObject({ bioText: "Ny bio" });
    });

    it("moves focus to the new row's address, and after a removal to the next row or to Tilføj link", async () => {
      user.mockResolvedValue(own([{ url: "https://a.dk/", label: null }, { url: "https://b.dk/", label: null }]));
      renderProfile(181);

      fireEvent.click(await screen.findByRole("button", { name: "Redigér profil" }));
      fireEvent.click(screen.getByRole("button", { name: "Fjern link 1" }));
      // b.dk is row 1 now, and its remove button has focus.
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Fjern link 1" })));
      expect((screen.getByLabelText("Adresse på link 1") as HTMLInputElement).value).toBe("https://b.dk/");

      fireEvent.click(screen.getByRole("button", { name: "Fjern link 1" }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Tilføj link" })));

      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj link" }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Adresse på link 1")));
    });

    it("leaves out a stored link that is not an http(s) address", async () => {
      user.mockResolvedValue(
        makeProfile({
          links: [
            { url: "javascript:alert(1)", label: "Klik" },
            { url: "https://eksempel.dk/", label: null },
          ],
        }),
      );
      renderProfile(181);

      const list = await screen.findByRole("list", { name: "Links" });
      expect(within(list).getAllByRole("link").map((a) => a.textContent)).toEqual(["eksempel.dk"]);
    });
  });

  it("gives your own profile Redigér by the picture, and Indstillinger and Log ud under the card on a phone", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);

    expect(await screen.findByRole("button", { name: "Redigér profil" })).toBeDefined();
    // Under the card on a phone only: Indstillinger, then Log ud, full width with their names.
    const settings = screen.getByRole("link", { name: "Indstillinger" });
    const signOut = screen.getByRole("button", { name: "Log ud" });
    expect(settings.getAttribute("href")).toBe("/indstillinger/konto");
    expect([settings.textContent, signOut.textContent]).toEqual(["Indstillinger", "Log ud"]);
    expect(settings.nextElementSibling).toBe(signOut);
    expect(signOut.className).toContain("w-full");
    expect(signOut.parentElement!.className).toContain("lg:hidden");
  });

  it("has no Inviter en ven on your own profile, even for a member who may invite (R7)", async () => {
    meCan.invite = true;
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);

    await screen.findByRole("link", { name: "Indstillinger" });
    expect(screen.queryByRole("link", { name: "Inviter en ven" })).toBeNull();
    expect(document.querySelector('a[href="/inviter"]')).toBeNull();
  });

  it("puts Admin after Indstillinger on a phone, for a site admin only (OSO-1014)", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    const { unmount } = renderProfile(179);
    await screen.findByRole("link", { name: "Indstillinger" });
    expect(screen.queryByRole("link", { name: "Administration af Theta" })).toBeNull();
    unmount();

    meCan.administerSite = true;
    renderProfile(179);
    const admin = await screen.findByRole("link", { name: "Administration af Theta" });
    expect(admin.getAttribute("href")).toBe("/admin");
    expect(screen.getByRole("link", { name: "Indstillinger" }).nextElementSibling).toBe(admin);
  });

  it("asks before logging out — and only Log ud in the question logs out", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);

    fireEvent.click(await screen.findByRole("button", { name: "Log ud" }));
    expect(logoutMock).not.toHaveBeenCalled();
    expect(screen.getByText("Log ud?")).toBeDefined();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Log ud" }));
    expect(logoutMock).toHaveBeenCalledOnce();
  });

  it("offers no Log ud on somebody else's profile", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Log ud" })).toBeNull();
  });

  /** OSO-1302: the groups you are both in; the server sends only those. */
  const sharedGroup = (id: number, name: string, role: "member" | "moderator" | "admin") =>
    ({ id, slug: `g${id}`, name, role, coverImageUrl: null }) as UserProfile["groups"][number];

  it("lists the groups you share on somebody else's profile, with their role and the rest as a count", async () => {
    user.mockResolvedValue(
      makeProfile({
        groups: [sharedGroup(1, "Albumklubben", "admin"), sharedGroup(2, "Vitser", "member")],
        hasMoreGroups: true,
        groupCount: 5,
      }),
    );
    renderProfile(181);

    const section = await screen.findByRole("region", { name: "Fælles grupper (5)" });
    expect(within(section).getByRole("link", { name: /Albumklubben/ }).getAttribute("href")).toBe("/grupper/g1");
    expect(within(section).getByRole("link", { name: /Albumklubben/ }).textContent).toContain("Admin");
    // A plain member gets no role line.
    expect(within(section).getByRole("link", { name: /Vitser/ }).textContent).not.toMatch(/Admin|Moderator|Medlem/);
    expect(within(section).getByText("+3 flere")).toBeDefined();
  });

  it("lists no groups on your own profile", async () => {
    user.mockResolvedValue(
      makeProfile({
        groups: [sharedGroup(1, "Albumklubben", "admin")],
        groupCount: 1,
        can: { edit: true, message: false, block: false, unblock: false },
      }),
    );
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByText("Albumklubben")).toBeNull();
  });

  it("draws nothing when you share no group", async () => {
    user.mockResolvedValue(makeProfile());
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByText("Fælles grupper")).toBeNull();
  });

  it("has no back button — a profile is a page, not an overlay", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Gå tilbage" })).toBeNull();
  });

  it("offers none of them when can.edit is false", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Redigér profil" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Del din profil" })).toBeNull();
    expect(screen.queryByText("Skift coverbillede")).toBeNull();
  });

  /**
   * The other direction, and a DELETED rule: the legacy
   * `PUT /theta/users/:username/profile` let a PLATFORM ADMIN edit anybody's
   * profile (`routes/auth.ts:499`, pinned by `test/auth-profiles.test.ts:469`).
   * No v1 route replaces it — §1.9's "staff have no ambient bypass" applies to
   * writing somebody's bio as much as to reading a secret group — so `can.edit`
   * is false for an admin on a stranger's profile and the UI must not offer
   * what the write would refuse.
   */
  it("gives a site admin no edit affordance on somebody else's profile", async () => {
    mockCurrentUser = { id: 1, username: "admin", name: "Admin", avatar_template: "" };
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Redigér profil" })).toBeNull();
  });

  /**
   * The same correspondence for `can.message`. It is the exact rule
   * `POST /conversations` enforces — signed in, not yourself, sharing an
   * active group — with no staff exemption (OSO-357).
   */
  it("draws Send besked only when can.message is true", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: true, block: true, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Send besked")).toBeDefined();
    expect(userMessaging).toHaveBeenCalledWith(181);
  });

  it("does not draw Send besked when can.message is false for a reason that is not the person's setting", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    userMessaging.mockResolvedValueOnce({
      canMessage: false,
      reason: "no_shared_group",
      conversationId: null,
      isRequest: null,
    });
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    // Asked, for the reason (OSO-1341) — and this reason draws nothing.
    await waitFor(() => expect(userMessaging).toHaveBeenCalledWith(181));
    expect(screen.queryByText("Send besked")).toBeNull();
  });

  it("does not ask about a thread on your own profile", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(181);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByText("Send besked")).toBeNull();
    expect(userMessaging).not.toHaveBeenCalled();
  });

  /**
   * OSO-1341: a person who takes messages from shared groups only gets a
   * DISABLED "Send besked" with the reason as visible text, not a missing
   * button — the setting is their published choice, unlike a block.
   */
  it("draws Send besked disabled, with the reason, when the person takes messages from shared groups only", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: false, message: false, block: true, unblock: false } }));
    userMessaging.mockResolvedValueOnce({
      canMessage: false,
      reason: "recipient_setting",
      conversationId: null,
      isRequest: null,
    });
    renderProfile(181);

    const reason = await screen.findByText(
      "Rigtig Bruger modtager kun beskeder fra sine kontakter og folk i fælles grupper.",
    );
    const button = screen.getByRole("button", { name: "Send besked" }) as HTMLButtonElement;
    // Reachable by keyboard, announced as disabled, and pointing at its reason.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
    fireEvent.click(button);
    expect(userMessaging).toHaveBeenCalledTimes(1);
  });

  /**
   * A refused read and a missing one are ONE answer (D7): no such id, a staged
   * invite placeholder, a deleted row. The page must say one thing and must
   * not hint at which it got.
   */
  it("renders one indistinguishable not-found state for a 404", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "notFound", message: "Ikke fundet", status: 404 }),
    );
    renderProfile(999999);

    expect(await screen.findByText("Profilen findes ikke")).toBeDefined();
    // Nothing that names WHICH of the four cases it was.
    expect(screen.queryByText(/deaktiveret|slettet|inviteret/i)).toBeNull();
  });

  /**
   * OSO-695: a profile is login-only, and the API says so with a 401. The
   * middleware sends a signed-out browser to /login before it gets here, so
   * this is the reader whose session lapsed under them — they are owed a way
   * in, not a skeleton that never resolves.
   */
  it("asks a signed-out reader to log in, with a way back to this profile", async () => {
    mockCurrentUser = null;
    user.mockRejectedValue(
      new ThetaError({ code: "unauthenticated", message: "Du skal være logget ind.", status: 401 }),
    );
    renderProfile(181);

    const link = await screen.findByRole("link", { name: "Log ind" });
    expect(link.getAttribute("href")).toBe("/login/log-ind?redirect=%2Fprofil%2F181");
    expect(screen.getByText(/for at se profilen/)).toBeDefined();
  });

  /**
   * OSO-691: a 500 is not an answer about this profile, and before this arm
   * existed it fell through to the skeleton and pulsed forever — no message,
   * nothing to press, nothing in the console.
   */
  it("replaces the skeleton with a message and a retry when the read fails with a 500", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "internalError", message: "Serverfejl", status: 500 }),
    );
    const { container } = renderProfile(181);

    expect(await screen.findByText("Profilen kunne ikke indlæses")).toBeDefined();
    expect(screen.getByRole("button", { name: "Prøv igen" })).toBeDefined();
    // The skeleton is what this arm exists to replace, so it must be gone —
    // not merely covered by a message drawn above it.
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("re-reads the profile and renders it when Prøv igen is pressed", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "internalError", message: "Serverfejl", status: 500 }),
    );
    renderProfile(181);
    const retry = await screen.findByRole("button", { name: "Prøv igen" });

    user.mockResolvedValue(makeProfile());
    fireEvent.click(retry);

    expect(await screen.findByText("Rigtig Bruger")).toBeDefined();
    expect(screen.queryByText("Profilen kunne ikke indlæses")).toBeNull();
  });

  /**
   * THE ARM IS KEYED ON HAVING NOTHING TO SHOW, NOT ON NOT LOADING.
   *
   * `page.tsx` seeds the profile, and react-query keeps the last good data
   * when a later read fails — so a background refetch that dies (the tab comes
   * back, `refetchOnWindowFocus` fires into a blip) flips `status` to `error`
   * with the profile still in `data`. Keyed on `isLoading` this card replaced
   * a profile that was on screen and working; on your own profile it took an
   * open edit form with it.
   */
  it("keeps a seeded profile on screen when a later read fails", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "internalError", message: "Serverfejl", status: 500 }),
    );
    const { qc } = renderProfile(181, makeProfile());

    // The seed renders immediately; the mount refetch then fails, three
    // attempts deep, which is the moment the old arm swapped the page out.
    expect(screen.getByText("Rigtig Bruger")).toBeDefined();
    await readFailed(qc, 181);
    expect(user).toHaveBeenCalledTimes(3);

    expect(screen.queryByText("Profilen kunne ikke indlæses")).toBeNull();
    expect(screen.getByText("Rigtig Bruger")).toBeDefined();
  });

  /**
   * WHAT PRESSING "PRØV IGEN" LOOKS LIKE, pinned because the first version of
   * this card carried a comment claiming the opposite.
   *
   * react-query resets a query with NO DATA back to `pending` when it is
   * refetched, so `error` clears and this component falls through to its own
   * loading view for the duration. That is the feedback — the card is replaced by
   * the loading state it came from. There is nothing for a busy label or a
   * disabled button to do here: the button is gone while the read runs.
   */
  it("shows the loading view while the retry runs, not a card that looks unpressed", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "internalError", message: "Serverfejl", status: 500 }),
    );
    renderProfile(181);
    const retry = await screen.findByRole("button", { name: "Prøv igen" });

    // A read that never settles, so the in-flight state is observable.
    user.mockImplementation(() => new Promise<UserProfile>(() => {}));
    fireEvent.click(retry);

    expect(await screen.findByRole("status", {}, { timeout: 2000 })).toHaveTextContent("Indlæser");
    expect(screen.queryByText("Profilen kunne ikke indlæses")).toBeNull();
  });

  /**
   * The whole ladder is keyed the same way, and these two were the last
   * exceptions. A session lapsing under a reader is precisely the case where
   * the first read succeeded and a later one did not — so the sign-in card
   * used to land on top of a profile that had been on screen for minutes,
   * taking an open edit form and its unsaved text with it.
   */
  it.each([
    ["unauthenticated", 401],
    ["notFound", 404],
  ])("keeps a seeded profile on screen when a later read fails with %s", async (code, status) => {
    user.mockRejectedValue(new ThetaError({ code, message: "Nej", status }));
    const { qc } = renderProfile(181, makeProfile());

    expect(screen.getByText("Rigtig Bruger")).toBeDefined();
    await readFailed(qc, 181);

    expect(screen.queryByText("Profilen findes ikke")).toBeNull();
    expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
    expect(screen.getByText("Rigtig Bruger")).toBeDefined();
  });

  /**
   * A 429 is not a connection problem. `retryUnlessRefused` declines to retry
   * any 4xx, so it reaches the error arms — and the blanket `/api/v1/*`
   * ceiling is keyed on the viewer, so a heavy session can 429 an ordinary
   * profile read. Telling that reader to check their internet is the wrong
   * cause, and the retry button spends a budget that is already gone.
   */
  it("tells a rate-limited reader to wait, and offers them no retry to spend", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "rateLimited", message: "For mange forespørgsler", status: 429 }),
    );
    renderProfile(181);

    expect(await screen.findByText("Prøv igen om et øjeblik")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
    expect(screen.queryByText(/internetforbindelse/)).toBeNull();
  });

  /**
   * The half that carries the privacy rule (D7). "Try again" on a 404 says
   * there IS a profile here and it merely failed to load — exactly the fact
   * that missing, staged and deleted are made one answer to hide. The group
   * layout keeps the arms apart for this reason and so does this page.
   */
  it("offers no retry on a 404, so a missing profile cannot be told from a failing one", async () => {
    user.mockRejectedValue(
      new ThetaError({ code: "notFound", message: "Ikke fundet", status: 404 }),
    );
    renderProfile(999999);

    await screen.findByText("Profilen findes ikke");
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
    expect(screen.queryByText("Profilen kunne ikke indlæses")).toBeNull();
  });
});

describe("ProfileClient — Kontakter (OSO-2340, D12)", () => {
  afterEach(() => {
    user.mockReset();
  });

  it.each([
    ["none", "Tilføj som kontakt"],
    ["outgoing", "Anmodning sendt"],
    ["incoming", "Accepter anmodning"],
    ["contact", "Kontakt, I er kontakter"],
  ] as const)("shows the %s state on somebody else's profile", async (state, label) => {
    user.mockResolvedValue(makeProfile({ contactState: state, contactRequestId: state === "outgoing" || state === "incoming" ? 5 : null } as Partial<UserProfile>));
    renderProfile(181);
    expect(await screen.findByRole("button", { name: label })).toBeTruthy();
  });

  it("is not on your own profile", async () => {
    user.mockResolvedValue(makeProfile({ id: 179 as UserProfile["id"], contactState: "none", can: { edit: true, message: false, block: false, unblock: false } } as Partial<UserProfile>));
    renderProfile(179);
    await screen.findByText("Rigtig Bruger");
    expect(screen.queryByRole("button", { name: "Tilføj som kontakt" })).toBeNull();
  });

  it("your own profile has the Kontakter section under the card, on every width, and no Kontakter button (R7)", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);
    const section = await screen.findByRole("region", { name: "Kontakter" });
    expect(within(section).getByRole("heading", { level: 2 }).id).toBe("kontakter");
    expect(await within(section).findByText("Du har ingen kontakter endnu.")).toBeTruthy();
    expect(contactsRead).toHaveBeenCalledWith("/me/contacts");
    // Right under the card (the h1's), above the phone's list; hidden on no width.
    const card = screen.getByRole("heading", { level: 1 }).closest(".rounded-2xl")!;
    expect(card.nextElementSibling).toBe(section);
    expect(section.className).not.toMatch(/(^|\s)(lg:)?hidden/);
    expect(screen.queryByRole("link", { name: "Kontakter" })).toBeNull();
    expect(document.querySelector('a[href="/kontakter"]')).toBeNull();
  });

  it("hides the Kontakter section while the profile is edited, as the buttons under the card", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);
    await screen.findByRole("region", { name: "Kontakter" });
    fireEvent.click(screen.getByRole("button", { name: "Redigér profil" }));
    expect(screen.queryByRole("region", { name: "Kontakter" })).toBeNull();
    expect(document.getElementById("kontakter")?.closest("section")?.hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(screen.getByRole("region", { name: "Kontakter" })).toBeTruthy();
  });

  it.each([
    ["an organisation's account", { organisation: { id: 9, officialName: "Foreningen", cvr: null, needsTwoStep: false, ownerActive: true } }],
    ["a vouch-only account", { verification: { isVerified: true, method: null }, vouchedBy: [{ id: 9, name: "Foreningen" }] }],
  ])("has no Kontakter section on %s, which can be nobody's contact (R6)", async (_, me) => {
    meExtra.value = me;
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderProfile(179);
    await screen.findByRole("button", { name: "Del din profil" });
    expect(screen.queryByRole("region", { name: "Kontakter" })).toBeNull();
  });

  it("somebody else's profile has no Kontakter section, and reads nobody's contacts", async () => {
    contactsRead.mockClear();
    user.mockResolvedValue(makeProfile({ contactState: "none" } as Partial<UserProfile>));
    renderProfile(181);
    await screen.findByRole("button", { name: "Tilføj som kontakt" });
    expect(screen.queryByRole("region", { name: "Kontakter" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Kontakter" })).toBeNull();
    expect(contactsRead).not.toHaveBeenCalled();
  });

  it("is not where the server says no: an organisation's account, a vouch", async () => {
    user.mockResolvedValue(makeProfile({ contactState: "none", can: { edit: false, message: false, block: true, unblock: false, contact: false } } as Partial<UserProfile>));
    renderProfile(181);
    await screen.findByText("Rigtig Bruger");
    expect(screen.queryByRole("button", { name: "Tilføj som kontakt" })).toBeNull();
  });

  it("where the server says no, keeps a contact from before to remove, and a request from before to decline", async () => {
    const can = { edit: false, message: false, block: true, unblock: false, contact: false };
    user.mockResolvedValue(makeProfile({ contactState: "contact", can } as Partial<UserProfile>));
    const { unmount } = renderProfile(181);
    expect(await screen.findByRole("button", { name: "Kontakt, I er kontakter" })).toBeTruthy();
    unmount();
    user.mockResolvedValue(makeProfile({ contactState: "incoming", contactRequestId: 5, can } as Partial<UserProfile>));
    renderProfile(181);
    expect(await screen.findByRole("button", { name: "Afvis" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accepter anmodning" })).toBeNull();
  });

  it("is not on somebody you have blocked", async () => {
    user.mockResolvedValue(makeProfile({ contactState: "none", can: { edit: false, message: false, block: false, unblock: true } } as Partial<UserProfile>));
    renderProfile(181);
    await screen.findByText("Rigtig Bruger");
    expect(screen.queryByRole("button", { name: "Tilføj som kontakt" })).toBeNull();
  });
});
