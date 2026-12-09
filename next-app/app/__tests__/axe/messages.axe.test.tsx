import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setupServer } from "msw/node";
import { MessageBubble } from "@/app/beskeder/MessageBubble";
import { ReplyComposerBar } from "@/app/beskeder/MessageQuote";
import { MessageComposer } from "@/app/beskeder/MessageComposer";
import type { Message, UserSummary } from "@/lib/api/messages";
import { axeViolations } from "./axe";

// As app/beskeder/__tests__/MessageBubble.test.tsx and MessageComposer.test.tsx.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/lib/hooks/useLinkPreview", () => ({
  useLinkPreview: (url: string) => ({ data: { title: `Titel for ${url}`, description: null, image: null, favicon: null }, isLoading: false, isError: false }),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());

const user = (id: number, name: string): UserSummary => ({
  id: id as UserSummary["id"],
  name,
  avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" },
  isBot: false,
    nameVerified: false,
});

const message = (overrides: Partial<Message>): Message =>
  ({
    id: 1 as Message["id"],
    conversationId: 5 as Message["conversationId"],
    kind: "regular",
    post: null,
    actionCode: null,
    actionText: null,
    sharedBy: null,
    importedAuthorName: null,
    call: null,
    author: user(7, "Niels"),
    bodyHtml: "<p>Hej</p>",
    bodyMarkdown: null,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: "2026-01-01T10:00:00Z",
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
  }) as Message;

describe("axe: Beskeder", () => {
  it("finds nothing in a reply with its quote, your own reply, the reply bar and the composer", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const quoted = message({ id: 9 as Message["id"], author: user(8, "Freja Holm"), bodyHtml: "<p>Ses i morgen?</p>" });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MessageBubble
          message={message({
            bodyHtml: "<p>Ja, kl. 10</p>",
            replyToMessageId: 9 as Message["id"],
            replyTo: { id: 9 as Message["id"], author: user(8, "Freja Holm"), importedAuthorName: null, excerpt: "Ses i morgen?", attachmentKind: null },
            reactions: [{ emoji: "👍", count: 1, mine: false, users: [] }] as unknown as Message["reactions"],
          })}
          showAuthor
          conversationId={5}
        />
        <MessageBubble message={message({ id: 2 as Message["id"], isMine: true, author: user(30, "Mig"), bodyHtml: "<p>Fint</p>" })} showAuthor={false} conversationId={5} />
        <ReplyComposerBar message={quoted} onCancel={() => {}} />
        <MessageComposer draftScope="message:axe" onSend={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getAllByText(/Ses i morgen/).length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });
});
