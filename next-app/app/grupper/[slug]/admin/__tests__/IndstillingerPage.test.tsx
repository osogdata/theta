import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";

/**
 * THE FEDIVERSE FEATURE RULING O-23 REMOVED WAS STILL ON THIS PAGE
 *
 * "Del på fediverset" offered an admin of any PUBLIC group a switch, a modal
 * promising that "folk på Mastodon og lignende tjenester kan følge gruppen",
 * and a mutation writing `activityPubEnabled` — a field in
 * `READ_ONLY_GROUP_FIELDS` precisely because O-23 left "no longer any way to
 * set it". `PATCH /groups/{ref}` answers `400 readOnlyField` by name before
 * touching anything, and this one mutation (unlike the privacy and delete ones
 * beside it) had no `onError` and no `isError`: the modal stayed open, the
 * switch never moved, and nothing was said.
 *
 * Two things are pinned here — that the promise is not printed, and that the
 * field is never written. The group below is the exact one that produced the
 * bug: public, and the viewer an admin. (OSO-418 has since taken both
 * `activityPubEnabled` and `activityPubAvailable` off the representation, so
 * the fixture no longer carries them — the refusal is still by name, for the
 * clients that were handed a document containing the key.)
 */

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
  // TwoStepNudgeCard (OSO-2225) sends the admin back here after setup.
  usePathname: () => "/grupper/haven/admin/indstillinger",
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
// Leaflet has no jsdom implementation; the field's own behaviour is tested in
// components/__tests__/PlaceField.test.tsx.
vi.mock("@/components/PlaceField", () => ({
  PlaceField: ({
    value,
    onChange,
    error,
  }: {
    value: { baseLocation: string | null; point: unknown };
    onChange: (p: unknown) => void;
    error?: string;
  }) => (
    <div>
      <span data-testid="area">{value.baseLocation ?? ""}</span>
      <span data-testid="pin">{value.point ? JSON.stringify(value.point) : ""}</span>
      <button type="button" onClick={() => onChange({ ...value, point: { lat: 55.5, lng: 12.5 }, address: null })}>stub-pin</button>
      <button type="button" onClick={() => onChange({ baseLocation: "region:1081", point: null, address: null })}>stub-area</button>
      <button type="button" onClick={() => onChange({ ...value, point: null, address: null })}>stub-remove-pin</button>
      {error && <p>{error}</p>}
    </div>
  ),
}));

import IndstillingerPage from "../indstillinger/page";
import { currentNotice } from "@/lib/notice";

const patched: unknown[] = [];

/** Mutable, so a test can render the switch in its ON position (OSO-717). */
let documentsWhoCanUpload: "members" | "moderators_only" = "moderators_only";
let description: string | null = null;
let baseLocationNow: string | null = null;
let pointNow: { lat: number; lng: number } | null = null;
/** Where the group sits (OSO-1452): top-level unless a test says otherwise. */
let tree: { depth: number; audience: "open" | "members_only" | null; ancestors: unknown[]; move: boolean } = {
  depth: 1,
  audience: null,
  ancestors: [],
  move: false,
};

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    baseLocation: baseLocationNow,
    point: pointNow,
    parentGroup: null,
    ancestors: tree.ancestors,
    depth: tree.depth,
    audience: tree.audience,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload,
    documentCount: 0,
    customEmojiCount: 0,
    // The gate the switch was drawn from: `privacyLevel === "public_group"`.
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: {
      status: "active",
      role: "admin",
      isFavourite: false,
      showWelcome: false,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: false,
      moderate: true,
      administer: true,
      createSubGroup: tree.depth < 3,
      move: tree.move,
    },
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const server = setupServer(
  http.get("*/api/v1/groups/alfa", () =>
    HttpResponse.json({ data: group(), meta: { requestId: "r" } }),
  ),
  http.patch("*/api/v1/groups/alfa", async ({ request }) => {
    patched.push(await request.json());
    return HttpResponse.json({ data: group(), meta: { requestId: "r" } });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  patched.length = 0;
  replace.mockClear();
  documentsWhoCanUpload = "moderators_only";
  description = null;
  baseLocationNow = null;
  pointNow = null;
  tree = { depth: 1, audience: null, ancestors: [], move: false };
});
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <IndstillingerPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper },
    );
  });
}

describe("Gruppeindstillinger: the group tree (OSO-1452)", () => {
  it("asks a top-level group nothing about who it is for, and shows no Flyt gruppen without can.move", async () => {
    await renderPage();
    expect(await screen.findByText("Tillad anonyme opslag")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Hvem kan finde og blive medlem?" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Offentlig" })).toBeInTheDocument();
    expect(screen.queryByText("Flyt gruppen")).not.toBeInTheDocument();
  });

  it("asks a sub-group one question in place of its privacy, and opens it with one PATCH (D17)", async () => {
    tree = { depth: 2, audience: "members_only", ancestors: [{ id: 9, slug: "horne", name: "Horne Land", depth: 1 }], move: true };
    await renderPage();

    await screen.findByRole("group", { name: "Hvem kan finde og blive medlem?" });
    expect(screen.getByRole("radio", { name: "Medlemmer af Horne Land" })).toBeChecked();
    // No Offentlig / Privat / Skjult beside it.
    expect(screen.queryByRole("button", { name: "Offentlig" })).not.toBeInTheDocument();
    expect(screen.getByText("Flyt gruppen")).toBeInTheDocument();
    expect(screen.getByText("Gruppen ligger under Horne Land.")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Alle på Theta" }));
    });
    expect(patched).toContainEqual({ audience: "open" });
  });
});

describe("Gruppeindstillinger", () => {
  it("does not offer the fediverse feature O-23 removed", async () => {
    await renderPage();

    // The page really did render — the control beside the deleted one.
    expect(await screen.findByText("Tillad anonyme opslag")).toBeInTheDocument();

    expect(screen.queryByText("Del på fediverset")).not.toBeInTheDocument();
    expect(screen.queryByText("ActivityPub")).not.toBeInTheDocument();
    expect(screen.queryByText(/fediverse/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mastodon/)).not.toBeInTheDocument();
  });

  /**
   * OSO-717. The switch an admin uses to decide whether ordinary members fill
   * the document tab. `moderators_only` is the default, so the switch starts
   * OFF and turning it on is what the group has to do on purpose.
   */
  it("turns member uploads on from the settings form", async () => {
    await renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "Medlemmer må lægge filer op",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      toggle.click();
    });

    expect(patched).toContainEqual({ documentsWhoCanUpload: "members" });
  });

  // OSO-1108: Asger could not tell whether it was about members or posts.
  it("says Kræver godkendelse is about new members", async () => {
    await renderPage();

    expect(
      await screen.findByRole("switch", {
        name: "Kræver godkendelse",
        description: "En administrator eller moderator skal godkende nye medlemmer.",
      }),
    ).toBeInTheDocument();
  });

  it("turns them off again from the same switch", async () => {
    documentsWhoCanUpload = "members";
    await renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "Medlemmer må lægge filer op",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      toggle.click();
    });

    expect(patched).toContainEqual({ documentsWhoCanUpload: "moderators_only" });
  });

  it("never writes the read-only `activityPubEnabled`", async () => {
    await renderPage();
    await screen.findByText("Tillad anonyme opslag");

    // Every switch on the page, pressed — and then any confirmation the press
    // opened, because turning the deleted feature ON went through a modal and
    // only its "Slå deling til" button issued the PATCH.
    for (const toggle of screen.getAllByRole("switch")) {
      await act(async () => {
        toggle.click();
      });
      for (const button of screen.getAllByRole("button")) {
        if (/deling|fediver/i.test(button.textContent ?? "")) {
          await act(async () => {
            button.click();
          });
        }
      }
    }

    expect(patched.length).toBeGreaterThan(0);
    for (const body of patched) {
      expect(body).not.toHaveProperty("activityPubEnabled");
    }
  });

  /**
   * OSO-561 took the Velkomsthilsen textarea off this form. The greeting is
   * the group's description and nothing else, so the field that used to write
   * `welcomeText` must not be here — and a save must not send the key, which
   * `PATCH /groups/{ref}` would now refuse outright.
   */
  it("has no velkomsthilsen field, and never writes one", async () => {
    await renderPage();
    await screen.findByText("Tillad anonyme opslag");

    expect(screen.queryByText("Velkomsthilsen")).toBeNull();

    await act(async () => {
      screen.getByRole("button", { name: "Gem indstillinger" }).click();
    });

    expect(patched).toHaveLength(1);
    expect(patched[0]).not.toHaveProperty("welcomeText");
  });

  /**
   * OSO-1226. The description is markdown and its field the rich editor: a
   * heading and a list open as themselves, and a save that did not touch the
   * text does not send it back.
   */
  it("opens the description's heading and list in the editor, and saves an untouched one as it was", async () => {
    description = "## Om os\n\n- Kaffe";
    await renderPage();
    const editor = await screen.findByRole("textbox", { name: "Om gruppen" });
    expect(editor.querySelector("h2")?.textContent).toBe("Om os");
    expect(editor.querySelector("li")?.textContent).toBe("Kaffe");

    await act(async () => {
      screen.getByRole("button", { name: "Gem indstillinger" }).click();
    });
    expect(patched[0]).not.toHaveProperty("description");
  });

  /**
   * OSO-562. `DELETE /groups/{ref}` refuses for reasons the admin can act on
   * — sub-groups still hanging off the group (422), no longer an admin (403)
   * — and the modal printed "Kunne ikke slette gruppen. Prøv igen." over all
   * of them. The reporter typed the name, got the shrug, and had no way to
   * learn that the sub-groups were what stood in the way.
   */
  describe("sletning", () => {
    async function attemptDelete() {
      await renderPage();
      await screen.findByText("Tillad anonyme opslag");

      // The Farezone button opens the modal. Its confirm button is named the
      // same and comes FIRST in the document — the modal is rendered above
      // the page, not inside the Farezone — and pressing the wrong one just
      // reopens the modal with the typed name cleared.
      await act(async () => {
        screen.getByRole("button", { name: "Slet gruppe" }).click();
      });
      await act(async () => {
        fireEvent.change(screen.getByPlaceholderText("Alfa"), {
          target: { value: "Alfa" },
        });
      });
      await act(async () => {
        screen.getAllByRole("button", { name: "Slet gruppe" })[0]!.click();
      });
    }

    it("shows the reason the server refused", async () => {
      server.use(
        http.delete("*/api/v1/groups/alfa", () =>
          HttpResponse.json(
            {
              error: {
                code: "validationFailed",
                message:
                  "Slet eller flyt gruppens undergrupper, før du sletter gruppen.",
              },
              meta: { requestId: "r" },
            },
            { status: 422 },
          ),
        ),
      );

      await attemptDelete();

      expect(
        await screen.findByText(
          "Slet eller flyt gruppens undergrupper, før du sletter gruppen.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByText("Kunne ikke slette gruppen. Prøv igen."),
      ).not.toBeInTheDocument();
    });

    /**
     * OSO-1046. A successful delete left the modal open with nothing said, and
     * a second press got the server's 404 "Blev ikke fundet".
     */
    it("closes the modal and leaves for /grupper once the group is gone", async () => {
      let deletes = 0;
      server.use(
        http.delete("*/api/v1/groups/alfa", () => {
          deletes += 1;
          return HttpResponse.json({ data: null, meta: { requestId: "r" } });
        }),
      );

      await attemptDelete();

      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/grupper"));
      expect(currentNotice()?.text).toBe("Gruppen er slettet");
      expect(screen.queryByPlaceholderText("Alfa")).not.toBeInTheDocument();
      expect(deletes).toBe(1);
      // Still cached while the page is up, so its layout does not read the
      // dead group again; gone once the page is.
      expect(queryClient.getQueryData(["v1", "group", "alfa"])).toBeDefined();
      cleanup();
      expect(queryClient.getQueryData(["v1", "group", "alfa"])).toBeUndefined();
    });

    it("closes from the ✕ in its header, with no Annullér beside the delete", async () => {
      await renderPage();
      await screen.findByText("Tillad anonyme opslag");
      await act(async () => {
        screen.getByRole("button", { name: "Slet gruppe" }).click();
      });

      expect(screen.queryByRole("button", { name: "Annullér" })).not.toBeInTheDocument();
      await act(async () => {
        screen.getByRole("button", { name: "Luk" }).click();
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("keeps the generic sentence when nothing said why", async () => {
      // A proxy's 502: a non-2xx that never carried a contract error, which
      // `unwrap` can only describe as "HTTP 502".
      server.use(
        http.delete("*/api/v1/groups/alfa", () =>
          HttpResponse.json({}, { status: 502 }),
        ),
      );

      await attemptDelete();

      expect(
        await screen.findByText("Kunne ikke slette gruppen. Prøv igen."),
      ).toBeInTheDocument();
    });
  });

  describe("place: an area or a pin (OSO-1344, OSO-1329)", () => {
    const savePin = async () => {
      await renderPage();
      fireEvent.click(await screen.findByRole("button", { name: "stub-pin" }));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
      });
    };

    it("sends the pin it was given, and shows the area the server answers with", async () => {
      server.use(
        http.patch("*/api/v1/groups/alfa", async ({ request }) => {
          patched.push(await request.json());
          return HttpResponse.json({
            data: { ...group(), baseLocation: "kommune:0101", point: { lat: 55.5, lng: 12.5 } },
            meta: { requestId: "r" },
          });
        }),
      );
      await savePin();
      expect(patched).toEqual([{ point: { lat: 55.5, lng: 12.5 } }]);
      expect(await screen.findByTestId("area")).toHaveTextContent("kommune:0101");
    });

    const save = async () =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
      });

    it("sends a chosen area with point: null, over a pin", async () => {
      pointNow = { lat: 55.5, lng: 12.5 };
      baseLocationNow = "kommune:0101";
      await renderPage();
      fireEvent.click(await screen.findByRole("button", { name: "stub-area" }));
      await save();
      expect(patched).toEqual([{ baseLocation: "region:1081", point: null }]);
    });

    it("sends a removed pin as point: null with the area it leaves", async () => {
      pointNow = { lat: 55.5, lng: 12.5 };
      baseLocationNow = "kommune:0101";
      await renderPage();
      fireEvent.click(await screen.findByRole("button", { name: "stub-remove-pin" }));
      await save();
      expect(patched).toEqual([{ baseLocation: "kommune:0101", point: null }]);
    });

    it("does not re-send a pin it did not change", async () => {
      pointNow = { lat: 55.5, lng: 12.5 };
      baseLocationNow = "kommune:0101";
      await renderPage();
      expect(await screen.findByTestId("pin")).toHaveTextContent('{"lat":55.5,"lng":12.5}');
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
      });
      expect(patched).toEqual([{}]);
    });

    it("puts a pinOutsideDenmark refusal on the pin", async () => {
      server.use(
        http.patch("*/api/v1/groups/alfa", () =>
          HttpResponse.json(
            {
              error: {
                code: "pinOutsideDenmark",
                message: "Nålen skal sidde i Danmark.",
                fields: [{ path: "point", message: "Nålen skal sidde i Danmark." }],
              },
              meta: { requestId: "r" },
            },
            { status: 422 },
          ),
        ),
      );
      await savePin();
      // On the pin, and in the sticky save bar (OSO-1493) for an admin scrolled away from it.
      expect(await screen.findAllByText("Nålen skal sidde i Danmark.")).toHaveLength(2);
    });
  });
});
