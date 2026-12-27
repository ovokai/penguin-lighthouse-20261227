// One Image: The Penguin on the Night Shift at the Tiny Lighthouse
// Pure-stdlib raster drawing: no dependencies, deterministic output.
//
// Step 1: a tiny software canvas rendered at 2x and box-downsampled,
//         which gives smooth anti-aliased edges for every shape.
// Step 2: a minimal PNG encoder (CRC32 + zlib deflate from node:zlib).
// Step 3: night sky, stars, crescent moon and a dark sea with waves.
// Step 4: the tiny lighthouse on its rock, warm lamp and sweeping beam.
// Step 5: the hero penguin — nearly as tall as the lighthouse, scarf
//         flying, mug of something hot, yawning on the night shift.
// Step 6: the sleepy little boat following the beam home, plus Zzz's.
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join } from "node:path";

const OUT_W = 1024;
const OUT_H = 1024;
const SS = 2; // supersampling factor
const W = OUT_W * SS;
const H = OUT_H * SS;
const buf = new Float32Array(W * H * 3);

type RGB = [number, number, number];
const rgb = (hex: string): RGB => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

// Blend one supersampled pixel toward a colour.
function px(x: number, y: number, c: RGB, a: number) {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 3;
  buf[i] += (c[0] - buf[i]) * a;
  buf[i + 1] += (c[1] - buf[i + 1]) * a;
  buf[i + 2] += (c[2] - buf[i + 2]) * a;
}

// All shape helpers take coordinates in final-image (1024) space.
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1) {
  const x0 = Math.floor((cx - rx) * SS), x1 = Math.ceil((cx + rx) * SS);
  const y0 = Math.floor((cy - ry) * SS), y1 = Math.ceil((cy + ry) * SS);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x / SS - cx) / rx, dy = (y / SS - cy) / ry;
      if (dx * dx + dy * dy <= 1) px(x, y, c, a);
    }
  }
}
const circle = (cx: number, cy: number, r: number, c: RGB, a = 1) =>
  ellipse(cx, cy, r, r, c, a);

function rect(x: number, y: number, w: number, h: number, c: RGB, a = 1) {
  const x0 = Math.round(x * SS), x1 = Math.round((x + w) * SS);
  const y0 = Math.round(y * SS), y1 = Math.round((y + h) * SS);
  for (let yy = y0; yy < y1; yy++)
    for (let xx = x0; xx < x1; xx++) px(xx, yy, c, a);
}

// Rounded rectangle via four corner circles plus two slabs.
function rrect(x: number, y: number, w: number, h: number, r: number, c: RGB, a = 1) {
  rect(x + r, y, w - 2 * r, h, c, a);
  rect(x, y + r, w, h - 2 * r, c, a);
  circle(x + r, y + r, r, c, a);
  circle(x + w - r, y + r, r, c, a);
  circle(x + r, y + h - r, r, c, a);
  circle(x + w - r, y + h - r, r, c, a);
}

function poly(pts: [number, number][], c: RGB, a = 1) {
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const x0 = Math.floor(minX * SS), x1 = Math.ceil(maxX * SS);
  const y0 = Math.floor(minY * SS), y1 = Math.ceil(maxY * SS);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const X = x / SS, Y = y / SS;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > Y !== yj > Y && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi)
          inside = !inside;
      }
      if (inside) px(x, y, c, a);
    }
  }
}

// Thick rounded line (capsule) — flippers, ropes, wave strokes, Zzz's.
function line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a = 1) {
  const r = w / 2;
  const minX = Math.min(x1, x2) - r, maxX = Math.max(x1, x2) + r;
  const minY = Math.min(y1, y2) - r, maxY = Math.max(y1, y2) + r;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  for (let y = Math.floor(minY * SS); y <= Math.ceil(maxY * SS); y++) {
    for (let x = Math.floor(minX * SS); x <= Math.ceil(maxX * SS); x++) {
      const X = x / SS, Y = y / SS;
      let t = ((X - x1) * dx + (Y - y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const ex = X - (x1 + t * dx), ey = Y - (y1 + t * dy);
      if (ex * ex + ey * ey <= r * r) px(x, y, c, a);
    }
  }
}

// Deterministic pseudo-random for stars (same picture every run).
let seed = 20261227;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

// ---- PNG encoder (step 2) ----
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(data: Buffer): number {
  let c = -1;
  for (let i = 0; i < data.length; i++)
    c = (c >>> 8) ^ crcTable[(c ^ data[i]) & 0xff];
  return (c ^ -1) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(): Buffer {
  // Box-downsample the supersampled buffer to the final size.
  const raw = Buffer.alloc(OUT_H * (1 + OUT_W * 3));
  let o = 0;
  for (let y = 0; y < OUT_H; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < OUT_W; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let sy = 0; sy < SS; sy++)
          for (let sx = 0; sx < SS; sx++)
            sum += buf[((y * SS + sy) * W + x * SS + sx) * 3 + ch];
        raw[o++] = Math.max(0, Math.min(255, Math.round(sum / (SS * SS))));
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(OUT_W, 0);
  ihdr.writeUInt32BE(OUT_H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- Step 3: night sky, stars, moon, sea ----
function vGradient(y0: number, y1: number, stops: [number, RGB][]) {
  for (let y = Math.floor(y0 * SS); y < y1 * SS; y++) {
    const t = (y / SS - y0) / (y1 - y0);
    let a = stops[0], b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++)
      if (t >= stops[i][0] && t <= stops[i + 1][0]) { a = stops[i]; b = stops[i + 1]; }
    const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
    const c: RGB = [
      a[1][0] + (b[1][0] - a[1][0]) * f,
      a[1][1] + (b[1][1] - a[1][1]) * f,
      a[1][2] + (b[1][2] - a[1][2]) * f,
    ];
    for (let x = 0; x < W; x++) px(x, y, c, 1);
  }
}
vGradient(0, 665, [[0, rgb("#081630")], [0.55, rgb("#12325e")], [1, rgb("#2a5a7d")]]);
vGradient(665, 1024, [[0, rgb("#17456b")], [0.4, rgb("#0e2f4f")], [1, rgb("#061a30")]]);

for (let i = 0; i < 220; i++) {
  const x = rand() * 1024, y = rand() * 600, r = 0.8 + rand() * 2.1;
  circle(x, y, r, rgb("#ffffff"), 0.35 + rand() * 0.6);
  if (rand() > 0.92) { // a few four-point sparkles
    line(x - 9, y, x + 9, y, 2, rgb("#fff6d8"), 0.8);
    line(x, y - 9, x, y + 9, 2, rgb("#fff6d8"), 0.8);
  }
}
// Sleepy crescent moon, top right.
{
  const cx = 858, cy = 148, r = 64;
  for (let y = Math.floor((cy - r) * SS); y <= (cy + r) * SS; y++)
    for (let x = Math.floor((cx - r) * SS); x <= (cx + r) * SS; x++) {
      const X = x / SS, Y = y / SS;
      const dOuter = (X - cx) ** 2 + (Y - cy) ** 2 <= r * r;
      const dInner = (X - cx - 30) ** 2 + (Y - cy + 16) ** 2 <= (r - 9) ** 2;
      if (dOuter && !dInner) px(x, y, rgb("#f8e9ba"), 1);
    }
  // closed eye + cheek on the moon's face
  for (let i = 0; i < 12; i++) {
    const t0 = i / 12, t1 = (i + 1) / 12;
    line(822 + t0 * 30, 150 + Math.sin(t0 * Math.PI) * 8,
         822 + t1 * 30, 150 + Math.sin(t1 * Math.PI) * 8, 4, rgb("#8a6d2f"), 0.9);
  }
  circle(830, 178, 9, rgb("#f2b880"), 0.55);
}

// Sea wave strokes.
for (let row = 0; row < 9; row++) {
  const yBase = 700 + row * 38;
  for (let i = 0; i < 7; i++) {
    const x0 = rand() * 980, len = 40 + rand() * 90;
    for (let s = 0; s < 10; s++) {
      const t0 = s / 10, t1 = (s + 1) / 10;
      line(x0 + t0 * len, yBase + Math.sin(t0 * Math.PI * 2) * 4,
           x0 + t1 * len, yBase + Math.sin(t1 * Math.PI * 2) * 4,
           3.5, rgb("#7fb6d9"), 0.16 + rand() * 0.12);
    }
  }
}

// ---- Step 4: the tiny lighthouse, its lamp and beam ----
// Warm beam sweeping right, down toward the sleepy boat.
poly([[338, 312], [1024, 545], [1024, 845], [338, 362]], rgb("#ffd98a"), 0.15);
poly([[338, 322], [1024, 620], [1024, 790], [338, 355]], rgb("#ffe9b0"), 0.16);
// Shimmering reflection of the beam on the water.
for (let i = 0; i < 46; i++) {
  const y = 700 + rand() * 280;
  const x = 430 + rand() * 540 + (y - 700) * 0.25;
  line(x, y, x + 24 + rand() * 60, y, 4, rgb("#ffce7a"), 0.10 + rand() * 0.22);
}

// Rocky islet with a dusting of snow.
ellipse(375, 815, 330, 105, rgb("#22344a"));
poly([[70, 800], [180, 715], [330, 690], [520, 705], [665, 770], [690, 840],
      [560, 905], [220, 910], [85, 870]], rgb("#2c4258"));
ellipse(370, 722, 265, 42, rgb("#3a5875"));
ellipse(355, 708, 235, 30, rgb("#dfeef7"), 0.92); // snow cap
for (let i = 0; i < 26; i++) // rock speckles
  ellipse(110 + rand() * 520, 745 + rand() * 130, 6 + rand() * 16, 4 + rand() * 7,
          rgb("#1b2c40"), 0.35);

// Tower: tapered, red and white bands. It is barely taller than its keeper.
const towerL = (y: number) => 218 + (730 - y) * 0.085;
const towerR = (y: number) => 382 - (730 - y) * 0.085;
poly([[towerL(730), 730], [towerR(730), 730], [towerR(405), 405], [towerL(405), 405]],
     rgb("#f4ead8"));
for (const [y0, y1] of [[655, 730], [520, 590], [405, 455]] as [number, number][])
  poly([[towerL(y1), y1], [towerR(y1), y1], [towerR(y0), y0], [towerL(y0), y0]],
       rgb("#d64541"));
line(towerL(730), 730, towerL(405), 405, 5, rgb("#5b3a3a"), 0.55);
line(towerR(730), 730, towerR(405), 405, 5, rgb("#5b3a3a"), 0.55);
// Arched door and one warm round window.
rrect(272, 640, 56, 92, 26, rgb("#5b3a2e"));
circle(316, 690, 5, rgb("#ffcf6e"));
circle(300, 498, 21, rgb("#ffd98a"));
circle(300, 498, 21, rgb("#fff3c4"), 0.0);
line(279, 498, 321, 498, 5, rgb("#5b3a2e"));
line(300, 477, 300, 519, 5, rgb("#5b3a2e"));

// Gallery deck, lamp room, roof.
rrect(222, 382, 156, 20, 8, rgb("#33475e"));
for (let x = 234; x <= 366; x += 18) line(x, 382, x, 356, 5, rgb("#33475e"));
line(228, 356, 372, 356, 6, rgb("#33475e"));
rrect(252, 298, 96, 88, 10, rgb("#ffca5f"));           // glowing glass
rrect(262, 308, 76, 68, 8, rgb("#ffe29a"));
circle(300, 342, 27, rgb("#fff7d6"));                  // the lamp itself
circle(300, 342, 15, rgb("#ffffff"));
for (const x of [252, 276, 300, 324, 348]) line(x, 298, x, 386, 6, rgb("#33475e"));
line(252, 298, 348, 298, 7, rgb("#33475e"));
poly([[232, 302], [368, 302], [300, 232]], rgb("#b83a3a")); // roof cone
circle(300, 228, 11, rgb("#ffcf6e"));                  // finial
// Halo of warm light around the lamp (fine steps, no visible banding).
for (let r = 240; r > 36; r -= 4) circle(300, 342, r, rgb("#ffce7a"), 0.011);
// A seagull asleep on the roof, head tucked in.
ellipse(338, 262, 26, 15, rgb("#eef4f8"));
circle(318, 252, 12, rgb("#eef4f8"));
poly([[308, 252], [292, 258], [308, 262]], rgb("#f2a541"));
line(312, 250, 322, 250, 3.5, rgb("#33475e"));
line(345, 272, 362, 282, 6, rgb("#c9d8e2"));

// ---- Step 6a: the sleepy little boat following the beam home ----
{
  // Wake and hull shadow
  ellipse(845, 838, 150, 20, rgb("#061a30"), 0.45);
  for (let i = 0; i < 5; i++)
    line(730 - i * 8, 828 + i * 12, 800 - i * 4, 828 + i * 12, 4, rgb("#9fd0ea"), 0.35);
  // Mast, droopy sail with a patch, sleepy flag
  line(848, 765, 848, 585, 9, rgb("#6b4630"));
  poly([[856, 600], [856, 752], [952, 752]], rgb("#f7ecd2"));
  poly([[856, 600], [856, 752], [905, 752]], rgb("#e8d5ae"));
  rrect(884, 688, 34, 30, 5, rgb("#3f7d8c"), 0.9); // stitched patch
  for (let i = 0; i < 4; i++) {
    line(888 + i * 8, 686, 892 + i * 8, 692, 3, rgb("#fdf6e9"), 0.8);
    line(888 + i * 8, 714, 892 + i * 8, 720, 3, rgb("#fdf6e9"), 0.8);
  }
  poly([[840, 592], [840, 748], [772, 748]], rgb("#e9dcc0"));
  poly([[848, 585], [905, 598], [848, 614]], rgb("#d64541")); // flag
  // Hull with a closed, contented eye painted on the bow
  poly([[728, 758], [968, 758], [928, 832], [772, 832]], rgb("#8a4b32"));
  poly([[728, 758], [968, 758], [958, 786], [740, 786]], rgb("#a85f3e"));
  line(728, 758, 968, 758, 8, rgb("#5b3a2e"));
  for (let i = 0; i < 12; i++) {
    const t0 = i / 12, t1 = (i + 1) / 12;
    line(880 + t0 * 52, 800 + Math.sin(t0 * Math.PI) * 12,
         880 + t1 * 52, 800 + Math.sin(t1 * Math.PI) * 12, 6, rgb("#f7ecd2"));
  }
  circle(800, 806, 10, rgb("#ffd98a")); // porthole glow
  circle(800, 806, 10, rgb("#5b3a2e"), 0.0);
  // Bow lantern answering the lighthouse
  line(960, 758, 972, 716, 6, rgb("#5b3a2e"));
  for (let r = 52; r > 12; r -= 10) circle(974, 706, r, rgb("#ffce7a"), 0.10);
  rrect(960, 690, 28, 34, 7, rgb("#33475e"));
  circle(974, 707, 10, rgb("#fff3c4"));
}

// Zzz helper: three strokes, growing as they drift up.
function zzz(x: number, y: number, s: number, c: RGB, a: number) {
  line(x, y, x + s, y, s * 0.22, c, a);
  line(x + s, y, x, y + s, s * 0.22, c, a);
  line(x, y + s, x + s, y + s, s * 0.22, c, a);
}
zzz(938, 640, 22, rgb("#bfe0f2"), 0.75);
zzz(968, 600, 30, rgb("#bfe0f2"), 0.6);

// ---- Step 5: the penguin keeper, nearly as tall as his lighthouse ----
// Scarf tail streaming sideways in the sea breeze (behind the body).
poly([[478, 566], [392, 540], [322, 566], [338, 606], [420, 612], [478, 600]], rgb("#c93b3b"));
poly([[392, 548], [362, 558], [368, 596], [398, 600]], rgb("#e8b64c"));
for (let i = 0; i < 4; i++) line(330 + i * 6, 576 + i * 9, 306 + i * 6, 592 + i * 9, 5, rgb("#c93b3b"));

// Feet first, then the big round body.
ellipse(468, 848, 58, 20, rgb("#f2a541"));
ellipse(618, 848, 58, 20, rgb("#f2a541"));
ellipse(545, 618, 152, 238, rgb("#1d2a38"));            // body
ellipse(545, 618, 152, 238, rgb("#2c4258"), 0.0);
ellipse(545, 676, 106, 172, rgb("#fdf6e9"));            // belly
// (No rim-light stroke: the lamp halo and beam already warm this side,
//  and a segmented stroke read as a dotted outline at this scale.)

// Left flipper stretched up, polishing the lamp glass with a cloth.
line(448, 586, 372, 408, 56, rgb("#1d2a38"));
line(448, 586, 372, 408, 56, rgb("#ffce7a"), 0.10);
ellipse(362, 396, 30, 24, rgb("#fdf6e9"));              // polishing cloth
ellipse(362, 396, 30, 24, rgb("#ffd98a"), 0.35);
for (const [sx, sy] of [[330, 352], [398, 348], [352, 438]] as [number, number][]) {
  line(sx - 12, sy, sx + 12, sy, 4, rgb("#fff3c4"), 0.9); // sparkle of clean glass
  line(sx, sy - 12, sx, sy + 12, 4, rgb("#fff3c4"), 0.9);
}

// Right flipper holding a steaming mug.
line(648, 592, 700, 668, 54, rgb("#1d2a38"));
rrect(668, 642, 74, 66, 12, rgb("#c93b3b"));            // mug
ellipse(705, 644, 37, 10, rgb("#7a4a2b"));              // cocoa surface
for (let i = 0; i < 14; i++) {                          // handle
  const a0 = -Math.PI / 2 + (i / 14) * Math.PI;
  const a1 = -Math.PI / 2 + ((i + 1) / 14) * Math.PI;
  line(742 + Math.cos(a0) * 24, 675 + Math.sin(a0) * 24,
       742 + Math.cos(a1) * 24, 675 + Math.sin(a1) * 24, 10, rgb("#c93b3b"));
}
circle(694, 676, 10, rgb("#fdf6e9"));                   // little heart on the mug
circle(714, 676, 10, rgb("#fdf6e9"));
poly([[685, 680], [723, 680], [704, 704]], rgb("#fdf6e9"));
// Steam curls.
for (const off of [-16, 14]) {
  for (let i = 0; i < 16; i++) {
    const t0 = i / 16, t1 = (i + 1) / 16;
    line(705 + off + Math.sin(t0 * Math.PI * 2.2) * 9, 628 - t0 * 62,
         705 + off + Math.sin(t1 * Math.PI * 2.2) * 9, 628 - t1 * 62,
         6, rgb("#ffffff"), 0.55 - t0 * 0.3);
  }
}

// Face: cream mask, heavy eyelids, a huge yawn.
ellipse(545, 462, 98, 88, rgb("#fdf6e9"));
circle(472, 508, 17, rgb("#f4a9a0"), 0.55);             // cheeks
circle(618, 508, 17, rgb("#f4a9a0"), 0.55);
for (const ex of [502, 588]) {
  // Eyes squeezed shut mid-yawn: a soft downward arc, not a glare.
  for (let i = 0; i < 14; i++) {
    const t0 = i / 14, t1 = (i + 1) / 14;
    line(ex - 24 + t0 * 48, 446 + Math.sin(t0 * Math.PI) * 13,
         ex - 24 + t1 * 48, 446 + Math.sin(t1 * Math.PI) * 13,
         8, rgb("#16222e"));
  }
  line(ex - 20, 424, ex + 18, 416, 7, rgb("#1d2a38"), 0.85); // raised brows
}
// Yawning beak: wide-open dark mouth between orange halves.
ellipse(545, 502, 30, 26, rgb("#7a2e35"));
ellipse(545, 516, 18, 11, rgb("#c65b63"));              // tongue
poly([[512, 486], [578, 486], [545, 466]], rgb("#f2a541"));
poly([[518, 522], [572, 522], [545, 540]], rgb("#e08a2e"));

// Keeper's cap, slightly askew, with a tiny lamp badge.
ellipse(552, 386, 92, 44, rgb("#24384e"));
rrect(462, 382, 178, 26, 13, rgb("#16222e"));
circle(552, 372, 15, rgb("#ffcf6e"));
circle(552, 372, 8, rgb("#fff7d6"));
line(552, 344, 552, 358, 5, rgb("#ffcf6e"));

// Scarf wrapped round the neck, knot at the front.
ellipse(545, 562, 104, 34, rgb("#c93b3b"));
ellipse(545, 554, 104, 30, rgb("#d64541"));
poly([[500, 540], [536, 540], [528, 580], [494, 574]], rgb("#e8b64c")); // stripe
circle(622, 572, 24, rgb("#b83232"));                   // knot
poly([[622, 588], [656, 588], [646, 664], [616, 650]], rgb("#c93b3b")); // front tail
line(620, 650, 616, 674, 5, rgb("#c93b3b"));
line(634, 656, 632, 680, 5, rgb("#c93b3b"));
line(646, 660, 648, 684, 5, rgb("#c93b3b"));

// His own Zzz's escaping despite the cocoa.
zzz(688, 398, 26, rgb("#bfe0f2"), 0.85);
zzz(728, 348, 36, rgb("#bfe0f2"), 0.7);
zzz(778, 286, 48, rgb("#bfe0f2"), 0.55);

// Alarm clock on the rock: the shift is nearly over.
circle(408, 828, 34, rgb("#fdf6e9"));
circle(408, 828, 34, rgb("#33475e"), 0.0);
for (let i = 0; i < 24; i++) {
  const a0 = (i / 24) * Math.PI * 2, a1 = ((i + 1) / 24) * Math.PI * 2;
  line(408 + Math.cos(a0) * 34, 828 + Math.sin(a0) * 34,
       408 + Math.cos(a1) * 34, 828 + Math.sin(a1) * 34, 7, rgb("#c93b3b"));
}
line(408, 828, 408, 806, 6, rgb("#16222e"));
line(408, 828, 426, 838, 6, rgb("#16222e"));
circle(408, 828, 5, rgb("#16222e"));
circle(380, 792, 13, rgb("#e8b64c"));                   // bells
circle(436, 792, 13, rgb("#e8b64c"));
line(388, 856, 378, 876, 7, rgb("#33475e"));
line(428, 856, 438, 876, 7, rgb("#33475e"));

// ---- Write the picture out (grader-safe output directory handling) ----
const outDir = process.env.MAKEFUN_OUTPUT_DIR || join(process.cwd(), "output");
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, "entry.png");
writeFileSync(outPath, encodePNG());
chmodSync(outPath, 0o644);
console.log("wrote " + outPath);
