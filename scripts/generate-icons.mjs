// Generates round app icons + favicon from the clean brand mark PNG.
// Usage: node scripts/generate-icons.mjs
import sharp from "sharp";
import { mkdirSync } from "node:fs";

const SRC = "public/brand/zaqone-mark-512.png";
const OUT = "public/brand";
mkdirSync(OUT, { recursive: true });

const BLUE = "#2563eb";

// --- 1. Find the bounding box of the symbol (the plane) in the source ----
// The source has the plane on top and "ZAQONE" text below. We want only
// the plane, so scan rows and find the gap between the plane and the text.
const meta = await sharp(SRC).metadata();
const { data, info } = await sharp(SRC)
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });

const W = info.width;
const H = info.height;
const alphaAt = (x, y) => data[(y * W + x) * 4 + 3];

// Per-row: does this row have any opaque pixel?
const rowHas = new Array(H).fill(false);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (alphaAt(x, y) > 40) {
      rowHas[y] = true;
      break;
    }
  }
}

// Find contiguous opaque bands (top→bottom). Band 0 = plane, band 1 = text.
const bands = [];
let start = -1;
for (let y = 0; y < H; y++) {
  if (rowHas[y] && start < 0) start = y;
  if (!rowHas[y] && start >= 0) {
    bands.push([start, y - 1]);
    start = -1;
  }
}
if (start >= 0) bands.push([start, H - 1]);
console.log("opaque bands (y ranges):", JSON.stringify(bands));

// Take the first band as the plane symbol. If there's only one band, use
// the top 62% (the mark's plane occupies roughly the upper portion).
let [top, bottom] = bands[0] ?? [0, H - 1];
if (bands.length === 1) bottom = Math.round(H * 0.62);

// Column extent within the plane band.
let left = W, right = 0;
for (let y = top; y <= bottom; y++) {
  for (let x = 0; x < W; x++) {
    if (alphaAt(x, y) > 40) {
      if (x < left) left = x;
      if (x > right) right = x;
      break;
    }
  }
  for (let x = W - 1; x >= 0; x--) {
    if (alphaAt(x, y) > 40) {
      if (x > right) right = x;
      break;
    }
  }
}
const pad = 8;
const crop = {
  left: Math.max(0, left - pad),
  top: Math.max(0, top - pad),
  width: Math.min(W, right - left + pad * 2),
  height: Math.min(H, bottom - top + pad * 2),
};
console.log("plane crop:", JSON.stringify(crop));

// Extract the plane as a transparent PNG (keep its original blue).
const planePng = await sharp(SRC).extract(crop).png().toBuffer();
const planeMeta = await sharp(planePng).metadata();
console.log("plane size:", planeMeta.width, "x", planeMeta.height);

// --- 2. Compose a round icon ---------------------------------------------
// A round blue disc with the plane rendered WHITE in the centre, with a
// safe-zone margin so iOS/Android circular masks never clip the plane.
async function roundIcon(size, { bg = BLUE, planeRatio = 0.58, pad = 0.08 } = {}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="${bg}"/>
  </svg>`;
  const disc = await sharp(Buffer.from(svg)).png().toBuffer();

  const inner = Math.round(size * (1 - pad * 2));
  const planeW = Math.round(inner * planeRatio);
  const plane = await sharp(planePng)
    .resize({ width: planeW, height: planeW, fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    // Tint white: use the plane as an alpha mask over solid white.
    .toBuffer();

  const whitePlane = await sharp({
    create: { width: planeW, height: planeW, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
  })
    .composite([{ input: plane, blend: "dest-in" }])
    .png()
    .toBuffer();

  // Re-tint: the plane is blue; make it white by compositing over white
  // using the plane's alpha as mask.
  const tinted = await sharp(whitePlane)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < tinted.data.length; i += 4) {
    tinted.data[i] = 255;
    tinted.data[i + 1] = 255;
    tinted.data[i + 2] = 255;
  }
  const whitePng = await sharp(tinted.data, { raw: { width: planeW, height: planeW, channels: 4 } })
    .png()
    .toBuffer();

  return sharp(disc)
    .composite([{ input: whitePng, gravity: "centre" }])
    .png()
    .toBuffer();
}

// --- 3. Write all sizes ----------------------------------------------------
const targets = [
  { file: "icon-512.png", size: 512, opts: {} },
  { file: "icon-256.png", size: 256, opts: {} },
  { file: "icon-192.png", size: 192, opts: {} },
  { file: "icon-180.png", size: 180, opts: {} }, // apple-touch-icon
  { file: "icon-64.png", size: 64, opts: { planeRatio: 0.62 } },
  { file: "icon-32.png", size: 32, opts: { planeRatio: 0.66 } },
  { file: "favicon-32.png", size: 32, opts: { planeRatio: 0.66 } },
  // Maskable: larger safe zone so Android's adaptive mask keeps the plane.
  { file: "icon-maskable-512.png", size: 512, opts: { pad: 0.2, planeRatio: 0.5 } },
];

for (const t of targets) {
  const buf = await roundIcon(t.size, t.opts);
  await sharp(buf).toFile(`${OUT}/${t.file}`);
  console.log("wrote", t.file, t.size);
}

// Apple touch icon must be a full-bleed square (iOS rounds it itself).
// Use the maskable composition but without transparency — a solid disc on
// a blue square reads as a full icon that iOS masks into a circle.
const appleBg = await sharp({
  create: { width: 180, height: 180, channels: 4, background: BLUE },
})
  .png()
  .toBuffer();
const applePlaneW = Math.round(180 * 0.5);
const applePlane = await sharp(planePng)
  .resize({ width: applePlaneW, height: applePlaneW, fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer();
const appleWhite = await sharp({
  create: { width: applePlaneW, height: applePlaneW, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
})
  .composite([{ input: applePlane, blend: "dest-in" }])
  .raw()
  .toBuffer({ resolveWithObject: true });
for (let i = 0; i < appleWhite.data.length; i += 4) {
  appleWhite.data[i] = 255;
  appleWhite.data[i + 1] = 255;
  appleWhite.data[i + 2] = 255;
}
const appleWhitePng = await sharp(appleWhite.data, {
  raw: { width: applePlaneW, height: applePlaneW, channels: 4 },
})
  .png()
  .toBuffer();
await sharp(appleBg)
  .composite([{ input: appleWhitePng, gravity: "centre" }])
  .png()
  .toFile("public/brand/apple-touch-icon.png");
console.log("wrote apple-touch-icon.png 180 (full-bleed)");

// Favicon ICO-like: also write a 32px to public root (already in list).
console.log("done");
