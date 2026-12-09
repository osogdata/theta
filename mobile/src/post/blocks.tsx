import { Image as ExpoImage } from "expo-image";
import * as WebBrowser from "expo-web-browser";
import { Fragment, useState, type ReactNode } from "react";
import { Image, Linking, PixelRatio, Platform, Pressable, Text as RNText, StyleSheet, View, type TextStyle } from "react-native";

import { THETA_URL } from "../config";
import { mediaUrl } from "../ui/Avatar";
import type { Theme } from "../ui/theme";
import { interFace, Text } from "../ui/Text";
import { getLook } from "../settings/appearance";
import { sameLinkTarget } from "../../../next-app/lib/linkDetect";
import { isBareLink, shortLinkText, stripTrackers } from "../../../next-app/lib/linkText";
import { isOwnImageSrc } from "../../../next-app/lib/ownImage";
import { externalUrl, ownPath } from "./links";
import type { Block, Inline } from "./types";
import { useT } from "../i18n";
import m from "../i18n/messages/post";

export { plainText } from "./plainText";

/**
 * The body as a native Text tree, from `bodyBlocks` (spec §3.1).
 *
 * The client rule is the spec's: draw what we know, skip what we do not — and
 * a node we do not know that has `content`/`blocks` still gets its children's
 * text drawn, so a new wrapper type degrades to plain text instead of a hole.
 * Nothing here throws on an unexpected shape.
 *
 * Nested spans are react-native's own `Text`, not src/ui/Text: ours maps a
 * weight to an Inter FILE and so would reset a link inside bold back to the
 * body face. RN's nested Text inherits the parent's family instead.
 */

export type BodyLinks = {
  /** A path on this Theta instance (`/grupper/…`) — the screen decides native vs web. */
  onOpenPath: (path: string) => void;
  onOpenProfile: (userId: number) => void;
};

export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });
export const BODY_SIZE = 16;
export const BODY_LINE = 23;

/** Own-origin paths go to the screen (see links.ts for what counts), http(s) to the in-app browser. */
export function openLink(href: string, onOpenPath: (path: string) => void) {
  const path = ownPath(href, THETA_URL);
  if (path) return onOpenPath(path);
  const external = externalUrl(href, THETA_URL);
  if (external) WebBrowser.openBrowserAsync(external).catch(() => {});
  else if (/^(mailto|tel):/i.test(href)) Linking.openURL(href).catch(() => {});
}

/**
 * `weight` and `italic` are what a span inherits: a heading or `strong` sets
 * the weight, `em` the slant. Every span that changes either names its whole
 * face through `interFace` (src/ui/Text.tsx), which knows how each platform
 * finds the file for that weight and slant.
 */
type Ctx = { t: Theme; links: BodyLinks; selectable: boolean; weight: TextStyle["fontWeight"]; italic: boolean };

/** Headings and `strong`. */
const STRONG = "600";

function inlines(nodes: Inline[] | undefined, ctx: Ctx): ReactNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n, i) => <Fragment key={i}>{inline(n, ctx)}</Fragment>);
}

function inline(n: Inline, ctx: Ctx): ReactNode {
  const { t, links } = ctx;
  switch (n.type) {
    case "text":
      return n.text;
    case "strong":
      return <RNText style={interFace(STRONG, ctx.italic)}>{inlines(n.content, { ...ctx, weight: STRONG })}</RNText>;
    case "em":
      return (
        <RNText style={interFace(ctx.weight, true)}>
          {inlines(n.content, { ...ctx, italic: true })}
        </RNText>
      );
    case "strike":
      return <RNText style={{ textDecorationLine: "line-through" }}>{inlines(n.content, ctx)}</RNText>;
    case "underline":
      return <RNText style={{ textDecorationLine: "underline" }}>{inlines(n.content, ctx)}</RNText>;
    case "code":
      // Upright even inside emphasis: code is code. Through `Text`, so it takes Udseende's size (its monospace face is kept).
      return <Text style={[styles.inlineCode, { backgroundColor: t.fill }]}>{n.text}</Text>;
    case "link": {
      // A pasted address reads short, and goes without its trackers (OSO-1675, the web's `tidyBodyLinks`).
      const bare = isBareLinkNode(n);
      return (
        // Underlined in every look, so a link is not told by its colour alone (WCAG 1.4.1).
        <RNText style={{ color: t.primary, textDecorationLine: "underline" }} onPress={() => openLink(stripTrackers(n.href), links.onOpenPath)} accessibilityRole="link">
          {bare ? shortLinkText(n.href) : inlines(n.content, ctx)}
        </RNText>
      );
    }
    case "mention": {
      const id = n.userId;
      // The name's spaces do not break (OSO-1287): iOS tints a space a line
      // ends on out to the line's edge, so "@Jakob Ørum" broken before
      // "Lindholm" lit up the empty end of its line. The name moves to the
      // next line whole instead.
      return (
        <RNText
          style={[{ color: t.primary, backgroundColor: t.primaryMuted }, interFace("500", ctx.italic)]}
          onPress={id != null ? () => links.onOpenProfile(id) : undefined}
          accessibilityRole={id != null ? "link" : undefined}
        >
          @{n.name.replace(/ /g, "\u00a0")}
        </RNText>
      );
    }
    case "emoji": {
      // Sized to the text it sits in, Dynamic Type included (capped with the body).
      const size = Math.round(BODY_SIZE * 1.25 * Math.min(PixelRatio.getFontScale(), 2) * getLook().scale);
      return <Image accessibilityIgnoresInvertColors source={{ uri: mediaUrl(n.url)! }} style={{ width: size, height: size }} accessibilityLabel={`:${n.shortcode}:`} />;
    }
    case "break":
      return "\n";
    default: {
      const u = n as { content?: Inline[]; text?: unknown };
      return Array.isArray(u.content) ? inlines(u.content, ctx) : typeof u.text === "string" ? u.text : null;
    }
  }
}

const HEADING: Record<number, TextStyle> = {
  1: { fontSize: 22, lineHeight: 28 },
  2: { fontSize: 19, lineHeight: 25 },
  3: { fontSize: 17, lineHeight: 23 },
};

function blocks(list: Block[] | undefined, ctx: Ctx, base: TextStyle): ReactNode[] {
  if (!Array.isArray(list)) return [];
  return list.map((b, i) => <Fragment key={i}>{block(b, ctx, base)}</Fragment>);
}

function block(b: Block, ctx: Ctx, base: TextStyle): ReactNode {
  const { t, selectable } = ctx;
  switch (b.type) {
    case "paragraph":
      return (
        <Text style={base} selectable={selectable}>
          {inlines(b.content, ctx)}
        </Text>
      );
    case "heading":
      return (
        <Text style={[base, HEADING[b.level] ?? HEADING[3], { fontWeight: STRONG, color: t.text }]} selectable={selectable} accessibilityRole="header">
          {inlines(b.content, { ...ctx, weight: STRONG })}
        </Text>
      );
    case "list":
      return (
        <View style={styles.list}>
          {(b.items ?? []).map((item, i) => (
            <View key={i} style={styles.item}>
              <Text style={[base, styles.marker]}>{b.ordered ? `${(b.start ?? 1) + i}.` : "•"}</Text>
              <View style={styles.itemBody}>{blocks(item, ctx, base)}</View>
            </View>
          ))}
        </View>
      );
    case "blockquote":
      return <View style={[styles.quote, { borderLeftColor: t.surface2 }]}>{blocks(b.blocks, ctx, { ...base, color: t.muted })}</View>;
    case "code":
      return (
        <View style={[styles.codeBlock, { backgroundColor: t.fill }]}>
          <Text style={[styles.codeText, { color: t.text }]} selectable={selectable}>
            {b.text}
          </Text>
        </View>
      );
    case "rule":
      return <View style={[styles.rule, { backgroundColor: t.surface2 }]} />;
    case "image":
      // A picture on another host is never loaded (OSO-2213): it is a link to
      // it, as on the web (next-app/lib/ownImage.ts) and as the server writes it.
      if (!isOwnImageSrc(b.src ?? "", THETA_URL)) {
        const words: Inline = { type: "text", text: b.alt || b.src };
        return block({ type: "paragraph", content: [{ type: "link", href: b.href ?? b.src, content: [words] }] }, ctx, base);
      }
      return <BodyImage block={b} ctx={ctx} />;
    default: {
      const u = b as { content?: Inline[]; blocks?: Block[] };
      if (Array.isArray(u.blocks)) return blocks(u.blocks, ctx, base);
      if (Array.isArray(u.content)) return <Text style={base} selectable={selectable}>{inlines(u.content, ctx)}</Text>;
      return null;
    }
  }
}

/**
 * Each body picture's own ratio, once seen — so a card scrolled back into a
 * list does not jump. Oldest-first, capped; emptied on sign-out.
 */
const ratios = new Map<string, number>();
const RATIOS_KEPT = 500;

function rememberRatio(uri: string, r: number) {
  ratios.delete(uri); // re-inserted: now the newest
  ratios.set(uri, r);
  if (ratios.size > RATIOS_KEPT) ratios.delete(ratios.keys().next().value!);
}

/** Signed out (src/cache.ts `forgetEverything`): what the last reader's bodies held is theirs. */
export function forgetImageRatios() {
  ratios.clear();
}

/**
 * An image in the body. Blocks carry no size, so the frame starts at 4:3 (or
 * the ratio this picture had before) and takes its own once it has loaded.
 * `href` makes it a link: the picture was the content of one (a clickable image).
 */
function BodyImage({ block, ctx }: { block: Extract<Block, { type: "image" }>; ctx: Ctx }) {
  const uri = mediaUrl(block.src);
  const [seen, setSeen] = useState<{ uri: string; ratio: number } | null>(null);
  const tm = useT(m);
  if (!uri) return null;
  // Its own loaded ratio while it is this picture (the cache may evict it);
  // a new `src` on this instance starts from the cache.
  const ratio = seen?.uri === uri ? seen.ratio : (ratios.get(uri) ?? 4 / 3);
  const image = (
    // The fill around a narrow picture is the theme's, so it sits outside the
    // picture that Smart Invert keeps as it is (ui/KeepColours).
    <View style={[styles.image, { aspectRatio: ratio, backgroundColor: ctx.t.fill }]}>
      <ExpoImage
        accessibilityIgnoresInvertColors
        source={{ uri }}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        onLoad={(e) => {
          if (!e.source.width || !e.source.height) return;
          const r = e.source.width / e.source.height;
          rememberRatio(uri, r);
          setSeen((s) => (s?.uri === uri && s.ratio === r ? s : { uri, ratio: r }));
        }}
        accessibilityLabel={block.alt || tm.image}
      />
    </View>
  );
  const href = block.href;
  if (!href) return image;
  return (
    <Pressable onPress={() => openLink(href, ctx.links.onOpenPath)} accessibilityRole="link" accessibilityLabel={block.alt || tm.image}>
      {image}
    </Pressable>
  );
}

type LinkNode = Extract<Inline, { type: "link" }>;

/** The link's text is just its address: the author pasted it, so it may be shortened or hidden. */
function isBareLinkNode(n: LinkNode): boolean {
  const only = n.content?.length === 1 ? n.content[0] : null;
  return only?.type === "text" && isBareLink(only.text, n.href);
}

/**
 * The body without `href` when that link is bare and the last thing in it:
 * its card under the body is then the link, and the address was the same
 * thing twice (OSO-1675, the web's `tidyBodyLinks`). Only a top-level
 * paragraph's last link; a paragraph left empty goes too.
 */
export function withoutTrailingLink(list: Block[], href: string | null): Block[] {
  const last = list[list.length - 1];
  if (!href || last?.type !== "paragraph" || !Array.isArray(last.content)) return list;
  const content = [...last.content];
  const blank = (n: Inline | undefined) => n?.type === "break" || (n?.type === "text" && !n.text.trim());
  while (blank(content[content.length - 1])) content.pop();
  const link = content[content.length - 1];
  if (link?.type !== "link" || !isBareLinkNode(link) || !sameLinkTarget(stripTrackers(link.href), stripTrackers(href))) return list;
  content.pop();
  while (blank(content[content.length - 1])) content.pop();
  const tail = content[content.length - 1];
  if (tail?.type === "text") content[content.length - 1] = { ...tail, text: tail.text.trimEnd() };
  return content.length ? [...list.slice(0, -1), { ...last, content }] : list.slice(0, -1);
}

/**
 * A body. `blocks` null → `fallback` (the excerpt, or a comment's text) as one
 * plain paragraph: what a row from before OSO-777's backfill shows. `hideLink`:
 * the link whose card is drawn under the body (`withoutTrailingLink`).
 */
export function BlockBody({
  blocks: all,
  fallback,
  t,
  links,
  selectable = false,
  color,
  hideLink = null,
}: {
  blocks: Block[] | null | undefined;
  fallback: string;
  t: Theme;
  links: BodyLinks;
  selectable?: boolean;
  color?: string;
  hideLink?: string | null;
}) {
  const list = Array.isArray(all) ? withoutTrailingLink(all, hideLink) : all;
  const ctx: Ctx = { t, links, selectable, weight: undefined, italic: false };
  const base: TextStyle = { fontSize: BODY_SIZE, lineHeight: BODY_LINE, color: color ?? t.text };
  if (!Array.isArray(list)) {
    return fallback ? (
      <Text style={base} selectable={selectable}>
        {fallback}
      </Text>
    ) : null;
  }
  return <View style={styles.body}>{blocks(list, ctx, base)}</View>;
}

// ---------------------------------------------------------------------------
// Reading a body (its text: plainText.ts)

/** An absolute http(s) link, once. */
function addLink(out: string[], href: string | undefined) {
  if (href && /^https?:\/\//i.test(href) && !out.includes(href)) out.push(href);
}

function linksIn(list: Block[] | undefined, out: string[]) {
  for (const b of list ?? []) {
    const u = b as { type: string; href?: string; content?: Inline[]; blocks?: Block[]; items?: Block[][] };
    // A linked picture is a link, as its <a> is on the web's html path.
    if (u.type === "image") addLink(out, u.href);
    inlineLinks(u.content, out);
    linksIn(u.blocks, out);
    for (const item of u.items ?? []) linksIn(item, out);
  }
  return out;
}

function inlineLinks(nodes: Inline[] | undefined, out: string[]) {
  for (const n of nodes ?? []) {
    if (n.type === "link") addLink(out, n.href);
    inlineLinks((n as { content?: Inline[] }).content, out);
  }
}

/**
 * The body's absolute links, in order, once each — from the blocks, or (no
 * blocks yet) the html's anchors, skipping the renderer's own mention and
 * hashtag anchors like the web's `findFirstLinkInHtml`.
 */
export function bodyLinks(body: { bodyBlocks?: Block[] | null; bodyHtml: string }): string[] {
  if (Array.isArray(body.bodyBlocks)) return linksIn(body.bodyBlocks, []);
  const out: string[] = [];
  for (const m of body.bodyHtml.matchAll(/<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>/gi)) {
    const href = m[1].replace(/&amp;/g, "&"); // an attribute's value is the decoded text
    if (!/\bclass=["'][^"']*\b(mention|hashtag)\b/i.test(m[0]) && !out.includes(href)) out.push(href);
  }
  return out;
}

/** How many pictures the body itself holds (image blocks, at any depth). */
export function blockImages(list: Block[] | null | undefined): number {
  let n = 0;
  for (const b of list ?? []) {
    const u = b as { type: string; blocks?: Block[]; items?: Block[][] };
    if (u.type === "image") n++;
    n += blockImages(u.blocks) + (u.items ?? []).reduce((sum, item) => sum + blockImages(item), 0);
  }
  return n;
}

const YOUTUBE = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/i;

export function youtubeId(url: string | null): string | null {
  return url?.match(YOUTUBE)?.[1] ?? null;
}

/**
 * The link a body's preview card is for — a post's and a comment's alike, as
 * the web's `RichContent`: the first link that is not YouTube (those become
 * players), unless its author dismissed that card (OSO-568). Without its
 * trackers (OSO-1675).
 */
export function previewLink(links: string[], dismissed: string | null | undefined): string | null {
  const first = links.find((l) => !youtubeId(l)) ?? null;
  return first && !sameLinkTarget(first, dismissed) ? stripTrackers(first) : null;
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  inlineCode: { fontFamily: MONO, fontSize: 14, fontStyle: "normal", fontWeight: "normal" },
  list: { gap: 4 },
  item: { flexDirection: "row", gap: 6 },
  marker: { minWidth: 16, textAlign: "right" },
  itemBody: { flex: 1, gap: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 10, gap: 8 },
  codeBlock: { borderRadius: 8, padding: 10 },
  codeText: { fontFamily: MONO, fontSize: 13, lineHeight: 18 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  image: { width: "100%", maxHeight: 480, borderRadius: 8, overflow: "hidden" },
});
