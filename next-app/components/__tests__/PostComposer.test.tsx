import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { PostComposer } from "../PostComposer";
import { getCaretOffsetInText, getTextRepresentation } from "@/lib/contentEditable";

// Mock next/link
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// Mock useCurrentUser
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    data: {
      id: 1,
      username: "testuser",
      name: "Test User",
      avatar_template: "/avatar/{size}/1.png",
    },
  }),
}));

/**
 * The composer's own link card. Mocked at the hook rather than the component
 * so the real `ComposerLinkPreview` — and its dismiss button, which is what
 * OSO-568 is about — is the thing under test.
 */
vi.mock("@/lib/hooks/useResolvedLinkPreview", () => ({
  useResolvedLinkPreview: (url: string | null) => ({
    data: url
      ? {
          kind: "preview",
          preview: {
            kind: "external",
            url,
            title: `Forhaandsvisning ${url}`,
            description: null,
            imageUrl: null,
            siteName: null,
          },
        }
      : { kind: "none" },
    isLoading: false,
    isError: false,
  }),
}));

const meta = { requestId: "req_test" };

const server = setupServer(
  // The picker lazily lists the group's custom emoji when it is opened.
  http.get("/api/v1/groups/:ref/emojis", () =>
    HttpResponse.json({ data: [], page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 200 }, meta })
  ),
  // The composer reads its group for the custom-emoji permissions — by SLUG,
  // in one request (D8), where `useGroupBySlug` needed two.
  http.get("/api/v1/groups/:ref", () =>
    HttpResponse.json({
      data: {
        id: 1,
        name: "Test Group",
        slug: "test-group",
        customEmojisEnabled: true,
        customEmojisWhoCanAdd: "admins_only",
        documentsWhoCanUpload: "moderators_only",
        whoCanInvite: "admins",
        viewerMembership: { status: "active", role: "member" },
      },
      meta,
    })
  )
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  // The composer body is a useDraft-backed localStorage entry, so without this
  // a test that types leaks its body into every later test's `hasContent`.
  localStorage.clear();
});
afterAll(() => server.close());

function renderComposer(props: { allowAnonymous?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostComposer
        groupId={1}
        groupSlug="test-group"
        allowAnonymous={props.allowAnonymous ?? false}
      />
    </QueryClientProvider>
  );
}

/**
 * OSO-402 — THE MODAL OPENED AND THE KEYBOARD STAYED BEHIND IT
 *
 * Measured in Chromium: after clicking the trigger, `document.activeElement`
 * was still the trigger, so typing went nowhere and "Opret opslag" stayed
 * disabled until the author clicked inside. Two independent causes, both
 * fixed at their source: `RichTextInput` honoured `autoFocus` only when the
 * incoming value differed from what it last emitted (an empty draft is the
 * common case, and it never differs), and the composer's hand-rolled overlay
 * was not a `Dialog` — no role, no name, no trap.
 */
describe("PostComposer — opening the modal", () => {
  it("puts the caret in the write field", () => {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input");
    expect(document.activeElement).toBe(editor);
  });

  /**
   * Development mode (a dev box) wraps the app in StrictMode, which runs every
   * effect twice on mount. The second run used to find the modal's fallback
   * had moved focus to "Luk", because the editor thought it had already
   * focused itself.
   */
  it("puts the caret in the write field under StrictMode too", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <StrictMode>
        <QueryClientProvider client={qc}>
          <PostComposer groupId={1} groupSlug="test-group" allowAnonymous={false} />
        </QueryClientProvider>
      </StrictMode>,
    );
    const trigger = screen.getByText("Lav et nyt opslag i gruppen");
    trigger.focus();
    fireEvent.click(trigger);

    expect(document.activeElement).toBe(document.querySelector(".theta-rich-text-input"));
  });

  it("announces itself as a dialog named after its heading", () => {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    expect(screen.getByRole("dialog", { name: "Opret opslag" })).toBeDefined();
  });

  it("gives the trigger its focus back when the modal closes", () => {
    renderComposer();
    const trigger = screen.getByText("Lav et nyt opslag i gruppen");
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByLabelText("Luk"));

    expect(document.activeElement).toBe(trigger);
  });

  /** Escape is an exit like any other, so it asks the same question. */
  it("routes Escape through the same discard guard as the X", () => {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Noget halvfærdigt";
    fireEvent.input(editor);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText("Kassér opslag?")).toBeDefined();
  });

  /**
   * THE CARET COMES BACK WHEN THE TITLE FIELD GOES AWAY. `autoFocus={!showTitle}`
   * is a toggle; turning the title off UNMOUNTS a focused element and drops
   * `document.activeElement` to `<body>`. See `RichTextInput`'s autoFocus note
   * for why a once-per-instance latch left typing going nowhere.
   */
  it("takes the caret back when the title field is toggled off again", () => {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    const editor = document.querySelector(".theta-rich-text-input");

    fireEvent.click(screen.getByTitle("Tilføj titel"));
    expect(document.activeElement).toBe(
      screen.getByPlaceholderText("Titel på dit opslag..."),
    );

    fireEvent.click(screen.getByTitle("Tilføj titel"));
    expect(document.activeElement).toBe(editor);
  });

  /**
   * AN ESCAPE THE EMOJI PICKER ANSWERED IS NOT THE COMPOSER'S — one keystroke
   * used to close the picker AND ask whether to discard the post. The keydown
   * is dispatched at the focused field inside the picker, as a real one is: at
   * `document` itself the capture/bubble distinction that orders the picker's
   * listener ahead of the dialog's collapses.
   */
  it("lets the emoji picker keep the Escape that closes it", async () => {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Noget halvfærdigt";
    fireEvent.input(editor);

    fireEvent.click(screen.getByTitle("Brugerdefinerede emojis"));
    const search = await screen.findByPlaceholderText("Søg emoji...");

    fireEvent.keyDown(search, { key: "Escape" });

    expect(screen.queryByPlaceholderText("Søg emoji...")).toBeNull();
    expect(screen.queryByText("Kassér opslag?")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Opret opslag" })).toBeDefined();
  });
});

describe("PostComposer — the write", () => {
  /**
   * A POLL IS A ROW (§1.12), not a `[poll name="…"]` block appended to the
   * body for the server to parse back out. This is the assertion the old
   * `pollToMarkdown` cases were standing in for.
   */
  it("sends the poll as a structured field, with no [poll] block in the body", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("/api/v1/groups/:ref/posts", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
      })
    );

    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    // RichTextInput is a contenteditable; jsdom has no innerText, so write a
    // real text node — that is what it walks to derive the body value.
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Kom til fællesspisning";
    fireEvent.input(editor);

    fireEvent.click(screen.getByTitle("Afstemning"));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål..."), {
      target: { value: 'Skal vi have "fælles" mad?' },
    });
    const optionInputs = screen.getAllByPlaceholderText(/Valgmulighed/);
    fireEvent.change(optionInputs[0], { target: { value: "Ja" } });
    fireEvent.change(optionInputs[1], { target: { value: "Nej" } });
    fireEvent.click(screen.getByText("Tilføj afstemning"));

    fireEvent.click(
      screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON")[0]
    );

    await waitFor(() => expect(body).not.toBeNull());
    expect(body!.polls).toEqual([
      {
        // The author's quotes survive: there is no attribute syntax to break.
        name: 'Skal vi have "fælles" mad?',
        type: "regular",
        votersVisible: true,
        // The advanced section untouched: what every poll meant before it
        // existed, said out loud on the wire.
        results: "always",
        closeAt: null,
        options: ["Ja", "Nej"],
      },
    ]);
    expect(String(body!.bodyMarkdown)).toBe("Kom til fællesspisning");
    expect(String(body!.bodyMarkdown)).not.toContain("[poll");
  });

  /** `Idempotency-Key` is generated by the client on every creating POST (D13). */
  it("carries an Idempotency-Key and the client header, not a CSRF token", async () => {
    let idempotency: string | null = null;
    let csrf: string | null = null;
    server.use(
      http.post("/api/v1/groups/:ref/posts", ({ request }) => {
        idempotency = request.headers.get("Idempotency-Key");
        csrf = request.headers.get("X-CSRF-Token");
        return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
      })
    );

    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Hej";
    fireEvent.input(editor);
    fireEvent.click(
      screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON")[0]
    );

    await waitFor(() => expect(idempotency).not.toBeNull());
    expect(csrf).toBeNull();
  });

  /**
   * OSO-568 — THE DISMISS BUTTON WAS DECORATIVE.
   *
   * The card under a published post is derived from the body at read time, so
   * the author's "no card, thanks" only exists if the composer sends it. It
   * held it in component state instead, and the post came out carrying the
   * card the author had just closed.
   */
  describe("a link preview the author closed", () => {
    async function submitWith(text: string, dismiss: boolean) {
      let body: Record<string, unknown> | null = null;
      server.use(
        http.post("/api/v1/groups/:ref/posts", async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
        })
      );

      renderComposer();
      fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
      const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
      editor.textContent = text;
      fireEvent.input(editor);

      if (dismiss) fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));

      fireEvent.click(
        screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON")[0]
      );
      await waitFor(() => expect(body).not.toBeNull());
      return body!;
    }

    it("sends the dismissed url with the post", async () => {
      const body = await submitWith("Se https://dr.dk/nyheder her", true);
      expect(body.dismissedLinkPreviewUrl).toBe("https://dr.dk/nyheder");
    });

    it("sends null when the card was left alone", async () => {
      const body = await submitWith("Se https://dr.dk/nyheder her", false);
      expect(body.dismissedLinkPreviewUrl).toBeNull();
    });

    it("takes the card away as soon as it is closed", async () => {
      renderComposer();
      fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
      const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
      editor.textContent = "Se https://dr.dk/nyheder her";
      fireEvent.input(editor);

      fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));
      expect(screen.queryByText(/^Forhaandsvisning/)).toBeNull();
    });

    /**
     * PER-LINK, NOT A STICKY FLAG — the reason the value is a url all the way
     * down. Closing one card must not silence the next paste, which would read
     * as the feature being broken rather than as a choice the author made.
     */
    it("previews again when the author replaces the link", async () => {
      renderComposer();
      fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
      const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
      editor.textContent = "Se https://dr.dk/nyheder her";
      fireEvent.input(editor);
      fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));

      editor.textContent = "Se https://tv2.dk/andet her";
      fireEvent.input(editor);

      expect(
        await screen.findByText("Forhaandsvisning https://tv2.dk/andet")
      ).toBeTruthy();
    });
  });
});

describe("PostComposer", () => {
  it("renders composer trigger named by its text, the pen beside it hidden", () => {
    renderComposer();

    const trigger = screen.getByRole("button", { name: "Lav et nyt opslag i gruppen" });
    expect(trigger.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens modal when trigger is clicked", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // Modal should show the submit button
    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    expect(submitButtons.length).toBe(1);
  });

  it("shows anonymous toggle when allowAnonymous is true", () => {
    renderComposer({ allowAnonymous: true });

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // The "Anonym" button should be visible in the toolbar
    expect(screen.getByTitle("Opslå anonymt")).toBeDefined();
  });

  it("hides anonymous toggle when allowAnonymous is false", () => {
    renderComposer({ allowAnonymous: false });

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // Submit button should be visible (modal is open)
    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    expect(submitButtons.length).toBe(1);
    // No anonymous toggle button
    expect(screen.queryByTitle("Opsl\u00e5 anonymt")).toBeNull();
  });

  it("submit button disabled when body is empty", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // Find the submit button (the one that is not a heading)
    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    expect(submitButtons.length).toBe(1);
    expect(submitButtons[0]).toHaveAttribute("disabled");
  });

  it("submit button enabled when body has text", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // RichTextInput renders a contenteditable div
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement | null;
    expect(editor).not.toBeNull();

    // Simulate typing. jsdom does not implement innerText, so write a real text
    // node — that is what RichTextInput walks to derive the body value.
    editor!.textContent = "Hello world";
    fireEvent.input(editor!);

    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    expect(submitButtons.length).toBe(1);
    expect(submitButtons[0]).not.toHaveAttribute("disabled");
  });

  it("warns before submitting with an unsaved poll", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // Give the post a body so the submit button is enabled.
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement | null;
    editor!.textContent = "Hello world";
    fireEvent.input(editor!);

    // Open the poll builder and start filling it in, without saving it.
    fireEvent.click(screen.getByTitle("Afstemning"));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål..."), {
      target: { value: "Hvad skal vi lave?" },
    });

    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    fireEvent.click(submitButtons[0]);

    // The unsaved-poll warning should block the submit.
    expect(screen.getByText("Ugemt afstemning")).toBeDefined();

    // Going back to editing dismisses the warning without posting.
    fireEvent.click(screen.getByText("Fortsæt redigering"));
    expect(screen.queryByText("Ugemt afstemning")).toBeNull();
    // The poll question is still there — nothing was discarded.
    expect(screen.getByDisplayValue("Hvad skal vi lave?")).toBeDefined();
  });

  it("does not warn when the poll builder is empty", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement | null;
    editor!.textContent = "Hello world";
    fireEvent.input(editor!);

    // Open the poll builder but leave it untouched.
    fireEvent.click(screen.getByTitle("Afstemning"));

    const submitButtons = screen.getAllByText("Slå op").filter(
      (el) => el.tagName === "BUTTON"
    );
    fireEvent.click(submitButtons[0]);

    expect(screen.queryByText("Ugemt afstemning")).toBeNull();
  });

  it("warns when closing the composer with a poll-only draft", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    // Only a poll question, no body text — so the submit button stays disabled
    // and the X is the only way out.
    fireEvent.click(screen.getByTitle("Afstemning"));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål..."), {
      target: { value: "Hvad skal vi lave?" },
    });

    fireEvent.click(screen.getByLabelText("Luk"));

    expect(screen.getByText("Kassér opslag?")).toBeDefined();

    // Backing out keeps the composer — and the poll — open.
    fireEvent.click(screen.getByText("Fortsæt redigering"));
    expect(screen.queryByText("Kassér opslag?")).toBeNull();
    expect(screen.getByDisplayValue("Hvad skal vi lave?")).toBeDefined();

    // Confirming closes it for real.
    fireEvent.click(screen.getByLabelText("Luk"));
    fireEvent.click(screen.getByText("Kassér"));
    expect(screen.queryByPlaceholderText("Spørgsmål...")).toBeNull();
  });

  it("closes without warning when the composer is empty", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    // Poll builder opened but never typed into.
    fireEvent.click(screen.getByTitle("Afstemning"));

    fireEvent.click(screen.getByLabelText("Luk"));

    expect(screen.queryByText("Kassér opslag?")).toBeNull();
    expect(screen.queryByPlaceholderText("Spørgsmål...")).toBeNull();
  });

  it("mentions the poll in the discard warning when there is also body text", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement | null;
    editor!.textContent = "Hello world";
    fireEvent.input(editor!);

    fireEvent.click(screen.getByTitle("Afstemning"));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål..."), {
      target: { value: "Hvad skal vi lave?" },
    });

    fireEvent.click(screen.getByLabelText("Luk"));

    expect(
      screen.getByText(
        "Dit opslag og den afstemning, du er i gang med, er ikke blevet delt endnu. Hvis du forlader nu, mister du det hele."
      )
    ).toBeDefined();
  });

  it("warns when the poll builder's own close button would drop an unsaved poll", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement | null;
    editor!.textContent = "Hello world";
    fireEvent.input(editor!);

    fireEvent.click(screen.getByTitle("Afstemning"));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål..."), {
      target: { value: "Hvad skal vi lave?" },
    });

    fireEvent.click(screen.getByLabelText("Fjern afstemningen"));

    expect(screen.getByText("Kassér afstemning?")).toBeDefined();
    // Backing out leaves the builder untouched.
    fireEvent.click(screen.getByText("Fortsæt redigering"));
    expect(screen.getByDisplayValue("Hvad skal vi lave?")).toBeDefined();

    // Confirming closes the builder but keeps the composer open.
    fireEvent.click(screen.getByLabelText("Fjern afstemningen"));
    fireEvent.click(screen.getByText("Kassér afstemning"));
    expect(screen.queryByPlaceholderText("Spørgsmål...")).toBeNull();
    expect(
      screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON").length
    ).toBe(1);
  });

  it("closes the poll builder without warning when it is empty", () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    fireEvent.click(screen.getByTitle("Afstemning"));

    fireEvent.click(screen.getByLabelText("Fjern afstemningen"));

    expect(screen.queryByText("Kassér afstemning?")).toBeNull();
    expect(screen.queryByPlaceholderText("Spørgsmål...")).toBeNull();
  });
});

/**
 * OSO-443 — A REFUSED POST USED TO FAIL IN SILENCE
 *
 * There was no `isError` branch anywhere in this file. The server answered 422,
 * the mutation rejected, and the dialog sat there with the button back on
 * "Opret opslag" — the author had no way to tell a refusal from a slow network.
 *
 * And the thing that explains the refusal is `fields[]`, not the envelope: for
 * `validationFailed` the envelope message is the fixed string "Ugyldige
 * felter.", which names neither the field nor the reason.
 */
describe("PostComposer — a refused post", () => {
  function refuseWith(body: Record<string, unknown>) {
    server.use(
      http.post("/api/v1/groups/:ref/posts", () => HttpResponse.json(body, { status: 422 }))
    );
  }

  async function submit(text: string) {
    renderComposer();
    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = text;
    fireEvent.input(editor);
    fireEvent.click(
      screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON")[0]
    );
  }

  it("shows the server's per-field reason rather than 'Ugyldige felter.'", async () => {
    refuseWith({
      error: {
        code: "validationFailed",
        message: "Ugyldige felter.",
        fields: [
          {
            path: "polls.0.options.1",
            code: "validationFailed",
            message: "To svarmuligheder kan ikke være ens.",
          },
        ],
        retryAfter: null,
      },
      meta,
    });

    await submit("Et opslag med en afstemning");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("To svarmuligheder kan ikke være ens.");
    // Neither the envelope's placeholder nor the request-body pointer.
    expect(alert.textContent).not.toContain("Ugyldige felter");
    expect(alert.textContent).not.toContain("polls.0");
  });

  it("falls back to the envelope message when the server named no field", async () => {
    refuseWith({
      error: {
        code: "anonymousNotAllowed",
        message: "Gruppen tillader ikke anonyme opslag.",
        fields: null,
        retryAfter: null,
      },
      meta,
    });

    await submit("Et anonymt opslag");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Gruppen tillader ikke anonyme opslag.");
  });
});

/**
 * OSO-929 — "Del i en gruppe" opens this group's composer page with the
 * shared post's link in the box: after a saved draft, never over it, once.
 */
describe("PostComposer — a shared post's link", () => {
  function renderShared(prefillPath = "/opslag/7") {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <PostComposer page groupId={1} groupSlug="test-group" prefillPath={prefillPath} />
      </QueryClientProvider>,
    );
  }
  const link = () => `${window.location.origin}/opslag/7`;
  const editor = () => document.querySelector(".theta-rich-text-input") as HTMLElement;

  it("puts the link in an empty box, saved as the draft, with the caret in the box", async () => {
    renderShared();

    await waitFor(() => expect(editor().textContent).toContain(link()));
    expect(localStorage.getItem("theta:draft:post:test-group")?.trim()).toBe(link());
    expect(document.activeElement).toBe(editor());
    expect(getCaretOffsetInText(editor())).toBe(getTextRepresentation(editor()).length);
  });

  it("puts an article from Theta's link in the box too (OSO-2326)", async () => {
    renderShared("/om/nyheder/7");

    await waitFor(() => expect(editor().textContent).toContain(`${window.location.origin}/om/nyheder/7`));
  });

  it("puts nothing in the box for a crafted path with words of its own", async () => {
    renderShared("/opslag/1 KØB BILLIGE PILLER");

    // Mounted and settled: the box has taken focus, and stays empty.
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    expect(editor().textContent).toBe("");
    expect(localStorage.getItem("theta:draft:post:test-group")).toBeNull();
  });

  it("appends it to a saved draft", async () => {
    localStorage.setItem("theta:draft:post:test-group", "Se her");
    renderShared();

    await waitFor(() => expect(localStorage.getItem("theta:draft:post:test-group")?.trim()).toBe(`Se her ${link()}`));
  });

  it("does not add it twice to a draft that has it", async () => {
    localStorage.setItem("theta:draft:post:test-group", `Se her ${link()}`);
    renderShared();

    await waitFor(() => expect(editor().textContent).toContain(link()));
    expect(editor().textContent!.split(link())).toHaveLength(2);
  });
});

/**
 * OSO-1227 — THE EVENT PAGE OPENS THE SAME "OPRET OPSLAG". Pointed at an
 * event, the write is `POST /events/{id}/posts`, whose body is comment-shaped
 * (`CreateEventPostBody`: text and attachments). The tools that body has no
 * field for are not offered, so nothing is drawn that the write would refuse
 * with `400 unknownParameter` or quietly drop.
 */
describe("PostComposer — an event's discussion", () => {
  function renderEventComposer(attachments = true) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostComposer groupId={20} event={{ id: 7, attachments }} />
      </QueryClientProvider>
    );
    fireEvent.click(screen.getByText("Opret et opslag"));
    return { invalidate };
  }

  it("posts into the event, with only the text and the files", async () => {
    let path: string | null = null;
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("/api/v1/events/:id/posts", async ({ request, params }) => {
        path = String(params.id);
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
      })
    );

    const { invalidate } = renderEventComposer();
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Jeg tager kage med";
    fireEvent.input(editor);
    // Its draft is the event's, not a group feed's.
    await waitFor(() =>
      expect(localStorage.getItem("theta:draft:event-post:7")?.trim()).toBe("Jeg tager kage med")
    );
    fireEvent.click(screen.getAllByText("Slå op").filter((el) => el.tagName === "BUTTON")[0]);

    await waitFor(() => expect(body).not.toBeNull());
    expect(path).toBe("7");
    expect(body).toEqual({ bodyMarkdown: "Jeg tager kage med", attachments: [] });
    // The discussion and the event's own count are what changed.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["v1", "event-posts", 7] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["v1", "event", 7] });
  });

  it("offers no title, no poll and no link card", async () => {
    renderEventComposer();
    expect(screen.queryByTitle("Afstemning")).toBeNull();
    expect(screen.queryByText("Titel")).toBeNull();

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Se https://dr.dk/nyheder her";
    fireEvent.input(editor);
    // Its dismissal could not be sent, so the card is not drawn to be closed.
    await waitFor(() =>
      expect(localStorage.getItem("theta:draft:event-post:7")).toContain("dr.dk")
    );
    expect(screen.queryByText(/^Forhaandsvisning/)).toBeNull();
  });

  it("offers files only where the event allows them", () => {
    renderEventComposer(true);
    expect(screen.getByLabelText("Foto/video")).toBeInTheDocument();
    expect(screen.getByLabelText("Vedhæft fil")).toBeInTheDocument();
  });

  it("withholds the file tools where it does not", () => {
    renderEventComposer(false);
    expect(screen.queryByLabelText("Foto/video")).toBeNull();
    expect(screen.queryByLabelText("Vedhæft fil")).toBeNull();
  });
});
