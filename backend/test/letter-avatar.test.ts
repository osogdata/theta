import { describe, expect, it } from "vitest";
import { avatarObject, faceToken } from "../src/http/serialize.ts";
import { conversationAvatar } from "../src/modules/dms/serialize.ts";
import {
  colourIndexFor,
  glyphFor,
  LETTER_AVATAR_ALPHABET,
  LETTER_AVATAR_COLOURS,
} from "../src/modules/uploads/letter-avatar.ts";

/**
 * ONE RENDERER, THE CLIENTS' LOOK (OSO-949). The server draws every letter
 * avatar now, and the web and the app show its PNG instead of their own
 * initials — so a member's colour must be the one those clients drew. The
 * oracle below is `next-app/components/ui/Avatar.tsx`'s `getColor` and
 * `COLORS`, COPIED (the app's `letterColor` was the same function), so a
 * change to the server's copy that drifts from what members have seen fails
 * here rather than repainting everybody.
 */
const WEB_COLORS = [
  "bg-red-500", "bg-orange-500", "bg-amber-500", "bg-emerald-500",
  "bg-teal-500", "bg-cyan-500", "bg-blue-500", "bg-indigo-500",
  "bg-violet-500", "bg-purple-500", "bg-pink-500", "bg-rose-500",
];
function getColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return WEB_COLORS[Math.abs(hash) % WEB_COLORS.length]!;
}
/** Tailwind v3/v4's *-500 hexes, in the web's order. */
const TAILWIND_500: Record<string, string> = {
  "bg-red-500": "#ef4444", "bg-orange-500": "#f97316", "bg-amber-500": "#f59e0b",
  "bg-emerald-500": "#10b981", "bg-teal-500": "#14b8a6", "bg-cyan-500": "#06b6d4",
  "bg-blue-500": "#3b82f6", "bg-indigo-500": "#6366f1", "bg-violet-500": "#8b5cf6",
  "bg-purple-500": "#a855f7", "bg-pink-500": "#ec4899", "bg-rose-500": "#f43f5e",
};

describe("letter avatars in the clients' scheme", () => {
  it("picks the colour the web's getColor picked, for every kind of name", () => {
    const names = [
      "", "Niels", "Mette Frederiksen", "Søren Kierkegaard", "Bruger 42",
      "Åse", "Ülla", "Жанна", "李雷", "a very long name ".repeat(40),
      "🙂 smiley", "Anonym",
    ];
    for (let i = 0; i < 500; i += 1) names.push(`Person ${i} ${String.fromCharCode(65 + (i % 26))}`);
    for (const name of names) {
      expect(LETTER_AVATAR_COLOURS[colourIndexFor(name)], name).toBe(TAILWIND_500[getColor(name)]);
    }
  });

  it("draws the first letter of the name, upper-cased, as the clients did", () => {
    expect(glyphFor("niels")).toBe("N");
    expect(glyphFor("  øjvind")).toBe("Ø");
    expect(glyphFor("7even")).toBe("7");
    // In the alphabet itself, so drawn as itself.
    expect(glyphFor("ülla")).toBe("Ü");
    expect(glyphFor("Łukasz")).toBe("Ł");
  });

  it("falls back to the NFD base letter, then to ?", () => {
    // Not in the alphabet, but decomposes to a letter that is.
    expect(LETTER_AVATAR_ALPHABET.has("Ǖ")).toBe(false);
    expect(glyphFor("ǖber")).toBe("U");
    expect(glyphFor("Ṡara")).toBe("S");
    // No base letter in the font at all.
    expect(glyphFor("Жанна")).toBe("?");
    expect(glyphFor("李雷")).toBe("?");
    // `ß` upper-cases to `SS`; the clients drew that, the server its first S.
    expect(glyphFor("ßa")).toBe("S");
    expect(glyphFor("")).toBe("?");
  });

  it("puts the name's glyph and colour in a pictureless member's URLs", () => {
    const colour = colourIndexFor("Mette");
    expect(avatarObject({ name: "Mette", avatarUploadId: null })).toEqual({
      small: `/api/v1/media/letter-avatars/M/${colour}/48.png`,
      medium: `/api/v1/media/letter-avatars/M/${colour}/96.png`,
      large: `/api/v1/media/letter-avatars/M/${colour}/256.png`,
    });
    expect(avatarObject({ name: "Жанна", avatarUploadId: null }).small).toMatch(
      /^\/api\/v1\/media\/letter-avatars\/%3F\/\d+\/48\.png$/,
    );
  });

  it("tokens a face as its upload id, or its letter and colour", () => {
    expect(faceToken({ name: "Mette", avatarUploadId: 512 })).toBe("512");
    expect(faceToken({ name: "Mette", avatarUploadId: null })).toBe(`M.${colourIndexFor("Mette")}`);
  });
});

describe("conversationAvatar — the face as the viewer's inbox shows it", () => {
  const ME = 1;
  const user = (id: number, name: string, avatarUploadId: number | null = null) => ({
    id, name, avatarUploadId, isBot: false,
  });
  const seat = (u: ReturnType<typeof user>, state = "active") => ({ user: u, state });
  type View = Parameters<typeof conversationAvatar>[0];
  const view = (seats: ReturnType<typeof seat>[], former: ReturnType<typeof seat>[] = []) =>
    ({ seats, formerSeats: former, isGroup: seats.length > 2 }) as unknown as View;

  const me = user(ME, "Mig", 9);
  const bo = user(2, "Bo", 77);
  const cy = user(3, "Cy");
  const di = user(4, "Di");

  it("is the other person's own avatar in a 1:1, for each side", () => {
    const v = view([seat(me), seat(bo)]);
    expect(conversationAvatar(v, ME)).toEqual(avatarObject({ name: "Bo", avatarUploadId: 77 }));
    expect(conversationAvatar(v, 2)).toEqual(avatarObject({ name: "Mig", avatarUploadId: 9 }));
  });

  it("is a composite of the first two OTHER people in a group, front first", () => {
    const small = conversationAvatar(view([seat(me), seat(bo), seat(cy), seat(di)]), ME).small;
    expect(small).toMatch(
      new RegExp(`^/api/v1/media/group-avatars/77/C\\.${colourIndexFor("Cy")}/48\\.png\\?sig=`),
    );
    // Bo sees Mig and Cy — per viewer, like the title.
    const bos = conversationAvatar(view([seat(me), seat(bo), seat(cy), seat(di)]), 2).small;
    expect(bos).toMatch(/\/group-avatars\/9\/C\.\d+\/48\.png/);
  });

  it("falls back to whoever left once nobody else is here, and to your own when nobody ever was", () => {
    expect(conversationAvatar(view([seat(me)], [seat(bo, "left")]), ME)).toEqual(
      avatarObject({ name: "Bo", avatarUploadId: 77 }),
    );
    // A note to yourself wears your face.
    expect(conversationAvatar(view([seat(me)]), ME)).toEqual(
      avatarObject({ name: "Mig", avatarUploadId: 9 }),
    );
  });
});
