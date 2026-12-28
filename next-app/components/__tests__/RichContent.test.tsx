import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { RichContent } from "../RichContent";

// LinkPreview fetches OpenGraph data through react-query. Mock the hook rather
// than the component so the real card still renders (and so a missing
// QueryClientProvider can't be the reason a test passes).
vi.mock("@/lib/hooks/useLinkPreview", () => ({
  useLinkPreview: (url: string) => ({
    data: { title: `Titel for ${url}`, description: null, image: null, favicon: null },
    isLoading: false,
    isError: false,
  }),
}));

// Same reasoning for the read-time card the port added: a post whose body just
// MENTIONS a link now gets a preview resolved from the link itself, because the
// new renderer emits a plain anchor and there is no onebox to read. Mocking the
// resolver keeps the real card in the tree.
// A link that resolves to no card (OSO-1675's "the address comes back").
let previewNone = false;
vi.mock("@/lib/hooks/useResolvedLinkPreview", () => ({
  useResolvedLinkPreview: (url: string | null) => ({
    data: url && !previewNone
      ? {
          kind: "preview",
          preview: {
            kind: "external",
            url,
            title: `Bart link ${url}`,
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

// The facade's title and channel (OSO-899): null unless a test sets it.
let youtubeVideo: { title: string; channel: string | null } | null = null;
// Per video, for the rows under the player (OSO-1520); falls back to the above.
let youtubeVideos: Record<string, { title: string; channel: string | null }> = {};
vi.mock("@/lib/hooks/useYouTubeVideo", () => ({
  useYouTubeVideo: (id: string) => ({ data: youtubeVideos[id] ?? youtubeVideo }),
}));

afterEach(() => {
  previewNone = false;
  youtubeVideo = null;
  youtubeVideos = {};
});

const PROSE = "prose-body";

/** The div PostHtml renders the remaining cooked HTML into. */
function body(container: HTMLElement): HTMLElement | null {
  return container.querySelector(`.${PROSE}`);
}

function gallery() {
  return screen.getByTestId("rich-content-gallery");
}

function img(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `https://cdn.example.com/${i}.jpg`);
}

describe("RichContent", () => {
  describe("audio", () => {
    it("renders an AudioPlayer instead of a bare <audio> element", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>Lyt her</p><audio controls><source src="/uploads/klip.mp3" type="audio/mpeg"></audio>'
          }
        />
      );

      expect(container.querySelector("audio")).toBeNull();
      expect(screen.getByText("klip.mp3")).toBeInTheDocument();
      expect(screen.getByLabelText("Afspil")).toBeInTheDocument();
      // The body keeps its text but loses the media element.
      expect(body(container)!.innerHTML).toContain("Lyt her");
      expect(body(container)!.innerHTML).not.toContain("<audio");
    });

    it("renders an AudioPlayer for an audio attachment link", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={'<p><a class="attachment" href="/uploads/stemme.m4a">stemme.m4a</a></p>'}
        />
      );

      expect(container.querySelector("audio")).toBeNull();
      expect(screen.getByText("stemme.m4a")).toBeInTheDocument();
      // Nothing but the attachment link was in the body, so no prose container
      // is rendered and the anchor is gone entirely.
      expect(body(container)).toBeNull();
      expect(container.innerHTML).not.toContain("attachment");
    });
  });

  describe("files", () => {
    it("renders a file chip instead of a bare attachment link", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>Se bilaget</p><p><a class="attachment" href="/uploads/default/original/1X/hash.pdf">rapport.pdf</a></p>'
          }
        />
      );

      expect(screen.getByText("rapport.pdf")).toBeInTheDocument();
      expect(screen.getByText("PDF")).toBeInTheDocument();
      // The bare link is gone from the body.
      expect(body(container)!.innerHTML).not.toContain("attachment");
      expect(body(container)!.innerHTML).toContain("Se bilaget");

      const link = screen.getByRole("link", { name: "Åbn rapport.pdf" });
      expect(link).toHaveAttribute("href", "/uploads/default/original/1X/hash.pdf");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("shows the file size Discourse appended, alongside the extension", () => {
      render(
        <RichContent
          html={
            '<p><a class="attachment" href="/uploads/rapport.pdf">rapport.pdf</a> (149 KB)</p>'
          }
        />
      );

      expect(screen.getByText("PDF · 149 KB")).toBeInTheDocument();
    });

    it("decodes HTML entities in the filename", () => {
      render(
        <RichContent
          html={'<a class="attachment" href="/uploads/a.pdf">Ost &amp; br&#248;d.pdf</a>'}
        />
      );

      expect(screen.getByText("Ost & brød.pdf")).toBeInTheDocument();
    });

    it("does not treat an audio attachment link as a file chip", () => {
      const { container } = render(
        <RichContent
          html={'<a class="attachment" href="/uploads/stemme.m4a">stemme.m4a</a>'}
        />
      );

      // AudioPlayer renders it, not the generic file chip — no link wraps it.
      expect(screen.queryByRole("link", { name: "Åbn stemme.m4a" })).toBeNull();
      expect(screen.getByLabelText("Afspil")).toBeInTheDocument();
      expect(container.innerHTML).not.toContain("attachment");
    });

    it("renders several files in document order", () => {
      const { container } = render(
        <RichContent
          html={
            '<p><a class="attachment" href="/uploads/a.pdf">a.pdf</a></p>' +
            '<p><a class="attachment" href="/uploads/b.zip">b.zip</a></p>'
          }
        />
      );

      const names = Array.from(container.querySelectorAll("a[target='_blank']")).map(
        (el) => el.textContent
      );
      expect(names.join("")).toContain("a.pdf");
      expect(screen.getByText("b.zip")).toBeInTheDocument();
    });
  });

  describe("oneboxes", () => {
    it("renders a LinkPreview and drops the onebox title from the body", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>Se her</p><p><a href="https://example.com/artikel" class="onebox">Rewritten Page Title</a></p>'
          }
        />
      );

      expect(
        screen.getByText("Titel for https://example.com/artikel")
      ).toBeInTheDocument();
      // Discourse's rewritten link text is gone; the address is shown instead,
      // short (OSO-1675).
      expect(body(container)!.innerHTML).not.toContain("Rewritten Page Title");
      expect(body(container)!.innerHTML).toContain(">example.com/artikel</a>");
    });

    it("replaces a resolved onebox card with a LinkPreview built from its own metadata", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>Se her</p><aside class="onebox allowlistedgeneric" data-onebox-src="https://example.com/a">' +
            '<header class="source"><img src="https://example.com/fav.png" class="site-icon"><a href="https://example.com/a">example.com</a></header>' +
            '<article class="onebox-body"><div class="aspect-image"><img src="https://example.com/og.png" class="thumbnail"></div>' +
            "<h3><a href=\"https://example.com/a\">Ost &amp; br&#248;d</a></h3><p>Beskrivelsen</p></article></aside>"
          }
        />
      );

      // Discourse's own card markup is gone from the body…
      expect(container.querySelector("aside")).toBeNull();
      expect(body(container)!.innerHTML).toContain("Se her");
      expect(body(container)!.innerHTML).not.toContain("onebox-body");

      // …and the metadata it carried is on our card, not re-fetched.
      expect(screen.getByText("Ost & brød")).toBeInTheDocument();
      expect(screen.getByText("Beskrivelsen")).toBeInTheDocument();
      expect(screen.queryByText(/^Titel for/)).toBeNull();

      /**
       * The thumbnail and favicon Discourse resolved are NOT drawn: they point
       * at the publisher, and a card that renders them fetches from example.com
       * on every scroll past the post (OSO-770). The text they came with is the
       * part worth keeping, and it is above.
       */
      expect(container.querySelectorAll("img")).toHaveLength(0);
      // The card's images belong to the card, never to the post gallery.
      expect(screen.queryByTestId("rich-content-gallery")).toBeNull();
    });

    it("falls back to fetching when the card carries no title", () => {
      render(
        <RichContent
          className={PROSE}
          html={'<aside class="onebox" data-onebox-src="https://example.com/b"></aside>'}
        />
      );

      expect(screen.getByText("Titel for https://example.com/b")).toBeInTheDocument();
    });

    /**
     * BEHAVIOUR CHANGED WITH THE PORT, deliberately. The old renderer only
     * previewed a link Discourse had crawled and marked with `class="onebox"`;
     * the new one emits a plain anchor, so the card is derived from the link
     * itself at read time. The assertion that used to live here — "a bare link
     * gets no card" — was a description of the old backend, not a rule.
     */
    it("previews a bare link, which has no onebox to read", () => {
      render(
        <RichContent
          className={PROSE}
          html={'<p>Bare tekst med <a href="https://example.com">et link</a></p>'}
        />
      );

      // The onebox-seeded card is NOT what rendered — this came from the link.
      expect(screen.queryByText(/^Titel for/)).toBeNull();
      expect(screen.getByText(/^Bart link https:\/\/example\.com/)).toBeTruthy();
    });

    it("does not render two cards when a onebox is already present", () => {
      render(
        <RichContent
          className={PROSE}
          html={
            '<aside class="onebox"><article><h3><a href="https://example.com/a">A</a></h3></article></aside>'
          }
        />
      );

      // The onebox wins; the bare-link fallback must not add a second card for
      // the same link.
      expect(screen.queryByText(/^Bart link/)).toBeNull();
    });

    /**
     * OSO-568 — THE AUTHOR CLOSED THIS CARD IN THE COMPOSER.
     *
     * The card is derived from the body, so without the post's own answer the
     * dismiss button was decorative and the card came back on publish.
     */
    describe("a preview the author dismissed", () => {
      const html = '<p>Se <a href="https://example.com/a">et link</a></p>';

      it("draws no card for the link that was dismissed", () => {
        render(
          <RichContent
            className={PROSE}
            html={html}
            dismissedLinkPreviewUrl="https://example.com/a"
          />
        );
        expect(screen.queryByText(/^Bart link/)).toBeNull();
      });

      it("still previews a DIFFERENT link — the dismissal names one url", () => {
        render(
          <RichContent
            className={PROSE}
            html={html}
            dismissedLinkPreviewUrl="https://example.com/noget-andet"
          />
        );
        expect(screen.getByText(/^Bart link https:\/\/example\.com\/a/)).toBeTruthy();
      });

      /**
       * THE TWO SIDES DO NOT SPELL A URL THE SAME WAY. The composer holds what
       * was typed; the body holds an escaped, percent-encoded `href`. A plain
       * `===` would have let the card return for every link with a query
       * string in it — which is most of the links people share.
       */
      it("matches across the escaping the renderer applies to an href", () => {
        render(
          <RichContent
            className={PROSE}
            html={'<p>Se <a href="https://example.com/a?x=1&amp;y=2">et link</a></p>'}
            dismissedLinkPreviewUrl="https://example.com/a?x=1&y=2"
          />
        );
        expect(screen.queryByText(/^Bart link/)).toBeNull();
      });

      it("leaves a legacy onebox alone — nothing can dismiss one", () => {
        render(
          <RichContent
            className={PROSE}
            html={'<aside class="onebox" data-onebox-src="https://example.com/a"></aside>'}
            dismissedLinkPreviewUrl="https://example.com/a"
          />
        );
        // A onebox is markup INSIDE a migrated body, not a card this app chose
        // to draw, and no composer in the port can produce or close one.
        expect(screen.getByText("Titel for https://example.com/a")).toBeInTheDocument();
      });
    });
  });

  /** OSO-1675: a link post that says the link once, and steps aside for the post's pictures. */
  describe("a bare link and its card", () => {
    const url = "https://paulfwalsh.substack.com?utm_source=navbar&amp;utm_medium=web";
    const html = `<p>Her om Muse: <a href="${url}">${url}</a></p>`;

    it("hides a bare link that ends the body, and the card goes without its trackers", () => {
      const { container } = render(<RichContent className={PROSE} html={html} />);
      expect(body(container)!.innerHTML).toBe("<p>Her om Muse:</p>");
      const card = screen.getByText(/^Bart link/).closest("a")!;
      expect(card.getAttribute("href")).toBe("https://paulfwalsh.substack.com");
    });

    it("shows it short when no card comes, so the link is never lost", () => {
      previewNone = true;
      const { container } = render(<RichContent className={PROSE} html={html} />);
      const link = within(body(container)!).getByRole("link");
      expect(link).toHaveTextContent(/^paulfwalsh\.substack\.com$/);
      expect(link.getAttribute("href")).toBe("https://paulfwalsh.substack.com");
    });

    it("shows it short when the author dismissed the card", () => {
      const { container } = render(
        <RichContent className={PROSE} html={html} dismissedLinkPreviewUrl="https://paulfwalsh.substack.com?utm_source=navbar&utm_medium=web" />,
      );
      expect(within(body(container)!).getByRole("link")).toHaveTextContent(/^paulfwalsh\.substack\.com$/);
      expect(screen.queryByText(/^Bart link/)).toBeNull();
    });

    it("draws the side-by-side card beside the post's own pictures, and the wide one without", () => {
      const { unmount } = render(<RichContent className={PROSE} html={html} images={img(2)} />);
      expect(screen.getByText(/^Bart link/).closest("a")).toHaveClass("max-w-none");
      unmount();
      render(<RichContent className={PROSE} html={html} />);
      expect(screen.getByText(/^Bart link/).closest("a")).toHaveClass("sm:block");
    });

    it("draws the side-by-side card beside a YouTube player too", () => {
      const yt = '<p><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></p>';
      render(<RichContent className={PROSE} html={yt + html} />);
      expect(screen.getByText(/^Bart link/).closest("a")).toHaveClass("max-w-none");
    });

    it("keeps the link where this render draws no card: a group's description, a DM", () => {
      const { container, unmount } = render(<RichContent className={PROSE} html={html} part="body" />);
      expect(within(body(container)!).getByRole("link")).toHaveTextContent(/^paulfwalsh\.substack\.com$/);
      unmount();
      const dm = render(<RichContent className={PROSE} html={html} density="message" />);
      expect(within(body(dm.container)!).getByRole("link")).toHaveTextContent(/^paulfwalsh\.substack\.com$/);
    });

    it("leaves no empty box when the body was only the link", () => {
      const { container } = render(<RichContent className={PROSE} html={`<p><a href="${url}">${url}</a></p>`} />);
      expect(body(container)).toBeNull();
      expect(screen.getByText(/^Bart link/)).toBeInTheDocument();
    });

    it("keeps a comment's card as it was", () => {
      render(<RichContent className={PROSE} html={html} images={img(2)} density="comment" />);
      expect(screen.getByText(/^Bart link/).closest("a")).toHaveClass("sm:block");
    });
  });

  describe("youtube", () => {
    const YOUTUBE_LINK =
      '<p><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></p>';

    it("turns a YouTube link into a responsive embed outside the body", () => {
      const { container } = render(<RichContent className={PROSE} html={YOUTUBE_LINK} />);

      const facade = container.querySelector(".youtube-facade");
      expect(facade).not.toBeNull();
      // Rendered at component level, not left inside the prose container.
      expect(body(container)?.querySelector(".youtube-embed") ?? null).toBeNull();
    });

    /**
     * OSO-770. Nothing of Google's until the reader asks for it — no iframe, and
     * a poster served from our own origin rather than from `img.youtube.com`.
     * The nocookie host sets no cookies, but the embed writes localStorage and
     * calls three Google hosts the moment it loads, and a post scrolled past is
     * not a request to play anything.
     */
    it("loads nothing from YouTube until the play button is pressed", () => {
      const { container } = render(<RichContent html={YOUTUBE_LINK} />);

      expect(container.querySelector("iframe")).toBeNull();
      const poster = container.querySelector(".youtube-facade img")!;
      expect(poster.getAttribute("src")).toBe(
        "/api/v1/link-previews/youtube-thumbnail/dQw4w9WgXcQ"
      );

      fireEvent.click(container.querySelector(".youtube-facade")!);

      const iframe = container.querySelector("iframe")!;
      expect(iframe.getAttribute("src")).toContain(
        "youtube-nocookie.com/embed/dQw4w9WgXcQ"
      );
      // The press IS the request to play, so the player obeys it (OSO-437's
      // rule is about an embed that starts itself, and this one cannot).
      expect(iframe.getAttribute("src")).toContain("autoplay=1");
      expect(iframe.getAttribute("allow")).toContain("autoplay");
    });

    it("prints YouTube's mark, then the title and channel, over the poster, and names the button by the title", () => {
      const plain = render(<RichContent html={YOUTUBE_LINK} />);
      expect(plain.container.querySelector(".youtube-facade-text")?.textContent).toBe("YouTube");
      expect(screen.getByRole("button").getAttribute("aria-label")).toBe("Afspil video fra YouTube");
      plain.unmount();

      youtubeVideo = { title: "Never Gonna Give You Up", channel: "Rick Astley" };
      const { container } = render(<RichContent html={YOUTUBE_LINK} />);
      expect(container.querySelector(".youtube-facade-text")?.textContent).toBe(
        "Never Gonna Give You UpRick Astley"
      );
      expect(screen.getByRole("button").getAttribute("aria-label")).toBe(
        "Afspil video fra YouTube: Never Gonna Give You Up"
      );
    });

    it("caps the embed width on the message density but not on posts", () => {
      const html =
        '<p><a href="https://youtu.be/dQw4w9WgXcQ">https://youtu.be/dQw4w9WgXcQ</a></p>';

      const post = render(<RichContent html={html} density="post" />);
      const postWrap = post.container.querySelector(".youtube-embed")!.parentElement!;
      expect(postWrap.className).not.toContain("w-[");
      post.unmount();

      const msg = render(<RichContent html={html} density="message" />);
      const msgWrap = msg.container.querySelector(".youtube-embed")!.parentElement!;
      // A definite width, not a percentage: a chat bubble is shrink-to-fit, so
      // `min(100%,…)` resolves against an indefinite width and collapses to 0×0.
      expect(msgWrap.className).toContain("w-[320px]");
      expect(msgWrap.className).toContain("max-w-full");
    });
  });

  /**
   * OSO-1520. Several YouTube links in one post or comment: the first is the
   * player, the others compact rows that play in it. Five rows, then
   * "Vis N mere". DMs keep a player per link.
   */
  describe("several youtube links", () => {
    /** Eleven-character ids, as YouTube's: v0000000000, v0000000001, … */
    const vid = (i: number) => `v${String(i).padStart(10, "0")}`;
    const links = (n: number) =>
      Array.from({ length: n }, (_, i) => `<p><a href="https://youtu.be/${vid(i)}">https://youtu.be/${vid(i)}</a></p>`).join("");
    const rows = () => within(screen.getByRole("list")).getAllByRole("button");

    it("draws one player and a row for the second link, with its poster, title and channel", () => {
      youtubeVideos = { [vid(1)]: { title: "I Am an Elf", channel: "The Tubs - Topic" } };
      const { container } = render(<RichContent html={links(2)} density="post" />);

      expect(container.querySelectorAll(".youtube-embed")).toHaveLength(1);
      expect(container.querySelector(".youtube-facade img")!.getAttribute("src")).toContain(vid(0));
      expect(rows()).toHaveLength(1);
      const row = rows()[0];
      expect(row.textContent).toContain("I Am an Elf");
      expect(row.textContent).toContain("The Tubs - Topic");
      expect(row.getAttribute("aria-label")).toBe("Afspil video fra YouTube: I Am an Elf, video 2 af 2");
      expect(row.querySelector("img")!.getAttribute("src")).toBe(`/api/v1/link-previews/youtube-thumbnail/${vid(1)}`);
      expect(row.hasAttribute("aria-current")).toBe(false);
    });

    it("shows five rows and folds the rest behind \"Vis N mere\", which unfolds them in place", () => {
      render(<RichContent html={links(8)} density="comment" />);

      expect(rows()).toHaveLength(5);
      fireEvent.click(screen.getByRole("button", { name: "Vis 2 mere" }));
      expect(rows()).toHaveLength(7);
      expect(screen.queryByRole("button", { name: /^Vis \d+ mere$/ })).toBeNull();
      // The button is gone, so focus goes to the first row it revealed.
      expect(document.activeElement).toBe(rows()[5]);
    });

    it("names rows without a title by their place among the videos", () => {
      render(<RichContent html={links(3)} density="post" />);
      expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual([
        "Afspil video fra YouTube, video 2 af 3",
        "Afspil video fra YouTube, video 3 af 3",
      ]);
    });

    it("plays a tapped row in the one player and marks it, with the first video back as a row", () => {
      const { container } = render(<RichContent html={links(3)} density="post" />);

      fireEvent.click(rows()[1]);

      // The tap is the request to play: no second press on a facade.
      const iframes = container.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      expect(iframes[0].getAttribute("src")).toContain(`/embed/${vid(2)}?autoplay=1`);
      const after = rows();
      expect(after).toHaveLength(3);
      expect(after.map((r) => r.getAttribute("aria-current"))).toEqual([null, null, "true"]);
      expect(after[0].querySelector("img")!.getAttribute("src")).toContain(vid(0));

      fireEvent.click(after[0]);
      expect(container.querySelector("iframe")!.getAttribute("src")).toContain(`/embed/${vid(0)}?autoplay=1`);
      expect(rows().map((r) => r.getAttribute("aria-current"))).toEqual(["true", null, null]);
    });

    it("leaves one link as one player with no list", () => {
      const { container } = render(<RichContent html={links(1)} density="post" />);
      expect(container.querySelectorAll(".youtube-embed")).toHaveLength(1);
      expect(screen.queryByRole("list")).toBeNull();
    });

    it("draws the same link twice as one player, not a player and a row", () => {
      const twice = `<p><a href="https://youtu.be/${vid(0)}">a</a></p><p><a href="https://www.youtube.com/watch?v=${vid(0)}">b</a></p>`;
      const { container } = render(<RichContent html={twice} density="post" />);
      expect(container.querySelectorAll(".youtube-embed")).toHaveLength(1);
      expect(screen.queryByRole("list")).toBeNull();
    });

    it("keeps a player per link in a DM", () => {
      const { container } = render(<RichContent html={links(3)} density="message" />);
      expect(container.querySelectorAll(".youtube-embed")).toHaveLength(3);
      expect(screen.queryByRole("list")).toBeNull();
    });
  });

  describe("video attachments", () => {
    const video = [{ url: "https://cdn.example.com/klip.mov", filename: "klip.mov" }];

    it("plays on demand only: controls, metadata preload, and no autoplay", () => {
      const { container } = render(<RichContent html="<p>Se her</p>" videos={video} />);

      const el = container.querySelector("video")!;
      expect(el).not.toBeNull();
      expect(el.getAttribute("src")).toBe("https://cdn.example.com/klip.mov");
      // The whole point of OSO-437: a feed full of posts must stay silent
      // until the reader presses play.
      expect(el.hasAttribute("autoplay")).toBe(false);
      expect(el.hasAttribute("controls")).toBe(true);
      // The header, not the file — a phone video is up to 100 MB.
      expect(el.getAttribute("preload")).toBe("metadata");
      // iOS Safari otherwise hijacks the clip into its own fullscreen player.
      expect(el.hasAttribute("playsinline")).toBe(true);
    });

    it("offers the file when the browser cannot decode it", () => {
      // A `.mov`/HEVC clip off an iPhone: nothing transcodes it, so a desktop
      // browser fires `error` and would otherwise draw a black rectangle.
      const { container } = render(<RichContent html="<p>Se her</p>" videos={video} />);

      fireEvent.error(container.querySelector("video")!);

      expect(container.querySelector("video")).toBeNull();
      const link = screen.getByRole("link", { name: /klip\.mov/ });
      expect(link.getAttribute("href")).toBe("https://cdn.example.com/klip.mov");
    });

    it("caps the player width on the message density but not on posts", () => {
      // The <video> fills `VideoPlayer`'s own frame (OSO-665), so the density
      // wrapper is one level further out than it used to be.
      const wrapperOf = (r: { container: HTMLElement }) =>
        r.container.querySelector("video")!.parentElement!.parentElement!;

      const post = render(<RichContent html="" videos={video} density="post" />);
      expect(wrapperOf(post).className).not.toContain("w-[");
      post.unmount();

      const msg = render(<RichContent html="" videos={video} density="message" />);
      expect(wrapperOf(msg).className).toContain("w-[320px]");
    });

    it("gives a clip no more height than a photo on the same surface", () => {
      // OSO-665: a video used to take `max-h-[70vh]` — ~890 px on a laptop —
      // against the 480 px a lone photo gets in a post. Each surface now hands
      // the player the same budget it hands a picture.
      const frameOf = (r: { container: HTMLElement }) =>
        r.container.querySelector("video")!.parentElement!;

      const post = render(<RichContent html="" videos={video} density="post" />);
      expect(frameOf(post).style.maxHeight).toBe("480px");
      post.unmount();

      const comment = render(<RichContent html="" videos={video} density="comment" />);
      expect(frameOf(comment).style.maxHeight).toBe("280px");
      comment.unmount();

      const msg = render(<RichContent html="" videos={video} density="message" />);
      expect(frameOf(msg).style.maxHeight).toBe("200px");
    });

    it("reserves the clip's own shape from the attachment's dimensions", () => {
      // The portrait phone clip that started this: 9:16 in a 480 px budget is
      // 270 px wide, so the player is the video's rectangle and not a
      // full-width box with bars down both sides.
      const { container } = render(
        <RichContent
          html=""
          density="post"
          videos={[{ url: "https://x/v.mp4", filename: "v.mp4", width: 1080, height: 1920 }]}
        />,
      );

      const frame = container.querySelector("video")!.parentElement!;
      expect(frame.style.maxWidth).toBe("270px");
      expect(Number(frame.style.getPropertyValue("--video-aspect"))).toBeCloseTo(0.5625, 4);
    });

    it("passes a video's poster through to the <video> element", () => {
      const { container } = render(
        <RichContent html="" videos={[{ url: "https://x/v.mp4", filename: "v.mp4", posterUrl: "https://x/p.jpg" }]} />,
      );
      expect(container.querySelector("video")?.getAttribute("poster")).toBe("https://x/p.jpg");
    });

    it("renders no poster attribute when there is none", () => {
      const { container } = render(
        <RichContent html="" videos={[{ url: "https://x/v.mp4", posterUrl: null }]} />,
      );
      expect(container.querySelector("video")?.hasAttribute("poster")).toBe(false);
    });
  });

  describe("images", () => {
    it("strips images out of the HTML and shows them in the gallery", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>Kig</p><div class="lightbox-wrapper"><a class="lightbox" href="https://cdn.example.com/full.jpg"><img src="https://cdn.example.com/thumb.jpg"></a></div>'
          }
        />
      );

      expect(body(container)!.querySelectorAll("img")).toHaveLength(0);
      expect(body(container)!.innerHTML).toContain("Kig");

      const imgs = gallery().querySelectorAll("img");
      expect(imgs).toHaveLength(1);
      // The lightbox href (full size) wins over the thumbnail src.
      expect(imgs[0].getAttribute("src")).toBe("https://cdn.example.com/full.jpg");
    });

    it("keeps emoji images inline rather than moving them to the gallery", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html={
            '<p>hej <img class="emoji" src="/e/smile.png" alt=":smile:"> <img class="theta-emoji" src="/e/theta.png" alt=":theta:"></p>'
          }
        />
      );

      expect(body(container)!.querySelectorAll("img")).toHaveLength(2);
      expect(screen.queryByTestId("rich-content-gallery")).toBeNull();
    });

    /**
     * ONE EMOJI SIZE, SET ONCE — AND DOUBLE IT WHEN THAT IS ALL THERE IS
     *
     * A standard emoji is a CHARACTER and needs no sizing; a custom one is an
     * <img> of an upload that can be any number of pixels across, and OSO-431
     * started putting those in bodies with no size at all — a 128px picture in
     * a paragraph (OSO-450). The three callers that did size it each picked a
     * different value.
     *
     * The rule now lives in `globals.css` under `.theta-emoji-scale`, applied
     * by the one renderer they all go through. jsdom does not load that
     * stylesheet, so what is asserted is the CONTRACT between component and
     * stylesheet — which class is on the body — rather than a computed pixel
     * size that would only be measuring jsdom.
     */
    const emojiImg = '<img class="theta-emoji" src="/e/theta.png" alt=":theta:">';

    it("puts the shared emoji-size class on every body it renders", () => {
      const { container } = render(<RichContent className={PROSE} html={`<p>hej ${emojiImg}</p>`} />);
      expect(body(container)!.classList).toContain("theta-emoji-scale");
    });

    it.each([
      ["a custom emoji image", `<p>${emojiImg}</p>`],
      ["a standard emoji character", "<p>🎉</p>"],
      ["several of both, across lines", `<p>🎉🎉 ${emojiImg}</p><p>😀</p>`],
      ["a ZWJ sequence", "<p>👩‍👩‍👧‍👦</p>"],
      ["a keycap, which is a digit plus two combining marks", "<p>1️⃣</p>"],
      ["a pictograph made emoji by VS16", "<p>❤️</p>"],
      ["a flag, built from regional indicators", "<p>🇩🇰</p>"],
    ])("draws a body that is nothing but emoji at double size (%s)", (_label, html) => {
      const { container } = render(<RichContent className={PROSE} html={html} />);
      expect(body(container)!.classList).toContain("theta-emoji-only");
    });

    it.each([
      ["one word alongside it", `<p>hurra ${emojiImg}</p>`],
      ["digits, which are not emoji however Unicode classifies them", "<p>2026</p>"],
      // Pictographic, but rendered as TEXT unless a variation selector asks
      // otherwise — so a copyright notice is not a jumbo emoji.
      ["a text-presentation pictograph", "<p>© 2026 Theta</p>"],
      ["one on its own", "<p>™</p>"],
      ["no emoji at all", "<p>hej</p>"],
      ["a link", '<p>🎉 <a href="https://example.com">her</a></p>'],
    ])("leaves it at text size otherwise (%s)", (_label, html) => {
      const { container } = render(<RichContent className={PROSE} html={html} />);
      expect(body(container)!.classList).not.toContain("theta-emoji-only");
    });

    // "Only emoji" means the whole item, not just the text of it: a photo with
    // an emoji for a caption is a photo.
    it("leaves it at text size when something hangs off the body", () => {
      const { container } = render(
        <RichContent className={PROSE} html="<p>🎉</p>" images={img(1)} />
      );
      expect(body(container)!.classList).not.toContain("theta-emoji-only");
    });

    it("prefers the images prop over the ones stripped from the HTML", () => {
      render(
        <RichContent
          className={PROSE}
          html={'<p>Hej</p><img src="https://cdn.example.com/inline.jpg">'}
          images={["https://cdn.example.com/server-a.jpg", "https://cdn.example.com/server-b.jpg"]}
        />
      );

      const srcs = Array.from(gallery().querySelectorAll("img")).map((el) =>
        el.getAttribute("src")
      );
      expect(srcs).toEqual([
        "https://cdn.example.com/server-a.jpg",
        "https://cdn.example.com/server-b.jpg",
      ]);
      expect(srcs).not.toContain("https://cdn.example.com/inline.jpg");
    });

    // A post's body_html arrives with uploads already stripped server-side, so
    // stripping again finds nothing and the prop supplies the whole gallery.
    it("is unharmed by HTML whose images the server already stripped", () => {
      const { container } = render(
        <RichContent
          className={PROSE}
          html="<p>Kun tekst</p>"
          images={img(2)}
        />
      );

      expect(body(container)!.innerHTML).toContain("Kun tekst");
      expect(gallery().querySelectorAll("img")).toHaveLength(2);
    });

    it("uses gridImages for the grid while the index still follows images", () => {
      const onImageClick = vi.fn();
      render(
        <RichContent
          html=""
          images={["https://cdn.example.com/full-0.jpg", "https://cdn.example.com/full-1.jpg"]}
          gridImages={["https://cdn.example.com/small-0.jpg", "https://cdn.example.com/small-1.jpg"]}
          onImageClick={onImageClick}
        />
      );

      const srcs = Array.from(gallery().querySelectorAll("img")).map((el) =>
        el.getAttribute("src")
      );
      expect(srcs).toEqual([
        "https://cdn.example.com/small-0.jpg",
        "https://cdn.example.com/small-1.jpg",
      ]);

      fireEvent.click(screen.getByLabelText("Vis billede 2"));
      expect(onImageClick).toHaveBeenCalledWith(1);
    });

    it("ignores gridImages when the gallery falls back to stripped images", () => {
      render(
        <RichContent
          html='<img src="https://cdn.example.com/inline.jpg">'
          gridImages={["https://cdn.example.com/stale.jpg"]}
        />
      );

      expect(gallery().querySelector("img")!.getAttribute("src")).toBe(
        "https://cdn.example.com/inline.jpg"
      );
    });

    it("gives a lone image a bounded contain-fit, not a cropped cell", () => {
      render(<RichContent html="" images={img(1)} density="post" />);

      const el = gallery().querySelector("img")!;
      expect(el.className).toContain("max-h-[480px]");
      expect(el.className).not.toContain("object-cover");
      expect(gallery().className).toContain("grid-cols-1");
      expect(gallery().firstElementChild).not.toHaveClass("bg-muted");
    });

    /** OSO-1675: a screenshot of text shows where it starts, not its middle. */
    it("crops several pictures from the top", () => {
      render(<RichContent html="" images={img(2)} density="post" />);

      for (const cell of Array.from(gallery().children)) expect(cell).toHaveClass("bg-muted");
      for (const el of gallery().querySelectorAll("img")) expect(el).toHaveClass("object-cover", "object-top");
    });

    it("spans the first cell over two rows with exactly three images", () => {
      render(<RichContent html="" images={img(3)} onImageClick={vi.fn()} />);

      const cells = gallery().children;
      expect(cells).toHaveLength(3);
      expect(cells[0].className).toContain("row-span-2");
      expect(cells[1].className).not.toContain("row-span-2");
      expect(gallery().className).toContain("grid-rows-2");
    });

    it("shows a +N overlay on the fourth cell when there are more than four", () => {
      render(<RichContent html="" images={img(7)} />);

      expect(gallery().children).toHaveLength(4);
      expect(screen.getByText("+3")).toBeInTheDocument();
    });

    it("shows no overlay at exactly four images", () => {
      render(<RichContent html="" images={img(4)} />);

      expect(gallery().children).toHaveLength(4);
      expect(screen.queryByText(/^\+\d/)).toBeNull();
    });
  });

  describe("gallery density", () => {
    const heights: Record<string, { pair: string; many: string; single: string }> = {
      post: { pair: "h-[240px] sm:h-[300px]", many: "h-[280px] sm:h-[340px]", single: "max-h-[480px]" },
      comment: { pair: "h-[150px] sm:h-[180px]", many: "h-[180px] sm:h-[220px]", single: "max-h-[280px]" },
      message: { pair: "h-[110px] sm:h-[130px]", many: "h-[130px] sm:h-[160px]", single: "max-h-[200px]" },
    };

    it.each(["post", "comment", "message"] as const)(
      "uses the %s heights",
      (density) => {
        const pair = render(<RichContent html="" images={img(2)} density={density} />);
        expect(gallery().className).toContain(heights[density].pair);
        pair.unmount();

        const many = render(<RichContent html="" images={img(4)} density={density} />);
        expect(gallery().className).toContain(heights[density].many);
        many.unmount();

        render(<RichContent html="" images={img(1)} density={density} />);
        expect(gallery().querySelector("img")!.className).toContain(
          heights[density].single
        );
      }
    );

    it("gives every density a distinct multi-image height", () => {
      const seen = new Set<string>();
      for (const density of ["post", "comment", "message"] as const) {
        const view = render(<RichContent html="" images={img(3)} density={density} />);
        seen.add(gallery().className);
        view.unmount();
      }
      expect(seen.size).toBe(3);
    });

    it("defaults to the post density", () => {
      render(<RichContent html="" images={img(2)} />);
      expect(gallery().className).toContain("h-[240px] sm:h-[300px]");
    });
  });

  describe("clicking", () => {
    it("calls onImageClick with the clicked index", () => {
      const onImageClick = vi.fn();
      render(<RichContent html="" images={img(3)} onImageClick={onImageClick} />);

      fireEvent.click(screen.getByLabelText("Vis billede 3"));
      expect(onImageClick).toHaveBeenCalledTimes(1);
      expect(onImageClick).toHaveBeenCalledWith(2);

      fireEvent.click(screen.getByLabelText("Vis billede 1"));
      expect(onImageClick).toHaveBeenLastCalledWith(0);
    });

    it("reports the overlay cell as index 3, not as the last image", () => {
      const onImageClick = vi.fn();
      render(<RichContent html="" images={img(9)} onImageClick={onImageClick} />);

      fireEvent.click(screen.getByLabelText("Vis billede 4"));
      expect(onImageClick).toHaveBeenCalledWith(3);
    });

    it("renders non-interactive cells when onImageClick is omitted", () => {
      render(<RichContent html="" images={img(2)} />);

      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(gallery().children[0].tagName).toBe("DIV");
      expect(gallery().children[0].className).not.toContain("cursor-pointer");
    });
  });

  describe("empty cases", () => {
    it("renders nothing for empty HTML and no images", () => {
      const { container } = render(<RichContent html="" />);
      expect(container.innerHTML).toBe("");
    });

    it("renders nothing for null HTML", () => {
      const { container } = render(<RichContent html={null} />);
      expect(container.innerHTML).toBe("");
    });

    it("renders no gallery when images is an empty array", () => {
      render(<RichContent html="<p>Hej</p>" images={[]} />);
      expect(screen.queryByTestId("rich-content-gallery")).toBeNull();
    });

    it("renders no empty prose container when the body is only an image", () => {
      const { container } = render(
        <RichContent className={PROSE} html='<p><img src="https://cdn.example.com/a.jpg"></p>' />
      );

      expect(body(container)).toBeNull();
      expect(gallery().querySelectorAll("img")).toHaveLength(1);
    });
  });

  /**
   * OSO-606. jsdom lays nothing out, so the clamp itself cannot be watched
   * working — what is asserted is the decision: which bodies get folded, on
   * which surfaces, and what the button does to them.
   */
  describe("folding a long body", () => {
    const LONG = `<p>${"ord ".repeat(400)}</p>`;
    const SHORT = "<p>Kort og godt.</p>";

    function isFolded(container: HTMLElement) {
      return body(container)!.className.includes("line-clamp");
    }

    /**
     * OSO-668: the button is offered only when the clamp CUT something, which is
     * a measurement. jsdom lays nothing out and answers 0/0 to it — honestly
     * "nothing is clipped", which is the bug's own case and needs no help. The
     * other case does: this states the one fact the browser would have computed,
     * that the clamped body is taller than its box. What the component decides
     * from it is still the real code.
     */
    function stateThatTheClampCuts() {
      Object.defineProperties(HTMLElement.prototype, {
        scrollHeight: { configurable: true, get: () => 400 },
        clientHeight: { configurable: true, get: () => 100 },
      });
    }

    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    });

    it("folds a long body and offers Vis mere", () => {
      stateThatTheClampCuts();
      const { container } = render(
        <RichContent className={PROSE} html={LONG} collapsible />
      );

      expect(isFolded(container)).toBe(true);
      expect(screen.getByRole("button", { name: "Vis mere" })).toBeInTheDocument();
    });

    /**
     * The reported bug: a body long enough in CHARACTERS, in a column wide
     * enough that `line-clamp` cuts nothing — a button with nothing behind it,
     * which did nothing visible when pressed.
     */
    it("offers no Vis mere when the clamp cuts nothing", () => {
      const { container } = render(
        <RichContent className={PROSE} html={LONG} collapsible />
      );

      expect(isFolded(container)).toBe(true);
      expect(screen.queryByRole("button", { name: "Vis mere" })).toBeNull();
    });

    it("unfolds it again, both ways", () => {
      stateThatTheClampCuts();
      const { container } = render(
        <RichContent className={PROSE} html={LONG} collapsible />
      );

      fireEvent.click(screen.getByRole("button", { name: "Vis mere" }));
      expect(isFolded(container)).toBe(false);

      // Unfolded, nothing is clipped any more — the way back must not go too.
      fireEvent.click(screen.getByRole("button", { name: "Vis mindre" }));
      expect(isFolded(container)).toBe(true);
    });

    it("leaves a short body alone", () => {
      const { container } = render(
        <RichContent className={PROSE} html={SHORT} collapsible />
      );

      expect(isFolded(container)).toBe(false);
      expect(screen.queryByRole("button", { name: "Vis mere" })).toBeNull();
    });

    /** The post's own page passes nothing — you opened it to read it. */
    it("folds nothing at all unless the surface asks", () => {
      const { container } = render(<RichContent className={PROSE} html={LONG} />);

      expect(isFolded(container)).toBe(false);
      expect(screen.queryByRole("button", { name: "Vis mere" })).toBeNull();
    });

    /** A comment gets less room than a post, so it folds sooner. */
    it("folds a comment at a lower threshold than a post", () => {
      const middling = `<p>${"ord ".repeat(150)}</p>`;

      const post = render(<RichContent className={PROSE} html={middling} collapsible />);
      expect(isFolded(post.container)).toBe(false);
      post.unmount();

      const comment = render(
        <RichContent className={PROSE} html={middling} collapsible density="comment" />
      );
      expect(isFolded(comment.container)).toBe(true);
    });

    /**
     * Only the WRITTEN body folds. A photo behind a "Vis mere" is a photo
     * nobody sees, so the gallery is drawn whether or not the text is.
     */
    it("draws the pictures either way", () => {
      stateThatTheClampCuts();
      render(<RichContent className={PROSE} html={LONG} images={img(2)} collapsible />);

      expect(gallery().querySelectorAll("img")).toHaveLength(2);
      expect(screen.getByRole("button", { name: "Vis mere" })).toBeInTheDocument();
    });

    /**
     * The length is taken from what is LEFT after the strip passes — a post
     * that is one big picture and four words is not a long post.
     */
    it("does not count stripped-out markup as body text", () => {
      const oneBigImage = '<p><img src="https://cdn.example.com/a.jpg"></p><p>Fire ord her.</p>';
      const { container } = render(
        <RichContent className={PROSE} html={oneBigImage} collapsible />
      );

      expect(isFolded(container)).toBe(false);
    });
  });
});

describe("RichContent and a picture's description (OSO-1339)", () => {
  it("names the picture's button with it, and keeps today's name without one", () => {
    render(
      <RichContent
        html=""
        images={["https://x/a.jpg", "https://x/b.jpg"]}
        gridImages={["https://x/a-grid.jpg", "https://x/b-grid.jpg"]}
        gridAlts={["En kat i et vindue", null]}
        onImageClick={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Vis billede 1: En kat i et vindue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vis billede 2" })).toBeInTheDocument();
  });

  it("is the picture's alt when nothing opens it", () => {
    const { container } = render(
      <RichContent html="" images={["https://x/a.jpg"]} gridImages={["https://x/a-grid.jpg"]} gridAlts={["En kat"]} />,
    );
    expect(container.querySelector("img")).toHaveAttribute("alt", "En kat");
  });
});
