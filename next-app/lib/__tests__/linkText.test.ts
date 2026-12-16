import { describe, expect, it } from "vitest";
import { isBareLink, shortLinkText, stripTrackers, tidyBodyLinks } from "../linkText";

describe("stripTrackers", () => {
  it("drops every listed tracker and the bare '?' it leaves", () => {
    expect(stripTrackers("https://paulfwalsh.substack.com?utm_source=navbar&utm_medium=web")).toBe(
      "https://paulfwalsh.substack.com",
    );
    for (const key of ["fbclid", "gclid", "gbraid", "wbraid", "dclid", "msclkid", "mc_cid", "mc_eid", "igshid", "_hsenc", "_hsmi", "ttclid", "twclid", "yclid", "UTM_Campaign"]) {
      expect(stripTrackers(`https://dr.dk/a?${key}=x`)).toBe("https://dr.dk/a");
    }
  });

  it("keeps every other parameter, in its own spelling, and the fragment", () => {
    expect(stripTrackers("https://www.youtube.com/watch?v=abc&t=90&utm_source=x#top")).toBe(
      "https://www.youtube.com/watch?v=abc&t=90#top",
    );
    expect(stripTrackers("https://github.com/o/r?ref=main&fbclid=1")).toBe("https://github.com/o/r?ref=main");
    expect(stripTrackers("https://dr.dk/s?q=a%20b+c&gclid=1")).toBe("https://dr.dk/s?q=a%20b+c");
  });

  it("drops si on YouTube and Spotify only", () => {
    expect(stripTrackers("https://youtu.be/abc?si=xyz")).toBe("https://youtu.be/abc");
    expect(stripTrackers("https://open.spotify.com/track/1?si=xyz")).toBe("https://open.spotify.com/track/1");
    expect(stripTrackers("https://example.org/?si=1")).toBe("https://example.org/?si=1");
  });

  it("returns a link with nothing to strip, or no link at all, unchanged", () => {
    for (const s of ["https://dr.dk/?a=1&b=2", "https://dr.dk", "mailto:a@example.org?utm_source=x", "not a url"]) {
      expect(stripTrackers(s)).toBe(s);
    }
  });
});

describe("shortLinkText", () => {
  it("is host and path without scheme, www, query or trailing slash", () => {
    expect(shortLinkText("https://www.dr.dk/nyheder/?utm_source=x#a")).toBe("dr.dk/nyheder");
    expect(shortLinkText("https://paulfwalsh.substack.com?utm_source=navbar")).toBe("paulfwalsh.substack.com");
    expect(shortLinkText("https://dr.dk/%C3%A6bler")).toBe("dr.dk/æbler");
    expect(shortLinkText("https://æbler.dk/frugt")).toBe("æbler.dk/frugt");
  });

  it("cuts a long one to 40 characters with an ellipsis", () => {
    const out = shortLinkText("https://example.org/a/very/long/path/that/goes/on/and/on");
    expect(out).toHaveLength(40);
    expect(out.endsWith("…")).toBe(true);
  });

  it("never cuts the domain from its end, and hides no real host behind a user@", () => {
    const long = shortLinkText("https://paypal.com.secure-login-verification-center.evil.example/x");
    expect(long.startsWith("…")).toBe(true);
    expect(long.endsWith("center.evil.example…")).toBe(true);
    expect(shortLinkText("https://paypal.com.secure-login.evil.example/a/very/long/path")).toBe(
      "paypal.com.secure-login.evil.example/a/…",
    );
    expect(shortLinkText("https://dr.dk.login@evil.example/a")).toBe("evil.example/a");
  });

  it("draws no direction overrides", () => {
    expect(shortLinkText("https://dr.dk/a%E2%80%AEtxt.exe")).toBe("dr.dk/atxt.exe");
  });

  it("leaves what it cannot read alone", () => {
    expect(shortLinkText("mailto:a@example.org")).toBe("mailto:a@example.org");
    expect(shortLinkText("nonsense")).toBe("nonsense");
  });
});

describe("isBareLink", () => {
  it("is true when the text is the address, however it is spelled", () => {
    expect(isBareLink("https://dr.dk/a", "https://dr.dk/a")).toBe(true);
    expect(isBareLink("www.dr.dk", "http://www.dr.dk")).toBe(true);
    expect(isBareLink("https://dr.dk/æbler", "https://dr.dk/%C3%A6bler")).toBe(true);
    expect(isBareLink("https://dr.dk/", "https://dr.dk")).toBe(true);
  });

  it("is false for words the author chose", () => {
    expect(isBareLink("læs her", "https://dr.dk")).toBe(false);
    expect(isBareLink("", "https://dr.dk")).toBe(false);
  });
});

describe("tidyBodyLinks", () => {
  const url = "https://paulfwalsh.substack.com?utm_source=navbar&utm_medium=web";
  const anchor = `<a href="${url.replace(/&/g, "&amp;")}" rel="nofollow">${url.replace(/&/g, "&amp;")}</a>`;

  it("hides a bare link that ends the body when its card is drawn", () => {
    expect(tidyBodyLinks(`<p>Her om Muse: ${anchor}</p>`, "https://paulfwalsh.substack.com")).toBe("<p>Her om Muse:</p>");
    expect(tidyBodyLinks(`<p>Se her</p><p>${anchor}</p>`, "https://paulfwalsh.substack.com")).toBe("<p>Se her</p>");
    expect(tidyBodyLinks(`<p>a<br>${anchor}<br></p>`, "https://paulfwalsh.substack.com")).toBe("<p>a</p>");
  });

  it("hides it only at the end of a plain paragraph, not in a list or a quote", () => {
    const hide = "https://paulfwalsh.substack.com";
    expect(tidyBodyLinks(`<ul><li>a</li><li>${anchor}</li></ul>`, hide)).toContain("paulfwalsh.substack.com</a>");
    expect(tidyBodyLinks(`<blockquote><p>${anchor}</p></blockquote>`, hide)).toContain("paulfwalsh.substack.com</a>");
  });

  it("does not read a $ in the url as a replacement pattern", () => {
    const html = `<p><a href="https://x.com/$&#39;?utm_source=1" title="a/onmouseover=alert(1)//">x</a></p>`;
    expect(tidyBodyLinks(html, null)).toBe(`<p><a href="https://x.com/$&#39;" title="a/onmouseover=alert(1)//">x</a></p>`);
    expect(tidyBodyLinks('<p><a href="https://x.com/$$?utm_source=1">x</a></p>', null)).toBe('<p><a href="https://x.com/$$">x</a></p>');
  });

  it("keeps it, short and without trackers, mid-sentence or with no card", () => {
    const short = '<a href="https://paulfwalsh.substack.com" rel="nofollow">paulfwalsh.substack.com</a>';
    expect(tidyBodyLinks(`<p>Læs ${anchor} i dag</p>`, "https://paulfwalsh.substack.com")).toBe(`<p>Læs ${short} i dag</p>`);
    expect(tidyBodyLinks(`<p>Her: ${anchor}</p>`, null)).toBe(`<p>Her: ${short}</p>`);
  });

  it("never hides a link with the author's own words, only cleans its href", () => {
    expect(tidyBodyLinks(`<p>Se <a href="${url.replace(/&/g, "&amp;")}">artiklen</a></p>`, url)).toBe(
      '<p>Se <a href="https://paulfwalsh.substack.com">artiklen</a></p>',
    );
  });

  it("leaves mentions, hashtags and relative links alone", () => {
    const html = '<p><a href="/profil/1" class="mention" data-user-id="1">@Ann</a> <a class="hashtag" href="https://x.dk/?utm_source=a">#a</a></p>';
    expect(tidyBodyLinks(html, null)).toBe(html);
  });
});
