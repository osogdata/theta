import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CommentComposer } from "../CommentComposer";

/**
 * OSO-568 — A COMMENT CLOSES THE SAME CARD, THROUGH THE SAME COMPONENT
 *
 * The bug was reported against a post, but `ComposerLinkPreview` is shared and
 * its dismissal lived in component state on both surfaces — so a comment came
 * out carrying the preview its author had just closed too. Fixing only the post
 * would have left the reporter to find this again a week later.
 */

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

// The real card, with a resolver that always answers — see PostComposer's.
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

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  // The box is useDraft-backed, so an untidied body leaks into the next test.
  localStorage.clear();
});
afterAll(() => server.close());

function renderComposer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CommentComposer postId={7} groupId={1} currentUserId={1} />
    </QueryClientProvider>
  );
}

/** Types `text` into the box, optionally closing the card, and sends it. */
async function submitWith(text: string, dismiss: boolean) {
  let body: Record<string, unknown> | null = null;
  server.use(
    http.post("/api/v1/posts/:id/comments", async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ data: { id: 99 }, meta }, { status: 201 });
    })
  );

  renderComposer();
  const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
  editor.textContent = text;
  fireEvent.input(editor);

  if (dismiss) fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));

  fireEvent.click(screen.getByLabelText("Send svar"));
  await waitFor(() => expect(body).not.toBeNull());
  return body!;
}

describe("CommentComposer — a link preview the author closed", () => {
  const LINK = "https://dr.dk/nyheder";

  it("sends the dismissed url with the comment", async () => {
    const body = await submitWith(`Se ${LINK} her`, true);
    expect(body.dismissedLinkPreviewUrl).toBe(LINK);
  });

  it("sends nothing when the card was left alone", async () => {
    const body = await submitWith(`Se ${LINK} her`, false);
    expect(body.dismissedLinkPreviewUrl).toBeUndefined();
  });

  it("takes the card away as soon as it is closed", async () => {
    renderComposer();
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = `Se ${LINK} her`;
    fireEvent.input(editor);

    fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));
    expect(screen.queryByText(/^Forhaandsvisning/)).toBeNull();
  });

  /** Per-link here too: a different link is a different decision. */
  it("previews again when the author replaces the link", async () => {
    renderComposer();
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = `Se ${LINK} her`;
    fireEvent.input(editor);
    fireEvent.click(await screen.findByLabelText("Fjern forhåndsvisning"));

    editor.textContent = "Se https://tv2.dk/andet her";
    fireEvent.input(editor);

    expect(await screen.findByText("Forhaandsvisning https://tv2.dk/andet")).toBeTruthy();
  });
});

/**
 * OSO-596 — Svar puts the @-tag there for you.
 *
 * A REAL CHIP, not the literal text `@[id]`: the writer reads a name and the
 * server gets an id that cannot resolve to the wrong person. The backend
 * collapses the reply and the mention this produces into ONE notification, so
 * the person answered is not told twice about the same reply.
 */
describe("CommentComposer — the reply @-tag", () => {
  const reply = (props: Record<string, unknown> = {}) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <CommentComposer
          postId={7}
          parentId={42}
          replyTo={{ id: 3, name: "Bo Bendtsen" }}
          groupId={1}
          currentUserId={1}
          {...props}
        />
      </QueryClientProvider>
    );
  };

  const editorEl = () =>
    document.querySelector(".theta-rich-text-input") as HTMLElement;

  it("opens with the comment author tagged, and sends the id", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("/api/v1/posts/:id/comments", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 99 }, meta }, { status: 201 });
      })
    );

    reply();
    const editor = editorEl();
    await waitFor(() =>
      expect(editor.querySelector("span[data-user-id='3']")?.textContent).toBe(
        "@Bo Bendtsen"
      )
    );

    editor.append(document.createTextNode("ja tak"));
    fireEvent.input(editor);
    fireEvent.click(screen.getByLabelText("Send svar"));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body!.bodyMarkdown).toBe("@[3] ja tak");
  });

  /** The draft hydrates in an effect, so the prefill has to wait for it. */
  it("leaves a saved draft alone", async () => {
    localStorage.setItem("theta:draft:comment:7:42", "det jeg var i gang med");
    reply();

    const editor = editorEl();
    await waitFor(() => expect(editor.textContent).toBe("det jeg var i gang med"));
    expect(editor.querySelector("span[data-user-id]")).toBeNull();
  });

  it("tags nobody when there is nobody to tag", async () => {
    reply({ replyTo: null });

    const editor = editorEl();
    await waitFor(() => expect(editor).toBeTruthy());
    expect(editor.querySelector("span[data-user-id]")).toBeNull();
    expect(editor.textContent).toBe("");
  });

  /**
   * THE ONE THAT HAS TO SURVIVE `localStorage.clear()` IN `afterEach`.
   *
   * The prefill used to emit `onChange`, which on this path IS the draft
   * setter — so opening the box saved the chip's plain text, and the SECOND
   * opening hydrated that as inert text, refused to build a chip over it, and
   * sent a reply that named Bo without tagging him. Svar → Fortryd → Svar is
   * not an edge case; it is what people do when they change their mind about
   * what to write.
   */
  it("survives Svar → Fortryd → Svar with the id intact, and drafts nothing", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("/api/v1/posts/:id/comments", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 99 }, meta }, { status: 201 });
      })
    );

    const first = reply();
    await waitFor(() =>
      expect(editorEl().querySelector("span[data-user-id='3']")).not.toBeNull()
    );
    // Nothing typed, so nothing is anybody's unfinished reply.
    expect(localStorage.getItem("theta:draft:comment:7:42")).toBeNull();
    // …and a box holding only the tag is not something to send.
    expect(screen.getByLabelText("Send svar")).toBeDisabled();

    first.unmount(); // Fortryd — CommentItem unmounts the composer.

    reply();
    const editor = editorEl();
    await waitFor(() =>
      expect(editor.querySelector("span[data-user-id='3']")).not.toBeNull()
    );

    editor.append(document.createTextNode("ja tak"));
    fireEvent.input(editor);
    fireEvent.click(screen.getByLabelText("Send svar"));

    await waitFor(() => expect(body).not.toBeNull());
    expect(body!.bodyMarkdown).toBe("@[3] ja tak");
  });
});

/**
 * THE REPLY IS SHOWN ONCE WHILE IT IS SENT (2026-12-09): the placeholder in
 * the thread, not also the box still holding the same text. The box is hidden,
 * not emptied, so a refusal brings it back with everything in it.
 */
describe("CommentComposer — while the reply is being sent", () => {
  const box = () => document.querySelector(".theta-rich-text-input") as HTMLElement;
  const root = () => box().closest("form")!.parentElement!;

  it("hides the box until the server answers", async () => {
    server.use(http.post("/api/v1/posts/:id/comments", () => new Promise<never>(() => {})));
    renderComposer();
    box().textContent = "ja tak";
    fireEvent.input(box());
    fireEvent.click(screen.getByLabelText("Send svar"));

    await waitFor(() => expect(root()).toHaveClass("hidden"));
    expect(box().textContent).toBe("ja tak");
  });

  it("brings it back, text and focus, when the reply is refused", async () => {
    server.use(
      http.post("/api/v1/posts/:id/comments", () =>
        HttpResponse.json({ error: { code: "internal", message: "nej" }, meta }, { status: 500 }),
      ),
    );
    renderComposer();
    box().textContent = "ja tak";
    fireEvent.input(box());
    fireEvent.click(screen.getByLabelText("Send svar"));

    await screen.findByRole("alert");
    expect(root()).not.toHaveClass("hidden");
    expect(box().textContent).toBe("ja tak");
    expect(document.activeElement).toBe(box());
  });

  it("leaves focus where the writer went while the reply was being sent", async () => {
    let refuse!: () => void;
    server.use(
      http.post(
        "/api/v1/posts/:id/comments",
        () =>
          new Promise<Response>((resolve) => {
            refuse = () =>
              resolve(HttpResponse.json({ error: { code: "internal", message: "nej" }, meta }, { status: 500 }));
          }),
      ),
    );
    renderComposer();
    const elsewhere = document.body.appendChild(document.createElement("input"));
    box().textContent = "ja tak";
    fireEvent.input(box());
    fireEvent.click(screen.getByLabelText("Send svar"));
    await waitFor(() => expect(root()).toHaveClass("hidden"));

    elsewhere.focus();
    refuse();
    await screen.findByRole("alert");
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});
