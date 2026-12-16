import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";

/**
 * ============================================================================
 * THE GROUP BOT ADMIN PAGE — jsdom + MSW, not a real browser
 * ============================================================================
 *
 * This sandbox has no system graphics libraries and no way to install them
 * (`playwright install-deps` needs a sudo password that isn't available), so
 * a real-browser screenshot of this page isn't possible here. This is the
 * same verification strategy the rest of the app already uses for
 * component-level correctness (`IndstillingerPage.test.tsx` is the direct
 * precedent) — real React rendering against a real DOM, with the network
 * mocked at the HTTP layer, which is strictly more than a raw `curl` of the
 * SSR shell can prove for a `"use client"` page whose content only exists
 * after hydration.
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import GroupBotPage from "../bot/page";

const created: unknown[] = [];
const patched: unknown[] = [];
const enabledCalls: ("enable" | "disable")[] = [];

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    documentCount: 0,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: { status: "active", role: "admin", isFavourite: false },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: false,
      moderate: true,
      administer: true,
    },
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const CONFIGURED_BOT = {
  configured: true,
  enabled: true,
  user: {
    id: 999,
    name: "Hjælperen",
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    isBot: true,
  },
  persona: "Du er venlig og kortfattet.",
};

const UNCONFIGURED_BOT = { configured: false, enabled: false, user: null, persona: null };

let botState: typeof CONFIGURED_BOT | typeof UNCONFIGURED_BOT = UNCONFIGURED_BOT;

const server = setupServer(
  http.get("*/api/v1/groups/alfa", () =>
    HttpResponse.json({ data: group(), meta: { requestId: "r" } }),
  ),
  http.get("*/api/v1/groups/alfa/bot", () =>
    HttpResponse.json({ data: botState, meta: { requestId: "r" } }),
  ),
  http.post("*/api/v1/groups/alfa/bot", async ({ request }) => {
    created.push(await request.json());
    botState = CONFIGURED_BOT;
    return HttpResponse.json({ data: botState, meta: { requestId: "r" } }, { status: 201 });
  }),
  http.patch("*/api/v1/groups/alfa/bot", async ({ request }) => {
    patched.push(await request.json());
    return HttpResponse.json({ data: botState, meta: { requestId: "r" } });
  }),
  http.post("*/api/v1/groups/alfa/bot/enable", () => {
    enabledCalls.push("enable");
    botState = { ...CONFIGURED_BOT, enabled: true };
    return HttpResponse.json({ data: botState, meta: { requestId: "r" } });
  }),
  http.post("*/api/v1/groups/alfa/bot/disable", () => {
    enabledCalls.push("disable");
    botState = { ...CONFIGURED_BOT, enabled: false };
    return HttpResponse.json({ data: botState, meta: { requestId: "r" } });
  }),
  http.get("*/api/v1/groups/alfa/bot/traces", () =>
    HttpResponse.json({
      data: [
        {
          id: 1,
          kind: "feed",
          succeeded: true,
          createdAt: "2026-01-01T10:00:00.000Z",
          transcript: [{ role: "assistant", content: "Et sporet svar." }],
        },
      ],
      meta: { requestId: "r" },
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  replace.mockClear();
  created.length = 0;
  patched.length = 0;
  enabledCalls.length = 0;
  botState = UNCONFIGURED_BOT;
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
        <GroupBotPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper },
    );
  });
}

describe("GroupBotPage", () => {
  /**
   * ═══════════════════════════════════════════════════════════════════════
   * A 404 IS "NOT IN THE EXPERIMENT", NOT "NO BOT YET"
   * ═══════════════════════════════════════════════════════════════════════
   * `GET /groups/{ref}/bot` answers 404 for a group group-bots was never
   * enabled for. The page read that as `bot === undefined`, which is the same
   * thing an UNCONFIGURED bot looks like — so it drew the create form, and
   * "Opret bot" then failed with a bare "Kunne ikke gemme" against a `POST`
   * that answers 404 too. The two states have to be told apart.
   */
  it("leaves the page when the group is not in the group-bots experiment", async () => {
    server.use(
      http.get("*/api/v1/groups/alfa/bot", () =>
        HttpResponse.json(
          { type: "about:blank", title: "notFound", status: 404 },
          { status: 404 },
        ),
      ),
    );
    await renderPage();

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/grupper/alfa"));
    expect(screen.queryByRole("button", { name: "Opret Bot" })).not.toBeInTheDocument();
  });

  it("offers a create form when the group has no bot yet", async () => {
    await renderPage();

    expect(await screen.findByText("Gruppen har endnu ikke en Bot.")).toBeInTheDocument();
    const createButton = screen.getByRole("button", { name: "Opret Bot" });
    expect(createButton).toBeDisabled(); // empty name

    const nameInput = screen.getByLabelText("Botnavn") as HTMLInputElement;
    await act(async () => {
      nameInput.focus();
      // React controlled inputs need the native setter + input event.
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(nameInput, "Hjælperen");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(createButton).not.toBeDisabled();
    await act(async () => {
      createButton.click();
    });

    expect(created).toEqual([{ name: "Hjælperen", persona: "" }]);
  });

  it("shows the configured bot, badged, with its persona and an enabled switch", async () => {
    botState = CONFIGURED_BOT;
    await renderPage();

    // The name lives in the editable input's value, not as plain text.
    expect(await screen.findByDisplayValue("Hjælperen")).toBeInTheDocument();
    expect(
      screen.getByTitle("Skrevet af en AI-bot, ikke en person"),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("Du er venlig og kortfattet."),
    ).toBeInTheDocument();

    const toggle = screen.getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await act(async () => {
      toggle.click();
    });
    expect(enabledCalls).toEqual(["disable"]);
  });

  it("saves an edited persona as a PATCH, not a second create", async () => {
    botState = CONFIGURED_BOT;
    await renderPage();
    await screen.findByDisplayValue("Hjælperen");

    const persona = screen.getByDisplayValue("Du er venlig og kortfattet.") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(persona, "Ny persona.");
      persona.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      screen.getByRole("button", { name: "Gem ændringer" }).click();
    });

    expect(created).toEqual([]);
    expect(patched).toEqual([{ persona: "Ny persona." }]);
  });

  it("expands to show the trace transcript, through the shared renderer", async () => {
    botState = CONFIGURED_BOT;
    await renderPage();
    await screen.findByDisplayValue("Hjælperen");

    // The button sits inside the heading, so it is read as one (WCAG 1.3.1).
    const toggle = screen.getByRole("button", { name: "Seneste svar-forsøg" });
    expect(screen.getByRole("heading", { level: 2, name: "Seneste svar-forsøg" })).toContainElement(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await act(async () => {
      toggle.click();
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const row = await screen.findByText("OK");
    await act(async () => {
      row.closest("button")!.click();
    });

    expect(screen.getByText(/Et sporet svar\./)).toBeInTheDocument();
    // `BotTranscript`, the same component the per-reply modal uses — the role
    // label is what distinguishes it from the raw `<pre>` this used to be.
    expect(screen.getByText("Botten")).toBeInTheDocument();
  });
});
