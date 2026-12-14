import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EntityId, LinkPreview } from "@theta/api-client";
import { LinkCardSkeleton, ThetaShareCard } from "../LinkPreviewCard";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

/**
 * AN INVITATION LINK IS AN INVITATION, NOT A WEBSITE — OSO-456
 *
 * `/invitationer/link/{token}` was not one of the internal shapes the server
 * resolved, so it fell through to the external crawler, which fetched the
 * landing page and read the SITE-WIDE OpenGraph tags off it. Every invitation
 * pasted into a conversation therefore read "Theta / Find dit fællesskab" and
 * named neither the group nor the fact that it was an invitation.
 *
 * The server answers `kind: "invite"` now, carrying the group name and nothing
 * else — the same bound `GET /invite-links/token/{token}` already holds itself
 * to, because the token may be in a stranger's hands and the group may be
 * secret.
 */
describe("ThetaShareCard — an open invitation", () => {
  const invite: LinkPreview = {
    kind: "invite",
    url: "https://app.theta.dk/invitationer/link/abc123",
    path: "/invitationer/link/abc123",
    groupName: "Halsnæs Grønne Gårdlaug",
  };

  it("says who is being invited where", () => {
    render(<ThetaShareCard preview={invite} />);

    expect(
      screen.getByText("Du er inviteret til Halsnæs Grønne Gårdlaug"),
    ).toBeInTheDocument();
    expect(screen.getByText("Invitation")).toBeInTheDocument();
  });

  /**
   * IT FOLLOWS THE PATH THE SERVER BUILT, NEVER THE ADDRESS THAT WAS PASTED
   *
   * `parseInternalTarget` resolves a preview by PATHNAME and ignores the host
   * — deliberately, and harmlessly while every internal card built its own
   * `/grupper/…` href. This card did not: it followed `preview.url`. So
   * pasting `https://phish.example/invitationer/link/<a real token>` produced
   * a first-party-looking "Du er inviteret til {gruppe}" headline, on a card
   * that (unlike the external one) shows no domain anywhere, linking off-site.
   */
  it("links to the path the server built, not to the pasted address", () => {
    render(
      <ThetaShareCard
        preview={{ ...invite, url: "https://phish.example/invitationer/link/abc123" }}
      />,
    );

    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/invitationer/link/abc123");
    expect(link.getAttribute("href")).not.toContain("phish.example");
  });

  it("stays in the app rather than opening a new tab", () => {
    render(<ThetaShareCard preview={invite} />);
    expect(screen.getByRole("link")).not.toHaveAttribute("target", "_blank");
  });

  /**
   * The card is drawn for whoever is reading the message it was pasted into,
   * and the token discloses only the name. A cover would say whether the group
   * has one; a member count would say how big it is.
   */
  it("shows nothing the token does not already disclose", () => {
    const { container } = render(<ThetaShareCard preview={invite} />);

    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText(/medlemmer/)).toBeNull();
    expect(screen.queryByText(/gruppe/i)).toBeNull();
  });
});

/**
 * OSO-521. The card filled its container, and at 1.91:1 that made it mostly
 * photograph: too loud in the feed, and in a DM wider than the chat dock it
 * was pasted into. It also stacked a grey strip inside a translucent grey
 * shell, so on the feed's own grey ground the whole thing read as one block.
 */
describe("the link card's frame", () => {
  const external: LinkPreview = {
    kind: "external",
    url: "https://example.com/artikel",
    title: "En overskrift",
    description: "En manchet",
    imageUrl: "https://example.com/og.png",
    siteName: "Example",
  };

  it("caps itself rather than filling whatever holds it, on the text's left edge", () => {
    render(<ThetaShareCard preview={external} />);

    const card = screen.getByRole("link");
    expect(card).toHaveClass("max-w-[400px]", "w-full");
    // OSO-1675: centred, it was a third alignment between the text and the gallery.
    expect(card).not.toHaveClass("mx-auto");
  });

  /** OSO-1675: beside the post's own pictures, the side-by-side card at every width. */
  it("stays on its side and spans the column when compact", () => {
    const { container } = render(<ThetaShareCard preview={external} compact />);

    const card = screen.getByRole("link");
    expect(card).toHaveClass("flex", "flex-row-reverse", "max-w-none");
    expect(card).not.toHaveClass("sm:block");
    const imageBox = container.querySelector("img")!.parentElement!;
    expect(imageBox).toHaveClass("w-[120px]");
    expect(imageBox).not.toHaveClass("sm:w-full");
    expect(screen.getByText("En overskrift").parentElement).not.toHaveClass("sm:border-t");
  });

  /**
   * OSO-584 §1 — A PHONE DOES NOT SPEND A THIRD OF ITSELF ON ONE LINK.
   *
   * 1.91:1 across a ~390 pt viewport is ~185 pt of picture before the strip
   * under it has said anything, which is what pushed the post itself out of
   * frame in the report. Below `sm` the same two parts sit in a row: text
   * left, a 120 px thumbnail right — the shape `LinkPreview` already draws for
   * a migrated onebox. jsdom applies no media queries, so the classes are what
   * there is to assert on.
   */
  it("turns on its side below sm and keeps the wide card above it", () => {
    const { container } = render(<ThetaShareCard preview={external} />);

    expect(screen.getByRole("link")).toHaveClass("flex", "flex-row-reverse", "sm:block");

    const imageBox = container.querySelector("img")!.parentElement!;
    expect(imageBox).toHaveClass("w-[120px]", "shrink-0", "sm:w-full", "sm:aspect-[1.91/1]");
    // The hero ratio is `sm:` only — unprefixed it would also bind the thumb.
    expect(Array.from(imageBox.classList)).not.toContain("aspect-[1.91/1]");
  });

  /** Two parts side by side need no rule between them — the onebox never had
      one either, and it is one outline fewer in a comment (§3). */
  it("draws the rule between strip and image only where they stack", () => {
    render(<ThetaShareCard preview={external} />);

    const strip = screen.getByText("En overskrift").parentElement!;
    expect(Array.from(strip.classList)).not.toContain("border-t");
    expect(strip).toHaveClass("sm:border-t");
  });

  /** A skeleton at a different width or shape reflows the body when the card
      arrives. */
  it("gives the skeleton the same frame as the card it stands in for", () => {
    const { container } = render(<LinkCardSkeleton />);

    expect(container.firstElementChild).toHaveClass(
      "max-w-[400px]",
      "w-full",
      "flex",
      "flex-row-reverse",
      "sm:block",
    );
  });

  it("stands the strip on the card surface instead of a second grey", () => {
    const { container } = render(<ThetaShareCard preview={external} />);

    expect(screen.getByRole("link")).toHaveClass("bg-surface");
    expect(container.querySelector('[class*="bg-muted/40"]')).toBeNull();
  });
});

/**
 * A SHARED DOCUMENT LINK IS A FILE, NOT A WEB PAGE — OSO-613.
 *
 * The card is built on the server FROM THE `documents` ROW, under the reader's
 * own visibility; a reader without access never gets here at all, because the
 * server answered 404 and `BodyLinkPreview` rendered the plain anchor. What
 * this file can assert is the other half: that the card says what a file is,
 * links to the document's permanent address, and never to its bytes.
 */
describe("ThetaShareCard — a document", () => {
  const doc: LinkPreview = {
    kind: "document",
    url: "https://app.theta.dk/grupper/alfa/dokumenter/7",
    id: 7,
    title: "Referat, generalforsamling 2026",
    extension: "pdf",
    filesize: 1_572_864,
    folder: "Referater",
    groupName: "Alfa",
    groupSlug: "alfa",
  };

  it("names the file, its type, its size and the folder it is filed in", () => {
    render(<ThetaShareCard preview={doc} />);

    expect(screen.getByText("Referat, generalforsamling 2026")).toBeInTheDocument();
    expect(screen.getByText("Dokument · Alfa")).toBeInTheDocument();
    expect(screen.getByText("PDF · 1,5 MB · Referater")).toBeInTheDocument();
  });

  /**
   * IT LINKS TO THE DOCUMENT'S PAGE, NOT TO THE FILE. The page asks about the
   * viewer again; a signed media URL on a card is a credential sitting in a
   * preview, which is what OSO-612's permanent address exists to replace.
   */
  it("links to the permanent address of the document", () => {
    render(<ThetaShareCard preview={doc} />);

    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/grupper/alfa/dokumenter/7",
    );
  });

  /** A loose file has no folder, and a card with a trailing separator is a bug. */
  it("leaves the folder out when the file is not in one", () => {
    render(<ThetaShareCard preview={{ ...doc, folder: null }} />);

    expect(screen.getByText("PDF · 1,5 MB")).toBeInTheDocument();
  });
});

/** A shared post looks like a post — OSO-760: author and face, text, first picture. */
describe("ThetaShareCard — a post", () => {
  const post: LinkPreview = {
    kind: "post",
    url: "https://app.theta.dk/grupper/alfa/opslag/9",
    id: 9,
    excerpt: "Se vores nye bistader",
    author: {
      id: 3 as EntityId<"user">,
      name: "Karen Blixen",
      avatar: { small: "/api/v1/media/5/avatar-48", medium: "/m.png", large: "/l.png" },
      isBot: false,
      nameVerified: false,
    },
    authorName: "Karen Blixen",
    isAnonymous: false,
    groupName: "Alfa",
    groupSlug: "alfa",
    imageUrl: "/api/v1/media/8/cover",
    createdAt: "2026-09-01T10:00:00Z",
    isPublic: false,
  };

  it("shows the group, then the author, the text and the picture, and links to the post", () => {
    const { container } = render(<ThetaShareCard preview={post} />);

    // The feed card's order (2026-10-07): the group on its own line, above the author.
    const group = screen.getByText("Alfa");
    expect(group.compareDocumentPosition(screen.getByText("Karen Blixen")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Se vores nye bistader")).toBeInTheDocument();
    const srcs = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["/api/v1/media/5/avatar-48", "/api/v1/media/8/cover"]);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/grupper/alfa/opslag/9");
  });

  it("wears the feed card's Offentligt badge when the author made the post public", () => {
    render(<ThetaShareCard preview={{ ...post, isPublic: true }} />);
    expect(screen.getByText("Offentligt")).toBeInTheDocument();
  });

  it("wears no badge on a post that is not public", () => {
    render(<ThetaShareCard preview={post} />);
    expect(screen.queryByText("Offentligt")).toBeNull();
  });

  it("names nobody and shows no face for an anonymous post, and says it is anonymous", () => {
    const { container } = render(
      <ThetaShareCard
        preview={{ ...post, author: null, authorName: "", isAnonymous: true, imageUrl: null }}
      />,
    );

    expect(screen.getByText("Anonym")).toBeInTheDocument();
    expect(screen.queryByText("Karen Blixen")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("calls a post whose author is gone just a post", () => {
    render(<ThetaShareCard preview={{ ...post, author: null, authorName: "", imageUrl: null }} />);

    expect(screen.getByText("Opslag")).toBeInTheDocument();
    expect(screen.queryByText("Anonym")).toBeNull();
  });
});

/** A profile link names the person — OSO-769, where it was the generic "Theta" card. */
describe("ThetaShareCard — a profile", () => {
  const profile: LinkPreview = {
    kind: "profile",
    url: "https://app.theta.dk/profil/42",
    user: {
      id: 42 as EntityId<"user">,
      name: "Karen Blixen",
      avatar: { small: "/s.png", medium: "/api/v1/media/9/avatar-96", large: "/l.png" },
      isBot: false,
      nameVerified: false,
    },
    bio: "Forfatter",
  };

  it("names the person, shows their face and links to their profile", () => {
    const { container } = render(<ThetaShareCard preview={profile} />);

    expect(screen.getByText("Karen Blixen")).toBeInTheDocument();
    expect(screen.getByText("Profil")).toBeInTheDocument();
    expect(screen.getByText("Forfatter")).toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/v1/media/9/avatar-96");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/profil/42");
  });
});

/**
 * A KIND THIS BUILD HAS NEVER HEARD OF — OSO-616
 *
 * The card used to end in an unguarded fall-through that read anything it did
 * not recognise as a post. Adding `kind: "document"` (OSO-613) therefore threw
 * `Cannot read properties of undefined (reading 'trim')` in every browser still
 * running the previous build — a real production error thirteen minutes after
 * the deploy (Sentry THETA-APP-C).
 *
 * The union is meant to grow. This is the test that lets it.
 */
describe("a link preview kind from a newer server", () => {
  it("draws nothing rather than reading it as a post", () => {
    const fromTheFuture = {
      kind: "someKindThisBuildPredates",
      url: "https://app.theta.dk/noget/nyt",
    } as unknown as LinkPreview;

    const { container } = render(<ThetaShareCard preview={fromTheFuture} />);

    expect(container).toBeEmptyDOMElement();
  });
});
