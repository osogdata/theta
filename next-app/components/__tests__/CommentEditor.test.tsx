import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CommentEditor } from "../CommentEditor";
import { showNotice } from "@/lib/notice";

/**
 * OSO-1535: AN EDIT THE GROUP'S FLAGGED WORDS HOLD SAYS SO. The PATCH answers
 * the post document, whose `isHidden` the hold has turned on; the author is
 * told the comment is out of sight until a moderator has looked. A comment
 * that was hidden already when the edit opened is not news.
 */

vi.mock("@/lib/notice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notice")>()),
  showNotice: vi.fn(),
}));

const meta = { requestId: "req_test" };
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  vi.mocked(showNotice).mockClear();
});
afterAll(() => server.close());

async function saveEdit({ hidden, answerHidden }: { hidden: boolean; answerHidden: boolean }) {
  server.use(
    http.patch("/api/v1/posts/:id", () =>
      HttpResponse.json({ data: { id: 5, bodyHtml: "<p>hej</p>", isHidden: answerHidden }, meta })
    )
  );
  const onSaved = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <CommentEditor
        commentId={5}
        initialText="hej"
        initialAttachments={[]}
        hidden={hidden}
        onCancel={() => {}}
        onSaved={onSaved}
      />
    </QueryClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Gem" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
}

describe("CommentEditor: an edit that comes back held", () => {
  it("tells the author the comment is hidden until a moderator has looked", async () => {
    await saveEdit({ hidden: false, answerHidden: true });
    expect(showNotice).toHaveBeenCalledWith(
      "Din kommentar er skjult, indtil en moderator har set på ændringen."
    );
  });

  it("says nothing when the saved comment is in sight", async () => {
    await saveEdit({ hidden: false, answerHidden: false });
    expect(showNotice).not.toHaveBeenCalled();
  });

  it("says nothing when the comment was hidden before the edit", async () => {
    await saveEdit({ hidden: true, answerHidden: true });
    expect(showNotice).not.toHaveBeenCalled();
  });
});

describe("CommentEditor: an edit the server refuses", () => {
  it("shows the server's own sentence, not a generic failure (OSO-2331)", async () => {
    const message = "Teksten kan højst være 100.000 tegn.";
    server.use(
      http.patch("/api/v1/posts/:id", () =>
        HttpResponse.json(
          {
            error: { code: "validationFailed", message: "Ugyldige felter.", fields: [{ path: "bodyMarkdown", code: "validationFailed", message }] },
            meta,
          },
          { status: 422 }
        )
      )
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <CommentEditor commentId={5} initialText="hej" initialAttachments={[]} hidden={false} onCancel={() => {}} onSaved={() => {}} />
      </QueryClientProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});
