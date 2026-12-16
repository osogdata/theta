// Turns raw Android screenshots (1080x2424) into the app pictures of the user
// guide, /om/brugervejledning (OSO-1719): crop, scale to 540 px wide, WebP.
// Also writes their manifest, app/om/brugervejledning/shots-app.json, with
// each picture's size and the ring (the one thing to tap) in the final
// picture's pixels. The page draws the ring; the picture has none. Run:
//
//   cd next-app && node scripts/guide-app-images.mjs <spec.json>
//
// The spec is a list of
//   { id, raw: "<png>", crop: [x,y,w,h], ring: [x,y,w,h] | null, hide?: [[x,y,w,h], …], alt, labels }
// with crop, ring and hide in raw-screenshot pixels. `hide` blurs: an
// invitation link or QR code is a working way into a test server's
// conversation, and the picture is published. Entries of the manifest not in
// the spec are kept. No image library: Chromium (Playwright) does the work.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const WIDTH = 540;
const PAD = 6; // around the ring, in final pixels
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "public/brugervejledning/app");
const manifestPath = resolve(root, "app/om/brugervejledning/shots-app.json");

const specPath = process.argv[2];
if (!specPath) throw new Error("usage: node scripts/guide-app-images.mjs <spec.json>");
const spec = JSON.parse(await readFile(specPath, "utf8"));
const manifest = JSON.parse(await readFile(manifestPath, "utf8").catch(() => "{}"));

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();

for (const shot of spec) {
  const [cx, cy, cw, ch] = shot.crop;
  const scale = WIDTH / cw;
  const w = WIDTH;
  const h = Math.round(ch * scale);
  const png = await readFile(resolve(dirname(specPath), shot.raw));
  const dataUrl = await page.evaluate(
    async ({ src, cx, cy, cw, ch, w, h, hide }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, cx, cy, cw, ch, 0, 0, w, h);
      // Blur, inside the box only: a pixelated QR code can still scan.
      for (const [hx, hy, hw, hh] of hide) {
        const k = w / cw;
        const [x, y, bw, bh] = [hx - cx, hy - cy, hw, hh].map((v) => Math.round(v * k));
        const copy = document.createElement("canvas");
        copy.width = bw;
        copy.height = bh;
        copy.getContext("2d").drawImage(canvas, x, y, bw, bh, 0, 0, bw, bh);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, bw, bh);
        ctx.clip();
        ctx.filter = "blur(9px)";
        ctx.drawImage(copy, x, y);
        ctx.drawImage(copy, x, y);
        ctx.restore();
      }
      return canvas.toDataURL("image/webp", 0.82);
    },
    { src: `data:image/png;base64,${png.toString("base64")}`, cx, cy, cw, ch, w, h, hide: shot.hide ?? [] },
  );
  const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
  await writeFile(resolve(outDir, `${shot.id}.webp`), bytes);

  let ring = null;
  if (shot.ring) {
    const [rx, ry, rw, rh] = shot.ring;
    const x0 = Math.max(0, Math.round((rx - cx) * scale) - PAD);
    const y0 = Math.max(0, Math.round((ry - cy) * scale) - PAD);
    const x1 = Math.min(w, Math.round((rx + rw - cx) * scale) + PAD);
    const y1 = Math.min(h, Math.round((ry + rh - cy) * scale) + PAD);
    ring = [x0, y0, x1 - x0, y1 - y0];
  }
  manifest[shot.id] = { w, h, ring, alt: shot.alt ?? "", labels: shot.labels ?? [] };
  console.log(`${shot.id}.webp ${w}x${h} ${(bytes.length / 1024).toFixed(1)} KB ring ${JSON.stringify(ring)}`);
}

await browser.close();
await mkdir(dirname(manifestPath), { recursive: true });
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
