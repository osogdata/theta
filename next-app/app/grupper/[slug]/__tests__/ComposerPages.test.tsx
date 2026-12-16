import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Suspense } from "react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import WritePostPage from "../skriv/page";
import { closeVerificationSheet, setVerificationRule, verificationSheetView } from "@/lib/verificationSheet";
import EditPostPage from "../opslag/[id]/rediger/page";
import { PostComposer } from "@/components/PostComposer";

/**
 * THE COMPOSER ROUTES AND THE APP'S FRAME AROUND THEM (native-feed spec §3.2).
 *
 * The frame guards ✕ with "Kassér opslag?" only while the page says it is
 * dirty, and closes itself on `posted` — so what is pinned here is the
 * SEQUENCE of messages, that the page does not also navigate in the frame, and
 * that it does navigate (and says nothing) everywhere else. "The frame" is the
 * `composer` capability AND `?ramme=1`: the capability alone only says the app
 * could host one, and a composer route reached by a plain link inside the app
 * must keep its exits and navigate like a browser page.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/grupper/haven/skriv",
}));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
// Any link typed into the composer previews as an internal (invitation) card.
vi.mock("@/lib/hooks/useResolvedLinkPreview", () => ({
  useResolvedLinkPreview: (url: string | null) => ({
    data: url
      ? {
          kind: "preview",
          preview: { kind: "invite", url, path: "/invitationer/link/abc", groupName: "Haven" },
        }
      : { kind: "none" },
    isLoading: false,
  }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    data: { id: 1, username: "1", name: "Test User", avatar_template: "/avatar/{size}/1.png" },
  }),
}));

const meta = { requestId: "req_test" };
let canCreatePost = true;
let canEdit = true;
let editBody = { markdown: "Gammel tekst", html: "<p>Gammel tekst</p>" };
let savedBody: string | null = null;

const post = () => ({
  id: 7,
  group: { id: 1, slug: "haven", name: "Haven" },
  bodyMarkdown: editBody.markdown,
  bodyHtml: editBody.html,
  attachments: [],
  can: { edit: canEdit },
});

const server = setupServer(
  http.get("/api/v1/groups/:ref", () =>
    HttpResponse.json({
      data: {
        id: 1,
        name: "Haven",
        slug: "haven",
        allowAnonymousPosts: false,
        customEmojisEnabled: true,
        customEmojisWhoCanAdd: "admins_only",
        viewerMembership: { status: "active", role: "member" },
        can: { createPost: canCreatePost },
      },
      meta,
    }),
  ),
  http.post("/api/v1/groups/:ref/posts", () =>
    HttpResponse.json({ data: { id: 42 }, meta }, { status: 201 }),
  ),
  http.get("/api/v1/posts/:id", () => HttpResponse.json({ data: post(), meta })),
  http.patch("/api/v1/posts/:id", async ({ request }) => {
    savedBody = ((await request.json()) as { bodyMarkdown: string }).bodyMarkdown;
    return HttpResponse.json({ data: post(), meta });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  push.mockReset();
  canCreatePost = true;
  canEdit = true;
  editBody = { markdown: "Gammel tekst", html: "<p>Gammel tekst</p>" };
  savedBody = null;
  localStorage.clear();
  document.documentElement.removeAttribute("data-native-caps");
  delete (window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView;
});
afterAll(() => server.close());

function inApp() {
  const postMessage = vi.fn();
  (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = { postMessage };
  document.documentElement.dataset.nativeCaps = "composer";
  return () => postMessage.mock.calls.map(([m]) => JSON.parse(m as string));
}

async function renderPage(ui: React.ReactNode) {
  // `retryDelay: 0`: the edit read keeps its own `retryUnlessRefused`, whose
  // real 1 s + 2 s backoff a test has no reason to sit through.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  await act(async () => {
    render(
      <QueryClientProvider client={qc}>
        <Suspense fallback={null}>{ui}</Suspense>
      </QueryClientProvider>,
    );
  });
}

function type(text: string) {
  // A contenteditable; jsdom has no innerText, so write a real text node.
  const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
  editor.textContent = text;
  fireEvent.input(editor);
}

const button = (label: string) =>
  screen.getAllByText(label).find((el) => el.tagName === "BUTTON") as HTMLElement;

const query = (ramme?: string) => Promise.resolve(ramme ? { ramme } : {});
const writePage = (ramme?: string) => (
  <WritePostPage params={Promise.resolve({ slug: "haven" })} searchParams={query(ramme)} />
);
const editPage = (ramme?: string) => (
  <EditPostPage params={Promise.resolve({ slug: "haven", id: "7" })} searchParams={query(ramme)} />
);
/** The header row that holds the page's own title and ✕. */
const header = () => screen.getByLabelText("Luk").parentElement!;

describe("/grupper/{slug}/skriv", () => {
  it("in the frame: clean, dirty, then posted — and leaves the closing to the frame", async () => {
    const messages = inApp();
    await renderPage(writePage("1"));
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());

    type("Hej haven");
    fireEvent.click(button("Slå op"));

    await waitFor(() => expect(messages().at(-1)).toEqual({ type: "posted", postId: 42, slug: "haven" }));
    expect(messages()).toEqual([
      { type: "composer", dirty: false },
      { type: "composer", dirty: true },
      { type: "posted", postId: 42, slug: "haven" },
    ]);
    expect(push).not.toHaveBeenCalled();
    expect(header().className).toContain("native-composer:hidden");
  });

  it("in the app but not in the frame: says nothing, keeps its exits, goes to the post", async () => {
    const messages = inApp();
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    expect(header().className).not.toContain("native-composer:hidden");

    type("Hej haven");
    fireEvent.click(button("Slå op"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/grupper/haven/opslag/42"));
    expect(messages()).toEqual([]);
  });

  it("keeps the draft in a browser", async () => {
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    type("Halvfærdig");
    await waitFor(() => expect(localStorage.getItem("theta:draft:post:haven")).toBe("Halvfærdig"));
  });

  it("clears the browser draft once the post is published", async () => {
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    type("Hej haven");
    await waitFor(() => expect(localStorage.getItem("theta:draft:post:haven")).toBe("Hej haven"));

    fireEvent.click(button("Slå op"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/grupper/haven/opslag/42"));
    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
  });

  /** The form stays editable until the navigation lands; nothing it does then is a draft. */
  it("saves no draft from an edit made after the post went out", async () => {
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    type("Hej haven");
    fireEvent.click(button("Slå op"));
    await waitFor(() => expect(push).toHaveBeenCalled());

    type("Hej haven, igen");
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
  });

  it("clears the browser draft when the author confirms the discard", async () => {
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    type("Halvfærdig");
    await waitFor(() => expect(localStorage.getItem("theta:draft:post:haven")).toBe("Halvfærdig"));

    fireEvent.click(screen.getByLabelText("Luk"));
    fireEvent.click(screen.getByRole("button", { name: "Kassér" }));

    expect(push).toHaveBeenCalledWith("/grupper/haven");
    await waitFor(() => expect(localStorage.getItem("theta:draft:post:haven")).toBeNull());
    // Left, not emptied: the form does not blank itself on its way out.
    expect(document.querySelector(".theta-rich-text-input")!.textContent).toBe("Halvfærdig");
    // …and an edit before the navigation lands is not a new draft.
    type("Halvfærdig, stadig");
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
  });

  it("keeps no draft in the frame", async () => {
    inApp();
    await renderPage(writePage("1"));
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    type("Halvfærdig");
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
  });

  it("in a browser: says nothing and goes to the new post", async () => {
    await renderPage(writePage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());

    type("Hej haven");
    fireEvent.click(button("Slå op"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/grupper/haven/opslag/42"));
  });

  /**
   * A card in the frame goes nowhere: following it navigated the frame's
   * WebView, the app closed the frame, and the draft was gone.
   */
  it("keeps an internal link card from navigating in the frame, and only there", async () => {
    const card = async () => {
      await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
      type("Kom med https://app.theta.dk/invitationer/link/abc");
      return screen.findByRole("link", { name: /Du er inviteret til Haven/ });
    };

    inApp();
    await renderPage(writePage("1"));
    // `fireEvent` answers false when the click was cancelled.
    expect(fireEvent.click(await card())).toBe(false);
    cleanup();

    await renderPage(writePage());
    expect(fireEvent.click(await card())).toBe(true);
  });

  /**
   * OSO-1577: read-only until verified. Not a composer whose every control
   * opens a sheet, the way back included: the page says so, and keeps its exit.
   */
  it("tells somebody read-only so in the composer's place, with the sheet and the way back", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    try {
      await renderPage(writePage());
      expect(await screen.findByRole("heading", { name: "Du kan læse med, men ikke deltage endnu" })).toBeDefined();
      expect(document.querySelector(".theta-rich-text-input")).toBeNull();
      // The way back is a plain link, outside any gate.
      expect(screen.getByRole("link", { name: /Tilbage til gruppen|gruppen/ }).getAttribute("href")).toBe("/grupper/haven");
      fireEvent.click(screen.getByRole("button", { name: "Bliv verificeret" }));
      expect(verificationSheetView()).toBe("write");
    } finally {
      setVerificationRule(undefined);
      closeVerificationSheet();
    }
  });

  it("tells a viewer who may not post so, instead of a form the server would refuse", async () => {
    canCreatePost = false;
    await renderPage(writePage());

    expect(await screen.findByText("Kun medlemmer af gruppen kan skrive opslag her.")).toBeDefined();
    expect(document.querySelector(".theta-rich-text-input")).toBeNull();
  });
});

describe("/grupper/{slug}/opslag/{id}/rediger", () => {
  it("in the frame: clean, dirty, then posted after the save", async () => {
    const messages = inApp();
    await renderPage(editPage("1"));
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());

    type("Ny tekst");
    fireEvent.click(button("Gem"));

    await waitFor(() => expect(messages().at(-1)).toEqual({ type: "posted", postId: 7, slug: "haven" }));
    expect(messages()).toEqual([
      { type: "composer", dirty: false },
      { type: "composer", dirty: true },
      { type: "posted", postId: 7, slug: "haven" },
    ]);
    expect(push).not.toHaveBeenCalled();
  });

  /**
   * The input shows a mention as a chip ("@Anna") while the post holds it raw
   * (`@[5]`); a dirty check comparing the two called the untouched post dirty,
   * and type-then-delete never came back clean.
   */
  it("is clean again when an edit to a post with a mention is undone", async () => {
    editBody = {
      markdown: "Hej @[5]",
      html: '<p>Hej <a class="mention" data-user-id="5" href="/profil/5">@Anna</a></p>',
    };
    const messages = inApp();
    await renderPage(editPage("1"));
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;

    const extra = document.createTextNode(" og Bo");
    editor.appendChild(extra);
    fireEvent.input(editor);
    await waitFor(() => expect(messages().at(-1)).toEqual({ type: "composer", dirty: true }));
    extra.remove();
    fireEvent.input(editor);

    await waitFor(() =>
      expect(messages()).toEqual([
        { type: "composer", dirty: false },
        { type: "composer", dirty: true },
        { type: "composer", dirty: false },
      ]),
    );
  });

  /** Bold keeps the display text and changes only the raw form. */
  it("is dirty after a formatting-only change", async () => {
    const messages = inApp();
    await renderPage(editPage("1"));
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;

    editor.innerHTML = "<strong>Gammel</strong> tekst";
    fireEvent.input(editor);

    await waitFor(() => expect(messages().at(-1)).toEqual({ type: "composer", dirty: true }));
  });

  it("offers a retry when the read fails, and recovers with it", async () => {
    let fail = true;
    server.use(
      http.get("/api/v1/posts/:id", () =>
        fail
          ? HttpResponse.json({ error: { code: "internal", message: "nej" }, meta }, { status: 500 })
          : HttpResponse.json({ data: post(), meta }),
      ),
    );
    await renderPage(editPage("1"));

    const retry = await screen.findByRole("button", { name: "Prøv igen" });
    fail = false;
    fireEvent.click(retry);

    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
  });

  it("treats a read with no document as not found, not a blank page", async () => {
    server.use(http.get("/api/v1/posts/:id", () => HttpResponse.json({ data: null, meta })));
    await renderPage(editPage("1"));

    expect(await screen.findByText("Opslaget findes ikke — eller du har ikke adgang til det.")).toBeDefined();
  });

  /** A refusal answers the same on a retry; an expired session needs a login. */
  it("offers no retry for a refusal, and a login for an expired session", async () => {
    const refuse = (status: number, code: string) =>
      server.use(
        http.get("/api/v1/posts/:id", () =>
          HttpResponse.json({ error: { code, message: "nej", fields: null, retryAfter: null }, meta }, { status }),
        ),
      );

    refuse(403, "forbidden");
    await renderPage(editPage("1"));
    expect(await screen.findByText("Opslaget kunne ikke indlæses.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
    cleanup();

    refuse(401, "unauthenticated");
    await renderPage(editPage());
    const login = await screen.findByRole("link", { name: "Log ind" });
    expect(login.getAttribute("href")).toBe(
      `/login/log-ind?redirect=${encodeURIComponent("/grupper/haven/opslag/7/rediger")}`,
    );
    expect(screen.getByRole("link", { name: "Tilbage til gruppen" })).toBeDefined();
  });

  /**
   * An expired session never answers 401 here: the post is read as anybody
   * would read it. Signed out (an anonymous `/me`) and refused is a login.
   */
  describe("signed out, read as anonymous", () => {
    const anonymous = () => server.use(http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta })));

    it("a public group's post (can.edit false) asks for a login", async () => {
      anonymous();
      canEdit = false;
      await renderPage(editPage());

      expect(await screen.findByRole("link", { name: "Log ind" })).toBeDefined();
      expect(screen.queryByText("Du kan ikke redigere dette opslag.")).toBeNull();
    });

    it("a private group's post (404) asks for a login — in the app, the shell's", async () => {
      anonymous();
      inApp();
      server.use(
        http.get("/api/v1/posts/:id", () =>
          HttpResponse.json(
            { error: { code: "notFound", message: "nej", fields: null, retryAfter: null }, meta },
            { status: 404 },
          ),
        ),
      );
      await renderPage(editPage("1"));

      expect(await screen.findByRole("button", { name: "Log ind igen" })).toBeDefined();
    });
  });

  it("offers a retry for a rate limit, which passes", async () => {
    server.use(
      http.get("/api/v1/posts/:id", () =>
        HttpResponse.json(
          { error: { code: "rateLimited", message: "nej", fields: null, retryAfter: 1 }, meta },
          { status: 429 },
        ),
      ),
    );
    await renderPage(editPage());

    expect(await screen.findByRole("button", { name: "Prøv igen" })).toBeDefined();
  });

  /**
   * THE APP OWNS THE SESSION: no web login inside any of its WebViews, framed
   * or not — the button hands the shell its own sign-out (`logout`).
   */
  describe("an expired session inside the app", () => {
    for (const [where, ramme] of [["the frame", "1"], ["an ordinary app tab", undefined]] as const) {
      it(`in ${where}: "Log ind igen" signs out through the shell`, async () => {
        const messages = inApp();
        server.use(
          http.get("/api/v1/posts/:id", () =>
            HttpResponse.json(
              { error: { code: "unauthenticated", message: "nej", fields: null, retryAfter: null }, meta },
              { status: 401 },
            ),
          ),
        );
        await renderPage(editPage(ramme));

        fireEvent.click(await screen.findByRole("button", { name: "Log ind igen" }));
        expect(messages().at(-1)).toEqual({ type: "logout" });
        expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
      });
    }
  });

  /**
   * OSO-805: the emoji picker appended to the input's DISPLAY text, which the
   * input then redrew from — so the save lost the bold and the mention.
   */
  it("keeps bold and a mention when an emoji is picked", async () => {
    editBody = {
      markdown: "**Fed** hej @[5]",
      html: '<p><strong>Fed</strong> hej <a class="mention" data-user-id="5" href="/profil/5">@Anna</a></p>',
    };
    await renderPage(editPage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());
    // Typed first: only then is the text the input echoes its display form.
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.append(" og");
    fireEvent.input(editor);

    fireEvent.click(screen.getByTitle("Brugerdefinerede emojis"));
    fireEvent.change(screen.getByPlaceholderText("Søg emoji..."), { target: { value: "smile" } });
    fireEvent.click((await screen.findByLabelText("😄")).closest("button")!);
    fireEvent.click(button("Gem"));

    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody).toBe("**Fed** hej @[5] og 😄 ");
  });

  it("in a browser: goes back to the post after the save", async () => {
    await renderPage(editPage());
    await waitFor(() => expect(document.querySelector(".theta-rich-text-input")).not.toBeNull());

    type("Ny tekst");
    fireEvent.click(button("Gem"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/grupper/haven/opslag/7"));
  });

  it("offers no form to a viewer who may not edit the post", async () => {
    canEdit = false;
    await renderPage(editPage());

    expect(await screen.findByText("Du kan ikke redigere dette opslag.")).toBeDefined();
    expect(document.querySelector(".theta-rich-text-input")).toBeNull();
  });
});

/** The ordinary composer dialog on the group page is not the frame's page. */
it("keeps the dialog composer's title and ✕ inside the app", async () => {
  inApp();
  await renderPage(<PostComposer groupId={1} groupSlug="haven" />);
  fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

  expect(header().className).not.toContain("native-composer:hidden");
});
