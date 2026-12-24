// Reads a screenshot of the gallery's "accents" page and says whether any component cuts Vietnamese
// accents: in each band the component's text must stand as tall as the same words drawn plainly.
//   node tests/gallery/accents.mjs <shot.png> <app.log> [zoom]
// The first band of part 1 is a control that does cut; it must be reported as cut.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

const [shot, log, zoomArg] = process.argv.slice(2), z = Number(zoomArg) || 1;

/** 8-bit RGB or RGBA, not interlaced: what `herdr-app shot` writes. */
function png(path) {
  const b = readFileSync(path);
  let at = 8, w = 0, h = 0, n = 4;
  const data = [];
  while (at < b.length) {
    const len = b.readUInt32BE(at), kind = b.toString("ascii", at + 4, at + 8), body = b.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); n = body[9] === 6 ? 4 : 3; if (body[8] !== 8 || body[12]) throw new Error("unexpected PNG"); }
    if (kind === "IDAT") data.push(body);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data)), stride = w * n, px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= n ? px[y * stride + x - n] : 0, up = y ? px[(y - 1) * stride + x] : 0, ul = y && x >= n ? px[(y - 1) * stride + x - n] : 0;
      const p = a + up - ul, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - ul);
      const add = [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : ul][filter];
      px[y * stride + x] = (v + add) & 255;
    }
  }
  return { w, h, rgb: (x, y) => { const i = y * stride + x * n; return [px[i], px[i + 1], px[i + 2]]; } };
}

const img = png(shot);
const strip = ([r, g, b]) => r < 40 && g > 215 && (b > 215 || b < 40);
// The strips of the wide pane: the leftmost such column right of the narrow one.
let mx = -1;
for (let x = Math.round(340 * z); x < img.w && mx < 0; x++) for (let y = 0; y < img.h; y += 2) if (strip(img.rgb(x, y))) { mx = x; break; }
if (mx < 0) { console.error("no bands found: is this the accents page?"); process.exit(2); }
const bands = [];
let from = -1;
for (let y = 0; y <= img.h; y++) {
  const on = y < img.h && strip(img.rgb(mx, y));
  if (on && from < 0) from = y;
  if (!on && from >= 0) { bands.push([from, y]); from = -1; }
}
/** The rows with ink between two columns, as runs parted by two clear rows or more. */
function runs(x0, x1, y0, y1) {
  const out = [];
  for (let y = y0; y < y1; y++) {
    let ink = false;
    for (let x = x0; x < x1 && !ink; x++) { const [r, g, b] = img.rgb(x, y); ink = 0.2126 * r + 0.7152 * g + 0.0722 * b < 225; }
    if (!ink) continue;
    const last = out.at(-1);
    if (last && y - last[1] <= 1) last[1] = y + 1; else out.push([y, y + 1]);
  }
  return out;
}
const tall = (list, pick) => { const one = pick === "last" ? list.at(-1) : pick === "first" ? list[0] : list.length ? [list[0][0], list.at(-1)[1]] : null; return one ? one[1] - one[0] : 0; };

const lines = readFileSync(log, "utf8").split("\n").filter((l) => l.includes("GALLERY accents "));
const names = JSON.parse(lines.at(-1).slice(lines.at(-1).indexOf("GALLERY accents ") + 16).replace(/[^\]]*$/, ""));
let failed = 0;
names.forEach(([name, pick], i) => {
  const band = bands[i];
  if (!band) { console.log(`MISSING  ${name}`); failed++; return; }
  const col = (a, b) => [mx + Math.round(a * z), Math.min(img.w, mx + Math.round(b * z))];
  const got = tall(runs(...col(8, 252), band[0], band[1]), pick), want = tall(runs(...col(264, 490), band[0], band[1]), "all");
  // Taller than the plain words: it wrapped or spilled, and its height says nothing. ("first": it may wrap.)
  const control = name.startsWith("control:"), cut = got < want - 1, over = got > want + 2;
  if (control !== cut || over) failed++;
  console.log(`${cut ? "CUT " : over ? "TALL" : "ok  "} ${String(got).padStart(3)}/${String(want).padEnd(3)} ${name}${control ? (cut ? "  (expected)" : "  (the check missed it)") : ""}`);
});
console.log(failed ? `${failed} wrong` : "no component cuts its text");
process.exit(failed ? 1 : 0);
