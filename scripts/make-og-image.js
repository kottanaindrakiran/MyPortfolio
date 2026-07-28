#!/usr/bin/env node
/**
 * make-og-image.js
 *
 * Build-time only. Produces public/og-image.jpg at 1200x630 from a frame of the
 * portrait sequence, with the name and title composited.
 *
 * Candidate frames are scored rather than picked by hand: whichever leaves the
 * darker, flatter area behind the text block wins, so the type stays readable.
 * The chosen frame and both scores are printed.
 *
 * Text is converted to SVG PATHS via opentype.js rather than rendered as <text>.
 * That matters because this regenerates in CI: librsvg and Pango both resolve
 * fonts through fontconfig, which has a different font set on Vercel's Linux
 * builder than on a Windows dev box — the same script would silently produce a
 * different image. Outlines have no such dependency and render identically
 * everywhere.
 *
 * Usage: node scripts/make-og-image.js
 */

import sharp from 'sharp';
import opentype from 'opentype.js';
import subsetFont from 'subset-font';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = join(ROOT, 'assect');
const FONT_SRC = join(ROOT, 'fonts-src', 'space-grotesk-latin-var.woff2');
const BODY_SRC = join(ROOT, 'fonts-src', 'inter-latin-var.woff2');
const OUT = join(ROOT, 'public', 'og-image.jpg');

const W = 1200;
const H = 630;

const NAME = 'Kottana Indra Kiran';
const TITLE = 'Full Stack Developer & AI Engineer';
const META = 'Visakhapatnam, India';

/* ------------------------------------------------------------ text -> paths */

/** woff2 is not a format opentype.js reads; round-trip it to truetype first. */
async function loadFont(path, chars) {
  const ttf = await subsetFont(await readFile(path), chars, { targetFormat: 'truetype' });
  return opentype.parse(
    ttf.buffer.slice(ttf.byteOffset, ttf.byteOffset + ttf.byteLength)
  );
}

/**
 * Returns { d, width } — an SVG path for `text` with its baseline at y=0.
 *
 * Deliberately one whole-string getPath() rather than a per-glyph loop with an
 * accumulating x offset. On these variable fonts the per-glyph call emits NaN
 * coordinates for some glyphs (Space Grotesk 'd' among them), which silently
 * truncates everything after it when librsvg hits the malformed path. The
 * whole-string call is clean and applies the font's kerning for free.
 */
function textPath(font, text, size) {
  const d = font.getPath(text, 0, 0, size).toPathData(2);
  if (/NaN|Infinity|undefined/.test(d)) {
    throw new Error(`malformed glyph outline while laying out "${text}"`);
  }
  return { d, width: font.getAdvanceWidth(text, size) };
}

/* -------------------------------------------------------- frame selection */

/**
 * Score = mean luminance of the region the text will occupy, on the cropped
 * 1200x630 frame. Lower is better: less light behind white type.
 */
async function scoreFrame(path) {
  const cropped = await sharp(path)
    .resize(W, H, { fit: 'cover', position: 'attention' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = cropped;
  const x0 = 0;
  const x1 = Math.round(info.width * 0.56); // text column
  const y0 = Math.round(info.height * 0.42);
  const y1 = info.height;

  let sum = 0;
  let n = 0;
  let bright = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const v = data[y * info.width + x];
      sum += v;
      n += 1;
      if (v > 120) bright += 1;
    }
  }
  return { mean: sum / n, brightShare: (bright / n) * 100 };
}

/* ---------------------------------------------------------------- main */

async function main() {
  if (!existsSync(SRC_DIR)) {
    console.error(`[og] source folder not found: ${SRC_DIR}`);
    process.exit(1);
  }

  const frames = (await readdir(SRC_DIR)).filter((f) => /^ezgif-frame-\d+\.jpe?g$/i.test(f)).sort();
  if (!frames.length) {
    console.error('[og] no source frames found');
    process.exit(1);
  }

  // The two candidates called for: the opening frame and the mid-sequence one.
  const candidates = [frames[0], frames[Math.floor(frames.length / 2)]];
  const scored = [];
  for (const f of candidates) {
    const s = await scoreFrame(join(SRC_DIR, f));
    scored.push({ file: f, ...s });
    console.log(`[og] candidate ${f}  mean luma behind text ${s.mean.toFixed(1)}  bright pixels ${s.brightShare.toFixed(1)}%`);
  }
  scored.sort((a, b) => a.mean - b.mean);
  const winner = scored[0];
  console.log(`[og] chose ${winner.file} (darker text area by ${(scored[1].mean - winner.mean).toFixed(1)} luma)`);

  /* ---- base image + scrim ---- */

  const base = await sharp(join(SRC_DIR, winner.file))
    .resize(W, H, { fit: 'cover', position: 'attention' })
    .greyscale()
    .toBuffer();

  const scrim = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <defs>
        <linearGradient id="l" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%"   stop-color="#080808" stop-opacity="0.94"/>
          <stop offset="46%"  stop-color="#080808" stop-opacity="0.82"/>
          <stop offset="100%" stop-color="#080808" stop-opacity="0.15"/>
        </linearGradient>
        <linearGradient id="b" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%"   stop-color="#080808" stop-opacity="0.75"/>
          <stop offset="55%"  stop-color="#080808" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#l)"/>
      <rect width="${W}" height="${H}" fill="url(#b)"/>
    </svg>`
  );

  /* ---- type ---- */

  const display = await loadFont(FONT_SRC, NAME + TITLE + META);
  const body = await loadFont(BODY_SRC, TITLE + META);

  const PAD = 72;
  const nameSize = 78;
  const name = textPath(display, NAME, nameSize);
  const title = textPath(body, TITLE, 30);
  const meta = textPath(body, META, 19);

  // Baselines measured up from the bottom edge.
  const metaY = H - PAD - 4;
  const titleY = metaY - 52;
  const nameY = titleY - 46;

  const type = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <g transform="translate(${PAD}, ${nameY})"><path d="${name.d}" fill="#f5f5f5"/></g>
      <g transform="translate(${PAD}, ${titleY})"><path d="${title.d}" fill="#f5f5f5" fill-opacity="0.92"/></g>
      <g transform="translate(${PAD}, ${metaY})"><path d="${meta.d}" fill="#ff5c35"/></g>
      <rect x="${PAD}" y="${nameY - nameSize - 34}" width="54" height="3" fill="#ff5c35"/>
    </svg>`
  );

  const out = await sharp(base)
    .composite([
      { input: scrim, top: 0, left: 0 },
      { input: type, top: 0, left: 0 },
    ])
    .jpeg({ quality: 86, mozjpeg: true, progressive: true })
    .toBuffer();

  await writeFile(OUT, out);
  console.log(`[og] wrote ${OUT}  ${W}x${H}  ${(out.length / 1024).toFixed(1)} KB`);
}

main().catch((err) => {
  console.error('[og] fatal:', err);
  process.exit(1);
});
