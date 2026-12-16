import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import { cleanup, within, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { MessageBubble } from "../MessageBubble";
import { ReplyComposerBar } from "../MessageQuote";
import type { Attachment, Message, UserSummary } from "@/lib/api/messages";

// A chat's "Anmeld" and "Om samtalen" go to their pages on a phone through
// the router (OSO-1532); here there is no app router to ask.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

// LinkPreview fetches OpenGraph data through react-query; mock the hook so the
// real card still renders without a QueryClientProvider.
vi.mock("@/lib/hooks/useLinkPreview", () => ({
  useLinkPreview: (url: string) => ({
    data: { title: `Titel for ${url}`, description: null, image: null, favicon: null },
    isLoading: false,
    isError: false,
  }),
}));

// MessageBubble always creates the react mutation (rules of hooks) and the
// reaction-picker trigger always mounts, so every render needs an ambient
// QueryClient even for tests that never touch a reaction.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function renderBubble(ui: React.ReactElement) {
  return render(ui, { wrapper });
}

/** The envelope every v1 response is wrapped in (§1.2). */
function envelope(data: unknown, page?: unknown) {
  return { data, ...(page ? { page } : {}), meta: { requestId: "test" } };
}

function collection(data: unknown[]) {
  return envelope(data, {
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
    limit: 20,
  });
}

function makeUser(id: number, name: string, isBot = false): UserSummary {
  return {
    id: id as UserSummary["id"],
    name,
    avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" },
    isBot,
    nameVerified: false,
  };
}

function makeImage(id: number, url: string): Attachment {
  return {
    id: id as Attachment["id"],
    uploadId: id as Attachment["uploadId"],
    kind: "image",
    position: 0,
    // There are bytes behind it — what every fixture here means by an image.
    status: "ready",
    url,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    filename: "billede.jpg",
    contentType: "image/jpeg",
    filesize: 1024,
    width: 800,
    height: 600,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    altText: null,
  };
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1 as Message["id"],
    conversationId: 5 as Message["conversationId"],
    kind: "regular",
    post: null,
    actionCode: null,
    actionText: null,
    sharedBy: null,
    importedAuthorName: null,
    call: null,
    author: makeUser(7, "Niels"),
    bodyHtml: "<p>Hej</p>",
    bodyMarkdown: null,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: "2026-01-01T10:00:00Z",
    // Delivered — see the note in ConversationThread's fixture (OSO-490).
    publishedAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [],
    isMine: false,
    can: { react: true, quote: true, delete: false, edit: false },
    ...overrides,
  };
}

function gallery() {
  return screen.getByTestId("rich-content-gallery");
}

/** The pictures over the bubble (OSO-1447): one button, whatever their number. */
function pictures(name: string | RegExp = /^Vis /) {
  return screen.getByRole("button", { name });
}

describe("MessageBubble", () => {
  it("renders a system line without a bubble", () => {
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "system",
          actionCode: "user_left",
          bodyHtml: null,
        })}
        showAuthor
      />
    );

    expect(screen.getByText("Niels forlod samtalen")).toBeInTheDocument();
    expect(container.querySelector(".rounded-2xl")).toBeNull();
  });

  // OSO-1656: with the experiment off (no grant on /me) a call's line is today's system line.
  it("draws a call's line as the old system line without the calls experiment", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "system",
          actionCode: "call_missed",
          bodyHtml: null,
          call: {
            id: 5,
            kind: "direct",
            media: "audio",
            state: "ended",
            endReason: "missed",
            createdBy: 7,
            participantCount: 0,
            joined: false,
          } as unknown as Message["call"],
        })}
        conversationId={5}
        showAuthor
      />
    );

    expect(screen.getByText("Niels opdaterede samtalen")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ring tilbage" })).toBeNull();
  });

  // OSO-1612: a post in its group's chat. The card is the post's; the message has nothing of its own.
  it("draws a post's card as the post, not as a bubble or a system line", () => {
    const post = {
      id: 9,
      group: { id: 1, name: "Fælleshaven", slug: "haven" },
      author: makeUser(8, "Peter"),
      isAnonymous: false,
      title: null,
      bodyHtml: "<p>Arbejdsdag på lørdag</p>",
      excerpt: "Arbejdsdag på lørdag",
      attachments: [],
      polls: [],
      createdAt: "2026-01-01T10:00:00Z",
      reactions: { counts: [], mine: null },
      unreadCommentCount: 0,
      topLevelCommentCount: 0,
      can: { react: true, comment: true },
      permalink: "/grupper/haven/opslag/9",
    } as unknown as NonNullable<Message["post"]>;
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "post_card",
          post,
          author: null,
          bodyHtml: null,
          can: { react: false, quote: false, delete: false, edit: false },
        })}
        showAuthor
        conversationId={5}
      />,
    );

    expect(screen.getByRole("article", { name: "Opslag af Peter" })).toBeInTheDocument();
    expect(screen.getByText("Nyt opslag i gruppen")).toBeInTheDocument();
    expect(screen.getByText("Arbejdsdag på lørdag")).toBeInTheDocument();
    expect(screen.queryByText(/opdaterede samtalen/)).toBeNull();
    expect(container.querySelector(".rounded-2xl")).toBeNull();

    // OSO-1634: a post shared by hand may be old; the heading says who shared it.
    cleanup();
    renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "post_card",
          post,
          author: null,
          sharedBy: makeUser(4, "Rie"),
          bodyHtml: null,
          can: { react: false, quote: false, delete: false, edit: false },
        })}
        showAuthor
        conversationId={5}
      />,
    );
    expect(screen.getByText("Rie delte et opslag")).toBeInTheDocument();
    expect(screen.queryByText("Nyt opslag i gruppen")).toBeNull();
  });

  // OSO-1612 review: the joined shape clips, and the live card's menu and answer list open past its edge.
  it("draws a pasted event link's live card under the bubble, outside the joined shape", async () => {
    const startsAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    server.use(
      http.get("*/api/v1/link-previews", () =>
        HttpResponse.json(envelope({ url: "https://theta.test/begivenheder/77", kind: "event", id: 77, title: "Fællesspisning", startsAt, location: null, imageUrl: null })),
      ),
      http.get("*/api/v1/events/77", () =>
        HttpResponse.json(envelope({
          id: 77, title: "Fællesspisning", startsAt, endsAt: null, location: null, coverUrl: null, inviteOnly: false, series: null,
          rsvpSummary: { goingCount: 0, interestedCount: 0, notGoingCount: 0 }, myRsvp: null,
          createdAt: startsAt, createdBy: makeUser(8, "Peter"), can: { rsvp: true, rsvpGoing: true },
        })),
      ),
    );
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({ bodyHtml: '<p>Kom med: <a href="https://theta.test/begivenheder/77">https://theta.test/begivenheder/77</a></p>' })}
        showAuthor
        conversationId={5}
      />,
    );

    const card = await screen.findByRole("article", { name: "Fællesspisning" });
    const shape = container.querySelector('[class*="not-last:rounded-b-none"]')!;
    expect(shape).not.toBeNull();
    expect(shape.contains(card)).toBe(false);
    expect(container.querySelector('[class*="overflow-visible"]')).toBeNull();
  });

  it("says someone came back", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({ kind: "system", actionCode: "user_rejoined", bodyHtml: null })}
        showAuthor
      />
    );
    expect(screen.getByText("Niels kom tilbage til samtalen")).toBeInTheDocument();
  });

  // OSO-1713: who came in by the invitation link, and who removed whom.
  it("says someone joined through the invitation link", () => {
    renderBubble(
      <MessageBubble message={makeMessage({ kind: "system", actionCode: "joined_via_link", bodyHtml: null })} showAuthor />
    );
    expect(screen.getByText("Niels kom med via invitationslinket")).toBeInTheDocument();
  });

  it("says who removed whom, the removed person's name off the message", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({ kind: "system", actionCode: "participant_removed", actionText: "Bo Bendtsen", bodyHtml: null })}
        showAuthor
      />
    );
    expect(screen.getByText("Niels fjernede Bo Bendtsen fra samtalen")).toBeInTheDocument();
  });

  it("keeps the older removal line, whose author is the person removed", () => {
    renderBubble(
      <MessageBubble message={makeMessage({ kind: "system", actionCode: "removed_user", bodyHtml: null })} showAuthor />
    );
    expect(screen.getByText("Niels blev fjernet fra samtalen")).toBeInTheDocument();
  });

  it("badges a bot's message next to its name", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({ author: makeUser(7, "Hjælperen", true) })}
        showAuthor
      />
    );

    expect(screen.getByText("Hjælperen")).toBeInTheDocument();
    expect(screen.getByTitle("Skrevet af en AI-bot, ikke en person")).toBeInTheDocument();
  });

  /**
   * OSO-549. The name comes off the MESSAGE, not off the conversation: the
   * line records what happened, so a later rename must not rewrite it. That is
   * why `actionText` is a field on the message at all, and why this test hands
   * the bubble no conversation to read a name from.
   */
  it("renders a rename with the name the line was written with", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "system",
          actionCode: "renamed_conversation",
          actionText: "Thetas første gruppesamtale",
          bodyHtml: null,
        })}
        showAuthor
      />
    );

    expect(
      screen.getByText('Niels ændrede samtalens navn til "Thetas første gruppesamtale"'),
    ).toBeInTheDocument();
  });

  it("shows no badge next to a person's name", () => {
    renderBubble(<MessageBubble message={makeMessage()} showAuthor />);

    expect(screen.getByText("Niels")).toBeInTheDocument();
    expect(
      screen.queryByTitle("Skrevet af en AI-bot, ikke en person"),
    ).not.toBeInTheDocument();
  });

  it("renders a CLEARED name as its own sentence, not as an empty one", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          kind: "system",
          actionCode: "renamed_conversation",
          actionText: null,
          bodyHtml: null,
        })}
        showAuthor
      />
    );

    expect(screen.getByText("Niels fjernede samtalens navn")).toBeInTheDocument();
  });

  it("turns a onebox link into a LinkPreview instead of raw markup", () => {
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml:
            '<p>Se her</p><p><a href="https://example.com/artikel" class="onebox">Rewritten Page Title</a></p>',
        })}
        showAuthor
      />
    );

    expect(
      screen.getByText("Titel for https://example.com/artikel")
    ).toBeInTheDocument();
    // Discourse's rewritten link text is gone; the address is what is shown, short (OSO-1675).
    expect(container.innerHTML).not.toContain("Rewritten Page Title");
    expect(container.innerHTML).toContain(">example.com/artikel</a>");
  });

  it("renders the gallery from `attachments`, not from a second image list", () => {
    // C16/U11: one array, with renditions, so nothing can disagree with it
    // about how many images a message has.
    renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml: "<p>Kig</p>",
          attachments: [makeImage(1, "https://cdn.example.com/full.jpg")],
        })}
        showAuthor
      />
    );

    expect(pictures("Vis billede").querySelector("img")!.getAttribute("src")).toBe(
      "https://cdn.example.com/full.jpg"
    );
  });

  it("moves images out of a migrated body and into the gallery", () => {
    // A message imported from the old system still carries its uploads inside
    // the HTML; RichContent strips them so they are not shown twice.
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml:
            '<p>Kig</p><div class="lightbox-wrapper"><a class="lightbox" href="https://cdn.example.com/full.jpg"><img src="https://cdn.example.com/thumb.jpg"></a></div>',
          attachments: [makeImage(1, "https://cdn.example.com/full.jpg")],
        })}
        showAuthor
      />
    );

    expect(container.innerHTML).not.toContain("lightbox-wrapper");
    expect(container.querySelectorAll("img[src*='cdn.example.com']")).toHaveLength(1);
    expect(pictures("Vis billede").querySelector("img")!.getAttribute("src")).toBe(
      "https://cdn.example.com/full.jpg"
    );
  });

  it("renders an AudioPlayer for an audio attachment", () => {
    // v1 sends a voice note as an attachment ROW, and the body carries no
    // token for it (§1.12) — so the bubble has to render it from the array or
    // the file is sent and never seen.
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml: "<p>Hør her</p>",
          attachments: [
            {
              ...makeImage(2, "/uploads/stemme.m4a"),
              kind: "audio",
              filename: "stemme.m4a",
              contentType: "audio/mp4",
            },
          ],
        })}
        showAuthor
      />
    );

    expect(container.querySelector("audio")).toBeNull();
    expect(screen.getByText("stemme.m4a")).toBeInTheDocument();
    expect(screen.getByLabelText("Afspil")).toBeInTheDocument();
  });

  /**
   * A DM video is serialized by the very same `serializeAttachment` as a
   * post's (`backend/src/modules/dms/serialize.ts:218`), so it carries the
   * transcode job's still — and this bubble has to forward it, or the one
   * player nobody thought about keeps showing the black rectangle that slice 7
   * removed from the feed and the comments.
   */
  it("points a video's poster at the still the server sent", () => {
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          attachments: [
            {
              ...makeImage(4, "https://cdn.example.com/klip.mp4"),
              kind: "video",
              filename: "klip.mp4",
              contentType: "video/mp4",
              posterUrl: "https://cdn.example.com/klip_poster.jpg",
              hlsUrl: null,
            },
          ],
        })}
        showAuthor
      />
    );

    expect(container.querySelector("video")?.getAttribute("poster")).toBe(
      "https://cdn.example.com/klip_poster.jpg",
    );
  });

  it("offers a non-media attachment as a file chip", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          attachments: [
            {
              ...makeImage(3, "/uploads/kontrakt.pdf"),
              kind: "file",
              filename: "kontrakt.pdf",
              contentType: "application/pdf",
            },
          ],
        })}
        showAuthor
      />
    );

    expect(screen.getByLabelText("Åbn kontrakt.pdf")).toBeInTheDocument();
  });

  it("renders an AudioPlayer rather than a bare <audio> element for a migrated body", () => {
    const { container } = renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml:
            '<p><a class="attachment" href="/uploads/stemme.m4a">stemme.m4a</a></p>',
        })}
        showAuthor
      />
    );

    expect(container.querySelector("audio")).toBeNull();
    expect(screen.getByText("stemme.m4a")).toBeInTheDocument();
    expect(screen.getByLabelText("Afspil")).toBeInTheDocument();
  });

  it("opens the lightbox on a gallery image, with the sender as its sidebar", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml: "<p>To billeder</p>",
          attachments: [
            makeImage(1, "https://cdn.example.com/a.jpg"),
            makeImage(2, "https://cdn.example.com/b.jpg"),
          ],
        })}
        showAuthor
      />
    );

    fireEvent.click(pictures("Vis 2 billeder"));

    // Sidebar: sender name (also in the bubble header) plus the message text
    // (also in the bubble body) — so both appear twice once it is open.
    expect(screen.getAllByText("Niels").length).toBeGreaterThan(1);
    expect(screen.getAllByText("To billeder").length).toBe(2);
    // The stack opens on its first picture, the rest a swipe away.
    expect(screen.getAllByText("1 / 2").length).toBeGreaterThan(0);
  });

  it("names an imported sender in the lightbox by their Messenger name (OSO-1016)", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          author: null,
          importedAuthorName: "Esther Lindholm",
          bodyHtml: "<p>Fra sommerhuset</p>",
          attachments: [makeImage(1, "https://cdn.example.com/a.jpg")],
        })}
        showAuthor
      />
    );

    fireEvent.click(pictures("Vis billede"));

    // In the bubble's header (the name, and a quieter "· importeret") and the
    // lightbox's sidebar — never "Ukendt".
    expect(screen.getByText("Esther Lindholm")).toBeInTheDocument();
    expect(screen.getByText("· importeret")).toBeInTheDocument();
    expect(screen.getByText("Esther Lindholm · importeret")).toBeInTheDocument();
  });

  it("leaves the gallery unclickable when the message carries no attachments", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          bodyHtml: '<p>Hej</p><img src="https://cdn.example.com/inline.jpg">',
          attachments: [],
        })}
        showAuthor
      />
    );

    expect(gallery().querySelectorAll("img")).toHaveLength(1);
    expect(screen.queryByLabelText("Vis billede 1")).toBeNull();
  });

  /**
   * OSO-936. The joined corners are CSS over the shape's children (`JOINED`),
   * which jsdom does not lay out — so these ask the DOM the same questions the
   * selectors do: is a piece last (keeps its bottom corners), and is there a
   * non-empty piece above it (loses its top ones).
   */
  describe("the bubble and what hangs under it (OSO-936)", () => {
    it("hangs a link card under my bubble, joined to it and off the purple", () => {
      renderBubble(
        <MessageBubble
          message={makeMessage({
            isMine: true,
            bodyHtml:
              '<p>Se her</p><p><a href="https://example.com/artikel" class="onebox">Artikel</a></p>',
          })}
          showAuthor
        />
      );

      const card = screen.getByText("Titel for https://example.com/artikel");
      const bubble = screen.getByText("Se her").closest(".bg-primary-strong")!;
      expect(bubble.contains(card)).toBe(false);

      const shape = bubble.parentElement!;
      expect(shape.className).toContain("*:not-last:rounded-b-none");
      expect(shape.className).toContain("[&>:not(:empty)~*]:rounded-t-none");
      const piece = bubble.nextElementSibling!;
      expect(piece.contains(card)).toBe(true);
      // Bubble: square at the bottom. Card: square at the top, round at the bottom.
      expect(bubble.matches(":not(:last-child)")).toBe(true);
      expect(piece.matches(":not(:empty) ~ *")).toBe(true);
      expect(piece.matches(":last-child")).toBe(true);
    });

    it("draws a picture with no text alone, over an empty bubble that hides", () => {
      const { container } = renderBubble(
        <MessageBubble
          message={makeMessage({
            bodyHtml: null,
            attachments: [makeImage(1, "https://cdn.example.com/full.jpg")],
          })}
          showAuthor
        />
      );

      const bubble = container.querySelector(".px-3\\.5.rounded-2xl")!;
      expect(bubble.matches(":empty")).toBe(true);
      expect(bubble.className).toContain("empty:hidden");
      expect(pictures("Vis billede").compareDocumentPosition(bubble)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  /**
   * OSO-1447. Pictures stood under the bubble in its width: a portrait photo
   * left grey on both sides, and a grid cropped it. They stand on their own
   * over the words now, the first at its own shape, more as a fanned stack.
   */
  describe("the pictures over the bubble (OSO-1447)", () => {
    const portrait = { ...makeImage(1, "https://cdn.example.com/hoej.jpg"), width: 600, height: 1200 };

    it("puts the picture over the text, outside the bubble, at its own shape", () => {
      renderBubble(
        <MessageBubble
          message={makeMessage({ bodyHtml: "<p>Se her</p>", attachments: [portrait] })}
          showAuthor
        />
      );

      const picture = pictures("Vis billede");
      const bubble = screen.getByText("Se her").closest(".rounded-2xl")!;
      expect(bubble.contains(picture)).toBe(false);
      expect(picture.compareDocumentPosition(bubble)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      // 1:2 inside 320 × 320: 160 wide, the whole picture, nothing cut.
      expect(picture.style.width).toBe("160px");
      expect(picture.querySelector("img")!.className).toContain("object-contain");
    });

    it("stacks several, with their number, and opens the lightbox on the first", () => {
      renderBubble(
        <MessageBubble
          message={makeMessage({
            bodyHtml: "<p>Tre</p>",
            attachments: [
              portrait,
              makeImage(2, "https://cdn.example.com/b.jpg"),
              makeImage(3, "https://cdn.example.com/c.jpg"),
            ],
          })}
          showAuthor
        />
      );

      const stack = pictures("Vis 3 billeder");
      expect(stack).toHaveTextContent("3");
      expect(stack.querySelectorAll("img")).toHaveLength(3);
      expect(screen.queryByTestId("rich-content-gallery")).toBeNull();
      fireEvent.click(stack);
      expect(screen.getAllByText("1 / 3").length).toBeGreaterThan(0);
    });

    it("keeps a lone video's player, over the bubble", () => {
      const { container } = renderBubble(
        <MessageBubble
          message={makeMessage({
            bodyHtml: "<p>Klip</p>",
            attachments: [
              { ...makeImage(4, "https://cdn.example.com/klip.mp4"), kind: "video", filename: "klip.mp4", contentType: "video/mp4" },
            ],
          })}
          showAuthor
        />
      );

      const video = container.querySelector("video")!;
      expect(screen.queryByRole("button", { name: /^Vis / })).toBeNull();
      expect(video.compareDocumentPosition(screen.getByText("Klip"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  it("shows the report button only where the server says a report can be filed", () => {
    // `canReport` is `conversation.can.report` — it carries all three of the
    // report route's refusals, and is never recomputed from the roster.
    const mine = renderBubble(
      <MessageBubble
        message={makeMessage({ isMine: true })}
        showAuthor
        conversationId={5}
        canReport
      />
    );
    expect(screen.queryByLabelText(/Anmeld besked/)).toBeNull();
    mine.unmount();

    const refused = renderBubble(
      <MessageBubble message={makeMessage()} showAuthor conversationId={5} canReport={false} />
    );
    expect(screen.queryByLabelText(/Anmeld besked/)).toBeNull();
    refused.unmount();

    renderBubble(
      <MessageBubble message={makeMessage()} showAuthor conversationId={5} canReport />
    );
    expect(screen.getByLabelText("Anmeld besked fra Niels")).toBeInTheDocument();
  });

  it("hides reply/report/react actions with no conversationId", () => {
    renderBubble(<MessageBubble message={makeMessage()} showAuthor />);
    expect(screen.queryByLabelText(/Svar på besked/)).toBeNull();
    expect(screen.queryByLabelText(/Anmeld besked/)).toBeNull();
    expect(screen.queryByLabelText("Reager med emoji")).toBeNull();
  });

  it("hides reply and react on a message the server says cannot take them", () => {
    // `can.react`/`can.quote` are false for a system line or a deleted
    // message; nothing here re-derives that from the message's own shape.
    renderBubble(
      <MessageBubble
        message={makeMessage({ can: { react: false, quote: false, delete: false, edit: false } })}
        showAuthor
        conversationId={5}
        onReply={vi.fn()}
      />
    );
    expect(screen.queryByLabelText(/Svar på besked/)).toBeNull();
    expect(screen.queryByLabelText("Reager med emoji")).toBeNull();
  });

  it("calls onReply with the message when the reply button is clicked", () => {
    const onReply = vi.fn();
    renderBubble(
      <MessageBubble
        message={makeMessage()}
        showAuthor
        conversationId={5}
        onReply={onReply}
      />
    );

    fireEvent.click(screen.getByLabelText("Svar på besked fra Niels"));
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply.mock.calls[0][0].id).toBe(1);
  });

  /**
   * THE BUTTONS ARE ONLY HOVER-HIDDEN WHERE A HOVER EXISTS (OSO-541)
   *
   * `lg:opacity-0 lg:group-hover:opacity-100` read `lg` as "desktop". A
   * tablet in landscape is `lg` with a coarse pointer, and Tailwind v4 wraps
   * `group-hover` in `@media (hover: hover)` — so the hide applied while the
   * reveal never could. Same fix as CommentItem (OSO-538): every rule that
   * hides is gated on `pointer-fine`, and `focus-visible` lets the keyboard
   * in. jsdom applies no media queries, so the class list is what there is.
   */
  it("gates every hover-hide rule on reply and report on a fine pointer", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage()}
        showAuthor
        conversationId={5}
        onReply={vi.fn()}
        canReport
      />
    );

    for (const label of [/Svar på besked/, /Anmeld besked/]) {
      const button = screen.getByLabelText(label);
      const hiding = Array.from(button.classList).filter((c) => c.includes(":opacity-"));
      expect(hiding.length).toBeGreaterThan(0);
      expect(hiding.every((c) => c.startsWith("pointer-fine:"))).toBe(true);
      expect(hiding).toContain("pointer-fine:lg:focus-visible:opacity-100");
    }
  });

  it("quotes an unclaimed Messenger name by that name (OSO-1016)", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          replyToMessageId: 9 as Message["id"],
          replyTo: { id: 9 as Message["id"], author: null, importedAuthorName: "Bo Udenfor", excerpt: "Ses i morgen", attachmentKind: null },
        })}
        showAuthor
      />
    );
    // Whole, with "· importeret": it is not an account's name to shorten.
    expect(screen.getByText("Niels svarede Bo Udenfor · importeret")).toBeInTheDocument();
  });

  it("renders the quoted preview above the bubble for a reply whose target still resolves", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          replyToMessageId: 9 as Message["id"],
          replyTo: {
            id: 9 as Message["id"],
            author: makeUser(8, "Freja Holm"),
            importedAuthorName: null,
            excerpt: "Kommer du i aften?",
            attachmentKind: null,
          },
        })}
        showAuthor
        conversationId={5}
      />
    );

    expect(screen.getByText("Niels svarede Freja")).toBeInTheDocument();
    const quote = screen.getByText("Kommer du i aften?");
    // Not inside the reply's bubble.
    expect(screen.getByText("Hej").closest(".rounded-2xl")).not.toContainElement(quote);
    // A screen reader hears one line for it.
    expect(screen.getByText("Svar til Freja: Kommer du i aften?")).toHaveClass("sr-only");
  });

  it.each([
    // [who wrote the reply, who wrote the quote, the viewer, the line]
    ["the viewer", "Freja", 7, "Du svarede Freja"],
    ["Freja", "the viewer", 7, "Freja svarede dig"],
    ["Freja", "Luke", 7, "Freja svarede Luke"],
    ["the viewer", "the viewer", 7, "Du svarede dig selv"],
    ["Freja", "Freja", 7, "Freja svarede sig selv"],
  ])("says who answered whom: %s to %s", (from, to, selfId, line) => {
    const viewer = makeUser(7, "Niels Berg");
    const person = (who: string) => (who === "the viewer" ? viewer : makeUser(who === "Freja" ? 8 : 9, `${who} Holm`));
    renderBubble(
      <MessageBubble
        message={makeMessage({
          author: person(from),
          isMine: from === "the viewer",
          replyToMessageId: 9 as Message["id"],
          replyTo: { id: 9 as Message["id"], author: person(to), importedAuthorName: null, excerpt: "Ja", attachmentKind: null },
        })}
        showAuthor
        selfId={selfId}
      />
    );
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("quotes a message with no words as what it carries", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          replyToMessageId: 9 as Message["id"],
          replyTo: { id: 9 as Message["id"], author: makeUser(8, "Freja Holm"), importedAuthorName: null, excerpt: "", attachmentKind: "audio" },
        })}
        showAuthor
      />
    );
    // The inbox's mic icon and the kind's name; a screen reader hears the name.
    expect(screen.getByText("Lyd").querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Svar til Freja: Lyd")).toHaveClass("sr-only");
  });

  it.each([
    ["image", "Billede"],
    ["audio", "Lyd"],
    ["file", "Fil"],
    ["video", "Video"],
  ] as const)("names a wordless %s in the bar over the field by its kind", (kind, words) => {
    renderBubble(
      <ReplyComposerBar
        message={makeMessage({ bodyHtml: "", attachments: [{ ...makeImage(1, "https://cdn.example.com/a"), kind }] })}
        onCancel={() => {}}
      />
    );
    // Its icon sits by the name, as in the inbox.
    expect(screen.getByText(words).querySelector("svg")).not.toBeNull();
  });

  it("falls back to an unavailable-message notice when the reply target no longer resolves", () => {
    // replyToMessageId set but replyTo null: the server could not resolve the
    // target — deleted or hidden since the reply was sent.
    renderBubble(
      <MessageBubble
        message={makeMessage({ replyToMessageId: 9 as Message["id"], replyTo: null })}
        showAuthor
        conversationId={5}
      />
    );

    expect(screen.getByText("Beskeden er slettet")).toHaveClass("italic");
    expect(screen.getByText("Niels svarede på en besked")).toBeInTheDocument();
  });

  it("shows one pill per emoji under the bubble, as a post does", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({
          reactions: [
            { emoji: "👍", count: 2, mine: true, url: null },
            { emoji: "😂", count: 1, mine: false, url: null },
          ],
        })}
        showAuthor
        conversationId={5}
      />
    );

    const mine = screen.getByRole("button", { name: "👍 2" });
    expect(mine).toHaveAccessibleDescription("Din reaktion");
    expect(screen.getByRole("button", { name: "😂 1" })).not.toHaveAccessibleDescription();
    // Under the bubble, not hung off its corner.
    expect(mine.parentElement?.previousElementSibling).toContainElement(screen.getByText("Hej"));
  });

  it("lists who reacted on a click, the reader first", async () => {
    server.use(
      http.get("/api/v1/messages/1/reactions", () =>
        HttpResponse.json(
          collection([
            { user: makeUser(7, "Niels"), emoji: "👍", url: null, createdAt: "2026-01-01T10:00:00Z" },
            { user: makeUser(8, "Mette"), emoji: "👍", url: null, createdAt: "2026-01-01T10:01:00Z" },
            { user: makeUser(8, "Mette"), emoji: "😂", url: null, createdAt: "2026-01-01T10:02:00Z" },
          ])
        )
      )
    );

    renderBubble(
      <MessageBubble
        message={makeMessage({
          reactions: [
            { emoji: "👍", count: 3, mine: true, url: null },
            { emoji: "😂", count: 1, mine: false, url: null },
          ],
        })}
        showAuthor
        conversationId={5}
      />
    );

    // From the keyboard (a click with no count): at once.
    fireEvent.click(screen.getByRole("button", { name: "👍 3" }));
    const card = await screen.findByRole("dialog", { name: "Hvem reagerede med 👍" });
    expect(await within(card).findByText("Mette")).toBeInTheDocument();
    expect(within(card).getByText("Niels")).toBeInTheDocument();
    expect(within(card).getAllByRole("button")[0]).toHaveTextContent("DigFjern din reaktion");
  });

  // A message has no optimistic pill: a second press before the first is
  // answered would read a stale "mine" and send the same write again.
  it("sends one reaction at a time from the list of who reacted", async () => {
    let writes = 0;
    let answer: () => void = () => {};
    server.use(
      http.get("/api/v1/messages/1/reactions", () => HttpResponse.json(collection([]))),
      http.put("/api/v1/messages/1/reactions/:emoji", async () => {
        writes += 1;
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(envelope({ messageId: 1, reactions: [{ emoji: "😂", count: 2, mine: true, url: null }] }));
      })
    );

    renderBubble(
      <MessageBubble
        message={makeMessage({ reactions: [{ emoji: "😂", count: 1, mine: false, url: null }] })}
        showAuthor
        conversationId={5}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "😂 1" }));
    const add = within(await screen.findByRole("dialog")).getByRole("button", { name: /^Tilføj\s*😂$/ });
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(writes).toBe(1));
    answer();
    await new Promise((r) => setTimeout(r, 20));
    expect(writes).toBe(1);
  });

  it("reacts through an upsert keyed by emoji, and hands back the server's pills", async () => {
    let method: string | undefined;
    const onReacted = vi.fn();
    server.use(
      http.get("/api/v1/me/emoji-frequencies", () => HttpResponse.json(collection([]))),
      http.get("/api/v1/conversations/5", () =>
        HttpResponse.json(
          envelope({
            id: 5,
            isGroup: false,
            createdBy: null,
            participants: [{ user: makeUser(7, "Niels"), isSelf: false }],
            participantCount: 2,
            lastMessageAt: "2026-01-01T10:00:00Z",
            lastMessage: null,
            sharedGroups: [],
            state: "accepted",
            isRequest: false,
            muted: false,
            unreadCount: 0,
            hasUnseenActivity: false,
            lastReadMessageId: null,
            can: {
              reply: true,
              accept: true,
              decline: true,
              leave: true,
              mute: true,
              markRead: true,
              addParticipants: false,
              rename: false,
              report: true,
            },
          })
        )
      ),
      http.put("/api/v1/messages/1/reactions/:emoji", ({ request, params }) => {
        method = request.method;
        return HttpResponse.json(
          envelope({
            messageId: 1,
            reactions: [
              { emoji: decodeURIComponent(String(params.emoji)), count: 1, mine: true, url: null },
            ],
          })
        );
      })
    );

    renderBubble(
      <MessageBubble
        message={makeMessage()}
        showAuthor
        conversationId={5}
        onReacted={onReacted}
      />
    );

    fireEvent.click(screen.getByLabelText("Reager med emoji"));

    // The picker opens collapsed to the quick-reaction bar (falling back to
    // the default six with no usage history) — the full emoji library
    // (which could also contain 👍) doesn't mount until "+" is clicked, so
    // there's no ambiguity here.
    await waitFor(() => expect(screen.getByRole("img", { name: "👍" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("img", { name: "👍" }));

    // PUT, not POST: the route is an upsert keyed by emoji, so a retry cannot
    // remove the reaction it asked for.
    await waitFor(() => expect(method).toBe("PUT"));
    await waitFor(() =>
      expect(onReacted).toHaveBeenCalledWith(1, [
        { emoji: "👍", count: 1, mine: true, url: null },
      ])
    );
  });

  it("removes a reaction the viewer already gave, instead of re-adding it", async () => {
    let method: string | undefined;
    server.use(
      http.get("/api/v1/me/emoji-frequencies", () => HttpResponse.json(collection([]))),
      http.delete("/api/v1/messages/1/reactions/:emoji", ({ request }) => {
        method = request.method;
        return HttpResponse.json(envelope({ messageId: 1, reactions: [] }));
      })
    );

    renderBubble(
      <MessageBubble
        message={makeMessage({
          reactions: [{ emoji: "👍", count: 1, mine: true, url: null }],
        })}
        showAuthor
        conversationId={5}
      />
    );

    fireEvent.click(screen.getByLabelText("Reager med emoji"));
    // The picker's quick bar, not the summary pill above it — the message
    // already carries a 👍, so both are on screen.
    const quickBar = await waitFor(() => {
      const found = screen
        .getAllByRole("img", { name: "👍" })
        .find((img) => img.closest("button")?.className.includes("aspect-square"));
      if (!found) throw new Error("quick bar not open");
      return found;
    });
    fireEvent.click(quickBar);

    // `mine` came off the pill the server sent; nothing recomputed it.
    await waitFor(() => expect(method).toBe("DELETE"));
  });
});

/**
 * ============================================================================
 * A MESSAGE THAT IS WAITING ON ITS VIDEO — OSO-490 §5
 * ============================================================================
 *
 * `publishedAt === null` means the clip is still encoding. Such a message is
 * not in the recipient's thread, not their last inbox line and not in their
 * unread count, so this is only ever what the SENDER sees: their own bubble,
 * dimmed, with the reaction and reply affordances withheld — there is nobody
 * on the other end of them yet.
 *
 * NO "FJERN VIDEO" IN A DM, EVEN NOW. A message cannot be edited, so the
 * recovery edit a post gets has no equivalent: what the post keeps is its body,
 * and a message that loses its body is nothing. What the chip offers instead is
 * the whole message — "Slet beskeden" (OSO-564).
 */
describe("MessageBubble while a video is still encoding", () => {
  const encoding = (status: "processing" | "failed") =>
    makeMessage({
      isMine: true,
      publishedAt: null,
      // Held back: deletable, NOT editable — see `can.edit` (OSO-607).
      can: { react: true, quote: true, delete: true, edit: false },
      attachments: [
        {
          ...makeImage(9, ""),
          kind: "video",
          status,
          url: null,
          filename: "klip.mp4",
          contentType: "video/mp4",
        },
      ] as Message["attachments"],
    });

  it("dims the bubble and says when it goes out", () => {
    const { container } = renderBubble(
      <MessageBubble message={encoding("processing")} showAuthor />
    );

    expect(screen.getByText("Sendes, når videoen er klar")).toBeInTheDocument();
    expect(container.querySelector("[data-pending]")).not.toBeNull();
  });

  it("waits for the videos, in the plural, when it holds two", () => {
    const one = encoding("processing");
    const message = { ...one, attachments: [one.attachments[0], { ...one.attachments[0], id: 10 as Message["attachments"][number]["id"] }] };
    renderBubble(<MessageBubble message={message} showAuthor />);

    expect(screen.getByText("Sendes, når videoerne er klar")).toBeInTheDocument();
    expect(screen.queryByText("Sendes, når videoen er klar")).toBeNull();
  });

  it("draws the placeholder instead of a player", () => {
    const { container } = renderBubble(
      <MessageBubble message={encoding("processing")} showAuthor />
    );

    expect(screen.getByText("Videoen behandles…")).toBeInTheDocument();
    expect(container.querySelector("video")).toBeNull();
  });

  it("says a failed transcode failed, and offers the delete rather than an edit", () => {
    renderBubble(<MessageBubble message={encoding("failed")} showAuthor />);

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeInTheDocument();
    expect(screen.queryByText("Fjern video")).toBeNull();
    expect(screen.getByText("Slet beskeden")).toBeInTheDocument();
  });
});

/**
 * ============================================================================
 * A DM WHOSE VIDEO FAILED WAS NOT SENT — review of #280, then OSO-564
 * ============================================================================
 *
 * The bubble must not say "Sendes, når videoen er klar": that is a wait with no
 * end, on a message the recipient will never receive. It says what happened —
 * and now what to do about it, because there IS something: the message can be
 * deleted, which is the whole of OSO-564.
 *
 * Nor is it dimmed. Dimming is how the encoding case says "come back later",
 * and this one never resolves on its own.
 */
describe("MessageBubble and a video that could not be processed", () => {
  const failed = () =>
    makeMessage({
      isMine: true,
      publishedAt: null,
      // Held back: deletable, NOT editable — see `can.edit` (OSO-607).
      can: { react: true, quote: true, delete: true, edit: false },
      attachments: [
        {
          ...makeImage(9, ""),
          kind: "video",
          status: "failed",
          url: null,
          filename: "klip.mp4",
          contentType: "video/mp4",
        },
      ] as Message["attachments"],
    });

  it("does not promise it will be sent, and points at the way out", () => {
    renderBubble(<MessageBubble message={failed()} showAuthor />);

    expect(screen.queryByText("Sendes, når videoen er klar")).toBeNull();
    expect(
      screen.getByText(
        "Videoen kunne ikke behandles, så beskeden blev ikke sendt. Slet den, og send igen."
      )
    ).toBeInTheDocument();
  });

  it("is not dimmed, unlike the wait", () => {
    const { container } = renderBubble(
      <MessageBubble message={failed()} showAuthor />
    );

    expect(container.firstElementChild!.className).not.toContain("opacity-60");
    expect(
      container.querySelector('[data-pending-reason="failed"]')
    ).not.toBeNull();
  });

  /**
   * THE ONE THE TICKET IS ABOUT. Before this, the `media_failed` notification
   * linked its own sender to a bubble with no action on it at all.
   */
  it("deletes the message from the error chip, through the same confirmation", async () => {
    let deleted: number | null = null;
    server.use(
      http.delete("/api/v1/messages/:id", ({ params }) => {
        deleted = Number(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );

    renderBubble(<MessageBubble message={failed()} showAuthor />);
    fireEvent.click(screen.getByText("Slet beskeden"));

    expect(screen.getByText("Slet beskeden?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Slet" }));
    await waitFor(() => expect(deleted).toBe(1));
  });
});

/**
 * ============================================================================
 * WITHDRAWING A MESSAGE — OSO-564
 * ============================================================================
 *
 * A message cannot be edited, so deleting it is the entire recovery story, and
 * `can.delete` is the server's answer to who may. Nothing here re-derives it
 * from `isMine`: the two agree today, and the component asks the one that is
 * authoritative.
 */
describe("MessageBubble delete", () => {
  const mine = (overrides: Partial<Message> = {}) =>
    makeMessage({
      isMine: true,
      can: { react: true, quote: true, delete: true, edit: true },
      ...overrides,
    });

  it("offers the delete on my own message and on nobody else's", () => {
    const own = renderBubble(<MessageBubble message={mine()} showAuthor />);
    expect(screen.getByLabelText("Slet din besked")).toBeInTheDocument();
    own.unmount();

    renderBubble(<MessageBubble message={makeMessage()} showAuthor />);
    expect(screen.queryByLabelText("Slet din besked")).toBeNull();
  });

  it("does not offer it when the server says no, whatever isMine says", () => {
    renderBubble(
      <MessageBubble
        message={mine({ can: { react: true, quote: true, delete: false, edit: false } })}
        showAuthor
      />
    );
    expect(screen.queryByLabelText("Slet din besked")).toBeNull();
  });

  it("asks before it deletes, and leaves the message alone on cancel", async () => {
    let called = false;
    server.use(
      http.delete("/api/v1/messages/:id", () => {
        called = true;
        return new HttpResponse(null, { status: 204 });
      })
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Slet din besked"));
    expect(screen.getByText("Slet beskeden?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(screen.queryByText("Slet beskeden?")).toBeNull());
    expect(called).toBe(false);
  });

  it("sends the DELETE when the confirmation is accepted", async () => {
    let method: string | null = null;
    server.use(
      http.delete("/api/v1/messages/1", ({ request }) => {
        method = request.method;
        return new HttpResponse(null, { status: 204 });
      })
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Slet din besked"));
    fireEvent.click(screen.getByRole("button", { name: "Slet" }));

    await waitFor(() => expect(method).toBe("DELETE"));
  });

  it("says so when the delete fails, instead of pretending the row is gone", async () => {
    server.use(
      http.delete("/api/v1/messages/1", () =>
        HttpResponse.json(
          { error: { code: "forbidden", message: "nej" }, meta: { requestId: "t" } },
          { status: 403 }
        )
      )
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Slet din besked"));
    fireEvent.click(screen.getByRole("button", { name: "Slet" }));

    expect(
      await screen.findByText("Beskeden kunne ikke slettes. Prøv igen.")
    ).toBeInTheDocument();
  });

});

/**
 * EDITING A MESSAGE — OSO-607
 *
 * `can.edit` is the server's answer, exactly as `can.delete` is above, and it
 * is NARROWER: the author of a live message that has been DELIVERED. Nothing
 * here re-derives it from `isMine`, and nothing recomputes the "redigeret"
 * label — `editedAt` is a fact the server stamps.
 */
describe("MessageBubble edit", () => {
  /**
   * `RichTextInput` is a contenteditable, not an `<input>` — jsdom implements
   * no `innerText`, so a test writes a real text node and fires `input`, which
   * is what the component walks to derive its value. Same move
   * `PostComposer.test.tsx` makes, for the same reason.
   */
  const editorField = () =>
    document.querySelector(".theta-rich-text-input") as HTMLElement;
  const type = (field: HTMLElement, text: string) => {
    field.textContent = text;
    fireEvent.input(field);
  };

  const mine = (overrides: Partial<Message> = {}) =>
    makeMessage({
      isMine: true,
      bodyMarkdown: "Vi ses klokken 5",
      can: { react: true, quote: true, delete: true, edit: true },
      ...overrides,
    });

  it("offers the edit on my own message and on nobody else's", () => {
    const own = renderBubble(<MessageBubble message={mine()} showAuthor />);
    expect(screen.getByLabelText("Redigér din besked")).toBeInTheDocument();
    own.unmount();

    renderBubble(<MessageBubble message={makeMessage()} showAuthor />);
    expect(screen.queryByLabelText("Redigér din besked")).toBeNull();
  });

  /**
   * A message a failed transcode is holding back is deletable and NOT
   * editable — rewriting the text would not release it (OSO-490 §4/OSO-564).
   */
  it("does not offer it when the server says no, whatever isMine says", () => {
    renderBubble(
      <MessageBubble
        message={mine({ can: { react: true, quote: true, delete: true, edit: false } })}
        showAuthor
      />
    );
    expect(screen.queryByLabelText("Redigér din besked")).toBeNull();
    expect(screen.getByLabelText("Slet din besked")).toBeInTheDocument();
  });

  it("seeds the editor from the message's own source — no second request", () => {
    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Redigér din besked"));

    // `bodyMarkdown` rides on the message (OSO-607), so this is the SOURCE and
    // not the rendered HTML — and getting it cost no request.
    expect(editorField().textContent).toBe("Vi ses klokken 5");
  });

  it("PATCHes the new words and paints the server's answer at once", async () => {
    let sent: unknown = null;
    server.use(
      http.patch("/api/v1/messages/1", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(
          envelope({
            ...mine(),
            bodyHtml: "<p>Vi ses klokken 6</p>",
            editedAt: "2026-01-01T11:00:00Z",
          })
        );
      })
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Redigér din besked"));
    type(editorField(), "Vi ses klokken 6");
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));

    await waitFor(() => expect(sent).toEqual({ bodyMarkdown: "Vi ses klokken 6" }));
    // The poll would bring this within a tick; a tick of the OLD text under a
    // "Gem" that already succeeded reads as a failure.
    expect(await screen.findByText("Vi ses klokken 6")).toBeInTheDocument();
    // OSO-592's label, which DMs deliberately did not carry while a message
    // could not be edited.
    expect(screen.getByText("redigeret")).toBeInTheDocument();
  });

  it("leaves the words alone on cancel", async () => {
    let called = false;
    server.use(
      http.patch("/api/v1/messages/1", () => {
        called = true;
        return HttpResponse.json(envelope(mine()));
      })
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Redigér din besked"));
    type(editorField(), "Noget andet");
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));

    await waitFor(() =>
      expect(document.querySelector(".theta-rich-text-input")).toBeNull()
    );
    expect(called).toBe(false);
    expect(screen.getByText("Hej")).toBeInTheDocument();
  });

  it("says so when the save fails, instead of closing on a lie", async () => {
    server.use(
      http.patch("/api/v1/messages/1", () =>
        HttpResponse.json(
          { error: { code: "forbidden", message: "nej" }, meta: { requestId: "t" } },
          { status: 403 }
        )
      )
    );

    renderBubble(<MessageBubble message={mine()} showAuthor />);
    fireEvent.click(screen.getByLabelText("Redigér din besked"));
    type(editorField(), "Noget andet");
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));

    expect(
      await screen.findByText("Beskeden kunne ikke gemmes. Prøv igen.")
    ).toBeInTheDocument();
    // Still open, with the draft intact — the writer has somewhere to retry from.
    expect(editorField().textContent).toBe("Noget andet");
  });

  /**
   * The label is a fact about the ROW and does not need the editor to have run
   * in this session — a message edited from another device arrives with
   * `editedAt` already set.
   */
  it("renders the redigeret label off editedAt alone", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage({ editedAt: "2026-01-01T11:00:00Z" })}
        showAuthor
      />
    );
    expect(screen.getByText("redigeret")).toBeInTheDocument();
  });

  it("says nothing when the message was never edited", () => {
    renderBubble(<MessageBubble message={makeMessage()} showAuthor />);
    expect(screen.queryByText("redigeret")).toBeNull();
  });
});

/**
 * OSO-660 — THE ICON ROW COLLAPSES WHERE THERE IS NO HOVER.
 *
 * Four icons beside every bubble ate a phone's width, and the hover-hide the
 * desktop row relies on is gated on `pointer-fine:lg:` — so on a touch device
 * they were simply always on. jsdom applies no media queries, so what is
 * asserted here is the same thing the OSO-541 test asserts: the class list,
 * which is what decides it in a browser.
 */
describe("MessageBubble actions on a narrow or touch screen (OSO-660)", () => {
  const mine = (overrides: Partial<Message> = {}) =>
    makeMessage({
      isMine: true,
      bodyMarkdown: "Vi ses klokken 5",
      can: { react: true, quote: true, delete: true, edit: true },
      ...overrides,
    });

  /** The wrapper that draws the icon row only on a fine pointer at `lg`. */
  const collapsedRow = (el: HTMLElement) =>
    el.closest("span.pointer-fine\\:lg\\:contents");

  it("draws the icon row only where a hover exists, and a ⋮ everywhere else", () => {
    renderBubble(
      <MessageBubble
        message={makeMessage()}
        showAuthor
        conversationId={5}
        onReply={vi.fn()}
        canReport
      />
    );

    for (const label of [/Svar på besked/, /Anmeld besked/]) {
      const row = collapsedRow(screen.getByLabelText(label));
      expect(row).not.toBeNull();
      expect(row!.classList).toContain("hidden");
    }

    const trigger = screen.getByLabelText("Handlinger for besked fra Niels");
    expect(trigger.parentElement!.classList).toContain("pointer-fine:lg:hidden");
  });

  /**
   * On a phone no reaction button sits beside every message: "Reagér" is the
   * ⋮ menu's first row, and a hold or a double tap on the message opens the
   * bar too (Thea, 2026-11-23). With a mouse the hover row keeps its button.
   */
  it("puts Reagér first in the ⋮ menu, and the button only in the hover row", () => {
    renderBubble(
      <MessageBubble message={makeMessage()} showAuthor conversationId={5} onReply={vi.fn()} />
    );

    // The button is the hover row's alone; its picker stays in the page, so the
    // ⋮ menu's Reagér and a double tap can open it on any screen.
    expect(screen.getByLabelText("Reager med emoji")).toHaveClass("hidden", "pointer-fine:lg:inline-flex");

    fireEvent.click(screen.getByLabelText("Handlinger for besked fra Niels"));
    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveTextContent("Reagér");
  });

  // On a computer the hover row ends in the time, as text (Thea, 2026-11-23):
  // the buttons are round and filled, so the time does not look like one.
  it("puts the time in the hover row as text, and gives a screen reader the time once", async () => {
    renderBubble(<MessageBubble message={makeMessage({ bodyHtml: "<p>Hej</p>" })} showAuthor showTimestamp={false} conversationId={5} />);
    const said = await screen.findByText(/^Sendt /);
    expect(said).toHaveClass("sr-only");
    // An older message's day and time stand in two lines beside the bubble.
    const plain = document.querySelector<HTMLElement>('[aria-hidden="true"].tabular-nums');
    expect(plain).not.toBeNull();
    expect(plain!.querySelectorAll(".block").length).toBeGreaterThan(0);
    expect(plain!.closest("button")).toBeNull();
    expect(screen.getByLabelText("Reager med emoji")).toHaveClass("rounded-full", "bg-muted");
  });

  it("says the time only once where the stamp under the bubble shows", async () => {
    renderBubble(<MessageBubble message={makeMessage({ bodyHtml: "<p>Hej</p>" })} showAuthor showTimestamp conversationId={5} />);
    await screen.findByText("Hej");
    expect(screen.queryByText(/^Sendt /)).toBeNull();
  });

  // A finger's tap shows the time of a message that carries none (Thea, 2026-11-23).
  it("shows the time on a tap, and hides it on the next", async () => {
    renderBubble(<MessageBubble message={makeMessage({ bodyHtml: "<p>Hej</p>" })} showAuthor showTimestamp={false} conversationId={5} />);
    expect(document.querySelector("time")).toBeNull();
    const text = screen.getByText("Hej");
    fireEvent.pointerDown(text, { pointerType: "touch" });
    fireEvent.pointerUp(text);
    fireEvent.click(text);
    await waitFor(() => expect(document.querySelector("time")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 300));
    const again = screen.getByText("Hej");
    fireEvent.pointerDown(again, { pointerType: "touch" });
    fireEvent.pointerUp(again);
    fireEvent.click(again);
    await waitFor(() => expect(document.querySelector("time")).toBeNull());
  });

  // A hold opens the reaction bar, and the click that ends it is not a tap.
  it("opens the reaction bar on a hold", async () => {
    renderBubble(<MessageBubble message={makeMessage({ bodyHtml: "<p>Hej</p>" })} showAuthor showTimestamp={false} conversationId={5} />);
    const text = screen.getByText("Hej");
    fireEvent.pointerDown(text, { pointerType: "touch", clientX: 10, clientY: 10 });
    await new Promise((r) => setTimeout(r, 600));
    fireEvent.pointerUp(text);
    fireEvent.click(text);
    expect(await screen.findByLabelText("Vis alle emojis")).toBeDefined();
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector("time")).toBeNull();
  });

  it("hands the menu every action the row has, on someone else's message", () => {
    const onReply = vi.fn();
    renderBubble(
      <MessageBubble
        message={makeMessage()}
        showAuthor
        conversationId={5}
        onReply={onReply}
        canReport
      />
    );

    fireEvent.click(screen.getByLabelText("Handlinger for besked fra Niels"));
    expect(screen.getByRole("menuitem", { name: "Anmeld" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: "Svar" }));
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply.mock.calls[0][0].id).toBe(1);
  });

  it("hands the menu every action the row has, on my own message", () => {
    renderBubble(
      <MessageBubble message={mine()} showAuthor conversationId={5} onReply={vi.fn()} />
    );

    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));
    expect(screen.getByRole("menuitem", { name: "Svar" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Redigér" })).toBeInTheDocument();

    // Deleting asks first, from the menu exactly as from the icon.
    fireEvent.click(screen.getByRole("menuitem", { name: "Slet" }));
    expect(screen.getByText("Slet beskeden?")).toBeInTheDocument();
  });

  /**
   * THE PANEL OPENS BELOW THE FOLD ON THE NEWEST MESSAGE, AND OFF THE SIDE ON
   * A SHORT ONE.
   *
   * The thread opens scrolled to the bottom and `ActionMenu`'s panel is
   * `absolute top-7` and deliberately does not flip, so on the last bubble most
   * of it lands under the scroller — measured in Chromium at 375×600: 86px of
   * 103px, with a 17px sliver showing. Scrollable to, but not an affordance.
   *
   * jsdom lays nothing out, so these state the rects a browser would have
   * measured and check the arithmetic done with them. Keyed on
   * `data-popover-bounds`, the same way `EmojiReactionPicker.test.tsx` states
   * the box a popover is clipped by.
   */
  const SCROLLER = { top: 0, bottom: 500, left: 0, right: 375, width: 375, height: 500 };
  /** `MessengerLayout`'s `overflow-hidden` shell, sized to the window. */
  const SHELL = { top: 0, bottom: 500, left: 0, right: 375, width: 375, height: 500 };

  /**
   * @param panel where the open panel would land, in client coordinates
   * @param trigger where the ⋮ sits — what the alignment is decided from
   */
  function stateLayout(
    panel: { top: number; bottom: number },
    trigger: { left: number; right: number } = { left: 20, right: 50 }
  ) {
    const rect = (r: Record<string, number>) => ({ ...r, x: r.left, y: r.top, toJSON: () => r });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element
    ) {
      if (this.hasAttribute("data-popover-bounds")) return rect(SCROLLER) as DOMRect;
      // The shell fills the viewport, so its bottom edge is the window's —
      // which is exactly why counting it as a clipper swallows the overhang.
      if (this.hasAttribute("data-shell")) return rect(SHELL) as DOMRect;
      if (this.getAttribute("role") === "menu") {
        /**
         * WHATEVER `ActionMenu` HAS ALREADY MOVED THE PANEL BY is applied here,
         * because a constant rect makes this whole file blind to placement.
         * `ActionMenu` nudges the panel back inside anything that CLIPS it, in
         * a layout effect that runs BEFORE this component's — so the day a
         * change makes it treat this scroller as a clip box, the panel it
         * measures below is no longer hanging out of the scroller, `below` is
         * 0, and nothing is scrolled. Without this line that regression reads
         * as a green test.
         */
        const t = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(
          (this as HTMLElement).style.transform,
        );
        const dx = t ? Number(t[1]) : 0;
        const dy = t ? Number(t[2]) : 0;
        return rect({
          top: panel.top + dy,
          bottom: panel.bottom + dy,
          left: 0 + dx,
          right: 120 + dx,
          width: 120,
          height: panel.bottom - panel.top,
        }) as DOMRect;
      }
      if (this.getAttribute("aria-haspopup") === "menu") {
        return rect({ ...trigger, top: 0, bottom: 30, width: trigger.right - trigger.left, height: 30 }) as DOMRect;
      }
      return rect({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) as DOMRect;
    });
  }

  /**
   * THE REAL ANCESTRY, both halves of it.
   *
   * `ActionMenu` reads the computed `overflow` of every ancestor to decide
   * what would CLIP its panel, so a fixture that models only one of them
   * cannot see what the panel is actually up against:
   *
   *  - the SCROLLER is `ConversationThread.tsx:441` — `flex-1 overflow-y-auto`
   *    — which is what the panel is allowed to hang out of, because scrolling
   *    reaches it;
   *  - the SHELL above it is `MessengerLayout.tsx:44` — `flex overflow-hidden`,
   *    sized to the viewport by `useFillViewport` — which clips on both axes
   *    and is what a naive "any clipping ancestor bounds the panel" rule
   *    catches instead, undoing the scroll these tests are about.
   *
   * Leaving the shell out is why three rounds of this test asserted something
   * it did not establish.
   */
  function renderInThread(ui: React.ReactElement) {
    const result = renderBubble(
      <div data-shell="" style={{ overflowX: "hidden", overflowY: "hidden" }}>
        <div data-popover-bounds="" style={{ overflowY: "auto" }}>
          {ui}
        </div>
      </div>,
    );
    return { ...result, scroller: document.querySelector("[data-popover-bounds]") as HTMLElement };
  }

  /**
   * A WINDOW NO TALLER THAN THE SCROLLER, which is the whole point of stating
   * it. jsdom's default is 768px — taller than every box mocked here — so the
   * previous version of this test could not tell "the scroller is excluded
   * from the clip test" apart from "the window happened to be roomy", and
   * asserted the first while only establishing the second. At 500 the panel
   * below hangs out of the WINDOW as well as out of the scroller, so a
   * placement that clamped to the viewport would visibly lift it.
   */
  const REAL_WINDOW_HEIGHT = window.innerHeight;
  beforeEach(() => {
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      value: REAL_WINDOW_HEIGHT,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it("scrolls the thread down to the panel — and never sideways", () => {
    // 53px of the panel below the scroller's bottom edge.
    stateLayout({ top: 450, bottom: 553 });
    const { scroller } = renderInThread(
      <MessageBubble message={mine()} showAuthor conversationId={5} onReply={vi.fn()} />
    );

    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));

    expect(scroller.scrollTop).toBe(53);
    /**
     * AND `ActionMenu` DID NOT PULL THE PANEL BACK UP.
     *
     * This scroll only works because the panel really is hanging out of the
     * scroller, for something to scroll to. `ActionMenu` nudges its panel back
     * inside any ancestor that CLIPS it, so it must not count a scroller as
     * one — the two would be undoing each other, and the thread would be
     * scrolling to reach a panel that had already fled upwards.
     *
     * THE VERTICAL COMPONENT ONLY. The horizontal one is unrelated and
     * expected: the mocked panel sits flush at x=0, so it is held off the
     * screen edge by the same margin every panel is.
     *
     * Asserted on the translation rather than through `scrollTop`, because the
     * nudge commits AFTER this passive effect has measured — the scroll number
     * alone cannot see it.
     */
    const moved = /translate\([^,]+,\s*(-?[\d.]+)px\)/.exec(
      screen.getByRole("menu").style.transform,
    );
    expect(Number(moved?.[1] ?? 0)).toBe(0);
    /**
     * The axis that must NOT move. `scrollIntoView({ block: "nearest" })` did
     * the vertical half correctly and then took the horizontal one with it —
     * `inline` defaults to "nearest", the scroller's `overflow-x` computes to
     * `auto`, and a panel hanging off the right edge slid every message in the
     * thread across by 19px with no scrollbar to explain it.
     */
    expect(scroller.scrollLeft).toBe(0);
  });

  it("leaves the thread alone when the panel already fits", () => {
    stateLayout({ top: 200, bottom: 303 });
    const { scroller } = renderInThread(
      <MessageBubble message={mine()} showAuthor conversationId={5} onReply={vi.fn()} />
    );

    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));
    expect(scroller.scrollTop).toBe(0);
  });

  /**
   * ALIGNMENT COMES FROM THE ROOM AVAILABLE, NOT FROM `mine`.
   *
   * An own message is `justify-end`, so a short one puts the cluster hard
   * against the right edge — where the `align="left"` this shipped with first
   * hung 19px off it (measured). The rule opens the panel into whichever side
   * has more room, so the same message on a wide bubble still opens rightward.
   */
  it("opens the panel away from the edge it is nearest", () => {
    stateLayout({ top: 200, bottom: 303 }, { left: 320, right: 350 }); // hard right
    const near = renderInThread(
      <MessageBubble message={mine()} showAuthor conversationId={5} onReply={vi.fn()} />
    );
    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));
    expect(screen.getByRole("menu").className).toContain("right-0");
    near.unmount();
    vi.restoreAllMocks();

    stateLayout({ top: 200, bottom: 303 }, { left: 40, right: 70 }); // room to the right
    renderInThread(
      <MessageBubble message={mine()} showAuthor conversationId={5} onReply={vi.fn()} />
    );
    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));
    expect(screen.getByRole("menu").className).toContain("left-0");
  });

  /** The server's refusals still decide; the menu only re-presents them. */
  it("offers nothing it was not allowed to", () => {
    renderBubble(
      <MessageBubble
        message={mine({ can: { react: true, quote: true, delete: true, edit: false } })}
        showAuthor
        conversationId={5}
      />
    );

    fireEvent.click(screen.getByLabelText("Handlinger for din besked"));
    expect(screen.queryByRole("menuitem", { name: "Redigér" })).toBeNull();
    // No `onReply`, so there is nowhere for a quote to go.
    expect(screen.queryByRole("menuitem", { name: "Svar" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Slet" })).toBeInTheDocument();
  });
});
